import { useMemo, useState } from 'react';
import { gaussCurrent, hasReadings, sameCondition, selectedDcr, signedGauss } from '../analysis/measure';
import type { Faults } from '../circuit/network';
import { acPair, bridgeElId, buildNet, chainCurrents, inject, jumperId, pairDcr, windingCurrents } from '../circuit/network';
import type { Circuit } from '../model/topology';
import { KIND_NAME, nodeLabel } from '../model/topology';
import type { ElementState, PairKey, Project, Terminal } from '../model/types';
import { PAIRS, PHASES } from '../model/types';
import { fmt, fmtA, fmtL } from '../model/units';
import { uid } from '../project/sample';
import { Hint, Status, Term } from './common';
import { CoilLayout, Schematic } from './Schematic';

type Upd = (fn: (p: Project) => void) => void;

const STATE_LABEL: Record<ElementState['kind'], string> = {
  normal: '정상 연결',
  open: '완전 단선',
  contact: '접촉저항 추가',
  bypass: '코일 전체 우회(점퍼)',
  partial: '권선 일부 우회 (DCR 감소)',
  turnShort: '턴간 단락 (AC 영향만)',
};

export function Simulator({ p, upd, circuit: c, sel, setSel }: { p: Project; upd: Upd; circuit: Circuit | null; sel: string | null; setSel: (x: string | null) => void }) {
  const [elSel, setElSel] = useState<string | null>(null);
  const [addOhm, setAddOhm] = useState(0.5);
  const [jumper, setJumper] = useState(0);
  const [remain, setRemain] = useState<number | null>(null);
  const [bridgeMode, setBridgeMode] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [bridgeOhm, setBridgeOhm] = useState(1);
  const [showI, setShowI] = useState(true);
  const [freq, setFreq] = useState(1000);
  const faults = p.sim.faults as Faults;
  const bridges = p.sim.bridges;
  const inj = p.sim.inject;

  const calc = useMemo(() => {
    if (!c) return null;
    const netN = buildNet(c);
    const netF = buildNet(c, faults, bridges);
    const dN = pairDcr(netN);
    const dF = pairDcr(netF);
    const ok = inj.plus !== inj.minus && inj.current > 0;
    const solF = ok ? inject(netF, inj.plus, inj.minus, inj.current) : null;
    const solN = ok ? inject(netN, inj.plus, inj.minus, inj.current) : null;
    return { dN, dF, solF, solN };
  }, [c, faults, bridges, inj]);

  if (!c || !calc) return <section className="card alert bad">모터 구조 오류를 먼저 고치십시오 (1단계).</section>;
  const el = elSel ? c.byId.get(elSel) : null;
  const st = el ? faults[el.id] : undefined;
  const setState = (s: ElementState | null) =>
    upd((d) => {
      if (!el) return;
      if (!s || s.kind === 'normal') delete d.sim.faults[el.id];
      else d.sim.faults[el.id] = s;
    });
  const ret = selectedDcr(p, 'returned');
  const { dN, dF, solF, solN } = calc;
  const curMap = solF && showI ? solF.elI : null;
  const wcF = solF ? windingCurrents(c, solF) : null;
  const wcN = solN ? windingCurrents(c, solN) : null;
  const ccF = solF ? chainCurrents(c, solF) : null;
  const ccN = solN ? chainCurrents(c, solN) : null;
  const zeroChains = ccF ? c.chains.filter((ch) => Math.abs(ccF.get(ch.id) ?? 0) < 1e-9) : [];
  const activeFaults = Object.entries(faults).filter(([, s]) => s && s.kind !== 'normal');
  const name = (id: string) => p.motor.coils.find((x) => x.id === id)?.name ?? id;

  // 선형 근사 가우스 추정 (정상품 같은 단자 시험 + 실측 전류가 있을 때만)
  const goodT = p.gauss.find((t) => t.sample === 'good' && t.plus === inj.plus && t.minus === inj.minus && hasReadings(t) && gaussCurrent(t).source === 'measured');
  const retT = p.gauss.find((t) => t.sample === 'returned' && t.plus === inj.plus && t.minus === inj.minus && hasReadings(t));

  const verdict = (k: PairKey) => {
    const m = ret[k].parsed;
    if (m.kind === 'missing' || m.kind === 'invalid') return { s: 'missing' as const, d: null };
    if (m.kind === 'over') return { s: (dF[k] === Infinity ? 'match' : 'mismatch') as 'match' | 'mismatch', d: null };
    const d = dF[k] - (m.v as number);
    const tol = Math.max(p.settings.dcrTolAbs, (Math.abs(m.v as number) * p.settings.dcrTolPct) / 100);
    return { s: (Math.abs(d) <= tol ? 'match' : 'mismatch') as 'match' | 'mismatch', d, tol };
  };
  const acRows = PAIRS.map((pr) => ({ pr, n: acPair(c, {}, [], pr.key, freq), f: acPair(c, faults, bridges, pr.key, freq) }));

  return (
    <div className="stack">
      <section className="card">
        <h2>4. 가상 고장 시뮬레이션</h2>
        <Hint>
          결선도에서 코일·납땜부(원)·리드선(선)을 누르고 상태를 고르면 즉시 다시 계산합니다. 계산은 <Term t="절점해석" />이며, 두 단자 사이에 1 A를 넣었을 때 생기는 전압을 등가저항으로 읽습니다. 사용하지 않는 제3 단자는 외부
          개방이지만, 내부 결선을 통한 경로는 모두 포함합니다.
        </Hint>
        <div className="row">
          <label className="chk">
            <input type="checkbox" checked={showI} onChange={(e) => setShowI(e.target.checked)} /> 결선도에 전류 표시 (점선 = 전류 0)
          </label>
          <button className={`btn ${bridgeMode ? 'on' : ''}`} onClick={() => (setBridgeMode(!bridgeMode), setPicked([]))} data-testid="bridge-mode">
            {bridgeMode ? '우회 경로 추가 취소' : '+ 두 지점 사이 우회 경로 추가'}
          </button>
          <button className="btn danger" disabled={!activeFaults.length && !bridges.length} onClick={() => upd((d) => ((d.sim.faults = {}), (d.sim.bridges = [])))}>
            모두 원래 상태로 복구
          </button>
        </div>
        {bridgeMode && (
          <p className="alert warn">
            결선도의 작은 사각형(노드) 두 개를 차례로 누르십시오. 선택: {picked.map((n) => nodeLabel(c, n)).join('  ⇄  ') || '없음'}{' '}
            {picked.length === 2 && (
              <>
                · 저항{' '}
                <input aria-label="우회 저항" type="number" step="any" className="num" style={{ width: 70 }} value={bridgeOhm} onChange={(e) => setBridgeOhm(Number(e.target.value))} /> Ω{' '}
                <button
                  className="btn"
                  data-testid="bridge-add"
                  onClick={() => {
                    upd((d) => void d.sim.bridges.push({ id: uid('br'), nodeA: picked[0], nodeB: picked[1], ohm: Math.max(0, bridgeOhm || 0) }));
                    setPicked([]);
                    setBridgeMode(false);
                  }}
                >
                  추가
                </button>
              </>
            )}
          </p>
        )}
        <div className="sim-grid">
          <div>
            <Schematic
              circuit={c}
              motor={p.motor}
              faults={faults}
              bridges={bridges}
              selected={elSel}
              highlightCoil={sel}
              currents={curMap}
              onElement={(id) => {
                setElSel(id);
                setSel(c.byId.get(id)?.coilId ?? null);
                const e = c.byId.get(id);
                if (e?.kind === 'winding') setRemain(Math.round(e.baseOhm * 50) / 100);
              }}
              nodeMode={bridgeMode}
              picked={picked}
              onNode={(n) => setPicked((x) => (x.includes(n) ? x.filter((y) => y !== n) : [...x, n].slice(-2)))}
            />
            <CoilLayout
              motor={p.motor}
              selected={sel}
              onSelect={(id) => {
                setSel(id);
                setElSel(`${id}.w`);
              }}
              values={
                wcF
                  ? new Map(
                      p.motor.coils.map((x) => {
                        const i = wcF.get(x.id) ?? 0;
                        return [x.id, { signed: i, text: fmtA(i), kind: 'value' }];
                      }),
                    )
                  : undefined
              }
              legend={`코일 전류 (${inj.plus}(+)→${inj.minus}(−) ${inj.current} A). 빨강 = 단자→중성점 방향, 파랑 = 반대 방향.`}
            />
          </div>
          <aside className="panel" data-testid="el-panel">
            {el ? (
              <>
                <h3>{el.label}</h3>
                <p className="mute">
                  {KIND_NAME[el.kind]} · 기본 {fmt(el.baseOhm)} Ω{el.dcrSource ? ` (${el.dcrSource})` : ''} · 현재: <b>{STATE_LABEL[st?.kind ?? 'normal']}</b>
                </p>
                <div className="actions">
                  <button className="btn" onClick={() => setState(null)}>
                    정상 연결
                  </button>
                  <button className="btn" onClick={() => setState({ kind: 'open' })}>
                    완전 단선
                  </button>
                  <span className="row">
                    <button className="btn" onClick={() => setState({ kind: 'contact', addOhm: Math.max(0, addOhm) })}>
                      접촉저항 추가
                    </button>
                    <input aria-label="추가 접촉저항" type="number" step="any" className="num" style={{ width: 64 }} value={addOhm} onChange={(e) => setAddOhm(Number(e.target.value))} /> Ω
                  </span>
                  {el.kind === 'winding' && (
                    <>
                      <span className="row">
                        <button className="btn" onClick={() => setState({ kind: 'bypass', jumperOhm: Math.max(0, jumper) })}>
                          코일 양단 점퍼 (전체 우회)
                        </button>
                        <input aria-label="점퍼 저항" type="number" step="any" className="num" style={{ width: 64 }} value={jumper} onChange={(e) => setJumper(Number(e.target.value))} /> Ω
                      </span>
                      <span className="row">
                        <button className="btn" onClick={() => setState({ kind: 'partial', remainOhm: Math.max(0, Math.min(el.baseOhm, remain ?? el.baseOhm / 2)) })}>
                          권선 일부 우회 (DCR 감소)
                        </button>
                        남는 저항 <input aria-label="남는 권선 저항" type="number" step="any" className="num" style={{ width: 64 }} value={remain ?? ''} onChange={(e) => setRemain(Number(e.target.value))} /> Ω
                      </span>
                      <button className="btn" onClick={() => setState({ kind: 'turnShort' })}>
                        턴간 단락 (AC만, 정성)
                      </button>
                    </>
                  )}
                  <button className="btn ghost" onClick={() => setState(null)}>
                    원래 상태 복구
                  </button>
                </div>
                {el.kind === 'winding' && (
                  <p className="hint">
                    “권선 일부 우회”는 DCR을 바꾸는 DC 모델입니다. “<Term t="턴간단락" />”은 DC 변화 없이 AC 응답(Ls↓·Rs↑·Q↓)만 설명하며 수치는 보류합니다 — 두 모델은 따로 다룹니다.
                  </p>
                )}
              </>
            ) : (
              <p className="mute">결선도에서 코일·납땜부·리드선을 누르십시오.</p>
            )}
            <h3>적용 중인 변경</h3>
            {activeFaults.length || bridges.length ? (
              <ul className="flist" data-testid="active-faults">
                {activeFaults.map(([id, s]) => (
                  <li key={id}>
                    <button className="link" onClick={() => setElSel(id)}>
                      {c.byId.get(id)?.label ?? id}
                    </button>{' '}
                    — {STATE_LABEL[s!.kind]}
                    {s!.kind === 'contact' ? ` +${s!.addOhm} Ω` : s!.kind === 'partial' ? ` (남는 ${s!.remainOhm} Ω)` : s!.kind === 'bypass' ? ` (점퍼 ${s!.jumperOhm} Ω)` : ''}{' '}
                    <button className="btn sm" onClick={() => upd((d) => void delete d.sim.faults[id])}>
                      복구
                    </button>
                  </li>
                ))}
                {bridges.map((b) => (
                  <li key={b.id}>
                    우회 경로 {nodeLabel(c, b.nodeA)} ⇄ {nodeLabel(c, b.nodeB)} {fmt(b.ohm, 2)} Ω{' '}
                    <button className="btn sm" onClick={() => upd((d) => void (d.sim.bridges = d.sim.bridges.filter((x) => x.id !== b.id)))}>
                      삭제
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mute">없음 (정상 모델과 같음)</p>
            )}
          </aside>
        </div>
      </section>

      <section className="card">
        <h3>단자 간 예상 DCR — 정상 모델 vs 변경 모델 vs 회수품 실측</h3>
        <table className="tbl cmp" data-testid="sim-dcr">
          <thead>
            <tr>
              <th>단자쌍</th>
              <th className="n">정상 모델</th>
              <th className="n">변경 모델</th>
              <th className="n">정상 대비 변화</th>
              <th className="n">회수품 실측</th>
              <th className="n">실측 − 변경 모델</th>
              <th>회수품과 비교</th>
            </tr>
          </thead>
          <tbody>
            {PAIRS.map((pr) => {
              const v = verdict(pr.key);
              const m = ret[pr.key].parsed;
              const delta = dF[pr.key] - dN[pr.key];
              return (
                <tr key={pr.key}>
                  <td>{pr.label}</td>
                  <td className="n">{fmt(dN[pr.key])} Ω</td>
                  <td className="n" data-testid={`dcr-mod-${pr.key}`}>
                    <b>{fmt(dF[pr.key])} Ω</b>
                  </td>
                  <td className="n">{Number.isFinite(delta) ? `${delta >= 0 ? '+' : ''}${fmt(delta)} Ω (${((delta / dN[pr.key]) * 100).toFixed(1)}%)` : '개방'}</td>
                  <td className="n">{m.kind === 'value' ? `${fmt(m.v)} Ω` : m.kind === 'over' ? '범위 초과' : '—'}</td>
                  <td className="n">{v.d == null ? '—' : `${-v.d >= 0 ? '+' : ''}${fmt(-v.d)} Ω (허용 ±${fmt(v.tol)})`}</td>
                  <td data-testid={`dcr-verdict-${pr.key}`}>
                    <Status s={v.s} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {(() => {
          const v1 = ret.UV.parsed;
          const v2 = ret.UW.parsed;
          if (v1.kind !== 'value' || v2.kind !== 'value') return null;
          const md = (v1.v as number) - (v2.v as number);
          const pd = dF.UV - dF.UW;
          if (Math.abs(md) < 1e-9 && Math.abs(pd) < 1e-9) return null;
          return (
            <p className="hint">
              U–V와 U–W 차이: 실측 {md >= 0 ? '+' : ''}
              {fmt(md)} Ω / 변경 모델 {pd >= 0 ? '+' : ''}
              {fmt(pd)} Ω {Math.abs(md - pd) > Math.hypot(p.settings.dcrTolAbs, p.settings.dcrTolAbs) ? '→ 모델이 실측 비대칭을 설명하지 못함 (추가 설명 필요)' : '→ 비대칭 설명함'}
            </p>
          );
        })()}
      </section>

      <section className="card">
        <h3>DC 시험 전류 분포</h3>
        <div className="row">
          <label>
            + 단자{' '}
            <select aria-label="주입 + 단자" value={inj.plus} onChange={(e) => upd((d) => void (d.sim.inject.plus = e.target.value as Terminal))}>
              {PHASES.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            − 단자{' '}
            <select aria-label="주입 - 단자" value={inj.minus} onChange={(e) => upd((d) => void (d.sim.inject.minus = e.target.value as Terminal))}>
              {PHASES.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            단자 전류{' '}
            <input aria-label="주입 전류" type="number" step="any" className="num" style={{ width: 70 }} value={inj.current} onChange={(e) => upd((d) => void (d.sim.inject.current = Number(e.target.value)))} /> A
          </label>
          <span className="mute">나머지 단자는 외부 개방</span>
        </div>
        {!solF ? (
          <p className="alert bad">+ 단자와 − 단자가 같거나 전류가 0입니다.</p>
        ) : !solF.connected ? (
          <p className="alert bad">두 단자 사이에 전류 경로가 없습니다 (개방). 모든 분기 전류 0.</p>
        ) : (
          <>
            <p className="mute">
              단자 전압 {fmt(solF.req * inj.current)} V (등가저항 {fmt(solF.req)} Ω). 표의 전류 방향: 단자 → 중성점 = +.
            </p>
            <div className="scroll">
              <table className="tbl cmp" data-testid="sim-currents">
                <thead>
                  <tr>
                    <th>그룹</th>
                    {PHASES.map((ph) => (
                      <th key={ph} className="n">
                        {ph} 분기 (정상 → 변경)
                      </th>
                    ))}
                    <th>코일별 전류 (변경)</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: p.motor.groups }, (_, i) => i + 1).map((g) => (
                    <tr key={g}>
                      <td>G{g}</td>
                      {PHASES.map((ph) => {
                        const id = `G${g}${ph}`;
                        const a = ccF!.get(id) ?? 0;
                        return (
                          <td key={ph} className={`n ${Math.abs(a) < 1e-9 ? 'zero-txt' : ''}`}>
                            {fmtA(ccN!.get(id))} → <b>{fmtA(a)}</b>
                          </td>
                        );
                      })}
                      <td className="small">
                        {c.chains
                          .filter((ch) => ch.group === g)
                          .flatMap((ch) => ch.coilIds)
                          .map((id) => `${name(id)} ${fmtA(wcF!.get(id))}`)
                          .join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p data-testid="zero-paths">
              <b>전류가 흐르지 않는 경로:</b>{' '}
              {zeroChains.length
                ? zeroChains.map((ch) => `G${ch.group} ${ch.phase} 분기 (${ch.coilIds.map(name).join('–')})`).join(', ')
                : '없음'}
              {zeroChains.length > 0 && <span className="mute"> — 인가 단자와 무관한 분기·단선 분기 포함</span>}
            </p>
            {Object.entries(faults)
              .filter(([, s]) => s?.kind === 'bypass')
              .map(([id]) => (
                <p key={id} className="mute">
                  {c.byId.get(id)?.label} 점퍼 전류 {fmtA(solF.elI.get(jumperId(id)))} (권선 전류 {fmtA(solF.elI.get(id))})
                </p>
              ))}
            {bridges.map((b) => {
              const i = solF.elI.get(bridgeElId(b)) ?? 0;
              const [from, to] = i >= 0 ? [b.nodeA, b.nodeB] : [b.nodeB, b.nodeA];
              return (
                <p key={b.id}>
                  우회 경로 전류 {fmtA(Math.abs(i))}: {nodeLabel(c, from)} → {nodeLabel(c, to)}
                </p>
              );
            })}
          </>
        )}
      </section>

      <section className="card">
        <h3>
          <Term t="가우스" /> 참고 추정 (선형 근사)
        </h3>
        <label className="chk">
          <input type="checkbox" checked={p.settings.gaussLinear} onChange={(e) => upd((d) => void (d.settings.gaussLinear = e.target.checked))} /> 선형 근사 사용: 추정 B = 정상품 B × (변경 모델 코일 전류 / 정상 모델 코일 전류)
        </label>
        {!p.settings.gaussLinear ? (
          <p className="mute">사용하지 않음. 실측 가우스는 2단계 코일 배치도에 색으로 표시됩니다.</p>
        ) : !goodT ? (
          <p className="alert warn">
            정상품 {inj.plus}(+)–{inj.minus}(−) 시험의 코일별 가우스와 실측 전류가 없어 추정하지 않습니다.
          </p>
        ) : (
          (() => {
            const gi = gaussCurrent(goodT).amps;
            const k = inj.current / gi;
            const cond = retT ? sameCondition(goodT, retT, p.settings) : null;
            return (
              <>
                <p className="hint">참고값입니다. 주변 코일 자계가 합쳐지므로 이 값 하나로 고장 위치를 단정하지 마십시오. {cond && !cond.same ? `회수품 시험과 조건 다름: ${cond.why.join(', ')}` : ''}</p>
                <div className="scroll">
                  <table className="tbl cmp">
                    <thead>
                      <tr>
                        <th>코일</th>
                        <th className="n">정상품 실측</th>
                        <th className="n">추정 (변경 모델)</th>
                        <th className="n">회수품 실측</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.motor.physicalOrder.map((id) => {
                        const g = signedGauss(goodT, id).signed;
                        const n0 = (wcN?.get(id) ?? 0) / k;
                        const est = g != null && Math.abs(n0) > 1e-12 ? (g * (wcF?.get(id) ?? 0)) / n0 : null;
                        const r = retT ? signedGauss(retT, id).signed : null;
                        return (
                          <tr key={id}>
                            <td>{name(id)}</td>
                            <td className="n">{g == null ? '—' : `${fmt(g, 1)} G`}</td>
                            <td className="n">{est == null ? '—' : `${fmt(est, 1)} G`}</td>
                            <td className="n">{r == null ? '—' : `${fmt(r, 1)} G`}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            );
          })()
        )}
      </section>

      <section className="card">
        <h3>
          AC 응답 (<Term t="Ls" />·<Term t="Rs" />) — 단순 RL 등가모델
        </h3>
        <div className="row">
          <label>
            주파수 <input aria-label="AC 주파수" type="number" className="num" style={{ width: 80 }} value={freq} onChange={(e) => setFreq(Number(e.target.value) || 1000)} /> Hz
          </label>
        </div>
        {acRows[0].f.ls == null ? (
          <p className="alert warn">{acRows[0].f.reason}. 코일 L을 1단계에 입력하면 계산합니다.</p>
        ) : (
          <table className="tbl cmp">
            <thead>
              <tr>
                <th>단자쌍</th>
                <th className="n">정상 Ls</th>
                <th className="n">변경 Ls</th>
                <th className="n">정상 Rs</th>
                <th className="n">변경 Rs</th>
              </tr>
            </thead>
            <tbody>
              {acRows.map(({ pr, n, f }) => (
                <tr key={pr.key}>
                  <td>{pr.label}</td>
                  <td className="n">{fmtL(n.ls)}</td>
                  <td className="n">{fmtL(f.ls)}</td>
                  <td className="n">{fmt(n.rs)} Ω</td>
                  <td className="n">{fmt(f.rs)} Ω</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="hint">가정: {acRows[0].f.assumptions.join(' · ')}. 적용 범위: 코일 자기공진보다 충분히 낮은 주파수, 철심 포화 없음.</p>
        <p className="hint">
          턴간 단락의 AC 영향은 상호인덕턴스와 단락 루프 임피던스에 따라 달라집니다. 입력이 부족하면 방향만 설명합니다: Ls 감소, Rs 증가(단락 루프 손실 반영), Q 크게 감소. 실측{' '}
          {p.lcr
            .filter((l) => l.sample === 'returned')
            .map((l) => `${l.pair} ${l.freq.text}${l.freq.unit}: Ls ${l.l.text} ${l.l.unit}, Rs ${l.r.text} ${l.r.unit}, Q ${l.q}`)
            .join(' / ') || '없음'}
        </p>
      </section>
    </div>
  );
}
