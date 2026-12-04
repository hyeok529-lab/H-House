import { useState } from 'react';
import type { ClipboardEvent } from 'react';
import { buildNet, pairDcr } from '../circuit/network';
import { parseLcr, sameCondition, selectedDcr, signedGauss, testLabel } from '../analysis/measure';
import type { Circuit } from '../model/topology';
import type { DcrReading, GaussTest, LcrModel, LcrReading, MagnetState, PairKey, Pole, Project, Sample, Terminal } from '../model/types';
import { PAIRS, PHASES, SAMPLE_LABEL, selKey } from '../model/types';
import { KIND_LABEL, fmt, fmtL, parseQ, q } from '../model/units';
import { emptyGaussTest, uid } from '../project/sample';
import { Hint, KindTag, QInput, Term, clipboardGrid } from './common';
import { CoilLayout } from './Schematic';

type Upd = (fn: (p: Project) => void) => void;

const toSample = (v: string): Sample | null => (/회수|ret|fail|불량/i.test(v) ? 'returned' : /정상|good|ok|양품/i.test(v) ? 'good' : null);
const toPair = (v: string): PairKey | null => {
  const t = v.toUpperCase().replace(/[^UVW]/g, '');
  if (t === 'UV' || t === 'VU') return 'UV';
  if (t === 'UW' || t === 'WU') return 'UW';
  if (t === 'VW' || t === 'WV') return 'VW';
  return null;
};

export function Measurements({ p, upd, circuit, sel, setSel }: { p: Project; upd: Upd; circuit: Circuit | null; sel: string | null; setSel: (c: string | null) => void }) {
  return (
    <div className="stack">
      <DcrSection p={p} upd={upd} circuit={circuit} />
      <LcrSection p={p} upd={upd} />
      <GaussSection p={p} upd={upd} sel={sel} setSel={setSel} />
    </div>
  );
}

// ---------------- DCR ----------------
const DCR_COLS = ['sample', 'pair', 'value', 'unit', 'instrument', 'tempC', 'note'] as const;

function DcrSection({ p, upd, circuit }: { p: Project; upd: Upd; circuit: Circuit | null }) {
  const set = (id: string, fn: (r: DcrReading) => void) =>
    upd((d) => {
      const r = d.dcr.find((x) => x.id === id);
      if (r) fn(r);
    });
  const addRows = (sample: Sample) =>
    upd((d) => {
      for (const pr of PAIRS) d.dcr.push({ id: uid('dcr'), sample, pair: pr.key, value: q('', 'Ω'), instrument: '', tempC: '', note: '' });
    });
  const paste = (row: number, col: number) => (e: ClipboardEvent<HTMLElement>) => {
    const g = clipboardGrid(e);
    if (!g) return;
    upd((d) => {
      g.forEach((cells, i) => {
        let r = d.dcr[row + i];
        if (!r) {
          const prev = d.dcr[d.dcr.length - 1];
          r = { id: uid('dcr'), sample: prev?.sample ?? 'returned', pair: 'UV', value: q('', 'Ω'), instrument: prev?.instrument ?? '', tempC: '', note: '' };
          d.dcr.push(r);
        }
        cells.forEach((v, j) => {
          const k = DCR_COLS[col + j];
          if (k === 'sample') r.sample = toSample(v) ?? r.sample;
          else if (k === 'pair') r.pair = toPair(v) ?? r.pair;
          else if (k === 'value') {
            const mm = v.match(/^(.*?)\s*(mΩ|kΩ|Ω|ohm)?$/i);
            r.value = { text: mm?.[1] ?? v, unit: mm?.[2] && mm[2] !== 'ohm' ? mm[2] : r.value.unit };
          } else if (k === 'unit') r.value.unit = ['mΩ', 'Ω', 'kΩ'].includes(v) ? v : r.value.unit;
          else if (k) (r as unknown as Record<string, string>)[k] = v;
        });
      });
    });
  };
  const good = selectedDcr(p, 'good');
  const ret = selectedDcr(p, 'returned');
  const model = circuit ? pairDcr(buildNet(circuit)) : null;
  return (
    <section className="card">
      <h2>
        2. 정상품·회수품 측정값 — 단자 간 <Term t="DCR" />
      </h2>
      <Hint>
        같은 단자쌍을 여러 번·여러 계측기로 잰 값은 모두 남기고, 비교에 쓸 값을 “비교 사용”으로 고릅니다. 공란 = 미측정, <b>0</b> = 실제 0, <b>OL</b> = 계측기 범위 초과. 엑셀 범위를 표에 붙여넣으면 행이 자동으로
        추가됩니다 (열 순서: 시료, 단자쌍, 값, 단위, 계측기, 온도, 메모).
      </Hint>
      <div className="scroll">
        <table className="tbl" data-testid="dcr-table">
          <thead>
            <tr>
              <th>시료</th>
              <th>단자쌍</th>
              <th>측정값</th>
              <th>계측기</th>
              <th>온도 °C</th>
              <th>측정 조건 메모</th>
              <th>비교 사용</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {p.dcr.map((r, i) => {
              const k = selKey(r.sample, r.pair);
              const chosen = (p.dcrSelected[k] ?? (r.sample === 'good' ? good : ret)[r.pair].reading?.id) === r.id;
              return (
                <tr key={r.id} className={`s-${r.sample}`}>
                  <td>
                    <select aria-label="시료" value={r.sample} onChange={(e) => set(r.id, (x) => void (x.sample = e.target.value as Sample))} onPaste={paste(i, 0)}>
                      <option value="good">정상품</option>
                      <option value="returned">회수품</option>
                    </select>
                  </td>
                  <td>
                    <select aria-label="단자쌍" value={r.pair} onChange={(e) => set(r.id, (x) => void (x.pair = e.target.value as PairKey))}>
                      {PAIRS.map((x) => (
                        <option key={x.key} value={x.key}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <QInput label={`${SAMPLE_LABEL[r.sample]} ${r.pair} DCR`} testId={`dcr-${r.sample}-${r.pair}-${i}`} dim="R" value={r.value} onChange={(v) => set(r.id, (x) => void (x.value = v))} onPaste={paste(i, 2)} />{' '}
                    <KindTag value={r.value} dim="R" />
                  </td>
                  <td>
                    <input aria-label="계측기" style={{ width: 110 }} value={r.instrument} onChange={(e) => set(r.id, (x) => void (x.instrument = e.target.value))} onPaste={paste(i, 4)} />
                  </td>
                  <td>
                    <input aria-label="온도" style={{ width: 56 }} value={r.tempC} onChange={(e) => set(r.id, (x) => void (x.tempC = e.target.value))} onPaste={paste(i, 5)} />
                  </td>
                  <td>
                    <input aria-label="메모" style={{ width: 160 }} value={r.note} onChange={(e) => set(r.id, (x) => void (x.note = e.target.value))} onPaste={paste(i, 6)} />
                  </td>
                  <td className="c">
                    <input type="radio" aria-label="비교에 사용" name={`sel-${k}`} checked={chosen} onChange={() => upd((d) => void (d.dcrSelected[k] = r.id))} />
                  </td>
                  <td>
                    <button className="btn sm" aria-label="행 삭제" onClick={() => upd((d) => void (d.dcr = d.dcr.filter((x) => x.id !== r.id)))}>
                      삭제
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button className="btn" onClick={() => addRows('good')}>
          + 정상품 3쌍
        </button>
        <button className="btn" onClick={() => addRows('returned')}>
          + 회수품 3쌍
        </button>
      </div>
      <h3>정상품 ↔ 회수품 나란히 보기 (비교 사용 값)</h3>
      <table className="tbl cmp" data-testid="dcr-compare">
        <thead>
          <tr>
            <th>단자쌍</th>
            <th className="n">정상 모델</th>
            <th className="n">정상품</th>
            <th className="n">회수품</th>
            <th className="n">회수품 − 정상품</th>
            <th className="n">변화율</th>
          </tr>
        </thead>
        <tbody>
          {PAIRS.map((pr) => {
            const g = good[pr.key];
            const r = ret[pr.key];
            const both = g.parsed.kind === 'value' && r.parsed.kind === 'value';
            const d = both ? (r.parsed.v as number) - (g.parsed.v as number) : null;
            const show = (s: typeof g) => (s.parsed.kind === 'value' ? `${fmt(s.parsed.v)} Ω` : KIND_LABEL[s.parsed.kind]) + (s.all.length > 1 ? ` (${s.all.length}개 중)` : '');
            return (
              <tr key={pr.key}>
                <td>{pr.label}</td>
                <td className="n">{model ? `${fmt(model[pr.key])} Ω` : '—'}</td>
                <td className="n">{show(g)}</td>
                <td className="n">{show(r)}</td>
                <td className="n">{d == null ? '—' : `${d >= 0 ? '+' : ''}${fmt(d)} Ω`}</td>
                <td className="n">{d == null ? '—' : `${((d / (g.parsed.v as number)) * 100).toFixed(1)}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="form-grid tight">
        <label>
          DCR <Term t="허용오차" /> (절대)
          <span className="qin">
            <input aria-label="DCR 허용오차 절대" type="number" step="any" className="num" style={{ width: 70 }} value={p.settings.dcrTolAbs} onChange={(e) => upd((d) => void (d.settings.dcrTolAbs = Number(e.target.value) || 0))} />
            <span className="unit">Ω</span>
          </span>
        </label>
        <label>
          DCR 허용오차 (상대)
          <span className="qin">
            <input aria-label="DCR 허용오차 상대" type="number" step="any" className="num" style={{ width: 70 }} value={p.settings.dcrTolPct} onChange={(e) => upd((d) => void (d.settings.dcrTolPct = Number(e.target.value) || 0))} />
            <span className="unit">%</span>
          </span>
        </label>
        <p className="hint">비교 시 둘 중 큰 값을 사용합니다.</p>
      </div>
    </section>
  );
}

// ---------------- LCR ----------------
const LCR_COLS = ['sample', 'pair', 'freq', 'model', 'r', 'l', 'q', 'instrument', 'note'] as const;

function LcrSection({ p, upd }: { p: Project; upd: Upd }) {
  const set = (id: string, fn: (r: LcrReading) => void) =>
    upd((d) => {
      const r = d.lcr.find((x) => x.id === id);
      if (r) fn(r);
    });
  const add = () =>
    upd((d) => void d.lcr.push({ id: uid('lcr'), sample: 'returned', pair: 'VW', freq: q('1', 'kHz'), model: 'series', r: q('', 'Ω'), l: q('', 'mH'), q: '', instrument: '', note: '' }));
  const paste = (row: number, col: number) => (e: ClipboardEvent<HTMLElement>) => {
    const g = clipboardGrid(e);
    if (!g) return;
    upd((d) => {
      g.forEach((cells, i) => {
        let r = d.lcr[row + i];
        if (!r) {
          r = { id: uid('lcr'), sample: 'returned', pair: 'VW', freq: q('1', 'kHz'), model: 'series', r: q('', 'Ω'), l: q('', 'mH'), q: '', instrument: '', note: '' };
          d.lcr.push(r);
        }
        cells.forEach((v, j) => {
          const k = LCR_COLS[col + j];
          if (k === 'sample') r.sample = toSample(v) ?? r.sample;
          else if (k === 'pair') r.pair = toPair(v) ?? r.pair;
          else if (k === 'model') r.model = /병렬|par|p/i.test(v) ? 'parallel' : 'series';
          else if (k === 'freq' || k === 'r' || k === 'l') r[k] = { ...r[k], text: v };
          else if (k) (r as unknown as Record<string, string>)[k] = v;
        });
      });
    });
  };
  const parsed = p.lcr.map((r) => parseLcr(r, p.settings));
  return (
    <section className="card">
      <h2>
        <Term t="LCR" /> 측정
      </h2>
      <Hint>
        원래 입력값과 단위는 그대로 저장하고 계산할 때만 변환합니다. 직렬 모델은 <Term t="Q" /> = 2πf·<Term t="Ls" />/<Term t="Rs" />로 검산하며, Q는 Ls·Rs에서 나온 값이므로 별도 증거로 중복 반영하지 않습니다.
      </Hint>
      <div className="scroll">
        <table className="tbl" data-testid="lcr-table">
          <thead>
            <tr>
              <th>시료</th>
              <th>단자쌍</th>
              <th>주파수</th>
              <th>측정 모델</th>
              <th>R</th>
              <th>L</th>
              <th>Q</th>
              <th>Q 검산</th>
              <th>계측기</th>
              <th>메모</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {p.lcr.map((r, i) => {
              const pr = parsed[i];
              return (
                <tr key={r.id} className={`s-${r.sample}`}>
                  <td>
                    <select aria-label="시료" value={r.sample} onChange={(e) => set(r.id, (x) => void (x.sample = e.target.value as Sample))}>
                      <option value="good">정상품</option>
                      <option value="returned">회수품</option>
                    </select>
                  </td>
                  <td>
                    <select aria-label="단자쌍" value={r.pair} onChange={(e) => set(r.id, (x) => void (x.pair = e.target.value as PairKey))}>
                      {PAIRS.map((x) => (
                        <option key={x.key} value={x.key}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <QInput label="주파수" dim="F" value={r.freq} width={56} onChange={(v) => set(r.id, (x) => void (x.freq = v))} onPaste={paste(i, 2)} />
                  </td>
                  <td>
                    <select aria-label="측정 모델" value={r.model} onChange={(e) => set(r.id, (x) => void (x.model = e.target.value as LcrModel))}>
                      <option value="series">직렬 (Ls·Rs)</option>
                      <option value="parallel">병렬 (Lp·Rp)</option>
                    </select>
                  </td>
                  <td>
                    <QInput label="LCR 저항" dim="R" value={r.r} width={64} onChange={(v) => set(r.id, (x) => void (x.r = v))} onPaste={paste(i, 4)} />
                  </td>
                  <td>
                    <QInput label="LCR 인덕턴스" dim="L" value={r.l} width={70} onChange={(v) => set(r.id, (x) => void (x.l = v))} onPaste={paste(i, 5)} />
                  </td>
                  <td>
                    <input aria-label="Q" className="num" style={{ width: 56 }} value={r.q} onChange={(e) => set(r.id, (x) => void (x.q = e.target.value))} onPaste={paste(i, 6)} />
                  </td>
                  <td className={pr.qMismatch ? 'warn-txt' : ''}>{pr.qCalc == null ? '—' : `${pr.qCalc.toFixed(2)} ${pr.qMismatch ? '⚠ 불일치' : '✓'}`}</td>
                  <td>
                    <input aria-label="계측기" style={{ width: 90 }} value={r.instrument} onChange={(e) => set(r.id, (x) => void (x.instrument = e.target.value))} />
                  </td>
                  <td>
                    <input aria-label="메모" style={{ width: 120 }} value={r.note} onChange={(e) => set(r.id, (x) => void (x.note = e.target.value))} />
                  </td>
                  <td>
                    <button className="btn sm" onClick={() => upd((d) => void (d.lcr = d.lcr.filter((x) => x.id !== r.id)))}>
                      삭제
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {parsed.flatMap((x) => x.warnings.filter((w) => w.startsWith('Q')).map((w) => <p key={x.reading.id + w} className="alert warn">{`${SAMPLE_LABEL[x.reading.sample]} ${x.reading.pair}: ${w}`}</p>))}
      <div className="row">
        <button className="btn" onClick={add}>
          + LCR 행
        </button>
      </div>
      <h3>정상품 ↔ 회수품 (같은 단자쌍·주파수·모델)</h3>
      <table className="tbl cmp">
        <thead>
          <tr>
            <th>조건</th>
            <th className="n">정상품 Ls</th>
            <th className="n">회수품 Ls</th>
            <th className="n">Ls 변화</th>
            <th className="n">정상품 Rs</th>
            <th className="n">회수품 Rs</th>
            <th className="n">Q 정상→회수</th>
          </tr>
        </thead>
        <tbody>
          {parsed
            .filter((x) => x.reading.sample === 'returned')
            .map((rr) => {
              const gg = parsed.find((g) => g.reading.sample === 'good' && g.reading.pair === rr.reading.pair && g.reading.model === rr.reading.model && g.f != null && rr.f != null && Math.abs(g.f - rr.f) < 0.01 * rr.f);
              const lr = gg && gg.l.v && rr.l.v ? rr.l.v / gg.l.v - 1 : null;
              return (
                <tr key={rr.reading.id}>
                  <td>
                    {PAIRS.find((x) => x.key === rr.reading.pair)?.label} · {rr.reading.freq.text} {rr.reading.freq.unit} · {rr.reading.model === 'series' ? '직렬' : '병렬'}
                  </td>
                  <td className="n">{gg ? fmtL(gg.l.v) : '동일 조건 없음'}</td>
                  <td className="n">{fmtL(rr.l.v)}</td>
                  <td className="n">{lr == null ? '—' : `${(lr * 100).toFixed(1)}%`}</td>
                  <td className="n">{gg ? `${fmt(gg.r.v)} Ω` : '—'}</td>
                  <td className="n">{fmt(rr.r.v)} Ω</td>
                  <td className="n">
                    {gg?.reading.q || '—'} → {rr.reading.q || '—'}
                  </td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </section>
  );
}

// ---------------- 가우스 ----------------
function GaussSection({ p, upd, sel, setSel }: { p: Project; upd: Upd; sel: string | null; setSel: (c: string | null) => void }) {
  const [cur, setCur] = useState<string | null>(p.gauss[0]?.id ?? null);
  const t = p.gauss.find((x) => x.id === cur) ?? p.gauss[0];
  const set = (fn: (x: GaussTest) => void) =>
    upd((d) => {
      const x = d.gauss.find((y) => y.id === t?.id);
      if (x) fn(x);
    });
  const add = (sample: Sample, plus: Terminal, minus: Terminal) => {
    const nt = emptyGaussTest(sample, plus, minus);
    upd((d) => void d.gauss.push(nt));
    setCur(nt.id);
  };
  const order = p.motor.physicalOrder.map((id) => p.motor.coils.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  const other = t ? p.gauss.filter((x) => x.id !== t.id && x.sample !== t.sample && x.plus === t.plus && x.minus === t.minus) : [];
  const cmp = t ? other.map((o) => ({ o, c: sameCondition(t, o, p.settings) })).sort((a, b) => Number(b.c.same) - Number(a.c.same))[0] : undefined;
  const paste = (row: number, col: number) => (e: ClipboardEvent<HTMLElement>) => {
    const g = clipboardGrid(e);
    if (!g || !t) return;
    set((x) => {
      g.forEach((cells, i) => {
        const coil = order[row + i];
        if (!coil) return;
        const rd = x.readings[coil.id] ?? { pole: '' as Pole, value: q('', 'G') };
        cells.forEach((v, j) => {
          const k = col + j;
          if (k === 0) rd.pole = /^n/i.test(v) ? 'N' : /^s/i.test(v) ? 'S' : '';
          else if (k === 1) {
            const mm = v.match(/^([NSns])?\s*(.*)$/);
            if (mm?.[1]) rd.pole = mm[1].toUpperCase() as Pole;
            rd.value = { ...rd.value, text: (mm?.[2] ?? v).replace(/\s*G$/i, '') };
          }
        });
        x.readings[coil.id] = rd;
      });
    });
  };
  const values = new Map<string, { signed: number | null; text: string; kind: string }>();
  if (t)
    for (const c of p.motor.coils) {
      const s = signedGauss(t, c.id);
      values.set(c.id, { signed: s.signed, kind: s.p.kind, text: s.p.kind === 'missing' ? '미측정' : `${t.readings[c.id]?.pole ?? ''} ${t.readings[c.id]?.value.text ?? ''}`.trim() });
    }
  return (
    <section className="card">
      <h2>
        인가 전류 및 <Term t="가우스" />
      </h2>
      <Hint>시험마다 인가 단자(+/−), 나머지 단자 개방 여부, 전원 설정값과 실제 측정 단자 전류를 따로 기록합니다. 정상품과 회수품은 인가 단자·실제 전류·자석 조건이 같은 시험끼리만 비교합니다.</Hint>
      <div className="form-grid tight">
        <label>
          0 G 판정 기준 (이하)
          <span className="qin">
            <input aria-label="0 G 판정 기준" type="number" step="any" min={0} className="num" style={{ width: 70 }} value={p.settings.gaussZeroG} onChange={(e) => upd((d) => void (d.settings.gaussZeroG = Math.max(0, Number(e.target.value) || 0)))} />
            <span className="unit">G</span>
          </span>
        </label>
        <label>
          코일 감도(G/A) 일치 허용
          <span className="qin">
            <input aria-label="코일 감도 일치 허용" type="number" step="any" min={1} className="num" style={{ width: 70 }} value={p.settings.gaussRatioPct} onChange={(e) => upd((d) => void (d.settings.gaussRatioPct = Math.max(1, Number(e.target.value) || 20)))} />
            <span className="unit">%</span>
          </span>
        </label>
        <p className="hint full">
          같은 시험 안에서 코일마다 <b>가우스 ÷ 모델 코일 전류</b>를 계산해 비교합니다. 코일 구조가 같으면 이 값이 비슷해야 하므로, 크게 다른 코일은 그 후보의 전류 분배가 실측과 맞지 않는다는 뜻입니다. 주변 코일 자계·프로브 위치 오차가 있으므로 너무 좁게 잡지 마십시오.
        </p>
      </div>
      <div className="row tabs" role="tablist" aria-label="가우스 시험">
        {p.gauss.map((x) => (
          <button key={x.id} role="tab" aria-selected={x.id === t?.id} className={`tab ${x.id === t?.id ? 'on' : ''}`} onClick={() => setCur(x.id)}>
            {SAMPLE_LABEL[x.sample]} {testLabel(x)}
          </button>
        ))}
      </div>
      <div className="row">
        {(['returned', 'good'] as Sample[]).map((s) =>
          (
            [
              ['U', 'V'],
              ['V', 'W'],
              ['U', 'W'],
            ] as [Terminal, Terminal][]
          ).map(([a, b]) => (
            <button key={s + a + b} className="btn sm" onClick={() => add(s, a, b)}>
              + {SAMPLE_LABEL[s]} {a}(+)–{b}(−)
            </button>
          )),
        )}
      </div>
      {t && (
        <>
          <div className="form-grid">
            <label>
              시료
              <select aria-label="가우스 시료" value={t.sample} onChange={(e) => set((x) => void (x.sample = e.target.value as Sample))}>
                <option value="good">정상품</option>
                <option value="returned">회수품</option>
              </select>
            </label>
            <label>
              + 인가 단자
              <select aria-label="+ 단자" value={t.plus} onChange={(e) => set((x) => void (x.plus = e.target.value as Terminal))}>
                {PHASES.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              − 인가 단자
              <select aria-label="- 단자" value={t.minus} onChange={(e) => set((x) => void (x.minus = e.target.value as Terminal))}>
                {PHASES.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label className="chk">
              <input type="checkbox" checked={t.thirdOpen} onChange={(e) => set((x) => void (x.thirdOpen = e.target.checked))} /> 나머지 단자 개방
            </label>
            <label>
              전원 설정 전류
              <QInput label="전원 설정 전류" dim="I" value={t.supplySetting} onChange={(v) => set((x) => void (x.supplySetting = v))} width={60} />
            </label>
            <label>
              실제 측정 단자 전류
              <QInput label="실제 단자 전류" dim="I" value={t.measuredCurrent} onChange={(v) => set((x) => void (x.measuredCurrent = v))} width={60} />
            </label>
            <label>
              자석
              <select aria-label="자석 장착" value={t.magnets} onChange={(e) => set((x) => void (x.magnets = e.target.value as MagnetState))}>
                <option value="removed">미장착 (코일만)</option>
                <option value="installed">장착</option>
                <option value="unknown">미기재</option>
              </select>
            </label>
            <label>
              프로브 위치
              <input aria-label="프로브 위치" value={t.probePos} onChange={(e) => set((x) => void (x.probePos = e.target.value))} />
            </label>
            <label>
              프로브 방향
              <input aria-label="프로브 방향" value={t.probeDir} placeholder="예: 코일면 수직, 위에서" onChange={(e) => set((x) => void (x.probeDir = e.target.value))} />
            </label>
            <label>
              측정 높이
              <QInput label="측정 높이" dim="len" value={t.height} onChange={(v) => set((x) => void (x.height = v))} width={56} />
            </label>
            <label className="wide">
              메모
              <input aria-label="가우스 메모" value={t.note} onChange={(e) => set((x) => void (x.note = e.target.value))} />
            </label>
          </div>
          {t.plus === t.minus && <p className="alert bad">+ 단자와 − 단자가 같습니다.</p>}
          <p className={`alert ${cmp?.c.same ? 'ok' : 'warn'}`} data-testid="gauss-compare-banner">
            {cmp
              ? cmp.c.same
                ? `비교 대상: ${SAMPLE_LABEL[cmp.o.sample]} ${testLabel(cmp.o)} 시험 — 인가 단자·실제 전류·자석 조건 동일`
                : `${SAMPLE_LABEL[cmp.o.sample]} ${testLabel(cmp.o)} 시험이 있으나 조건이 다름 (${cmp.c.why.join(', ')}) → 나란히 표시만 하고 비교 판정에는 쓰지 않음`
              : `${t.sample === 'good' ? '회수품' : '정상품'} 같은 인가 단자 시험 없음`}
          </p>
          <CoilLayout motor={p.motor} selected={sel} onSelect={(c) => setSel(c === sel ? null : c)} values={values} legend="빨강 = N극, 파랑 = S극 (진할수록 큼), 빗금 = 미측정. 주변 코일 자계가 합쳐질 수 있어 가우스 하나로 고장 위치를 단정하지 않습니다." />
          <div className="scroll">
            <table className="tbl" data-testid="gauss-table">
              <thead>
                <tr>
                  <th>위치</th>
                  <th>코일</th>
                  <th>그룹</th>
                  <th>극</th>
                  <th>가우스</th>
                  <th>상태</th>
                  {cmp && <th>{SAMPLE_LABEL[cmp.o.sample]} 같은 시험</th>}
                </tr>
              </thead>
              <tbody>
                {order.map((c, i) => {
                  const rd = t.readings[c.id] ?? { pole: '' as Pole, value: q('', 'G') };
                  const oth = cmp?.o.readings[c.id];
                  const setRd = (fn: (r: { pole: Pole; value: { text: string; unit: string } }) => void) =>
                    set((x) => {
                      const r = x.readings[c.id] ?? { pole: '' as Pole, value: q('', 'G') };
                      fn(r);
                      x.readings[c.id] = r;
                    });
                  return (
                    <tr key={c.id} className={sel === c.id ? 'sel' : ''} onClick={() => setSel(c.id)}>
                      <td>{i + 1}</td>
                      <td>{c.name}</td>
                      <td>
                        G{c.group}-{c.pos}
                      </td>
                      <td>
                        <select aria-label={`${c.name} 극성`} value={rd.pole} onChange={(e) => setRd((r) => void (r.pole = e.target.value as Pole))}>
                          <option value="">-</option>
                          <option value="N">N</option>
                          <option value="S">S</option>
                        </select>
                      </td>
                      <td>
                        <QInput label={`${c.name} 가우스`} dim="B" value={rd.value} width={70} onChange={(v) => setRd((r) => void (r.value = v))} onPaste={paste(i, 1)} />
                      </td>
                      <td>
                        <KindTag value={rd.value} dim="B" />
                      </td>
                      {cmp && <td className="mute">{oth && parseQ(oth.value, 'B').kind !== 'missing' ? `${oth.pole} ${oth.value.text} ${oth.value.unit}` : '빈칸 (미확보)'}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="row">
            <button className="btn danger" onClick={() => upd((d) => void (d.gauss = d.gauss.filter((x) => x.id !== t.id)))}>
              이 시험 삭제
            </button>
          </div>
        </>
      )}
    </section>
  );
}
