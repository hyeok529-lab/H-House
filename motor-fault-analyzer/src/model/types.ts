// 프로젝트 전체에서 쓰는 데이터 타입. 원측정값(텍스트+단위)은 Quantity로 그대로 보존한다.

export type Phase = 'U' | 'V' | 'W';
export const PHASES: Phase[] = ['U', 'V', 'W'];
export type Terminal = Phase;
export type PairKey = 'UV' | 'UW' | 'VW';
export const PAIRS: { key: PairKey; a: Terminal; b: Terminal; label: string }[] = [
  { key: 'UV', a: 'U', b: 'V', label: 'U–V' },
  { key: 'UW', a: 'U', b: 'W', label: 'U–W' },
  { key: 'VW', a: 'V', b: 'W', label: 'V–W' },
];
export type Sample = 'good' | 'returned';
export const SAMPLE_LABEL: Record<Sample, string> = { good: '정상품', returned: '회수품' };

/** 사용자가 입력한 원문과 단위. 계산 시에만 SI로 변환한다. */
export interface Quantity {
  text: string;
  unit: string;
}

export interface CoilDef {
  id: string; // 고정 식별자 (예: U1)
  name: string; // 표시 이름 (사용자 변경 가능)
  phase: Phase;
  group: number; // 전기적 소속 Y그룹 (1부터)
  pos: number; // 그룹 내 직렬 순서 (1 = 단자 쪽)
  dcr: Quantity; // 개별 코일 실측 DCR (공란 허용)
  inductance: Quantity; // 개별 코일 L (공란 허용)
  polarity: '+' | '-' | ''; // 권선 극성 (감은 방향)
}

export interface MotorConfig {
  name: string;
  coilsPerPhase: number;
  seriesPerGroup: number;
  groups: number;
  neutral: 'independent' | 'common';
  nominalCoilDcr: number; // Ω — 정상 모델 가정값 (개별 실측값과 별개)
  nominalCoilL: Quantity; // 정상 모델 코일 L 가정값 (공란 허용)
  cableOhm: number; // 외부 케이블 1가닥 저항 (Ω)
  coils: CoilDef[];
  physicalOrder: string[]; // 위에서 본 물리적 배치 순서 (coil id)
}

export interface DcrReading {
  id: string;
  sample: Sample;
  pair: PairKey;
  value: Quantity;
  instrument: string;
  tempC: string;
  note: string;
}

export type LcrModel = 'series' | 'parallel';
export interface LcrReading {
  id: string;
  sample: Sample;
  pair: PairKey;
  freq: Quantity;
  model: LcrModel;
  r: Quantity;
  l: Quantity;
  q: string;
  instrument: string;
  note: string;
}

export type Pole = 'N' | 'S' | '';
export interface GaussReading {
  pole: Pole;
  value: Quantity;
}
export type MagnetState = 'installed' | 'removed' | 'unknown';

export interface GaussTest {
  id: string;
  sample: Sample;
  plus: Terminal;
  minus: Terminal;
  thirdOpen: boolean; // 나머지 단자 개방 여부
  supplySetting: Quantity; // 전원 설정 전류
  measuredCurrent: Quantity; // 실제 측정 단자 전류
  magnets: MagnetState;
  probePos: string;
  probeDir: string;
  height: Quantity;
  readings: Record<string, GaussReading>; // coil id → 측정값
  note: string;
}

export interface Settings {
  dcrTolAbs: number; // Ω
  dcrTolPct: number; // %
  gaussZeroG: number; // 이 값 이하이면 "0 G"로 판단
  qTolPct: number; // Q 검산 허용 (%)
  currentMatchPct: number; // 가우스 시험 전류 동일 조건 판정 (%)
  gaussLinear: boolean; // 선형 근사 가우스 추정 사용
  gaussRatioPct: number; // 같은 시험 안 코일별 G/A 비(감도) 일치 허용 (%)
}

export type ElementState =
  | { kind: 'normal' }
  | { kind: 'open' }
  | { kind: 'contact'; addOhm: number }
  | { kind: 'bypass'; jumperOhm: number } // 코일 양단 점퍼 (권선 전체 우회)
  | { kind: 'partial'; remainOhm: number } // 권선 일부 우회 → DCR 감소
  | { kind: 'turnShort' }; // 턴간 단락: AC 영향만 (DC 변화 없음, 정성 설명)

export interface Bridge {
  id: string;
  nodeA: string;
  nodeB: string;
  ohm: number;
}

export interface SimState {
  faults: Record<string, ElementState>;
  bridges: Bridge[];
  inject: { plus: Terminal; minus: Terminal; current: number };
}

export interface Project {
  format: 'motor-fault-analyzer';
  version: 1;
  motor: MotorConfig;
  dcr: DcrReading[];
  dcrSelected: Record<string, string>; // `${sample}-${pair}` → reading id
  lcr: LcrReading[];
  gauss: GaussTest[];
  settings: Settings;
  sim: SimState;
  combo: string[]; // 조합 비교용으로 선택한 후보 id (최대 2개)
  memo: string;
}

export const selKey = (s: Sample, p: PairKey) => `${s}-${p}`;
