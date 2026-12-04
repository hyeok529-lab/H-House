// 고장 후보 생성·역산(fitting)·증거 대조. 확률은 계산하지 않고, 허용오차 대비 일치/불일치만 보고한다.
import { acPair, buildNet, inject, pairDcr, windingCurrents } from '../circuit/network';
import type { Faults, PairValues } from '../circuit/network';
import type { Circuit } from '../model/topology';
import type { Bridge, GaussTest, PairKey, Project } from '../model/types';
import { PAIRS, PHASES } from '../model/types';
import type { Parsed } from '../model/units';
import { fmt, fmtA, fmtL, parseQ } from '../model/units';
import type { GaussCurrent, LcrParsed, SelectedDcr } from './measure';
import { dcrTol, gaussCurrent, hasReadings, parseLcr, selectedDcr, testLabel } from './measure';

export type Category = 'normal' | 'open' | 'contact' | 'bypass' | 'partial' | 'leak' | 'combo';
export const CAT_LABEL: Record<Category, string> = {
  normal: '정상',
  open: '직렬 분기 단선 · 리드선 단선',
  contact: '납땜·접촉부 저항 증가',
  bypass: '한 코일 전체 우회',
  partial: '분기 일부 저항 감소',
  leak: '단자 간 누설·우회 저항',
  combo: '두 고장 조합',
};

export interface FaultSpec {
  kind: 'open' | 'contact' | 'bypass' | 'partial' | 'leak';
  target: string; // open: 요소 id, contact: 체인 id 또는 'U.cable', bypass: 코일 id, partial: 체인 id, leak: 단자쌍 'VW' 등
  param?: number; // contact: 추가 Ω, partial: 남은 저항 비율 k (0~1), leak: 두 단자(케이블 끝) 사이 저항 Ω
}

export const specId = (s: FaultSpec) => `${s.kind}:${s.target}`;
export function specFromId(id: string): FaultSpec | null {
  const m = id.match(/^(open|contact|bypass|partial|leak):(.+)$/);
  return m ? { kind: m[1] as FaultSpec['kind'], target: m[2] } : null;
}

export function specsToFaults(c: Circuit, specs: FaultSpec[]): Faults {
  const f: Faults = {};
  for (const s of specs) {
    if (s.kind === 'contact') {
      const el = s.target.endsWith('.cable') ? s.target : `${s.target}.lead`;
      if (c.byId.has(el)) f[el] = { kind: 'contact', addOhm: s.param ?? 0 };
    } else if (s.kind === 'bypass') {
      if (c.byId.has(`${s.target}.w`)) f[`${s.target}.w`] = { kind: 'bypass', jumperOhm: 0 };
    } else if (s.kind === 'partial') {
      const ch = c.chains.find((x) => x.id === s.target);
      for (const coil of ch?.coilIds ?? []) {
        const el = c.byId.get(`${coil}.w`);
        if (el) f[el.id] = { kind: 'partial', remainOhm: el.baseOhm * (s.param ?? 1) };
      }
    }
  }
  for (const s of specs) if (s.kind === 'open' && c.byId.has(s.target)) f[s.target] = { kind: 'open' };
  return f;
}

/** 누설 후보 → 두 단자 케이블 끝(분기점) 사이 저항 브리지 */
export function specsToBridges(specs: FaultSpec[]): Bridge[] {
  return specs
    .filter((s) => s.kind === 'leak' && /^[UVW]{2}$/.test(s.target))
    .map((s) => ({ id: `leak-${s.target}`, nodeA: `${s.target[0]}*`, nodeB: `${s.target[1]}*`, ohm: s.param ?? 1e3 }));
}

export function specsToNet(c: Circuit, specs: FaultSpec[]) {
  const faults = specsToFaults(c, specs);
  const bridges = specsToBridges(specs);
  return { faults, bridges, net: buildNet(c, faults, bridges) };
}

export interface PairEval {
  key: PairKey;
  label: string;
  pred: number;
  meas: Parsed;
  tol: number | null;
  diff: number | null;
  status: 'match' | 'mismatch' | 'missing' | 'invalid';
}

export interface CandidateResult {
  id: string;
  cat: Category;
  title: string;
  specs: FaultSpec[];
  location: string[];
  equivalents: { id: string; title: string; location: string[]; specs: FaultSpec[] }[];
  indistinguishable: boolean;
  fitted: string[];
  pairs: PairEval[];
  support: string[];
  unexplained: string[];
  conditions: string[];
  next: string[];
  matched: number;
  measured: number;
  maxNorm: number;
  score: number;
  contra: number;
  sig: string;
}

interface GaussCtx {
  t: GaussTest;
  I: GaussCurrent;
}
interface Ctx {
  p: Project;
  c: Circuit;
  meas: Record<PairKey, SelectedDcr>;
  gauss: GaussCtx[];
  lcr: { ret: LcrParsed; good?: LcrParsed }[];
  coilName: Map<string, string>;
}

function makeCtx(p: Project, c: Circuit): Ctx {
  const gauss = p.gauss.filter((t) => t.sample === 'returned' && hasReadings(t)).map((t) => ({ t, I: gaussCurrent(t) }));
  const goods = p.lcr.filter((r) => r.sample === 'good').map((r) => parseLcr(r, p.settings));
  const lcr = p.lcr
    .filter((r) => r.sample === 'returned')
    .map((r) => parseLcr(r, p.settings))
    .filter((r) => r.f && r.l.kind === 'value')
    .map((ret) => ({
      ret,
      good: goods.find((g) => g.reading.pair === ret.reading.pair && g.reading.model === ret.reading.model && g.f != null && Math.abs(g.f - (ret.f as number)) <= 0.01 * (ret.f as number) && g.l.kind === 'value'),
    }));
  return { p, c, meas: selectedDcr(p, 'returned'), gauss, lcr, coilName: new Map(p.motor.coils.map((x) => [x.id, x.name])) };
}

export function evalPairs(pred: PairValues, meas: Record<PairKey, SelectedDcr>, p: Project): PairEval[] {
  return PAIRS.map((pr) => {
    const m = meas[pr.key].parsed;
    const v = pred[pr.key];
    const base = { key: pr.key, label: pr.label, pred: v, meas: m };
    if (m.kind === 'missing') return { ...base, tol: null, diff: null, status: 'missing' as const };
    if (m.kind === 'invalid') return { ...base, tol: null, diff: null, status: 'invalid' as const };
    if (m.kind === 'over') return { ...base, tol: null, diff: null, status: v === Infinity || v > 1e6 ? ('match' as const) : ('mismatch' as const) };
    const mv = m.v as number;
    const tol = dcrTol(p.settings, mv);
    if (!Number.isFinite(v)) return { ...base, tol, diff: Infinity, status: 'mismatch' as const };
    const diff = v - mv;
    return { ...base, tol, diff, status: Math.abs(diff) <= tol ? ('match' as const) : ('mismatch' as const) };
  });
}

function objective(ctx: Ctx, specs: FaultSpec[]): number {
  const pe = evalPairs(pairDcr(specsToNet(ctx.c, specs).net), ctx.meas, ctx.p);
  let s = 0;
  for (const e of pe) {
    if (e.status === 'missing' || e.status === 'invalid') continue;
    if (e.diff == null) s += e.status === 'match' ? 0 : 1e6;
    else if (!Number.isFinite(e.diff)) s += 1e6;
    else s += (e.diff / (e.tol as number)) ** 2;
  }
  return s;
}

const LOG_GRID = [0, ...Array.from({ length: 31 }, (_, i) => 10 ** (-3 + (6 * i) / 30))];
const LIN_GRID = Array.from({ length: 26 }, (_, i) => i / 25);
const LEAK_GRID = Array.from({ length: 36 }, (_, i) => 10 ** (-2 + (7 * i) / 35)); // 0.01 Ω ~ 100 kΩ

/** 연속 파라미터(접촉저항 증가량, 분기 저항 비율)를 측정값에 맞게 역산 */
export function fitSpecs(ctx: Ctx, specs: FaultSpec[]): { specs: FaultSpec[]; fitted: boolean } {
  const cur = specs.map((s) => ({ ...s }));
  const free = cur.map((s, i) => ({ s, i })).filter((x) => (x.s.kind === 'contact' || x.s.kind === 'partial' || x.s.kind === 'leak') && x.s.param == null);
  for (const x of free) x.s.param = x.s.kind === 'contact' ? 0 : x.s.kind === 'leak' ? 1e5 : 1;
  const measured = PAIRS.filter((p) => ['value', 'zero', 'over'].includes(ctx.meas[p.key].parsed.kind)).length;
  if (!free.length || !measured) return { specs: cur, fitted: false };
  const rounds = free.length > 1 ? 4 : 1;
  for (let r = 0; r < rounds; r++)
    for (const x of free) {
      const grid = x.s.kind === 'contact' ? LOG_GRID : x.s.kind === 'leak' ? LEAK_GRID : LIN_GRID;
      const f = (v: number) => {
        x.s.param = v;
        return objective(ctx, cur);
      };
      let bj = 0;
      let bv = Infinity;
      grid.forEach((g, j) => {
        const v = f(g);
        if (v < bv) (bv = v), (bj = j);
      });
      let lo = grid[Math.max(0, bj - 1)];
      let hi = grid[Math.min(grid.length - 1, bj + 1)];
      const gr = (Math.sqrt(5) - 1) / 2;
      let a = hi - gr * (hi - lo);
      let b = lo + gr * (hi - lo);
      let fa = f(a);
      let fb = f(b);
      for (let k = 0; k < 24; k++) {
        if (fa < fb) {
          hi = b;
          b = a;
          fb = fa;
          a = hi - gr * (hi - lo);
          fa = f(a);
        } else {
          lo = a;
          a = b;
          fa = fb;
          b = lo + gr * (hi - lo);
          fb = f(b);
        }
      }
      const cand = (lo + hi) / 2;
      const vc = f(cand);
      x.s.param = vc <= bv ? cand : grid[bj];
    }
  return { specs: cur, fitted: true };
}

// ---------- 설명 문구 ----------
function chainInfo(c: Circuit, id: string) {
  return c.chains.find((x) => x.id === id);
}
function chainTitle(ctx: Ctx, chId: string) {
  const ch = chainInfo(ctx.c, chId);
  return ch ? `G${ch.group} ${ch.phase} 분기` : chId;
}
function coilPath(ctx: Ctx, chId: string) {
  const ch = chainInfo(ctx.c, chId);
  return (ch?.coilIds ?? []).map((x) => ctx.coilName.get(x) ?? x).join('–');
}
function chainNominal(ctx: Ctx, chId: string) {
  const ch = chainInfo(ctx.c, chId);
  return (ch?.coilIds ?? []).reduce((s, x) => s + (ctx.c.byId.get(`${x}.w`)?.baseOhm ?? 0), 0);
}

export function describeSpec(ctx: Ctx, s: FaultSpec): { title: string; location: string[]; fitted: string[] } {
  const c = ctx.c;
  if (s.kind === 'open') {
    const el = c.byId.get(s.target);
    if (!el) return { title: s.target, location: [], fitted: [] };
    if (el.kind === 'cable') return { title: `${el.phase} 외부 케이블·단자 단선`, location: [el.label], fitted: [] };
    return { title: `${chainTitle(ctx, el.chainId!)} 단선 — ${coilPath(ctx, el.chainId!)} 공통 전류 경로`, location: [el.label], fitted: [] };
  }
  if (s.kind === 'contact') {
    const add = s.param ?? 0;
    if (s.target.endsWith('.cable'))
      return { title: `${s.target[0]} 외부 케이블·단자 접촉저항 증가 (+${fmt(add)} Ω 역산)`, location: [`${s.target[0]} 외부 케이블·단자`], fitted: [`${s.target[0]} 케이블 추가 저항 ≈ ${fmt(add)} Ω (실측에서 역산한 가정값)`] };
    const ch = chainInfo(c, s.target);
    const loc = (ch?.elementIds ?? []).map((id) => c.byId.get(id)!).filter((e) => e.kind !== 'winding').map((e) => e.label);
    return {
      title: `${chainTitle(ctx, s.target)} 납땜·접촉부 저항 증가 (+${fmt(add)} Ω 역산)`,
      location: loc,
      fitted: [`${chainTitle(ctx, s.target)} 직렬 추가 저항 ≈ ${fmt(add)} Ω (실측에서 역산한 가정값)`],
    };
  }
  if (s.kind === 'leak') {
    const [a, b] = [s.target[0], s.target[1]];
    const r = s.param ?? Infinity;
    return {
      title: `${a}–${b} 단자 간 누설·우회 저항 (≈ ${fmt(r, 2)} Ω 역산)`,
      location: [`${a}·${b} 외부 케이블·커넥터·단자대`, `${a}·${b} 그룹 분기 전 내부 배선(버스)`],
      fitted: [`${a}–${b} 사이 병렬 저항 ≈ ${fmt(r, 2)} Ω (실측 DCR에서 역산한 가정값, 위치는 분기점 앞으로 가정)`],
    };
  }
  if (s.kind === 'bypass') {
    const n = ctx.coilName.get(s.target) ?? s.target;
    return { title: `${n} 코일 전체 우회 (양단 점퍼·완전 단락)`, location: [`${n} 권선 양단`], fitted: [] };
  }
  const k = s.param ?? 1;
  const nom = chainNominal(ctx, s.target);
  return {
    title: `${chainTitle(ctx, s.target)} 일부 저항 감소 (분기 ${fmt(nom * k)} Ω / 정상 ${fmt(nom)} Ω, 역산)`,
    location: (chainInfo(c, s.target)?.coilIds ?? []).map((x) => `${ctx.coilName.get(x) ?? x} 권선 일부`),
    fitted: [`${chainTitle(ctx, s.target)} 저항 ≈ ${fmt(nom * k)} Ω (정상 ${fmt(nom)} Ω, 실측에서 역산한 가정값)`],
  };
}

// ---------- 증거 평가 ----------
function gaussEval(ctx: Ctx, faults: Faults, bridges: Bridge[] = []) {
  const support: string[] = [];
  const unexplained: string[] = [];
  const conditions: string[] = [];
  let sig = '';
  let contra = 0;
  const net = buildNet(ctx.c, faults, bridges);
  const ratioTol = (ctx.p.settings.gaussRatioPct ?? 20) / 100;
  const zeroG = ctx.p.settings.gaussZeroG;
  for (const { t, I } of ctx.gauss) {
    const lab = `${testLabel(t)} 시험`;
    if (I.source === 'none') conditions.push(`${lab}: 단자 전류 미기재 → 0 G/비0 패턴만 비교 (크기 비교 안 함)`);
    else if (I.source === 'setting') conditions.push(`${lab}: 실측 전류 없음 → 전원 설정값 ${I.amps} A 사용`);
    if (!t.thirdOpen) conditions.push(`${lab}: 제3 단자 개방 아님으로 기록 — 모델은 개방 가정`);
    if (t.magnets === 'installed') conditions.push(`${lab}: 자석 장착 상태 → 영구자석 자계가 섞여 0 G 판정 신뢰도 낮음`);
    if (t.magnets === 'unknown') conditions.push(`${lab}: 자석 장착 여부 미기재`);
    const sol = inject(net, t.plus, t.minus, I.amps);
    const wc = windingCurrents(ctx.c, sol);
    const nm = (id: string) => ctx.coilName.get(id) ?? id;
    const both0: string[] = [];
    const m0p1: string[] = [];
    const m1p0: string[] = [];
    const meas: { id: string; b: number; i: number; lo: number; hi: number }[] = [];
    for (const coil of ctx.p.motor.coils) {
      const pr = parseQ(t.readings[coil.id]?.value, 'B');
      if (!['value', 'zero', 'over'].includes(pr.kind)) continue;
      const i = wc.get(coil.id) ?? 0;
      const pz = Math.abs(i) < 0.01 * I.amps;
      const mz = pr.kind === 'zero' || (pr.kind === 'value' && Math.abs(pr.v as number) <= zeroG);
      sig += pz ? '0' : '1';
      if (mz && pz) both0.push(nm(coil.id));
      else if (mz && !pz) m0p1.push(`${nm(coil.id)}(모델 ${fmtA(Math.abs(i))})`);
      else if (!mz && pz) m1p0.push(nm(coil.id));
      if (!mz && pr.v != null && Number.isFinite(pr.v)) {
        const ends = [Math.abs(pr.lo ?? pr.v), Math.abs(pr.hi ?? pr.v)];
        meas.push({ id: coil.id, b: Math.abs(pr.v), i: Math.abs(i), lo: Math.min(...ends), hi: Math.max(...ends) });
      }
    }
    sig += '|';
    if (both0.length) support.push(`${lab}: 0 G 코일 ${both0.join(', ')} → 모델 전류도 0 (일치)`);
    if (m0p1.length) {
      contra += m0p1.length;
      unexplained.push(`${lab}: 실측 0 G인데 모델은 전류가 흐름 — ${m0p1.join(', ')}`);
    }
    if (m1p0.length) {
      contra += m1p0.length;
      unexplained.push(`${lab}: 자계가 측정됐는데 모델 전류 0 — ${m1p0.join(', ')}`);
    }
    if (!both0.length && !m0p1.length && !m1p0.length && meas.length) support.push(`${lab}: 측정 코일 모두 전류 흐름 (0 G 없음) — 모델과 모순 없음`);
    // 같은 시험 안 코일 감도(G/A) 일치 확인: 코일 구조가 같으면 B/I 가 비슷해야 함.
    // 단자 전류 크기와 무관(비율)이므로 전류 미기재 시험에도 적용. 범위 입력은 하한~상한 구간으로 비교.
    const rated = meas.filter((m) => m.i >= 0.01 * I.amps);
    if (rated.length >= 3) {
      const med = (a: number[]) => {
        const x = [...a].sort((p, q) => p - q);
        const n = x.length;
        return n % 2 ? x[(n - 1) / 2] : (x[n / 2 - 1] + x[n / 2]) / 2;
      };
      const kLo = med(rated.map((m) => m.lo / m.i));
      const kHi = med(rated.map((m) => m.hi / m.i));
      const devs = rated.map((m) => {
        const lo = m.lo / m.i;
        const hi = m.hi / m.i;
        const d = hi < kLo ? hi / kLo - 1 : lo > kHi ? lo / kHi - 1 : 0;
        return { m, d, k: m.b / m.i };
      });
      const out = devs.filter((x) => Math.abs(x.d) > ratioTol);
      const fmtK = (x: (typeof devs)[number]) => `${nm(x.m.id)} ${fmt(x.m.b, 0)} G ÷ 모델 ${fmtA(x.m.i)} = ${fmt(x.k, 0)} G/A (${x.d >= 0 ? '+' : ''}${(x.d * 100).toFixed(0)}%)`;
      const ref = `기준(같은 시험 중앙값) ${fmt(kLo, 0)}${kHi - kLo > 1 ? `~${fmt(kHi, 0)}` : ''} G/A`;
      if (out.length) {
        contra += out.length;
        const o = [...out].sort((p, q) => Math.abs(q.d) - Math.abs(p.d));
        unexplained.push(`${lab}: 코일 감도(가우스 ÷ 모델 코일 전류)가 다른 코일과 ±${(ratioTol * 100).toFixed(0)}% 넘게 다름 — ${o.slice(0, 4).map(fmtK).join(', ')}${o.length > 4 ? ` 외 ${o.length - 4}개` : ''}; ${ref}. 모델 전류 분배가 실측과 맞지 않음 (프로브 위치·주변 코일 자계 영향 가능)`);
      }
      const near = devs.filter((x) => x.d !== 0 && Math.abs(x.d) <= ratioTol).sort((p, q) => Math.abs(q.d) - Math.abs(p.d));
      const top = near.slice(0, 3).map(fmtK).join(', ') + (near.length > 3 ? ` 외 ${near.length - 3}개` : '');
      support.push(`${lab}: 코일 감도 일치 ${devs.length - out.length}/${devs.length}개 (±${(ratioTol * 100).toFixed(0)}% 이내${near.length ? `; 편차 큰 순 ${top}` : ''}) — ${ref}`);
    }
    // 상별 균일성 비교 (참고: 주변 코일 자계 합성 가능)
    for (const ph of PHASES) {
      const xs = meas.filter((m) => ctx.p.motor.coils.find((c) => c.id === m.id)?.phase === ph && m.i > 0);
      if (xs.length < 2) continue;
      const spread = (a: number[]) => (Math.max(...a) - Math.min(...a)) / (a.reduce((s, v) => s + v, 0) / a.length);
      const sb = spread(xs.map((x) => x.b));
      const si = spread(xs.map((x) => x.i));
      if (si > 0.3 && sb < 0.1) {
        const hi = xs.filter((x) => x.i > Math.min(...xs.map((y) => y.i)) * 1.15).map((x) => nm(x.id));
        unexplained.push(
          `${lab}: ${ph}상 실측 가우스는 균일(편차 ${(sb * 100).toFixed(0)}%)한데 모델은 코일 전류 편차 ${(si * 100).toFixed(0)}% (${hi.join(', ')} 전류 큼) — 참고: 주변 코일 자계 합성 가능, 단정 금지`,
        );
      } else if (sb > 0.3 && si < 0.1) {
        unexplained.push(`${lab}: ${ph}상 실측 가우스 편차 ${(sb * 100).toFixed(0)}%인데 모델은 전류 균일 — 참고: 측정 위치·주변 코일 영향 확인`);
      }
    }
  }
  return { support, unexplained, conditions, sig, contra };
}

function lcrEval(ctx: Ctx, faults: Faults, bridges: Bridge[], specs: FaultSpec[]) {
  const kinds = new Set(specs.map((s) => s.kind));
  const support: string[] = [];
  const unexplained: string[] = [];
  const conditions: string[] = [];
  for (const { ret, good } of ctx.lcr) {
    const pr = PAIRS.find((x) => x.key === ret.reading.pair)!;
    const lab = `${pr.label} ${fmt((ret.f as number) / 1000, 3)} kHz LCR`;
    if (!good) {
      conditions.push(`${lab}: 정상품 동일 조건(단자쌍·주파수·측정 모델) 값 없음 → 비교 제외`);
      continue;
    }
    const lr = (ret.l.v as number) / (good.l.v as number);
    const rr = ret.r.kind === 'value' && good.r.kind === 'value' ? (ret.r.v as number) / (good.r.v as number) : null;
    const meas = `Ls ${fmtL(good.l.v)} → ${fmtL(ret.l.v)} (${((lr - 1) * 100).toFixed(1)}%)${rr != null ? `, Rs ${fmt(good.r.v, 2)} → ${fmt(ret.r.v, 2)} Ω (${rr >= 1 ? '+' : ''}${((rr - 1) * 100).toFixed(0)}%)` : ''}`;
    const leak = specs.find((s) => s.kind === 'leak' && s.target === pr.key);
    if (leak && good.r.kind === 'value' && ret.r.kind === 'value') {
      // 정상품 실측 직렬 임피던스 Zg 에 누설 저항 R 병렬 → 회수품 예측. 역으로 실측에서 병렬 요소 역산.
      const w = 2 * Math.PI * (ret.f as number);
      const zg = { re: good.r.v as number, im: w * (good.l.v as number) };
      const zr = { re: ret.r.v as number, im: w * (ret.l.v as number) };
      const inv = (z: { re: number; im: number }) => {
        const d = z.re * z.re + z.im * z.im;
        return { re: z.re / d, im: -z.im / d };
      };
      const R = leak.param ?? Infinity;
      const yp = inv(zg);
      const zp = inv({ re: yp.re + 1 / R, im: yp.im });
      const pl = zp.im / w;
      const prs = zp.re;
      const ya = inv(zr);
      const zx = inv({ re: ya.re - yp.re, im: ya.im - yp.im });
      const okL = Math.abs(pl / (ret.l.v as number) - 1) <= 0.1;
      const okR = Math.abs(prs / (ret.r.v as number) - 1) <= 0.1;
      const txt = `${lab}: 정상품 실측 임피던스 ∥ 누설 ${fmt(R, 2)} Ω → 예측 Rs ${fmt(prs, 2)} Ω, Ls ${fmtL(pl)} / 회수품 실측 Rs ${fmt(ret.r.v, 2)} Ω, Ls ${fmtL(ret.l.v)}`;
      const back = `실측에서 역산한 병렬 요소 ≈ ${fmt(zx.re, 2)} ${zx.im >= 0 ? '+' : '−'} j${fmt(Math.abs(zx.im), 2)} Ω${Math.abs(zx.im) < 0.1 * Math.abs(zx.re) ? ' (거의 순저항 → 누설·우회 저항 가설과 성질 일치)' : ' (리액턴스 성분 큼 → 순저항 누설만으로 설명 어려움)'}`;
      if (okL && okR) support.push(`${txt} (±10% 내 일치). ${back}`);
      else
        unexplained.push(
          `${txt} (±10% 밖). ${back}; DC 역산 ${fmt(R, 2)} Ω와 ${fmt(zx.re, 2)} Ω 차이 ${(((R - zx.re) / zx.re) * 100).toFixed(0)}% — 누설이 비선형·주파수 의존이거나, 위치·성질이 가정과 다를 수 있음`,
        );
      continue;
    }
    const ac = acPair(ctx.c, faults, bridges, pr.key, ret.f as number);
    const acN = acPair(ctx.c, {}, [], pr.key, ret.f as number);
    if (ac.ls != null && acN.ls != null && Number.isFinite(ac.ls) && acN.ls > 0) {
      const pl = ac.ls / acN.ls;
      const ok = Math.abs(Math.log(pl / lr)) <= Math.log(1.1);
      (ok ? support : unexplained).push(`${lab}: 실측 ${meas} / RL 모델 Ls 비율 ${((pl - 1) * 100).toFixed(1)}% ${ok ? '(±10% 내 일치)' : '(불일치)'} — 가정: ${ac.assumptions.join(', ')}`);
      continue;
    }
    const reason = ac.reason ?? acN.reason ?? '';
    if (lr < 0.5) {
      const reduces = kinds.has('bypass') || kinds.has('partial');
      if (reduces)
        unexplained.push(`${lab}: 실측 ${meas}. 이 후보(우회·저항 감소)도 Ls를 줄이는 방향이지만 크기는 검증 불가 (${reason}). Ls 급감+Rs 증가는 턴간 단락(단락 루프)의 전형적 방향 → AC 현상 별도 검토`);
      else
        unexplained.push(`${lab}: 실측 ${meas}. 단선·접촉저항 증가는 Ls를 크게 줄이지 않으므로 이 후보로 설명 불가 (${reason}). 턴간 단락 등 AC 현상 별도 검토`);
    } else if (Math.abs(lr - 1) <= 0.1) {
      support.push(`${lab}: Ls 변화 ${((lr - 1) * 100).toFixed(1)}% — 큰 AC 이상 없음`);
    } else {
      conditions.push(`${lab}: 실측 ${meas} — ${reason}`);
    }
  }
  return { support, unexplained, conditions };
}

function asymmetry(pe: PairEval[]) {
  const support: string[] = [];
  const unexplained: string[] = [];
  let contra = 0;
  const combos: [number, number][] = [
    [0, 1],
    [0, 2],
    [1, 2],
  ];
  for (const [i, j] of combos) {
    const a = pe[i];
    const b = pe[j];
    if (a.tol == null || b.tol == null || a.meas.v == null || b.meas.v == null) continue;
    if (!Number.isFinite(a.pred) || !Number.isFinite(b.pred)) continue;
    const md = (a.meas.v as number) - (b.meas.v as number);
    const pd = a.pred - b.pred;
    const t = Math.hypot(a.tol, b.tol);
    if (Math.abs(md) <= t && Math.abs(pd) <= t) continue;
    const txt = `${a.label}와 ${b.label} 차이: 실측 ${md >= 0 ? '+' : ''}${fmt(md)} Ω / 모델 ${pd >= 0 ? '+' : ''}${fmt(pd)} Ω (허용 ±${fmt(t)})`;
    if (Math.abs(md - pd) <= t) support.push(`${txt} → 비대칭 설명함`);
    else {
      contra++;
      unexplained.push(`${txt} → ${Math.abs(pd) <= t ? '모델이 대칭이라 실측 비대칭을 설명하지 못함' : '비대칭 크기·방향 불일치'}`);
    }
  }
  return { support, unexplained, contra };
}

function evaluate(ctx: Ctx, id: string, cat: Category, specsIn: FaultSpec[], doFit = true): CandidateResult {
  const { specs } = doFit ? fitSpecs(ctx, specsIn) : { specs: specsIn };
  const { faults, bridges, net } = specsToNet(ctx.c, specs);
  const pred = pairDcr(net);
  const pairs = evalPairs(pred, ctx.meas, ctx.p);
  const descs = specs.map((s) => describeSpec(ctx, s));
  const title = cat === 'normal' ? '정상 (고장 없음)' : descs.map((d) => d.title).join(' + ');
  const location = descs.flatMap((d) => d.location);
  const fitted = descs.flatMap((d) => d.fitted);
  // 같은 그룹에서 한 분기가 끊긴 상태의 나머지 두 분기 직렬 경로 표시
  for (const s of specs.filter((x) => x.kind === 'open')) {
    const el = ctx.c.byId.get(s.target);
    if (!el?.chainId) continue;
    const others = PHASES.filter((p) => p !== el.phase).map((p) => `G${el.group}${p}`);
    if (specs.some((x) => x.kind === 'partial' && others.includes(x.target))) {
      const sum = others.reduce((acc, chId) => {
        const sp = specs.find((x) => x.kind === 'partial' && x.target === chId);
        return acc + chainNominal(ctx, chId) * (sp?.param ?? 1);
      }, 0);
      fitted.push(`G${el.group} ${others.map((x) => x.slice(-1)).join('–')} 직렬 경로 ≈ ${fmt(sum, 2)} Ω (정상 ${fmt(others.reduce((a, x) => a + chainNominal(ctx, x), 0), 2)} Ω) — 실측에서 역산한 가정값`);
    }
  }
  const support: string[] = [];
  const unexplained: string[] = [];
  const conditions: string[] = [];
  for (const e of pairs) {
    const m = e.meas;
    if (e.status === 'missing') conditions.push(`${e.label} 회수품 DCR 미측정 → 비교 제외`);
    else if (e.status === 'invalid') conditions.push(`${e.label} 회수품 DCR 입력값 해석 불가 → 비교 제외`);
    else if (m.kind === 'over') (e.status === 'match' ? support : unexplained).push(`${e.label} 실측 범위 초과(개방) / 모델 ${fmt(e.pred)} Ω`);
    else if (e.status === 'match') support.push(`${e.label} 실측 ${fmt(m.v)} Ω ≈ 모델 ${fmt(e.pred)} Ω (차 ${fmt(e.diff)} Ω, 허용 ±${fmt(e.tol)} Ω)`);
    else unexplained.push(`${e.label} 실측 ${fmt(m.v)} Ω vs 모델 ${fmt(e.pred)} Ω (차 ${e.diff === Infinity ? '∞' : fmt(e.diff)} Ω, 허용 ±${fmt(e.tol)} Ω)`);
  }
  const asy = asymmetry(pairs);
  support.push(...asy.support);
  unexplained.push(...asy.unexplained);
  const g = gaussEval(ctx, faults, bridges);
  support.push(...g.support);
  unexplained.push(...g.unexplained);
  conditions.push(...g.conditions);
  const l = lcrEval(ctx, faults, bridges, specs);
  support.push(...l.support);
  unexplained.push(...l.unexplained);
  conditions.push(...l.conditions);
  const measuredPairs = pairs.filter((e) => e.status === 'match' || e.status === 'mismatch');
  const norms = measuredPairs.map((e) => (e.diff == null ? (e.status === 'match' ? 0 : Infinity) : Math.abs(e.diff) / (e.tol as number)));
  const matched = measuredPairs.filter((e) => e.status === 'match').length;
  const sig = PAIRS.map((p) => (Number.isFinite(pred[p.key]) ? pred[p.key].toPrecision(7) : 'inf')).join(',') + '#' + g.sig;
  return {
    id,
    cat,
    title,
    specs,
    location,
    equivalents: [],
    indistinguishable: false,
    fitted,
    pairs,
    support,
    unexplained,
    conditions,
    next: [],
    matched,
    measured: measuredPairs.length,
    maxNorm: norms.length ? Math.max(...norms) : 0,
    score: norms.reduce((s, v) => s + (Number.isFinite(v) ? v * v : 1e6), 0),
    contra: measuredPairs.length - matched + asy.contra + g.contra,
    sig,
  };
}

function nextMeasurements(ctx: Ctx, r: CandidateResult) {
  const n: string[] = [];
  if (r.indistinguishable) {
    const all = [r, ...r.equivalents];
    const chains = new Set(all.flatMap((x) => x.specs.map((s) => ctx.c.byId.get(s.target)?.chainId ?? s.target)));
    if (chains.size === 1) {
      const ch = chainInfo(ctx.c, [...chains][0]);
      n.push(
        ch
          ? `${chainTitle(ctx, ch.id)} 내부 위치 구분: 중성점 ${ch.neutral} 노출 후 ${ch.phase} 단자–${ch.neutral} 저항, 코일 리드 분리 후 코일 단품 저항, 각 납땜부 양쪽 4선식 저항`
          : '위치 구분용 개별 저항 측정',
      );
    } else n.push('후보 위치 구분: 해당 코일 가우스를 같은 전류로 측정하거나, 그룹 중성점을 분리해 그룹별 저항 측정');
  }
  if (r.pairs.some((e) => e.status === 'mismatch')) n.push('불일치 단자쌍 4선식 재측정 + 온도 기록 (반복 측정값을 각각 입력해 비교)');
  if (r.pairs.some((e) => e.status === 'missing')) n.push('미측정 단자쌍 DCR 측정');
  if (r.fitted.length) n.push('역산 가정값을 실측으로 확인: 해당 분기·경로 저항을 중성점 쪽에서 직접 측정');
  const goodVW = ctx.p.gauss.filter((t) => t.sample === 'good' && hasReadings(t));
  if (ctx.gauss.length && !goodVW.length) n.push('정상품 동일 조건(인가 단자·실제 전류·자석 조건) 코일별 가우스 기준값 측정');
  if (!ctx.gauss.length) n.push('U(+)–V(−), V(+)–W(−), U(+)–W(−) 시험별 코일 가우스 측정 (0 G 코일로 단선 분기 확인)');
  for (const s of r.specs.filter((x) => x.kind === 'leak')) {
    const [a, b] = [s.target[0], s.target[1]];
    n.push(`${a}–${b} 누설 위치 분리: 커넥터·외부 케이블을 모터에서 분리하고 ① 케이블만 ${a}–${b} 저항(정상은 개방) ② 모터 측 ${a}–${b} DCR을 각각 측정 → 누설이 케이블 쪽인지 모터 내부인지 구분`);
    n.push(`${a}·${b} 단자대·그룹 분기 배선(버스) 육안 점검: 피복 손상, 탄화(카본 트랙), 납땜 찌꺼기·이물, 습기 흔적`);
    n.push(`${a}–${b} 절연저항계(메가)는 권선이 연결돼 있으면 의미 없음 → 반드시 ${a}·${b}를 분리한 뒤 측정`);
  }
  if (r.unexplained.some((x) => x.includes('LCR'))) n.push('턴간 단락 확인: 그룹·코일 분리 후 코일별 LCR(1 kHz), 100 Hz~10 kHz에서 Ls·Rs 변화 측정');
  r.next = n;
}

export interface AnalysisResult {
  candidates: CandidateResult[];
  combo: CandidateResult | null;
  goodCheck: PairEval[];
  notes: string[];
  lcrChecks: LcrParsed[];
}

/** 단일 고장 후보 전체 생성 → 역산 → 평가 → 같은 관측 결과끼리 묶음 → 정렬 */
export function analyze(p: Project, c: Circuit): AnalysisResult {
  const ctx = makeCtx(p, c);
  const raw: CandidateResult[] = [evaluate(ctx, 'normal', 'normal', [], false)];
  for (const e of c.elements) raw.push(evaluate(ctx, `open:${e.id}`, 'open', [{ kind: 'open', target: e.id }], false));
  for (const ph of PHASES) raw.push(evaluate(ctx, `contact:${ph}.cable`, 'contact', [{ kind: 'contact', target: `${ph}.cable` }]));
  for (const ch of c.chains) raw.push(evaluate(ctx, `contact:${ch.id}`, 'contact', [{ kind: 'contact', target: ch.id }]));
  for (const coil of p.motor.coils) if (c.byId.has(`${coil.id}.w`)) raw.push(evaluate(ctx, `bypass:${coil.id}`, 'bypass', [{ kind: 'bypass', target: coil.id }], false));
  for (const ch of c.chains) raw.push(evaluate(ctx, `partial:${ch.id}`, 'partial', [{ kind: 'partial', target: ch.id }]));
  for (const pr of PAIRS) raw.push(evaluate(ctx, `leak:${pr.key}`, 'leak', [{ kind: 'leak', target: pr.key }]));

  // 외부 단자 측정(DCR + 가우스 0/비0 패턴)이 같은 후보끼리 묶기
  const groups = new Map<string, CandidateResult[]>();
  for (const r of raw) {
    const k = `${r.cat}@${r.sig}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const out: CandidateResult[] = [];
  for (const [, g] of groups) {
    const head = g[0];
    head.equivalents = g.slice(1).map((x) => ({ id: x.id, title: x.title, location: x.location, specs: x.specs }));
    head.location = [...new Set(g.flatMap((x) => x.location))];
    head.indistinguishable = g.length > 1;
    if (head.cat === 'open' && head.indistinguishable) {
      const chs = new Set(g.map((x) => c.byId.get(x.specs[0].target)?.chainId));
      if (chs.size === 1) {
        const ch = [...chs][0]!;
        head.title = `${chainTitle(ctx, ch)} 단선 의심 — ${coilPath(ctx, ch)} 공통 전류 경로`;
      }
    }
    nextMeasurements(ctx, head);
    out.push(head);
  }
  out.sort((a, b) => a.contra - b.contra || a.score - b.score);

  let combo: CandidateResult | null = null;
  const cs = p.combo.map(specFromId).filter((x): x is FaultSpec => !!x).slice(0, 2);
  if (cs.length === 2) {
    combo = evaluate(ctx, `combo:${cs.map(specId).join('+')}`, 'combo', cs);
    nextMeasurements(ctx, combo);
  }

  const notes: string[] = [];
  const goodSel = selectedDcr(p, 'good');
  const goodCheck = evalPairs(pairDcr(buildNet(c)), goodSel, p);
  const gm = goodCheck.filter((e) => e.status === 'mismatch');
  if (gm.length) notes.push(`정상품 실측이 정상 모델과 다릅니다 (${gm.map((e) => e.label).join(', ')}). 코일 DCR 가정값·온도·리드 저항을 먼저 확인하십시오.`);
  const lcrChecks = p.lcr.map((r) => parseLcr(r, p.settings));
  for (const l of lcrChecks) for (const w of l.warnings) if (w.startsWith('Q')) notes.push(`${l.reading.sample === 'good' ? '정상품' : '회수품'} ${l.reading.pair} LCR: ${w}`);
  return { candidates: out, combo, goodCheck, notes, lcrChecks };
}

export const _test = { makeCtx, evaluate, fitSpecs };
