import { useEffect, useMemo, useRef, useState } from 'react';
import { blockingErrors, buildCircuit } from '../model/topology';
import type { Project } from '../model/types';
import { autosave, downloadProject, loadAutosave, parseProject } from '../project/io';
import { c400aProject, newProject } from '../project/sample';
import { Analysis, useAnalysis } from './Analysis';
import { Measurements } from './Measurements';
import { MotorSetup } from './MotorSetup';
import { Simulator } from './Simulator';

const STEPS = ['모터 구조 설정', '정상품·회수품 측정값 입력', '예상 고장 위치 분석', '가상 고장 시뮬레이션'];

export function App() {
  const [p, setP] = useState<Project>(() => loadAutosave() ?? c400aProject());
  const [step, setStep] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; bad?: boolean } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const upd = (fn: (d: Project) => void) =>
    setP((prev) => {
      const d = structuredClone(prev);
      fn(d);
      return d;
    });
  useEffect(() => {
    const t = setTimeout(() => autosave(p), 400);
    return () => clearTimeout(t);
  }, [p]);
  const motorKey = JSON.stringify(p.motor);
  const circuit = useMemo(() => (blockingErrors(p.motor).length ? null : buildCircuit(p.motor)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [motorKey]);
  const res = useAnalysis(p, step === 2 ? circuit : null);
  const open = (proj: Project, text: string) => {
    setP(proj);
    setSel(null);
    setMsg({ t: text });
  };
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>3상 리니어 모터 고장 분석</h1>
          <span className="mute">
            프로젝트: <b data-testid="project-name">{p.motor.name}</b> · 모든 계산은 이 브라우저 안에서만 실행되며 측정 데이터는 외부로 전송되지 않습니다.
          </span>
        </div>
        <div className="row">
          <button className="btn" onClick={() => confirmReplace() && open(newProject(), '새 프로젝트를 만들었습니다.')}>
            새 프로젝트
          </button>
          <button className="btn" data-testid="load-sample" onClick={() => confirmReplace() && open(c400aProject(), 'C400A 샘플을 열었습니다.')}>
            C400A 샘플 열기
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            프로젝트 열기 (JSON)
          </button>
          <button className="btn primary" data-testid="save" onClick={() => (downloadProject(p), setMsg({ t: 'JSON 파일로 저장했습니다 (브라우저 다운로드 폴더).' }))}>
            프로젝트 저장 (JSON)
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="file-input"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const r = parseProject(await f.text());
              if (r.project) open(r.project, `“${f.name}”을(를) 열었습니다.`);
              else setMsg({ t: `열 수 없음: ${r.error}`, bad: true });
            }}
          />
        </div>
      </header>
      {msg && (
        <p className={`alert ${msg.bad ? 'bad' : 'ok'} toast`} role="status" data-testid="toast">
          {msg.t}{' '}
          <button className="link" onClick={() => setMsg(null)}>
            닫기
          </button>
        </p>
      )}
      <nav className="steps" aria-label="작업 단계">
        {STEPS.map((s, i) => (
          <button key={s} className={`step ${step === i ? 'on' : ''}`} aria-current={step === i ? 'step' : undefined} onClick={() => setStep(i)} data-testid={`step-${i + 1}`}>
            <span className="sn">{i + 1}</span> {s}
          </button>
        ))}
      </nav>
      <main>
        {step === 0 && <MotorSetup p={p} upd={upd} circuit={circuit} sel={sel} setSel={setSel} />}
        {step === 1 && <Measurements p={p} upd={upd} circuit={circuit} sel={sel} setSel={setSel} />}
        {step === 2 && <Analysis p={p} upd={upd} circuit={circuit} res={res} goSim={() => setStep(3)} />}
        {step === 3 && <Simulator p={p} upd={upd} circuit={circuit} sel={sel} setSel={setSel} />}
      </main>
      <footer className="mute small">
        단순화 가정: 코일 간 상호인덕턴스·철심 포화·온도 영향 무시. 분석 결과는 측정값과 모델의 일치 여부이며 고장을 확정하지 않습니다. 최종 확인은 분해·개별 측정으로 하십시오.
      </footer>
    </div>
  );
}

function confirmReplace(): boolean {
  return window.confirm('현재 프로젝트를 닫습니다. 저장하지 않은 변경은 자동저장본만 남습니다. 계속할까요?');
}
