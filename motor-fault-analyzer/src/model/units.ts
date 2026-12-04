import type { Quantity } from './types';

export type Dim = 'R' | 'L' | 'I' | 'B' | 'F' | 'len';

/** 단위 목록. k = 내부 기준 단위로의 배수 (R:Ω, L:H, I:A, B:G, F:Hz, len:mm) */
export const UNITS: Record<Dim, { u: string; k: number }[]> = {
  R: [
    { u: 'mΩ', k: 1e-3 },
    { u: 'Ω', k: 1 },
    { u: 'kΩ', k: 1e3 },
  ],
  L: [
    { u: 'µH', k: 1e-6 },
    { u: 'mH', k: 1e-3 },
    { u: 'H', k: 1 },
  ],
  I: [
    { u: 'mA', k: 1e-3 },
    { u: 'A', k: 1 },
  ],
  B: [
    { u: 'G', k: 1 },
    { u: 'mT', k: 10 },
  ],
  F: [
    { u: 'Hz', k: 1 },
    { u: 'kHz', k: 1e3 },
  ],
  len: [{ u: 'mm', k: 1 }],
};

/**
 * missing = 미측정(공란), zero = 실제 0으로 측정됨, over = 계측기 범위 초과(OL),
 * value = 정상 수치, invalid = 해석 불가 텍스트
 */
export type Kind = 'missing' | 'zero' | 'over' | 'value' | 'invalid';
export interface Parsed {
  kind: Kind;
  v: number | null; // 내부 기준 단위 값 (over → Infinity)
  lo?: number; // 범위 입력(140~160) 하한
  hi?: number;
}

const OVER = /^(ol|o\.l\.?|over|ovr|ovrng|overrange|∞|inf|범위초과|오버)$/i;
const MISSING = /^(-|—|na|n\/a|미측정|없음)?$/i;

export function q(text: string | number, unit: string): Quantity {
  return { text: String(text), unit };
}

function unitFactor(dim: Dim, unit: string): number {
  const f = UNITS[dim].find((x) => x.u === unit || x.u.replace('µ', 'u') === unit);
  return f ? f.k : 1;
}

export function parseText(text: string | undefined | null): Parsed {
  const t = (text ?? '').trim().replace(/\s+/g, '');
  if (MISSING.test(t)) return { kind: 'missing', v: null };
  if (OVER.test(t) || t.startsWith('>')) return { kind: 'over', v: Infinity };
  const range = t.match(/^(-?\d*\.?\d+(?:e-?\d+)?)[~∼～](-?\d*\.?\d+(?:e-?\d+)?)$/i);
  if (range) {
    const lo = Number(range[1]);
    const hi = Number(range[2]);
    const v = (lo + hi) / 2;
    return { kind: v === 0 ? 'zero' : 'value', v, lo: Math.min(lo, hi), hi: Math.max(lo, hi) };
  }
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return { kind: 'invalid', v: null };
  const v = Number(t);
  if (!Number.isFinite(v)) return { kind: 'invalid', v: null };
  return { kind: v === 0 ? 'zero' : 'value', v };
}

/** Quantity → 내부 기준 단위 값 */
export function parseQ(qq: Quantity | undefined, dim: Dim): Parsed {
  const p = parseText(qq?.text);
  if (p.v == null || !Number.isFinite(p.v)) return p;
  const k = unitFactor(dim, qq?.unit ?? '');
  return { ...p, v: p.v * k, lo: p.lo != null ? p.lo * k : undefined, hi: p.hi != null ? p.hi * k : undefined };
}

/** 숫자로 쓸 수 있는 값이면 number, 아니면 null (over → Infinity) */
export function numQ(qq: Quantity | undefined, dim: Dim): number | null {
  const p = parseQ(qq, dim);
  return p.kind === 'value' || p.kind === 'zero' || p.kind === 'over' ? p.v : null;
}

export const KIND_LABEL: Record<Kind, string> = {
  missing: '미측정',
  zero: '실측 0',
  over: '범위 초과',
  value: '측정값',
  invalid: '해석 불가',
};

export function fmt(v: number | null | undefined, digits = 3): string {
  if (v == null || Number.isNaN(v)) return '—';
  if (v === Infinity) return '∞(개방)';
  if (v === -Infinity) return '−∞';
  if (Math.abs(v) < 1e-6) v = 0; // 부동소수 잡음 제거
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(2);
  return v.toFixed(digits);
}

export function fmtOhm(v: number | null | undefined, digits = 3): string {
  if (v == null || Number.isNaN(v)) return '—';
  if (v === Infinity) return '개방(∞)';
  return `${fmt(v, digits)} Ω`;
}

export function fmtL(h: number | null | undefined): string {
  if (h == null || Number.isNaN(h)) return '—';
  if (h === Infinity) return '∞';
  if (Math.abs(h) >= 1) return `${h.toFixed(3)} H`;
  if (Math.abs(h) >= 1e-3) return `${(h * 1e3).toFixed(3)} mH`;
  return `${(h * 1e6).toFixed(1)} µH`;
}

export function fmtA(a: number | null | undefined): string {
  if (a == null || Number.isNaN(a)) return '—';
  if (Math.abs(a) < 1e-9) return '0 A';
  if (Math.abs(a) < 0.1) return `${(a * 1e3).toFixed(1)} mA`;
  return `${a.toFixed(3)} A`;
}
