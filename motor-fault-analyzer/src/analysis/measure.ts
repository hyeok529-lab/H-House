// 측정값 해석: 선택된 DCR, 허용오차, LCR Q 검산, 가우스 시험 조건 비교
import type { DcrReading, GaussTest, LcrReading, PairKey, Project, Sample, Settings } from '../model/types';
import { PAIRS, selKey } from '../model/types';
import type { Parsed } from '../model/units';
import { parseQ, parseText } from '../model/units';

export interface SelectedDcr {
  reading?: DcrReading;
  parsed: Parsed;
  all: DcrReading[];
}

export function selectedDcr(p: Project, sample: Sample): Record<PairKey, SelectedDcr> {
  const out = {} as Record<PairKey, SelectedDcr>;
  for (const pr of PAIRS) {
    const all = p.dcr.filter((d) => d.sample === sample && d.pair === pr.key);
    const id = p.dcrSelected[selKey(sample, pr.key)];
    const reading = all.find((d) => d.id === id) ?? all.find((d) => parseQ(d.value, 'R').kind !== 'missing');
    out[pr.key] = { reading, parsed: reading ? parseQ(reading.value, 'R') : { kind: 'missing', v: null }, all };
  }
  return out;
}

/** 허용오차 = max(절대값, 상대값) */
export function dcrTol(s: Settings, meas: number): number {
  return Math.max(s.dcrTolAbs, (Math.abs(meas) * s.dcrTolPct) / 100);
}

export interface LcrParsed {
  reading: LcrReading;
  f: number | null; // Hz
  r: Parsed; // Ω
  l: Parsed; // H
  q: Parsed;
  qCalc: number | null;
  qMismatch: boolean; // 입력 Q와 계산 Q 불일치
  warnings: string[];
}

export function parseLcr(rd: LcrReading, s: Settings): LcrParsed {
  const fp = parseQ(rd.freq, 'F');
  const f = fp.kind === 'value' ? fp.v : null;
  const r = parseQ(rd.r, 'R');
  const l = parseQ(rd.l, 'L');
  const qq = parseText(rd.q);
  const warnings: string[] = [];
  let qCalc: number | null = null;
  if (f && r.kind === 'value' && l.kind === 'value') {
    const w = 2 * Math.PI * f;
    // 직렬: Q = ωLs/Rs, 병렬: Q = Rp/(ωLp)
    qCalc = rd.model === 'series' ? (w * (l.v as number)) / (r.v as number) : (r.v as number) / (w * (l.v as number));
  }
  let qMismatch = false;
  if (qCalc != null && qq.kind === 'value') {
    const dev = Math.abs((qq.v as number) - qCalc) / Math.max(Math.abs(qCalc), 1e-9);
    if (dev * 100 > s.qTolPct) {
      qMismatch = true;
      warnings.push(
        `Q 검산 불일치: 입력 Q ${qq.v} vs ${rd.model === 'series' ? '2πf·Ls/Rs' : 'Rp/(2πf·Lp)'} = ${qCalc.toFixed(3)} (${(dev * 100).toFixed(1)}%). 원측정값은 그대로 보존 — 측정 모델(직렬/병렬)·단위·주파수 확인`,
      );
    }
  }
  if (!f) warnings.push('주파수 미입력 → Q 검산 불가');
  return { reading: rd, f, r, l, q: qq, qCalc, qMismatch, warnings };
}

export interface GaussCurrent {
  amps: number;
  source: 'measured' | 'setting' | 'none';
}

export function gaussCurrent(t: GaussTest): GaussCurrent {
  const m = parseQ(t.measuredCurrent, 'I');
  if (m.kind === 'value') return { amps: m.v as number, source: 'measured' };
  const s = parseQ(t.supplySetting, 'I');
  if (s.kind === 'value') return { amps: s.v as number, source: 'setting' };
  return { amps: 1, source: 'none' };
}

export function hasReadings(t: GaussTest): boolean {
  return Object.values(t.readings).some((r) => parseQ(r.value, 'B').kind !== 'missing');
}

/** N = +, S = − 로 부호화한 가우스 값. 극성 미기재면 크기만 */
export function signedGauss(t: GaussTest, coilId: string): { p: Parsed; signed: number | null } {
  const r = t.readings[coilId];
  const p = parseQ(r?.value, 'B');
  if (p.v == null || !Number.isFinite(p.v)) return { p, signed: null };
  const s = r?.pole === 'S' ? -1 : 1;
  return { p, signed: s * Math.abs(p.v) };
}

/** 두 가우스 시험이 같은 조건(인가 단자·실제 전류·자석 조건)인지 */
export function sameCondition(a: GaussTest, b: GaussTest, s: Settings): { same: boolean; why: string[] } {
  const why: string[] = [];
  if (a.plus !== b.plus || a.minus !== b.minus) why.push('인가 단자 다름');
  if (a.thirdOpen !== b.thirdOpen) why.push('제3 단자 처리 다름');
  if (a.magnets !== b.magnets) why.push('자석 장착 조건 다름');
  const ia = gaussCurrent(a);
  const ib = gaussCurrent(b);
  if (ia.source !== 'measured' || ib.source !== 'measured') why.push('실측 단자 전류 없음');
  else if (Math.abs(ia.amps - ib.amps) / Math.max(ia.amps, ib.amps) > s.currentMatchPct / 100) why.push(`실제 전류 차이 (${ia.amps} A vs ${ib.amps} A)`);
  return { same: why.length === 0, why };
}

export function testLabel(t: GaussTest): string {
  return `${t.plus}(+)–${t.minus}(−)`;
}
