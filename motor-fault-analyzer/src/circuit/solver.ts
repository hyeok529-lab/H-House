// DC 절점해석(노드 해석). 완전 단선(∞ Ω)은 요소 제거, 이상적 쇼트(0 Ω)는 노드 병합으로 처리해
// 특이행렬·수치 오차 없이 계산한다. 두 단자 사이에 시험 전류 I를 넣고, 나머지 단자는 외부 개방.

export interface DcElement {
  id: string;
  a: string;
  b: string;
  ohm: number; // Infinity = 단선, 0 = 이상 쇼트
}

export interface DcSolution {
  req: number; // 등가저항 (Ω). 경로 없음 = Infinity
  connected: boolean;
  current: number; // 주입 전류 (A)
  nodeV: Map<string, number>; // 전위 (V), 주입 경로와 분리된 노드는 NaN
  elI: Map<string, number>; // 요소 전류 a→b 방향 (A)
}

class UF {
  p = new Map<string, string>();
  find(x: string): string {
    let r = x;
    while (this.p.has(r) && this.p.get(r) !== r) r = this.p.get(r)!;
    let c = x;
    while (c !== r) {
      const n = this.p.get(c)!;
      this.p.set(c, r);
      c = n;
    }
    if (!this.p.has(r)) this.p.set(r, r);
    return r;
  }
  union(a: string, b: string) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.p.set(ra, rb);
  }
}

/** 가우스 소거 (부분 피벗). A는 n×n, b는 n */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-300) throw new Error('singular');
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      if (k === 0) continue;
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x;
}

export function solveDC(nodes: string[], els: DcElement[], plus: string, minus: string, current = 1): DcSolution {
  const uf = new UF();
  for (const n of nodes) uf.find(n);
  const zero = els.filter((e) => e.ohm === 0);
  const fin = els.filter((e) => e.ohm > 0 && Number.isFinite(e.ohm));
  for (const e of zero) uf.union(e.a, e.b);
  const S = (n: string) => uf.find(n);
  const sp = S(plus);
  const sm = S(minus);

  // 주입 단자에서 도달 가능한 슈퍼노드
  const adj = new Map<string, string[]>();
  for (const e of fin) {
    const a = S(e.a);
    const b = S(e.b);
    if (a === b) continue;
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  const comp = new Set<string>([sp]);
  const stack = [sp];
  while (stack.length) {
    const x = stack.pop()!;
    for (const y of adj.get(x) ?? []) if (!comp.has(y)) (comp.add(y), stack.push(y));
  }
  const nodeV = new Map<string, number>();
  const elI = new Map<string, number>();
  for (const e of els) elI.set(e.id, 0);
  const connected = comp.has(sm);
  if (!connected) {
    for (const n of nodes) nodeV.set(n, NaN);
    return { req: Infinity, connected: false, current, nodeV, elI };
  }
  const superV = new Map<string, number>();
  let req = 0;
  if (sp === sm) {
    for (const s of comp) superV.set(s, 0);
  } else {
    const list = [...comp].filter((s) => s !== sm);
    const idx = new Map(list.map((s, i) => [s, i]));
    const n = list.length;
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    const b = new Array(n).fill(0);
    for (const e of fin) {
      const a = S(e.a);
      const bb = S(e.b);
      if (a === bb || !comp.has(a)) continue;
      const g = 1 / e.ohm;
      const ia = idx.get(a);
      const ib = idx.get(bb);
      if (ia != null) A[ia][ia] += g;
      if (ib != null) A[ib][ib] += g;
      if (ia != null && ib != null) {
        A[ia][ib] -= g;
        A[ib][ia] -= g;
      }
    }
    b[idx.get(sp)!] = current;
    const x = solveLinear(A, b);
    list.forEach((s, i) => superV.set(s, x[i]));
    superV.set(sm, 0);
    req = superV.get(sp)! / current;
  }
  for (const n of nodes) nodeV.set(n, comp.has(S(n)) ? superV.get(S(n))! : NaN);
  // 저항 요소 전류
  const outflow = new Map<string, number>(); // 원래 노드 기준 저항 요소로 나가는 전류
  for (const e of fin) {
    const va = nodeV.get(e.a)!;
    const vb = nodeV.get(e.b)!;
    const i = Number.isFinite(va) && Number.isFinite(vb) ? (va - vb) / e.ohm : 0;
    elI.set(e.id, i);
    outflow.set(e.a, (outflow.get(e.a) ?? 0) + i);
    outflow.set(e.b, (outflow.get(e.b) ?? 0) - i);
  }
  // 0 Ω 요소 전류: 각 슈퍼노드 내부에서 KCL을 만족하는 흐름을 구함.
  // 0 Ω 병렬 루프는 물리적으로 분배가 정해지지 않으므로 균등 분배(최소 노름 해)로 표시한다.
  const groups = new Map<string, DcElement[]>();
  for (const e of zero) {
    const s = S(e.a);
    if (!comp.has(s)) continue;
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s)!.push(e);
  }
  for (const [, ze] of groups) {
    const mem = [...new Set(ze.flatMap((e) => [e.a, e.b]))];
    if (mem.length < 2) continue;
    const inj = mem.map((nd) => (nd === plus ? current : 0) - (nd === minus ? current : 0) - (outflow.get(nd) ?? 0));
    const id = new Map(mem.map((x, i) => [x, i]));
    const n = mem.length - 1; // 마지막 노드 접지
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    for (const e of ze) {
      const ia = id.get(e.a)!;
      const ib = id.get(e.b)!;
      if (ia === ib) continue;
      if (ia < n) A[ia][ia] += 1;
      if (ib < n) A[ib][ib] += 1;
      if (ia < n && ib < n) {
        A[ia][ib] -= 1;
        A[ib][ia] -= 1;
      }
    }
    let phi: number[] = [];
    try {
      phi = n ? solveLinear(A, inj.slice(0, n)) : [];
    } catch {
      phi = new Array(n).fill(0);
    }
    phi.push(0);
    for (const e of ze) elI.set(e.id, phi[id.get(e.a)!] - phi[id.get(e.b)!]);
  }
  for (const [k, v] of elI) if (Math.abs(v) < 1e-12 * Math.max(1, current)) elI.set(k, 0);
  return { req, connected, current, nodeV, elI };
}

/**
 * 세 단자 사이 등가저항을 한 번의 행렬 풀이로 계산 (저항거리: W 접지, X = L⁻¹ 이용).
 * R_UW = X_UU, R_VW = X_VV, R_UV = X_UU + X_VV − 2·X_UV. 연결이 끊긴 경우는 쌍별 계산으로 대체.
 */
export function threeTerminalR(nodes: string[], els: DcElement[], t: [string, string, string]): [number, number, number] {
  const uf = new UF();
  for (const n of nodes) uf.find(n);
  for (const e of els) if (e.ohm === 0) uf.union(e.a, e.b);
  const S = (n: string) => uf.find(n);
  const [su, sv, sw] = t.map(S);
  const idx = new Map<string, number>();
  const edges: [string, string, number][] = [];
  const adj = new Map<string, string[]>();
  for (const e of els) {
    if (!(e.ohm > 0 && Number.isFinite(e.ohm))) continue;
    const a = S(e.a);
    const b = S(e.b);
    if (a === b) continue;
    edges.push([a, b, 1 / e.ohm]);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const comp = new Set([sw]);
  const st = [sw];
  while (st.length) {
    const x = st.pop()!;
    for (const y of adj.get(x) ?? []) if (!comp.has(y)) (comp.add(y), st.push(y));
  }
  if (!comp.has(su) || !comp.has(sv) || su === sv || su === sw || sv === sw) {
    const r = (a: string, b: string) => solveDC(nodes, els, a, b, 1).req;
    return [r(t[0], t[1]), r(t[0], t[2]), r(t[1], t[2])];
  }
  for (const s of comp) if (s !== sw) idx.set(s, idx.size);
  const n = idx.size;
  const A = Array.from({ length: n }, () => new Float64Array(n + 2));
  for (const [a, b, g] of edges) {
    const ia = idx.get(a);
    const ib = idx.get(b);
    if (ia == null && ib == null) continue;
    if (!comp.has(a)) continue;
    if (ia != null) A[ia][ia] += g;
    if (ib != null) A[ib][ib] += g;
    if (ia != null && ib != null) {
      A[ia][ib] -= g;
      A[ib][ia] -= g;
    }
  }
  const iu = idx.get(su)!;
  const iv = idx.get(sv)!;
  A[iu][n] = 1;
  A[iv][n + 1] = 1;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    const pr = A[c];
    for (let r = c + 1; r < n; r++) {
      const row = A[r];
      const k = row[c] / pr[c];
      if (k === 0) continue;
      for (let j = c; j < n + 2; j++) row[j] -= k * pr[j];
    }
  }
  const X = [new Float64Array(n), new Float64Array(n)];
  for (let rhs = 0; rhs < 2; rhs++)
    for (let r = n - 1; r >= 0; r--) {
      let s2 = A[r][n + rhs];
      for (let j = r + 1; j < n; j++) s2 -= A[r][j] * X[rhs][j];
      X[rhs][r] = s2 / A[r][r];
    }
  const xuu = X[0][iu];
  const xvv = X[1][iv];
  const xuv = X[1][iu];
  return [Math.max(0, xuu + xvv - 2 * xuv), xuu, xvv];
}

// ---------------- AC (단순 RL 등가모델, 상호인덕턴스 무시) ----------------
export interface AcElement {
  id: string;
  a: string;
  b: string;
  r: number; // Ω (Infinity = 단선)
  l: number; // H
}
type C = [number, number];
const cdiv = (a: C, b: C): C => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};

/** 두 단자 사이 등가 임피던스 Z = Rs + jωLs. 경로 없으면 null */
export function solveACZ(nodes: string[], els: AcElement[], plus: string, minus: string, freq: number): { rs: number; ls: number } | null {
  const w = 2 * Math.PI * freq;
  const uf = new UF();
  for (const n of nodes) uf.find(n);
  const zs = els.filter((e) => Number.isFinite(e.r)).map((e) => ({ ...e, z: [e.r, w * e.l] as C }));
  for (const e of zs) if (e.z[0] === 0 && e.z[1] === 0) uf.union(e.a, e.b);
  const fin = zs.filter((e) => !(e.z[0] === 0 && e.z[1] === 0));
  const S = (n: string) => uf.find(n);
  const sp = S(plus);
  const sm = S(minus);
  if (sp === sm) return { rs: 0, ls: 0 };
  const adj = new Map<string, string[]>();
  for (const e of fin) {
    const a = S(e.a);
    const b = S(e.b);
    if (a === b) continue;
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const comp = new Set([sp]);
  const st = [sp];
  while (st.length) {
    const x = st.pop()!;
    for (const y of adj.get(x) ?? []) if (!comp.has(y)) (comp.add(y), st.push(y));
  }
  if (!comp.has(sm)) return null;
  const list = [...comp].filter((s) => s !== sm);
  const idx = new Map(list.map((s, i) => [s, i]));
  const n = list.length;
  // 복소수 → 2n 실수 시스템
  const A = Array.from({ length: 2 * n }, () => new Array(2 * n).fill(0));
  const b = new Array(2 * n).fill(0);
  const add = (i: number, j: number, y: C) => {
    A[i][j] += y[0];
    A[i][j + n] -= y[1];
    A[i + n][j] += y[1];
    A[i + n][j + n] += y[0];
  };
  for (const e of fin) {
    const a = S(e.a);
    const bb = S(e.b);
    if (a === bb || !comp.has(a)) continue;
    const y = cdiv([1, 0], e.z);
    const ia = idx.get(a);
    const ib = idx.get(bb);
    if (ia != null) add(ia, ia, y);
    if (ib != null) add(ib, ib, y);
    if (ia != null && ib != null) {
      add(ia, ib, [-y[0], -y[1]]);
      add(ib, ia, [-y[0], -y[1]]);
    }
  }
  b[idx.get(sp)!] = 1;
  const x = solveLinear(A, b);
  const i = idx.get(sp)!;
  return { rs: x[i], ls: w > 0 ? x[i + n] / w : 0 };
}
