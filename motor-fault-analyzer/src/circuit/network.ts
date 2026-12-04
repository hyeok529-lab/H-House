// 회로(정상 구조) + 고장 상태 → 계산용 요소 목록, 단자간 DCR, 주입 시 분기 전류
import type { Circuit } from '../model/topology';
import type { Bridge, ElementState, PairKey, Terminal } from '../model/types';
import { PAIRS } from '../model/types';
import type { AcElement, DcElement, DcSolution } from './solver';
import { solveACZ, solveDC, threeTerminalR } from './solver';

export type Faults = Record<string, ElementState | undefined>;

export interface Net {
  nodes: string[];
  els: DcElement[];
}

export function elementOhm(base: number, st?: ElementState): number {
  if (!st) return base;
  switch (st.kind) {
    case 'open':
      return Infinity;
    case 'contact':
      return base + Math.max(0, st.addOhm);
    case 'partial':
      return Math.max(0, Math.min(base, st.remainOhm));
    default:
      return base; // normal, bypass(점퍼 요소가 따로 추가됨), turnShort(DC 영향 없음)
  }
}

export const jumperId = (elId: string) => `${elId}#jumper`;
export const bridgeElId = (b: Bridge) => `bridge:${b.id}`;

export function buildNet(c: Circuit, faults: Faults = {}, bridges: Bridge[] = []): Net {
  const els: DcElement[] = [];
  for (const e of c.elements) {
    const st = faults[e.id];
    els.push({ id: e.id, a: e.a, b: e.b, ohm: elementOhm(e.baseOhm, st) });
    if (st?.kind === 'bypass') els.push({ id: jumperId(e.id), a: e.a, b: e.b, ohm: Math.max(0, st.jumperOhm) });
  }
  for (const b of bridges) els.push({ id: bridgeElId(b), a: b.nodeA, b: b.nodeB, ohm: Math.max(0, b.ohm) });
  return { nodes: c.nodes, els };
}

export type PairValues = Record<PairKey, number>;

export function pairDcr(net: Net): PairValues {
  const [uv, uw, vw] = threeTerminalR(net.nodes, net.els, ['U', 'V', 'W']);
  return { UV: uv, UW: uw, VW: vw };
}

export function inject(net: Net, plus: Terminal, minus: Terminal, current: number): DcSolution {
  return solveDC(net.nodes, net.els, plus, minus, current);
}

/** 코일 권선을 흐르는 전류 (단자측→중성점측 = +) */
export function windingCurrents(c: Circuit, sol: DcSolution): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of c.elements) if (e.kind === 'winding' && e.coilId) m.set(e.coilId, sol.elI.get(e.id) ?? 0);
  return m;
}

/** 그룹 분기(체인) 전류 = 그룹 리드선 전류 */
export function chainCurrents(c: Circuit, sol: DcSolution): Map<string, number> {
  const m = new Map<string, number>();
  for (const ch of c.chains) m.set(ch.id, sol.elI.get(`${ch.id}.lead`) ?? 0);
  return m;
}

export interface AcResult {
  rs: number | null;
  ls: number | null;
  reason?: string; // 계산 보류 사유
  assumptions: string[];
}

/**
 * 단순 RL 등가모델로 단자쌍 Ls·Rs 예측. 코일별 L이 모두 있을 때만 계산.
 * 가정: 코일 간 상호인덕턴스 0, 철심 손실·표피효과 무시, 리드/납땜 L = 0.
 */
export function acPair(c: Circuit, faults: Faults, bridges: Bridge[], pair: PairKey, freq: number): AcResult {
  const assumptions = ['코일을 R + jωL 직렬로 단순화', '코일 간 상호인덕턴스 무시', '철손·표피효과·부유용량 무시'];
  const missingL = c.elements.filter((e) => e.kind === 'winding' && e.baseL == null);
  if (missingL.length) return { rs: null, ls: null, reason: `코일 L 미입력 ${missingL.length}개 → 수치 예측 보류`, assumptions };
  if (Object.values(faults).some((f) => f?.kind === 'turnShort'))
    return {
      rs: null,
      ls: null,
      reason: '턴간 단락은 상호인덕턴스·단락 루프 임피던스에 따라 달라져 수치 예측 보류 (방향: Ls↓, Rs↑, Q↓)',
      assumptions,
    };
  const els: AcElement[] = [];
  for (const e of c.elements) {
    const st = faults[e.id];
    const r = elementOhm(e.baseOhm, st);
    let l = e.baseL ?? 0;
    if (st?.kind === 'partial' && e.baseOhm > 0) {
      const k = Math.max(0, Math.min(1, st.remainOhm / e.baseOhm));
      l = l * k * k;
      if (!assumptions.includes('부분 우회 코일 L ∝ (남은 턴 비율)²')) assumptions.push('부분 우회 코일 L ∝ (남은 턴 비율)²');
    }
    els.push({ id: e.id, a: e.a, b: e.b, r, l });
    if (st?.kind === 'bypass') els.push({ id: jumperId(e.id), a: e.a, b: e.b, r: st.jumperOhm, l: 0 });
  }
  for (const b of bridges) els.push({ id: bridgeElId(b), a: b.nodeA, b: b.nodeB, r: b.ohm, l: 0 });
  const p = PAIRS.find((x) => x.key === pair)!;
  const z = solveACZ(c.nodes, els, p.a, p.b, freq);
  if (!z) return { rs: Infinity, ls: Infinity, assumptions };
  return { rs: z.rs, ls: z.ls, assumptions };
}
