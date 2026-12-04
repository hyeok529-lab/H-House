import { describe, expect, it } from 'vitest';
import { buildCircuit, validateMotor } from '../model/topology';
import { parseQ, parseText } from '../model/units';
import { parseProject, serialize } from '../project/io';
import { c400aProject, makeMotor } from '../project/sample';
import { analyze, specsToBridges } from './candidates';
import { parseLcr } from './measure';

describe('단위·값 구분', () => {
  it('미측정 / 실측 0 / 범위 초과 / 범위값 구분', () => {
    expect(parseText('').kind).toBe('missing');
    expect(parseText('0').kind).toBe('zero');
    expect(parseText('OL').kind).toBe('over');
    expect(parseText('>40M').kind).toBe('over');
    const r = parseText('140~160');
    expect(r.v).toBe(150);
    expect(r.lo).toBe(140);
    expect(parseText('abc').kind).toBe('invalid');
  });
  it('단위 변환은 계산 시에만, 원문 보존', () => {
    const qq = { text: '21.54', unit: 'mH' };
    expect(parseQ(qq, 'L').v).toBeCloseTo(0.02154, 12);
    expect(qq.text).toBe('21.54');
    expect(parseQ({ text: '1.2', unit: 'kΩ' }, 'R').v).toBeCloseTo(1200, 9);
    expect(parseQ({ text: '548.1', unit: 'µH' }, 'L').v).toBeCloseTo(0.0005481, 12);
  });
});

describe('LCR Q 검산', () => {
  it('C400A 정상품·회수품 Q 일치 (직렬 Q = 2πfLs/Rs)', () => {
    const p = c400aProject();
    for (const r of p.lcr) {
      const l = parseLcr(r, p.settings);
      expect(l.qMismatch).toBe(false);
    }
  });
  it('불일치 시 경고하고 원측정값 보존', () => {
    const p = c400aProject();
    const r = { ...p.lcr[0], q: '30' };
    const l = parseLcr(r, p.settings);
    expect(l.qMismatch).toBe(true);
    expect(r.q).toBe('30');
  });
});

describe('구조 검증', () => {
  it('8 = 2 × 4 → 24개 코일, 오류 없음', () => {
    const m = makeMotor('t', 8, 2, 4, 3.9);
    expect(m.coils.length).toBe(24);
    expect(validateMotor(m)).toEqual([]);
  });
  it('개수 불일치 시 어떤 값이 맞지 않는지 알려줌', () => {
    const m = { ...makeMotor('t', 8, 2, 4, 3.9), groups: 3 };
    expect(validateMotor(m).join('\n')).toContain('상별 총 코일 수 8개 ≠ 그룹당 직렬 2개 × Y그룹 3개 = 6개');
  });
});

describe('C400A 고장 후보 분석', () => {
  const p = c400aProject();
  const c = buildCircuit(p.motor);
  const res = analyze(p, c);

  it('G1 U 분기 단선: U1 납땜·U1/U2 리드선 등은 "구분 불가"로 한 묶음', () => {
    const g = res.candidates.find((x) => x.cat === 'open' && x.title.includes('G1 U'))!;
    expect(g).toBeTruthy();
    expect(g.indistinguishable).toBe(true);
    expect(g.title).toContain('U1–U2 공통 전류 경로');
    expect(g.location).toEqual(expect.arrayContaining(['U1 리드선(단자측)', 'U2 리드선(중성점측)', 'G1 U 단자측 납땜', 'U1–U2 연결 납땜']));
    // 가우스(U1·U2 = 0 G)로 G1 U 분기는 다른 그룹 U 분기와 구분됨
    expect(g.support.join(' ')).toContain('U1, U2');
    expect(g.pairs.map((e) => e.pred.toFixed(3))).toEqual(['4.875', '4.875', '3.900']);
  });

  it('다른 그룹 U 분기 단선은 가우스 패턴과 모순', () => {
    const g2 = res.candidates.find((x) => x.cat === 'open' && x.title.includes('G2 U'))!;
    expect(g2.contra).toBeGreaterThan(0);
    const g1 = res.candidates.find((x) => x.cat === 'open' && x.title.includes('G1 U'))!;
    expect(res.candidates.indexOf(g1)).toBeLessThan(res.candidates.indexOf(g2));
  });

  it('정상 후보는 실측과 불일치로 표시', () => {
    const n = res.candidates.find((x) => x.cat === 'normal')!;
    expect(n.matched).toBe(0);
    expect(n.unexplained.length).toBeGreaterThan(0);
  });

  it('조합(G1 U 단선 + G1 V 분기 저항 감소): V–W 경로 9.82 Ω 역산, 4.75 모델은 4.80/4.70 비대칭 설명 못함', () => {
    const q = c400aProject();
    q.combo = ['open:G1U.J1', 'partial:G1V'];
    const cb = analyze(q, c).combo!;
    expect(cb).toBeTruthy();
    expect(cb.pairs[0].pred).toBeCloseTo(4.75, 2);
    expect(cb.pairs[1].pred).toBeCloseTo(4.75, 2);
    expect(cb.pairs[2].pred).toBeCloseTo(3.4, 2);
    expect(cb.fitted.join(' ')).toMatch(/V–W 직렬 경로 ≈ 9\.8[12] Ω .*역산한 가정값/);
    expect(cb.unexplained.join(' ')).toContain('모델이 대칭이라 실측 비대칭을 설명하지 못함');
    expect(cb.pairs[2].status).toBe('match');
  });

  it('LCR Ls 급감은 단선 후보로 설명 불가 + 수치 예측 보류', () => {
    const g = res.candidates.find((x) => x.cat === 'open' && x.title.includes('G1 U'))!;
    expect(g.unexplained.join(' ')).toContain('수치 예측 보류');
  });

  it('U(+)–W(−) 1 A 재측정 V1 55 G·W1 60 G: G1 V 분기 저항 감소 조합은 V1 코일 감도 불일치', () => {
    const q = c400aProject();
    q.combo = ['open:G1U.J1', 'partial:G1V'];
    const cb = analyze(q, c).combo!;
    const u = cb.unexplained.join(' ');
    expect(u).toMatch(/U\(\+\)–W\(−\) 시험: 코일 감도.*V1 55 G ÷ 모델 0\.173 A/);
    expect(u).toMatch(/V\(\+\)–W\(−\) 시험: 코일 감도/);
  });

  it('G1 U 단선 단독: U–W 시험 코일 감도 8/8 일치 (V1·W1 모델 0.125 A)', () => {
    const g = res.candidates.find((x) => x.cat === 'open' && x.title.includes('G1 U'))!;
    expect(g.support.join(' ')).toContain('U(+)–W(−) 시험: 코일 감도 일치 8/8개');
  });

  it('조합(G1 U 단선 + V–W 누설): 26.52 Ω 역산, 가우스 감도 모두 일치, LCR 역산 병렬 요소 22.19 Ω(순저항)', () => {
    const cb = res.combo!;
    expect(cb.cat).toBe('combo');
    expect(cb.specs.map((x) => x.kind)).toEqual(['open', 'leak']);
    expect(cb.specs[1].param!).toBeCloseTo(26.52, 1);
    expect(cb.pairs.map((e) => e.pred.toFixed(2))).toEqual(['4.75', '4.75', '3.40']);
    const u = cb.unexplained.join(' ');
    expect(u).not.toContain('코일 감도');
    expect(cb.support.join(' ')).toContain('U(+)–W(−) 시험: 코일 감도 일치 8/8개');
    expect(cb.support.join(' ')).toContain('V(+)–W(−) 시험: 코일 감도 일치 16/16개');
    expect(u).toMatch(/역산한 병렬 요소 ≈ 22\.19 − j0\.01 Ω \(거의 순저항/);
    expect(u).toContain('모델이 대칭이라 실측 비대칭을 설명하지 못함'); // 4.80/4.70 비대칭은 여전히 미해결
    expect(cb.next.join(' ')).toContain('커넥터·외부 케이블을 모터에서 분리');
    expect(specsToBridges(cb.specs)).toEqual([{ id: 'leak-VW', nodeA: 'V*', nodeB: 'W*', ohm: cb.specs[1].param }]);
  });

  it('단독 누설 후보는 U1·U2 0 G를 설명 못함', () => {
    const l = res.candidates.find((x) => x.cat === 'leak' && x.title.startsWith('V–W'))!;
    expect(l.unexplained.join(' ')).toMatch(/실측 0 G인데 모델은 전류가 흐름 — U1/);
  });

  it('확률(%) 표기 없음', () => {
    const all = res.candidates.flatMap((x) => [x.title, ...x.support, ...x.unexplained]).join(' ');
    expect(all).not.toMatch(/확률|가능성 \d+%/);
  });
});

describe('프로젝트 저장·다시 열기', () => {
  it('직렬화 → 파싱 → 동일 내용', () => {
    const p = c400aProject();
    p.sim.faults['G1U.J1'] = { kind: 'open' };
    const back = parseProject(serialize(p)).project!;
    expect(back).toEqual(p);
  });
  it('잘못된 파일 거부', () => {
    expect(parseProject('{"a":1}').error).toBeTruthy();
    expect(parseProject('not json').error).toBeTruthy();
  });
});
