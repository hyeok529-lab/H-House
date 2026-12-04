import type { ClipboardEvent, ReactNode } from 'react';
import type { Quantity } from '../model/types';
import type { Dim } from '../model/units';
import { KIND_LABEL, UNITS, parseQ } from '../model/units';

/** 전문 용어 짧은 설명 */
export const GLOSSARY: Record<string, string> = {
  DCR: '직류저항(DC Resistance). 직류를 흘렸을 때의 저항. 권선 길이·단선·접촉불량을 반영',
  LCR: 'L(인덕턴스)·C(정전용량)·R(저항)을 교류로 측정하는 계측기',
  Ls: '직렬 등가 인덕턴스. 측정 대상을 R과 L의 직렬로 보았을 때의 L',
  Rs: '직렬 등가 저항. 교류 손실까지 포함하므로 DCR보다 클 수 있음',
  Q: '품질계수. 직렬 모델에서 Q = 2πf·Ls/Rs. Ls·Rs에서 계산되는 값이라 독립 증거가 아님',
  Y결선: '세 상(U·V·W) 코일의 한쪽 끝을 중성점에 모으고 다른 끝을 단자로 낸 결선',
  중성점: 'Y결선에서 세 상 코일이 만나는 공통 점 (N1, N2 …)',
  Y그룹: '한 개의 중성점을 공유하는 U·V·W 코일 묶음. 그룹들이 외부 단자에 병렬 연결됨',
  분기: '단자에서 중성점까지 직렬로 이어진 한 줄의 전류 경로 (예: G1 U = U1–U2)',
  가우스: '자속밀도 단위 G (1 mT = 10 G). 코일 중심 자계는 코일 전류에 비례',
  냉납: '납이 제대로 녹아 붙지 않은 납땜. 접촉저항 증가나 간헐 단선을 만듦 (측정만으로 확정 불가)',
  '4선식': '전류선과 전압선을 따로 물리는 저항 측정. 리드·접촉저항 영향을 제거',
  절점해석: '각 노드 전위를 미지수로 두고 키르히호프 전류 법칙으로 회로를 푸는 방법',
  턴간단락: '한 코일 안의 이웃한 턴끼리 절연이 깨져 붙은 상태. DC 저항 변화는 작고 AC(L·Q)가 크게 변함',
  허용오차: '측정 불확도. 모델값과 실측 차이가 이 안이면 "일치"로 봄',
  역산: '실측값에 맞도록 거꾸로 계산한 가정값. 실제로 측정된 값이 아님',
};

export function Term({ t, children }: { t: keyof typeof GLOSSARY | string; children?: ReactNode }) {
  return (
    <abbr className="term" title={GLOSSARY[t] ?? ''} tabIndex={0}>
      {children ?? t}
    </abbr>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="hint">{children}</p>;
}

export function QInput({
  value,
  dim,
  onChange,
  label,
  width = 90,
  onPaste,
  testId,
}: {
  value: Quantity;
  dim: Dim;
  onChange: (q: Quantity) => void;
  label: string;
  width?: number;
  onPaste?: (e: ClipboardEvent<HTMLInputElement>) => void;
  testId?: string;
}) {
  const p = parseQ(value, dim);
  const units = UNITS[dim];
  return (
    <span className="qin">
      <input
        aria-label={label}
        data-testid={testId}
        className={`num k-${p.kind}`}
        style={{ width }}
        value={value.text}
        placeholder="미측정"
        title={KIND_LABEL[p.kind]}
        onChange={(e) => onChange({ ...value, text: e.target.value })}
        onPaste={onPaste}
      />
      {units.length > 1 ? (
        <select aria-label={`${label} 단위`} value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value })}>
          {units.map((u) => (
            <option key={u.u}>{u.u}</option>
          ))}
        </select>
      ) : (
        <span className="unit">{units[0].u}</span>
      )}
    </span>
  );
}

export function KindTag({ value, dim }: { value: Quantity; dim: Dim }) {
  const p = parseQ(value, dim);
  if (p.kind === 'value') return null;
  return <span className={`tag k-${p.kind}`}>{KIND_LABEL[p.kind]}</span>;
}

export function Num({ value, onChange, label, step = 'any', width = 80, min }: { value: number; onChange: (v: number) => void; label: string; step?: string; width?: number; min?: number }) {
  return (
    <input
      aria-label={label}
      type="number"
      className="num"
      style={{ width }}
      step={step}
      min={min}
      value={Number.isFinite(value) ? value : ''}
      onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
    />
  );
}

/** 엑셀에서 복사한 여러 셀(탭·줄바꿈 구분)을 2차원 배열로. 셀이 1개면 null (기본 붙여넣기) */
export function clipboardGrid(e: ClipboardEvent): string[][] | null {
  const t = e.clipboardData.getData('text/plain');
  if (!t || (!t.includes('\t') && !t.trim().includes('\n'))) return null;
  const rows = t.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((r) => r.split('\t').map((c) => c.trim()));
  e.preventDefault();
  return rows;
}

export function Status({ s }: { s: 'match' | 'mismatch' | 'missing' | 'invalid' | 'info' }) {
  const m = { match: ['일치', 'ok'], mismatch: ['추가 설명 필요', 'bad'], missing: ['실측 없음', 'mute'], invalid: ['해석 불가', 'mute'], info: ['참고', 'mute'] }[s];
  return <span className={`badge ${m[1]}`}>{m[0]}</span>;
}
