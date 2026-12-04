// 모터 구조 설정 → 노드/연결요소 회로 생성, 입력 정합성 검사
import type { CoilDef, MotorConfig, Phase } from './types';
import { PHASES } from './types';
import { numQ, q } from './units';

export type ElementKind = 'cable' | 'lead' | 'solder' | 'coilLead' | 'winding';
export const KIND_NAME: Record<ElementKind, string> = {
  cable: '외부 케이블·단자',
  lead: '그룹 리드선',
  solder: '납땜부',
  coilLead: '코일 리드선',
  winding: '코일 권선',
};

export interface CircuitElement {
  id: string;
  kind: ElementKind;
  a: string;
  b: string;
  baseOhm: number;
  baseL: number | null; // H, 모르면 null
  label: string;
  phase: Phase;
  group: number; // 0 = 공용(케이블)
  coilId?: string;
  chainId?: string;
  dcrSource?: '실측' | '가정';
}

export interface Chain {
  id: string; // 예: G1U
  group: number;
  phase: Phase;
  elementIds: string[];
  coilIds: string[];
  nodes: string[]; // 단자측 → 중성점 순
  neutral: string;
}

export interface Circuit {
  nodes: string[];
  elements: CircuitElement[];
  chains: Chain[];
  neutrals: string[];
  byId: Map<string, CircuitElement>;
}

export const chainId = (g: number, p: Phase) => `G${g}${p}`;
export const neutralNode = (m: MotorConfig, g: number) => (m.neutral === 'common' ? 'N' : `N${g}`);

/** 기본 코일 목록: 상별 1..n, 그룹·직렬 순서는 번호 순으로 채움 */
export function defaultCoils(coilsPerPhase: number, seriesPerGroup: number, prev: CoilDef[] = []): CoilDef[] {
  const out: CoilDef[] = [];
  const s = Math.max(1, seriesPerGroup);
  for (const p of PHASES)
    for (let i = 1; i <= coilsPerPhase; i++) {
      const id = `${p}${i}`;
      const old = prev.find((c) => c.id === id);
      out.push({
        id,
        name: old?.name ?? id,
        phase: p,
        group: Math.ceil(i / s),
        pos: ((i - 1) % s) + 1,
        dcr: old?.dcr ?? q('', 'Ω'),
        inductance: old?.inductance ?? q('', 'mH'),
        polarity: old?.polarity ?? '+',
      });
    }
  return out;
}

export function defaultPhysicalOrder(coils: CoilDef[]): string[] {
  const n = Math.max(0, ...PHASES.map((p) => coils.filter((c) => c.phase === p).length));
  const out: string[] = [];
  for (let i = 0; i < n; i++)
    for (const p of PHASES) {
      const c = coils.filter((x) => x.phase === p)[i];
      if (c) out.push(c.id);
    }
  return out;
}

/** 입력 개수·배치 정합성 검사. 문제마다 무엇이 맞지 않는지 문장으로 돌려준다. */
export function validateMotor(m: MotorConfig): string[] {
  const e: string[] = [];
  const isInt = (x: number) => Number.isInteger(x) && x >= 1;
  if (!isInt(m.coilsPerPhase)) e.push(`상별 총 코일 수(${m.coilsPerPhase})는 1 이상의 정수여야 합니다.`);
  if (!isInt(m.seriesPerGroup)) e.push(`그룹당 상별 직렬 코일 수(${m.seriesPerGroup})는 1 이상의 정수여야 합니다.`);
  if (!isInt(m.groups)) e.push(`병렬 Y그룹 수(${m.groups})는 1 이상의 정수여야 합니다.`);
  if (e.length) return e;
  if (m.seriesPerGroup * m.groups !== m.coilsPerPhase)
    e.push(
      `상별 총 코일 수 ${m.coilsPerPhase}개 ≠ 그룹당 직렬 ${m.seriesPerGroup}개 × Y그룹 ${m.groups}개 = ${m.seriesPerGroup * m.groups}개. 세 값 중 하나를 고치십시오.`,
    );
  if (!(m.nominalCoilDcr > 0)) e.push('정상 모델 코일 DCR 가정값은 0보다 커야 합니다.');
  for (const p of PHASES) {
    const cs = m.coils.filter((c) => c.phase === p);
    if (cs.length !== m.coilsPerPhase)
      e.push(`${p}상 코일 목록이 ${cs.length}개입니다 (설정 ${m.coilsPerPhase}개). [코일 목록 다시 생성]을 누르십시오.`);
    const seen = new Map<string, string>();
    for (const c of cs) {
      if (!(c.group >= 1 && c.group <= m.groups)) e.push(`${c.name}: 그룹 번호 ${c.group}이(가) 범위(1~${m.groups}) 밖입니다.`);
      if (!(c.pos >= 1 && c.pos <= m.seriesPerGroup))
        e.push(`${c.name}: 직렬 순서 ${c.pos}이(가) 범위(1~${m.seriesPerGroup}) 밖입니다.`);
      const k = `${c.group}-${c.pos}`;
      if (seen.has(k)) e.push(`${p}상 그룹 ${c.group}의 직렬 ${c.pos}번 자리에 ${seen.get(k)}와 ${c.name}이(가) 겹칩니다.`);
      seen.set(k, c.name);
    }
  }
  const ids = new Set(m.coils.map((c) => c.id));
  const po = m.physicalOrder;
  const dup = po.filter((x, i) => po.indexOf(x) !== i);
  const missing = [...ids].filter((x) => !po.includes(x));
  const extra = po.filter((x) => !ids.has(x));
  if (dup.length) e.push(`물리 배치 순서에 중복된 코일: ${[...new Set(dup)].join(', ')}`);
  if (missing.length) e.push(`물리 배치 순서에 빠진 코일: ${missing.join(', ')}`);
  if (extra.length) e.push(`물리 배치 순서에 없는 코일 이름: ${extra.join(', ')}`);
  return e;
}

/** 구조상 회로를 만들 수 있는지 (배치 순서 오류는 회로 계산을 막지 않음) */
export function blockingErrors(m: MotorConfig): string[] {
  return validateMotor(m).filter((x) => !x.startsWith('물리 배치'));
}

export function buildCircuit(m: MotorConfig): Circuit {
  const elements: CircuitElement[] = [];
  const chains: Chain[] = [];
  const nodes = new Set<string>(['U', 'V', 'W']);
  const nomL = numQ(m.nominalCoilL, 'L');
  for (const p of PHASES) {
    nodes.add(`${p}*`);
    elements.push({ id: `${p}.cable`, kind: 'cable', a: p, b: `${p}*`, baseOhm: m.cableOhm || 0, baseL: 0, label: `${p} 외부 케이블·단자`, phase: p, group: 0 });
  }
  const neutrals = new Set<string>();
  for (let g = 1; g <= m.groups; g++) {
    const N = neutralNode(m, g);
    neutrals.add(N);
    nodes.add(N);
    for (const p of PHASES) {
      const cid = chainId(g, p);
      const coils = m.coils.filter((c) => c.phase === p && c.group === g).sort((a, b) => a.pos - b.pos);
      const ch: Chain = { id: cid, group: g, phase: p, elementIds: [], coilIds: coils.map((c) => c.id), nodes: [], neutral: N };
      let n = 0;
      const nn = () => `${cid}.${n++}`;
      let cur = nn();
      const push = (el: Omit<CircuitElement, 'phase' | 'group' | 'chainId'>) => {
        const full: CircuitElement = { ...el, phase: p, group: g, chainId: cid };
        elements.push(full);
        ch.elementIds.push(full.id);
        nodes.add(full.a);
        nodes.add(full.b);
        if (!ch.nodes.includes(full.a)) ch.nodes.push(full.a);
        if (!ch.nodes.includes(full.b)) ch.nodes.push(full.b);
      };
      push({ id: `${cid}.lead`, kind: 'lead', a: `${p}*`, b: cur, baseOhm: 0, baseL: 0, label: `G${g} ${p} 그룹 리드선` });
      let next = nn();
      push({ id: `${cid}.J0`, kind: 'solder', a: cur, b: next, baseOhm: 0, baseL: 0, label: `G${g} ${p} 단자측 납땜` });
      cur = next;
      coils.forEach((c, k) => {
        const r = numQ(c.dcr, 'R');
        const measured = r != null && Number.isFinite(r) && r > 0;
        const l = numQ(c.inductance, 'L');
        let nx = nn();
        push({ id: `${c.id}.in`, kind: 'coilLead', a: cur, b: nx, baseOhm: 0, baseL: 0, label: `${c.name} 리드선(단자측)`, coilId: c.id });
        cur = nx;
        nx = nn();
        push({
          id: `${c.id}.w`,
          kind: 'winding',
          a: cur,
          b: nx,
          baseOhm: measured ? (r as number) : m.nominalCoilDcr,
          baseL: l != null && Number.isFinite(l) && l > 0 ? l : nomL != null && nomL > 0 && Number.isFinite(nomL) ? nomL : null,
          label: `${c.name} 권선`,
          coilId: c.id,
          dcrSource: measured ? '실측' : '가정',
        });
        cur = nx;
        nx = nn();
        push({ id: `${c.id}.out`, kind: 'coilLead', a: cur, b: nx, baseOhm: 0, baseL: 0, label: `${c.name} 리드선(중성점측)`, coilId: c.id });
        cur = nx;
        const last = k === coils.length - 1;
        const to = last ? N : nn();
        push({
          id: `${cid}.J${k + 1}`,
          kind: 'solder',
          a: cur,
          b: to,
          baseOhm: 0,
          baseL: 0,
          label: last ? `G${g} ${p} 중성점 납땜(${N})` : `${c.name}–${coils[k + 1].name} 연결 납땜`,
        });
        cur = to;
      });
      if (!coils.length) {
        push({ id: `${cid}.J1`, kind: 'solder', a: cur, b: N, baseOhm: 0, baseL: 0, label: `G${g} ${p} 중성점 납땜(${N})` });
      }
      chains.push(ch);
    }
  }
  const byId = new Map(elements.map((e) => [e.id, e]));
  return { nodes: [...nodes], elements, chains, neutrals: [...neutrals], byId };
}

/** 노드의 사람이 읽을 수 있는 이름 */
export function nodeLabel(c: Circuit, node: string): string {
  if (['U', 'V', 'W'].includes(node)) return `${node} 단자`;
  if (node.endsWith('*')) return `${node[0]} 케이블 끝(분기점)`;
  if (/^N\d*$/.test(node)) return `중성점 ${node}`;
  const els = c.elements.filter((e) => e.a === node || e.b === node);
  const into = els.find((e) => e.b === node);
  const out = els.find((e) => e.a === node);
  return `${into?.label ?? ''} ↔ ${out?.label ?? ''}`.trim();
}
