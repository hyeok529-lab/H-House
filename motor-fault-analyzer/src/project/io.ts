// 프로젝트 JSON 저장·불러오기 (브라우저 안에서만 처리, 서버 전송 없음)
import type { Project } from '../model/types';
import { DEFAULT_SETTINGS, newProject } from './sample';

export function serialize(p: Project): string {
  return JSON.stringify({ ...p, savedAt: new Date().toISOString() }, null, 2);
}

export function parseProject(text: string): { project?: Project; error?: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: 'JSON 형식이 아닙니다.' };
  }
  if (!raw || typeof raw !== 'object') return { error: '프로젝트 객체가 아닙니다.' };
  const o = raw as Partial<Project> & { format?: string };
  if (o.format !== 'motor-fault-analyzer') return { error: '이 앱에서 저장한 프로젝트 파일이 아닙니다 (format 불일치).' };
  if (o.version !== 1) return { error: `지원하지 않는 버전입니다: ${String(o.version)}` };
  if (!o.motor || !Array.isArray(o.motor.coils)) return { error: '모터 구조(motor.coils)가 없습니다.' };
  const base = newProject();
  const project: Project = {
    ...base,
    ...o,
    settings: { ...DEFAULT_SETTINGS, ...(o.settings ?? {}) },
    sim: { ...base.sim, ...(o.sim ?? {}), faults: o.sim?.faults ?? {}, bridges: o.sim?.bridges ?? [] },
    dcr: o.dcr ?? [],
    lcr: o.lcr ?? [],
    gauss: o.gauss ?? [],
    dcrSelected: o.dcrSelected ?? {},
    combo: o.combo ?? [],
    memo: o.memo ?? '',
  } as Project;
  delete (project as Project & { savedAt?: string }).savedAt;
  return { project };
}

/** 파일 다운로드 (로컬 저장) */
export function downloadProject(p: Project) {
  const blob = new Blob([serialize(p)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${(p.motor.name || 'motor').replace(/[\\/:*?"<>|]/g, '_')}-project.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const LS_KEY = 'motor-fault-analyzer.autosave';
export function autosave(p: Project) {
  try {
    localStorage.setItem(LS_KEY, serialize(p));
  } catch {
    /* 저장 공간 없음 등은 무시 */
  }
}
export function loadAutosave(): Project | null {
  try {
    const t = localStorage.getItem(LS_KEY);
    return t ? (parseProject(t).project ?? null) : null;
  } catch {
    return null;
  }
}
