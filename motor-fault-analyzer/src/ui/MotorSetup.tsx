import { useState } from 'react';
import type { ClipboardEvent } from 'react';
import type { Circuit } from '../model/topology';
import { defaultCoils, defaultPhysicalOrder, validateMotor } from '../model/topology';
import type { CoilDef, MotorConfig, Project } from '../model/types';
import { PHASES } from '../model/types';
import { Hint, Num, QInput, Term, clipboardGrid } from './common';
import { CoilLayout, Schematic } from './Schematic';

type Upd = (fn: (p: Project) => void) => void;

export function regenerate(m: MotorConfig): void {
  if (m.seriesPerGroup * m.groups !== m.coilsPerPhase || m.coilsPerPhase < 1) return;
  m.coils = defaultCoils(m.coilsPerPhase, m.seriesPerGroup, m.coils);
  const ids = new Set(m.coils.map((c) => c.id));
  const ok = m.physicalOrder.length === ids.size && m.physicalOrder.every((x) => ids.has(x));
  if (!ok) m.physicalOrder = defaultPhysicalOrder(m.coils);
}

const COLS = ['name', 'group', 'pos', 'dcr', 'l', 'polarity'] as const;

export function MotorSetup({ p, upd, circuit, sel, setSel }: { p: Project; upd: Upd; circuit: Circuit | null; sel: string | null; setSel: (c: string | null) => void }) {
  const m = p.motor;
  const errors = validateMotor(m);
  const [orderText, setOrderText] = useState<string | null>(null);
  const setCount = (k: 'coilsPerPhase' | 'seriesPerGroup' | 'groups', v: number) =>
    upd((d) => {
      d.motor[k] = Math.round(v);
      regenerate(d.motor);
    });
  const setCoil = (id: string, fn: (c: CoilDef) => void) =>
    upd((d) => {
      const c = d.motor.coils.find((x) => x.id === id);
      if (c) fn(c);
    });
  const ordered = [...m.coils].sort((a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || a.group - b.group || a.pos - b.pos);
  const paste = (row: number, col: number) => (e: ClipboardEvent<HTMLInputElement>) => {
    const g = clipboardGrid(e);
    if (!g) return;
    upd((d) => {
      g.forEach((r, i) => {
        const coil = d.motor.coils.find((x) => x.id === ordered[row + i]?.id);
        if (!coil) return;
        r.forEach((v, j) => {
          const k = COLS[col + j];
          if (k === 'name') coil.name = v;
          else if (k === 'group') coil.group = Number(v) || coil.group;
          else if (k === 'pos') coil.pos = Number(v) || coil.pos;
          else if (k === 'dcr') coil.dcr = { ...coil.dcr, text: v };
          else if (k === 'l') coil.inductance = { ...coil.inductance, text: v };
          else if (k === 'polarity') coil.polarity = v === '-' || v === '−' ? '-' : v === '+' ? '+' : '';
        });
      });
    });
  };
  const moveSel = (dir: -1 | 1) =>
    upd((d) => {
      const o = d.motor.physicalOrder;
      const i = o.indexOf(sel ?? '');
      const j = i + dir;
      if (i < 0 || j < 0 || j >= o.length) return;
      [o[i], o[j]] = [o[j], o[i]];
    });
  const total = m.coilsPerPhase * 3;
  return (
    <div className="stack">
      <section className="card">
        <h2>1. 모터 구조 설정</h2>
        <Hint>
          첫 버전은 외부 U·V·W 단자를 공유하는 3상 <Term t="Y결선" /> 구조입니다. <Term t="Y그룹" />들이 단자에 병렬로 붙습니다.
        </Hint>
        <div className="form-grid">
          <label>
            모델명
            <input aria-label="모델명" value={m.name} onChange={(e) => upd((d) => void (d.motor.name = e.target.value))} />
          </label>
          <label>
            상별 총 코일 수
            <Num label="상별 총 코일 수" value={m.coilsPerPhase} step="1" min={1} onChange={(v) => setCount('coilsPerPhase', v)} />
          </label>
          <label>
            Y그룹당 상별 직렬 코일 수
            <Num label="그룹당 상별 직렬 코일 수" value={m.seriesPerGroup} step="1" min={1} onChange={(v) => setCount('seriesPerGroup', v)} />
          </label>
          <label>
            병렬 Y그룹 수
            <Num label="병렬 Y그룹 수" value={m.groups} step="1" min={1} onChange={(v) => setCount('groups', v)} />
          </label>
          <label>
            그룹별 <Term t="중성점" />
            <select aria-label="중성점 연결" value={m.neutral} onChange={(e) => upd((d) => void (d.motor.neutral = e.target.value as MotorConfig['neutral']))}>
              <option value="independent">그룹별 독립 (N1, N2 …)</option>
              <option value="common">서로 연결 (공통 N)</option>
            </select>
          </label>
          <label>
            정상 모델 코일 <Term t="DCR" /> 가정값
            <span className="qin">
              <Num label="정상 모델 코일 DCR" value={m.nominalCoilDcr} onChange={(v) => upd((d) => void (d.motor.nominalCoilDcr = v))} />
              <span className="unit">Ω</span>
            </span>
          </label>
          <label>
            정상 모델 코일 L 가정값 (선택)
            <QInput label="정상 모델 코일 L" dim="L" value={m.nominalCoilL} onChange={(q) => upd((d) => void (d.motor.nominalCoilL = q))} />
          </label>
          <label>
            외부 케이블 1가닥 저항
            <span className="qin">
              <Num label="케이블 저항" value={m.cableOhm} onChange={(v) => upd((d) => void (d.motor.cableOhm = Number.isFinite(v) ? v : 0))} />
              <span className="unit">Ω</span>
            </span>
          </label>
        </div>
        <p className="summary" data-testid="motor-summary">
          U·V·W 각 {m.coilsPerPhase}개, 총 {total}개 — Y그룹 {m.groups}개 × 그룹당 상별 {m.seriesPerGroup}직렬 · 중성점 {m.neutral === 'independent' ? '그룹별 독립' : '공통'}
        </p>
        <Hint>
          정상 모델 코일 DCR은 <b>가정값</b>입니다. 아래 표에 개별 코일 실측 DCR을 넣으면 그 코일만 실측값으로 계산하고, 결선도 툴팁에 “실측/가정”을 표시합니다.
        </Hint>
        {errors.length > 0 && (
          <div className="alert bad" role="alert" data-testid="motor-errors">
            <b>입력 정합성 오류</b>
            <ul>
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
            <button className="btn" onClick={() => upd((d) => regenerate(d.motor))} disabled={m.seriesPerGroup * m.groups !== m.coilsPerPhase}>
              코일 목록 다시 생성
            </button>
          </div>
        )}
      </section>

      <section className="card">
        <h3>코일 배치도 (위에서 본 물리 순서) ↔ 전기 결선도</h3>
        <Hint>코일을 누르면 결선도에서 해당 코일과 양쪽 납땜 연결부가 노란색으로 강조됩니다. 물리 순서와 전기 연결 순서(그룹·직렬 위치)는 따로 설정합니다.</Hint>
        <CoilLayout motor={m} selected={sel} onSelect={(c) => setSel(c === sel ? null : c)} />
        <div className="row">
          <button className="btn" disabled={!sel} onClick={() => moveSel(-1)}>
            ◀ 선택 코일 왼쪽으로
          </button>
          <button className="btn" disabled={!sel} onClick={() => moveSel(1)}>
            선택 코일 오른쪽으로 ▶
          </button>
          <input
            aria-label="물리 배치 순서"
            className="grow"
            value={orderText ?? m.physicalOrder.join(', ')}
            onChange={(e) => setOrderText(e.target.value)}
            placeholder="U1, V1, W1, U2 …"
          />
          <button
            className="btn"
            disabled={orderText == null}
            onClick={() => {
              const ids = (orderText ?? '').split(/[\s,]+/).filter(Boolean).map((t) => m.coils.find((c) => c.name === t || c.id === t)?.id ?? t);
              upd((d) => void (d.motor.physicalOrder = ids));
              setOrderText(null);
            }}
          >
            배치 순서 적용
          </button>
        </div>
        {circuit ? <Schematic circuit={circuit} motor={m} highlightCoil={sel} onElement={(id) => setSel(circuit.byId.get(id)?.coilId ?? null)} /> : <p className="alert bad">구조 오류를 고치면 결선도가 생성됩니다.</p>}
      </section>

      <section className="card">
        <h3>개별 코일 (전기적 연결 순서)</h3>
        <Hint>모르는 값은 비워 두십시오. 엑셀에서 여러 셀을 복사해 표에 붙여넣을 수 있습니다 (열 순서: 이름, 그룹, 직렬순서, DCR, L, 극성).</Hint>
        <div className="scroll">
          <table className="tbl" data-testid="coil-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>이름</th>
                <th>상</th>
                <th>그룹</th>
                <th>직렬 순서</th>
                <th>
                  실측 <Term t="DCR" />
                </th>
                <th>L</th>
                <th>권선 극성</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((c, r) => (
                <tr key={c.id} className={sel === c.id ? 'sel' : ''} onClick={() => setSel(c.id)}>
                  <td className="mono">{c.id}</td>
                  <td>
                    <input aria-label={`${c.id} 이름`} style={{ width: 70 }} value={c.name} onChange={(e) => setCoil(c.id, (x) => void (x.name = e.target.value))} onPaste={paste(r, 0)} />
                  </td>
                  <td>{c.phase}</td>
                  <td>
                    <select aria-label={`${c.id} 그룹`} value={c.group} onChange={(e) => setCoil(c.id, (x) => void (x.group = Number(e.target.value)))}>
                      {Array.from({ length: m.groups }, (_, i) => (
                        <option key={i} value={i + 1}>
                          G{i + 1}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select aria-label={`${c.id} 직렬 순서`} value={c.pos} onChange={(e) => setCoil(c.id, (x) => void (x.pos = Number(e.target.value)))}>
                      {Array.from({ length: m.seriesPerGroup }, (_, i) => (
                        <option key={i} value={i + 1}>
                          {i + 1}
                          {i === 0 ? ' (단자측)' : i === m.seriesPerGroup - 1 ? ' (중성점측)' : ''}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <QInput label={`${c.id} DCR`} dim="R" value={c.dcr} onChange={(q) => setCoil(c.id, (x) => void (x.dcr = q))} onPaste={paste(r, 3)} width={72} />
                  </td>
                  <td>
                    <QInput label={`${c.id} L`} dim="L" value={c.inductance} onChange={(q) => setCoil(c.id, (x) => void (x.inductance = q))} onPaste={paste(r, 4)} width={72} />
                  </td>
                  <td>
                    <select aria-label={`${c.id} 극성`} value={c.polarity} onChange={(e) => setCoil(c.id, (x) => void (x.polarity = e.target.value as CoilDef['polarity']))}>
                      <option value="+">+ 정방향</option>
                      <option value="-">− 역방향</option>
                      <option value="">모름</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
