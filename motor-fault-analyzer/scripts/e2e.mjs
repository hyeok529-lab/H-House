// 브라우저 E2E: vite preview 로 빌드 결과를 띄우고 실제 클릭으로 검증한다.
// 사용: npm run build && npm run e2e   (SHOT_DIR 환경변수로 스크린샷 폴더 지정 가능)
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = await import('playwright'));
}
const PORT = 4179;
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOT_DIR || 'test-results';
mkdirSync(SHOTS, { recursive: true });

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'pipe' });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('preview server timeout')), 20000);
  server.stdout.on('data', (d) => String(d).includes(String(PORT)) && (clearTimeout(t), res()));
  server.stderr.on('data', (d) => /error/i.test(String(d)) && (clearTimeout(t), rej(new Error(String(d)))));
});

let fails = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '✓' : '✗'} ${msg}`);
  if (!cond) fails++;
};

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  const external = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('request', (r) => !r.url().startsWith(BASE) && !r.url().startsWith('data:') && !r.url().startsWith('blob:') && external.push(r.url()));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE);
  const txt = (sel) => page.locator(sel).innerText();

  // ---- 1단계: 구조 ----
  ok((await txt('[data-testid=project-name]')) === 'C400A', '첫 실행 시 C400A 샘플 로드');
  ok((await txt('[data-testid=motor-summary]')).includes('U·V·W 각 8개, 총 24개'), '8개 × 3상 = 24개, 4그룹 × 2직렬');
  await page.click('.coil-box[data-coil=U1]');
  ok((await page.locator('.el.hl[data-el="U1.w"]').count()) === 1, '배치도 U1 클릭 → 결선도 U1 권선 강조');
  ok((await page.locator('.el.hl[data-el="G1U.J1"]').count()) === 1, 'U1 클릭 → 연결 납땜부(U1–U2)도 강조');
  await page.fill('input[aria-label="병렬 Y그룹 수"]', '3');
  ok((await txt('[data-testid=motor-errors]')).includes('8개 ≠ 그룹당 직렬 2개 × Y그룹 3개 = 6개'), '개수 불일치 시 어떤 값이 안 맞는지 표시');
  await page.fill('input[aria-label="병렬 Y그룹 수"]', '4');
  ok((await page.locator('[data-testid=motor-errors]').count()) === 0, '값 복구 후 오류 사라짐');
  await page.screenshot({ path: path.join(SHOTS, '1-setup.png'), fullPage: true });

  // ---- 2단계: 측정값 ----
  await page.click('[data-testid=step-2]');
  const cmp = await txt('[data-testid=dcr-compare]');
  ok(cmp.includes('4.800 Ω') && cmp.includes('3.400 Ω') && cmp.includes('3.900 Ω'), 'DCR 정상품·회수품 나란히 표시');
  const rowsBefore = await page.locator('[data-testid=dcr-table] tbody tr').count();
  await page.click('text=+ 회수품 3쌍');
  const target = `[data-testid=dcr-table] tbody tr:nth-child(${rowsBefore + 1}) input[aria-label$="DCR"]`;
  await page.locator(target).evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', '4.81\tΩ\t멀티미터A\t23\n4.69\tΩ\t멀티미터A\t23\n3.41\tΩ\t멀티미터A\t23\n');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  const pasted = await page.locator('[data-testid=dcr-table] tbody tr').nth(rowsBefore + 2).locator('input[aria-label$="DCR"]').inputValue();
  const instr = await page.locator('[data-testid=dcr-table] tbody tr').nth(rowsBefore + 2).locator('input[aria-label="계측기"]').inputValue();
  ok(pasted === '3.41' && instr === '멀티미터A', '엑셀 여러 셀 붙여넣기 (값·계측기 열 채움)');
  ok((await txt('[data-testid=dcr-compare]')).includes('4.800 Ω'), '반복 측정 추가 후에도 비교 사용 값(4.80) 유지');
  ok((await page.locator('[data-testid=lcr-table] td.warn-txt').count()) === 0, 'C400A LCR Q 검산 일치 (경고 없음)');
  await page.click('button[role=tab]:has-text("회수품 V(+)–W(−)")');
  ok((await txt('[data-testid=gauss-compare-banner]')).includes('조건 동일'), '가우스: 같은 조건 정상품 시험 자동 매칭');
  ok((await txt('[data-testid=gauss-table]')).includes('빈칸 (미확보)'), '정상품 원표 미확보 칸은 비워 둠');
  await page.screenshot({ path: path.join(SHOTS, '2-measure.png'), fullPage: true });
  // 붙여넣은 반복 측정 삭제 (뒤 검증과 독립)
  for (let i = 0; i < 3; i++) await page.locator('[data-testid=dcr-table] tbody tr').last().locator('button:has-text("삭제")').click();

  // ---- 3단계: 분석 ----
  await page.click('[data-testid=step-3]');
  await page.waitForSelector('[data-testid=cand]');
  const first = await page.locator('[data-testid=candidates] [data-testid=cand]').first().innerText();
  ok(first.includes('G1 U') && first.includes('U1–U2 공통 전류 경로'), `1순위 후보 = G1 U 분기 단선 (U1–U2 공통 경로)`);
  ok(first.includes('현재 측정으로 구분 불가'), 'U1 납땜·리드선 등 → "현재 측정으로 구분 불가"');
  ok(first.includes('U1 리드선(단자측)') && first.includes('U2 리드선(중성점측)'), '위치 범위에 U1/U2 리드선·납땜부 나열');
  const all = await txt('main');
  ok(!/확률\s*[:=]?\s*\d|\d+(\.\d+)?\s*%\s*(확률|가능)/.test(all), '근거 없는 확률 수치 표기 없음');
  ok(/V–W 사이 병렬 저항 ≈ 26\.5\d Ω/.test(all) && all.includes('역산한 가정값'), '조합(G1 U 단선 + V–W 누설): 누설 26.5 Ω 역산 가정값 표시');
  ok(all.includes('코일 감도 일치 8/8개') && all.includes('V1 55 G'), 'U(+)–W(−) 재측정 V1 55 G 반영, 코일 감도 비교 표시');
  ok(/역산한 병렬 요소 ≈ 22\.19/.test(all), 'LCR에서 역산한 V–W 병렬 요소 22.19 Ω 표시');
  ok(all.includes('모델이 대칭이라 실측 비대칭을 설명하지 못함'), '4.75/4.75 모델이 4.80/4.70 비대칭 설명 못함 표시');
  await page.screenshot({ path: path.join(SHOTS, '3-analysis.png'), fullPage: true });
  // 조합 후보 → 시뮬레이터 적용 (누설 브리지 포함)
  await page.locator('section:has(h3:has-text("두 고장 조합 비교")) button:has-text("이 후보를 시뮬레이터에 적용")').click();
  {
    const d = await Promise.all(['UV', 'UW', 'VW'].map((k) => txt(`[data-testid=dcr-mod-${k}]`)));
    ok(d.join('/') === '4.750 Ω/4.750 Ω/3.400 Ω', `조합 시뮬레이터 적용 → 4.75/4.75/3.40 (${d.join('/')})`);
    ok((await txt('[data-testid=active-faults]')).includes('우회 경로'), '누설 저항이 시뮬레이터 우회 경로로 들어감');
  }

  // ---- 4단계: 시뮬레이터 (완료 조건) ----
  await page.click('[data-testid=step-4]');
  const reset = page.locator('button:has-text("모두 원래 상태로 복구")');
  if (await reset.isEnabled()) await reset.click();
  const dcr = async () => Promise.all(['UV', 'UW', 'VW'].map((k) => txt(`[data-testid=dcr-mod-${k}]`)));
  ok((await dcr()).join('/') === '3.900 Ω/3.900 Ω/3.900 Ω', '정상 모델 3.90/3.90/3.90');
  await page.click('[data-el="G1U.J1"]');
  await page.click('[data-testid=el-panel] button:has-text("완전 단선")');
  ok((await dcr()).join('/') === '4.875 Ω/4.875 Ω/3.900 Ω', 'G1 U 분기 연결부 단선 → 4.875/4.875/3.90 즉시 반영');
  const v = await Promise.all(['UV', 'UW', 'VW'].map((k) => txt(`[data-testid=dcr-verdict-${k}]`)));
  ok(v.every((x) => x.includes('추가 설명 필요')), `회수품 비교: U–V/U–W/V–W 모두 추가 설명 필요 (${v.join(', ')})`);
  ok((await txt('[data-testid=zero-paths]')).includes('G1 U 분기 (U1–U2)'), '전류 0 경로 표시: G1 U 분기');
  await page.click('[data-el="V1.w"]');
  await page.click('[data-testid=el-panel] button:has-text("코일 양단 점퍼")');
  ok((await dcr()).join('/') === '4.800 Ω/4.800 Ω/3.600 Ω', '+ V1 전체 우회 → 4.80/4.80/3.60');
  const v2 = await Promise.all(['UV', 'UW', 'VW'].map((k) => txt(`[data-testid=dcr-verdict-${k}]`)));
  ok(v2[0].includes('일치') && v2[1].includes('추가 설명 필요') && v2[2].includes('추가 설명 필요'), `U–V 일치, U–W·V–W 추가 설명 필요 (${v2.join(', ')})`);
  // 우회 경로 추가
  await page.click('[data-testid=bridge-mode]');
  await page.click('[data-node="G2V.1"]');
  await page.click('[data-node="G2W.1"]');
  await page.fill('input[aria-label="우회 저항"]', '5');
  await page.click('[data-testid=bridge-add]');
  ok((await txt('[data-testid=active-faults]')).includes('우회 경로'), '두 지점 사이 우회 경로(5 Ω) 추가');
  const withBridge = await dcr();
  ok(withBridge[2] !== '3.600 Ω', `우회 경로가 V–W DCR을 바꿈 (${withBridge[2]})`);
  await page.locator('[data-testid=active-faults] li:has-text("우회 경로") button').click();
  ok((await dcr()).join('/') === '4.800 Ω/4.800 Ω/3.600 Ω', '우회 경로 삭제 → 원래 값 복귀');
  await page.screenshot({ path: path.join(SHOTS, '4-sim.png'), fullPage: true });

  // ---- 저장 → 다른 프로젝트 → 다시 열기 ----
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid=save]')]);
  const file = path.join(SHOTS, 'saved-project.json');
  await dl.saveAs(file);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  ok(saved.sim.faults['G1U.J1']?.kind === 'open' && saved.sim.faults['V1.w']?.kind === 'bypass', '저장 JSON에 가상 고장 상태 포함');
  ok(saved.dcr.find((d) => d.sample === 'returned' && d.pair === 'UV').value.text === '4.80', '저장 JSON에 원측정값 텍스트 보존 ("4.80")');
  await page.click('text=새 프로젝트');
  ok((await txt('[data-testid=project-name]')) === '새 모터', '새 프로젝트로 전환');
  await page.setInputFiles('[data-testid=file-input]', file);
  await page.waitForSelector('[data-testid=toast]');
  ok((await txt('[data-testid=project-name]')) === 'C400A', '저장 파일 다시 열기 → C400A 복원');
  await page.click('[data-testid=step-4]');
  ok((await dcr()).join('/') === '4.800 Ω/4.800 Ω/3.600 Ω', '다시 연 프로젝트의 시뮬레이션 상태 복원');

  ok(errors.length === 0, `콘솔 오류 없음 ${errors.length ? errors.join(' | ') : ''}`);
  ok(external.length === 0, `외부 서버 요청 없음 ${external.join(', ')}`);

  // 좁은 화면
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(BASE);
  const sw = await m.evaluate(() => document.documentElement.scrollWidth);
  ok(sw <= 392, `모바일 폭 390px에서 페이지 가로 넘침 없음 (scrollWidth ${sw})`);
} finally {
  await browser.close();
  server.kill();
}
console.log(fails ? `\n실패 ${fails}건` : '\nE2E 전체 통과');
process.exit(fails ? 1 : 0);
