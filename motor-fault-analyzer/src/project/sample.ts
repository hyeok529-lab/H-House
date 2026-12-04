// 빈 프로젝트와 C400A 샘플 프로젝트
import { defaultCoils, defaultPhysicalOrder } from '../model/topology';
import type { DcrReading, GaussReading, GaussTest, LcrReading, MotorConfig, PairKey, Project, Sample, Settings } from '../model/types';
import { PAIRS, selKey } from '../model/types';
import { q } from '../model/units';

let seq = 0;
export const uid = (p = 'id') => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export const DEFAULT_SETTINGS: Settings = {
  dcrTolAbs: 0.03,
  dcrTolPct: 0.5,
  gaussZeroG: 5,
  qTolPct: 3,
  currentMatchPct: 5,
  gaussLinear: false,
  gaussRatioPct: 20,
};

export function makeMotor(name: string, coilsPerPhase: number, seriesPerGroup: number, groups: number, nominalCoilDcr: number): MotorConfig {
  const coils = defaultCoils(coilsPerPhase, seriesPerGroup);
  return {
    name,
    coilsPerPhase,
    seriesPerGroup,
    groups,
    neutral: 'independent',
    nominalCoilDcr,
    nominalCoilL: q('', 'mH'),
    cableOhm: 0,
    coils,
    physicalOrder: defaultPhysicalOrder(coils),
  };
}

export function emptyGaussTest(sample: Sample, plus: 'U' | 'V' | 'W', minus: 'U' | 'V' | 'W'): GaussTest {
  return {
    id: uid('g'),
    sample,
    plus,
    minus,
    thirdOpen: true,
    supplySetting: q('', 'A'),
    measuredCurrent: q('', 'A'),
    magnets: 'unknown',
    probePos: '코일 중심',
    probeDir: '',
    height: q('', 'mm'),
    readings: {},
    note: '',
  };
}

export function newProject(): Project {
  return {
    format: 'motor-fault-analyzer',
    version: 1,
    motor: makeMotor('새 모터', 8, 2, 4, 3.9),
    dcr: [],
    dcrSelected: {},
    lcr: [],
    gauss: [],
    settings: { ...DEFAULT_SETTINGS },
    sim: { faults: {}, bridges: [], inject: { plus: 'U', minus: 'V', current: 1 } },
    combo: [],
    memo: '',
  };
}

const dcr = (sample: Sample, pair: PairKey, v: string, note = ''): DcrReading => ({
  id: `dcr-${sample}-${pair}-1`,
  sample,
  pair,
  value: q(v, 'Ω'),
  instrument: '',
  tempC: '',
  note,
});

export function c400aProject(): Project {
  const motor = makeMotor('C400A', 8, 2, 4, 3.9);
  const good: Record<PairKey, string> = { UV: '3.90', UW: '3.90', VW: '3.90' };
  const ret: Record<PairKey, string> = { UV: '4.80', UW: '4.70', VW: '3.40' };
  const readings: DcrReading[] = [];
  const sel: Record<string, string> = {};
  for (const p of PAIRS) {
    const g = dcr('good', p.key, good[p.key]);
    const r = dcr('returned', p.key, ret[p.key]);
    readings.push(g, r);
    sel[selKey('good', p.key)] = g.id;
    sel[selKey('returned', p.key)] = r.id;
  }
  const lcr: LcrReading[] = [
    { id: 'lcr-good-vw', sample: 'good', pair: 'VW', freq: q('1', 'kHz'), model: 'series', r: q('9', 'Ω'), l: q('21.54', 'mH'), q: '15.06', instrument: '', note: '' },
    { id: 'lcr-ret-vw', sample: 'returned', pair: 'VW', freq: q('1', 'kHz'), model: 'series', r: q('21.4', 'Ω'), l: q('0.5481', 'mH'), q: '0.16', instrument: '', note: '' },
  ];
  const u: Record<string, GaussReading> = {};
  for (let i = 1; i <= 8; i++) u[`U${i}`] = i <= 2 ? { pole: '', value: q('0', 'G') } : { pole: 'N', value: q('140~160', 'G') };
  // 같은 U(+)-W(-) 1 A 조건 재측정 (극성 미기록)
  u.V1 = { pole: '', value: q('55', 'G') };
  u.W1 = { pole: '', value: q('60', 'G') };
  const vw: Record<string, GaussReading> = {};
  for (let i = 1; i <= 8; i++) {
    vw[`V${i}`] = { pole: 'N', value: q('100', 'G') };
    vw[`W${i}`] = { pole: 'S', value: q('120', 'G') };
  }
  const t1: GaussTest = {
    ...emptyGaussTest('returned', 'U', 'W'),
    id: 'g-ret-u',
    measuredCurrent: q('1', 'A'),
    readings: u,
    note: 'U상 여자: U(+)-W(-), 단자 전류 1 A. U3~U8은 원자료 약 N 140~160 G (범위 입력). V1 55 G · W1 60 G는 같은 조건 재측정값(극성 미기록)',
  };
  const t2: GaussTest = { ...emptyGaussTest('returned', 'V', 'W'), id: 'g-ret-vw', measuredCurrent: q('1', 'A'), readings: vw, note: '' };
  const t3: GaussTest = {
    ...emptyGaussTest('good', 'V', 'W'),
    id: 'g-good-vw',
    measuredCurrent: q('1', 'A'),
    note: '정상품 동일 V–W 조건 코일별 가우스 원표 미확보 — 칸 비움',
  };
  return {
    ...newProject(),
    motor,
    dcr: readings,
    dcrSelected: sel,
    lcr,
    gauss: [t1, t2, t3],
    sim: { faults: {}, bridges: [], inject: { plus: 'V', minus: 'W', current: 1 } },
    combo: ['open:G1U.J1', 'leak:VW'],
    memo: 'C400A 샘플. 정상 모델 코일 DCR 3.90 Ω은 가정값이며 개별 코일 실측값이 아님.',
  };
}
