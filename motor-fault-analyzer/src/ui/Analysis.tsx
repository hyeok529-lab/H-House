import { useMemo, useState } from 'react';
import type { AnalysisResult, CandidateResult, Category } from '../analysis/candidates';
import { CAT_LABEL, analyze, specsToBridges, specsToFaults } from '../analysis/candidates';
import { selectedDcr } from '../analysis/measure';
import type { Circuit } from '../model/topology';
import type { Project } from '../model/types';
import { PAIRS } from '../model/types';
import { KIND_LABEL, fmt } from '../model/units';
import { Hint, Status, Term } from './common';

type Upd = (fn: (p: Project) => void) => void;

export function useAnalysis(p: Project, c: Circuit | null): AnalysisResult | null {
  const key = JSON.stringify([p.motor, p.dcr, p.dcrSelected, p.lcr, p.gauss, p.settings, p.combo]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (c ? analyze(p, c) : null), [key, c]);
}

export function Analysis({ p, upd, circuit, res, goSim }: { p: Project; upd: Upd; circuit: Circuit | null; res: AnalysisResult | null; goSim: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const [cat, setCat] = useState<Category | 'all'>('all');
  if (!circuit || !res) return <section className="card alert bad">모터 구조 오류를 먼저 고치십시오 (1단계).</section>;
  const ret = selectedDcr(p, 'returned');
  const list = res.candidates.filter((x) => cat === 'all' || x.cat === cat);
  const shown = showAll ? list : list.slice(0, 6);
  const plain = (t: string) => t.replace(/\s*\([^()]*역산\)/, ' (값은 조합에서 역산)');
  const options = res.candidates
    .flatMap((x) => [{ id: x.id, title: plain(x.title), loc: x.location[0] }, ...x.equivalents.map((e) => ({ id: e.id, title: plain(e.title), loc: e.location[0] }))])
    .filter((x) => x.id !== 'normal');
  const toSim = (r: CandidateResult) => {
    upd((d) => {
      d.sim.faults = specsToFaults(circuit, r.specs) as Project['sim']['faults'];
      d.sim.bridges = specsToBridges(r.specs);
    });
    goSim();
  };
  return (
    <div className="stack">
      <section className="card">
        <h2>3. 예상 고장 위치 분석</h2>
        <Hint>
          회수품 측정값을 정상 모델과 고장 모델에 대조합니다. 순위는 <b>허용오차를 벗어난 항목 수</b> → 편차 크기 순이며, 확률이 아닙니다. 외부 단자에서 같은 결과를 내는 위치는 하나로 묶고 “현재 측정으로 구분 불가”로 표시합니다. 특정
          납땜점의 <Term t="냉납" />은 측정만으로 확정하지 않습니다.
        </Hint>
        <table className="tbl cmp">
          <thead>
            <tr>
              <th>회수품 DCR (비교 사용 값)</th>
              {PAIRS.map((x) => (
                <th key={x.key} className="n">
                  {x.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>실측</td>
              {PAIRS.map((x) => (
                <td key={x.key} className="n">
                  {ret[x.key].parsed.kind === 'value' ? `${fmt(ret[x.key].parsed.v)} Ω` : KIND_LABEL[ret[x.key].parsed.kind]}
                </td>
              ))}
            </tr>
            <tr>
              <td>정상 모델 / 정상품 일치</td>
              {res.goodCheck.map((e) => (
                <td key={e.key} className="n">
                  {fmt(e.pred)} Ω <Status s={e.status} />
                </td>
              ))}
            </tr>
          </tbody>
        </table>
        {res.notes.map((n) => (
          <p key={n} className="alert warn">
            {n}
          </p>
        ))}
      </section>

      <section className="card">
        <h3>두 고장 조합 비교</h3>
        <Hint>단일 고장으로 설명이 부족하면 두 후보를 골라 함께 적용합니다. 연속값(접촉저항 증가량, 분기 저항)은 실측에 맞게 다시 <Term t="역산" />합니다.</Hint>
        <div className="row">
          {[0, 1].map((i) => (
            <select
              key={i}
              aria-label={`조합 후보 ${i + 1}`}
              className="grow"
              value={p.combo[i] ?? ''}
              onChange={(e) =>
                upd((d) => {
                  const c = [...d.combo];
                  c[i] = e.target.value;
                  d.combo = c.filter((x, j) => x || j < i);
                })
              }
            >
              <option value="">— 후보 {i + 1} 선택 —</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                  {o.loc && o.loc !== o.title ? ` [${o.loc}]` : ''}
                </option>
              ))}
            </select>
          ))}
          <button className="btn" onClick={() => upd((d) => void (d.combo = []))}>
            조합 지우기
          </button>
        </div>
        {res.combo ? <CandidateCard r={res.combo} rank={null} onSim={() => toSim(res.combo!)} /> : <p className="mute">두 후보를 모두 고르면 결과가 표시됩니다.</p>}
      </section>

      <section className="card">
        <div className="row between">
          <h3>단일 고장 후보</h3>
          <label>
            종류{' '}
            <select aria-label="후보 종류" value={cat} onChange={(e) => setCat(e.target.value as Category | 'all')}>
              <option value="all">전체</option>
              {(['normal', 'open', 'contact', 'bypass', 'partial', 'leak'] as Category[]).map((c) => (
                <option key={c} value={c}>
                  {CAT_LABEL[c]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div data-testid="candidates">
          {shown.map((r) => (
            <CandidateCard key={r.id} r={r} rank={res.candidates.indexOf(r) + 1} onSim={() => toSim(r)} />
          ))}
        </div>
        {list.length > 6 && (
          <button className="btn" onClick={() => setShowAll(!showAll)}>
            {showAll ? '상위 6개만 보기' : `나머지 ${list.length - 6}개 후보 보기`}
          </button>
        )}
      </section>
    </div>
  );
}

function List({ title, items, cls }: { title: string; items: string[]; cls: string }) {
  if (!items.length) return null;
  return (
    <div className={`ev ${cls}`}>
      <b>{title}</b>
      <ul>
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

export function CandidateCard({ r, rank, onSim }: { r: CandidateResult; rank: number | null; onSim?: () => void }) {
  const [open, setOpen] = useState(rank == null || rank <= 2);
  const fit =
    r.measured === 0 ? '비교할 실측 DCR 없음' : `DCR 허용오차 내 일치 ${r.matched}/${r.measured} · 최대 편차 ${Number.isFinite(r.maxNorm) ? r.maxNorm.toFixed(2) : '∞'}×허용오차 · 설명 안 되는 항목 ${r.contra}개`;
  return (
    <article className={`cand ${r.contra === 0 && r.measured ? 'good' : ''}`} data-testid="cand" data-cand={r.id}>
      <header onClick={() => setOpen(!open)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(!open)} aria-expanded={open}>
        {rank != null && <span className="rank">{rank}</span>}
        <span className={`badge cat-${r.cat}`}>{CAT_LABEL[r.cat]}</span>
        <span className="ctitle">{r.title}</span>
        {r.indistinguishable && <span className="badge warn">현재 측정으로 구분 불가</span>}
        <span className="fit">{fit}</span>
      </header>
      {open && (
        <div className="cbody">
          <table className="tbl cmp">
            <thead>
              <tr>
                <th>단자쌍</th>
                <th className="n">후보 모델 계산값</th>
                <th className="n">회수품 실측</th>
                <th className="n">차이</th>
                <th className="n">허용오차</th>
                <th>판정</th>
              </tr>
            </thead>
            <tbody>
              {r.pairs.map((e) => (
                <tr key={e.key}>
                  <td>{e.label}</td>
                  <td className="n">{fmt(e.pred)} Ω</td>
                  <td className="n">{e.meas.kind === 'value' || e.meas.kind === 'zero' ? `${fmt(e.meas.v)} Ω` : KIND_LABEL[e.meas.kind]}</td>
                  <td className="n">{e.diff == null ? '—' : e.diff === Infinity ? '∞' : `${e.diff >= 0 ? '+' : ''}${fmt(e.diff)} Ω`}</td>
                  <td className="n">{e.tol == null ? '—' : `±${fmt(e.tol)} Ω`}</td>
                  <td>
                    <Status s={e.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.fitted.length > 0 && <List title="역산 가정값 (실측이 아님)" items={r.fitted} cls="fitted" />}
          <List title="예상 위치 범위" items={r.location} cls="loc" />
          {r.indistinguishable && (
            <p className="alert warn">
              위 위치들은 외부 단자 DCR과 현재 가우스 측정에서 같은 결과를 냅니다 → <b>현재 측정으로 구분 불가</b>.
            </p>
          )}
          <List title="뒷받침하는 측정값" items={r.support} cls="sup" />
          <List title="이 후보로 설명되지 않는 측정값" items={r.unexplained} cls="unx" />
          <List title="값이 없거나 조건이 다른 항목" items={r.conditions} cls="cond" />
          <List title="후보를 구분하기 위해 추가로 필요한 측정" items={r.next} cls="next" />
          {onSim && (
            <button className="btn" onClick={onSim}>
              이 후보를 시뮬레이터에 적용
            </button>
          )}
        </div>
      )}
    </article>
  );
}
