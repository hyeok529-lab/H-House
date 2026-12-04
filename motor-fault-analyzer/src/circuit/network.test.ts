import { describe, expect, it } from 'vitest';
import { buildCircuit } from '../model/topology';
import { c400aProject } from '../project/sample';
import { buildNet, chainCurrents, inject, pairDcr, windingCurrents } from './network';
import { solveDC } from './solver';

const circ = () => buildCircuit(c400aProject().motor);

describe('solver 기본', () => {
  it('직렬·병렬', () => {
    const s = solveDC(['a', 'b', 'c'], [{ id: '1', a: 'a', b: 'b', ohm: 2 }, { id: '2', a: 'b', b: 'c', ohm: 3 }, { id: '3', a: 'a', b: 'c', ohm: 5 }], 'a', 'c', 1);
    expect(s.req).toBeCloseTo(2.5, 12);
    expect(s.elI.get('3')).toBeCloseTo(0.5, 12);
  });
  it('완전 단선 → ∞, 전류 0, 예외 없음', () => {
    const s = solveDC(['a', 'b', 'c'], [{ id: '1', a: 'a', b: 'b', ohm: Infinity }, { id: '2', a: 'b', b: 'c', ohm: 3 }], 'a', 'c', 1);
    expect(s.req).toBe(Infinity);
    expect(s.elI.get('2')).toBe(0);
  });
  it('이상 쇼트(0 Ω) → 노드 병합, 단자 직결이면 0 Ω', () => {
    const s = solveDC(['a', 'b'], [{ id: '1', a: 'a', b: 'b', ohm: 0 }, { id: '2', a: 'a', b: 'b', ohm: 4 }], 'a', 'b', 2);
    expect(s.req).toBe(0);
    expect(s.elI.get('1')).toBeCloseTo(2, 12);
    expect(s.elI.get('2')).toBe(0);
  });
  it('떠 있는 노드가 있어도 계산', () => {
    const s = solveDC(['a', 'b', 'x', 'y'], [{ id: '1', a: 'a', b: 'b', ohm: 1 }, { id: '2', a: 'x', b: 'y', ohm: 1 }], 'a', 'b', 1);
    expect(s.req).toBeCloseTo(1, 12);
    expect(Number.isNaN(s.nodeV.get('x'))).toBe(true);
  });
});

describe('C400A 시나리오 (U–V / U–W / V–W)', () => {
  it('정상 3.90 / 3.90 / 3.90', () => {
    const d = pairDcr(buildNet(circ()));
    expect(d.UV).toBeCloseTo(3.9, 9);
    expect(d.UW).toBeCloseTo(3.9, 9);
    expect(d.VW).toBeCloseTo(3.9, 9);
  });
  it('G1 U1–U2 분기 단선 4.875 / 4.875 / 3.90 — 분기 내 어느 요소를 끊어도 동일', () => {
    const c = circ();
    for (const id of c.chains.find((x) => x.id === 'G1U')!.elementIds) {
      const d = pairDcr(buildNet(c, { [id]: { kind: 'open' } }));
      expect(d.UV).toBeCloseTo(4.875, 9);
      expect(d.UW).toBeCloseTo(4.875, 9);
      expect(d.VW).toBeCloseTo(3.9, 9);
    }
  });
  it('단선 + 같은 그룹 V 또는 W 코일 1개 전체 우회 4.80 / 4.80 / 3.60', () => {
    for (const coil of ['V1', 'V2', 'W1', 'W2']) {
      const d = pairDcr(buildNet(circ(), { 'G1U.J1': { kind: 'open' }, [`${coil}.w`]: { kind: 'bypass', jumperOhm: 0 } }));
      expect(d.UV).toBeCloseTo(4.8, 9);
      expect(d.UW).toBeCloseTo(4.8, 9);
      expect(d.VW).toBeCloseTo(3.6, 9);
    }
  });
  it('단선 + G1 V–W 직렬 경로 9.82 Ω ≈ 4.75 / 4.75 / 3.40', () => {
    // V–W 경로 = V분기 + W분기 = 9.82 → V 코일 2개를 (9.82-7.8)/2 씩
    const r = (9.82 - 7.8) / 2;
    const d = pairDcr(buildNet(circ(), { 'G1U.J1': { kind: 'open' }, 'V1.w': { kind: 'partial', remainOhm: r }, 'V2.w': { kind: 'partial', remainOhm: r } }));
    expect(d.UV).toBeCloseTo(4.75, 2);
    expect(d.UW).toBeCloseTo(4.75, 2);
    expect(d.VW).toBeCloseTo(3.4, 2);
  });
  it('코일 우회 시 우회된 권선 전류 0, 점퍼로 전류 흐름', () => {
    const c = circ();
    const sol = inject(buildNet(c, { 'V1.w': { kind: 'bypass', jumperOhm: 0 } }), 'V', 'W', 1);
    const wc = windingCurrents(c, sol);
    expect(wc.get('V1')).toBe(0);
    expect(Math.abs(wc.get('V2')!)).toBeGreaterThan(0.25);
    expect(sol.elI.get('V1.w#jumper')).toBeCloseTo(wc.get('V2')!, 9);
  });
  it('단선 분기 전류 0, 나머지 분기 KCL 합 = 주입전류', () => {
    const c = circ();
    const sol = inject(buildNet(c, { 'G1U.J1': { kind: 'open' } }), 'U', 'V', 1);
    const cc = chainCurrents(c, sol);
    expect(cc.get('G1U')).toBe(0);
    const sumU = ['G1U', 'G2U', 'G3U', 'G4U'].reduce((s, k) => s + cc.get(k)!, 0);
    expect(sumU).toBeCloseTo(1, 9);
  });
});

describe('3단자 한 번 풀이 = 쌍별 풀이', () => {
  it('여러 고장 상태에서 동일', () => {
    const c = circ();
    const cases = [{}, { 'G1U.J1': { kind: 'open' as const } }, { 'U.cable': { kind: 'open' as const } }, { 'V1.w': { kind: 'bypass' as const, jumperOhm: 0 }, 'G2W.J0': { kind: 'contact' as const, addOhm: 0.7 } }];
    for (const f of cases) {
      const net = buildNet(c, f);
      const d = pairDcr(net);
      expect(d.UV).toBeCloseTo(solveDC(net.nodes, net.els, 'U', 'V').req, 9);
      expect(d.UW).toBeCloseTo(solveDC(net.nodes, net.els, 'U', 'W').req, 9);
      expect(d.VW === solveDC(net.nodes, net.els, 'V', 'W').req || Math.abs(d.VW - solveDC(net.nodes, net.els, 'V', 'W').req) < 1e-9).toBe(true);
    }
  });
});
