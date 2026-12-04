// 전기 결선도 (자동 생성). 요소·노드 클릭, 고장 상태·전류 표시.
import type { KeyboardEvent } from 'react';
import type { Faults } from '../circuit/network';
import { bridgeElId, jumperId } from '../circuit/network';
import type { Circuit, CircuitElement } from '../model/topology';
import type { Bridge, MotorConfig, Phase } from '../model/types';
import { PHASES } from '../model/types';
import { fmt, fmtA } from '../model/units';

const CH_W = 96;
const GAP = 30;
const LEFT = 78;
const TOP = 100;
const BUS_Y: Record<Phase, number> = { U: 30, V: 50, W: 70 };
const H: Record<string, number> = { solder: 20, coilLead: 12, winding: 46 };
export const PHASE_COLOR: Record<Phase, string> = { U: '#c2410c', V: '#15803d', W: '#1d4ed8' };

export interface Layout {
  w: number;
  h: number;
  pos: Map<string, { x: number; y: number }>;
  seg: Map<string, { x: number; y1: number; y2: number }>;
  bottom: number;
}

export function layoutCircuit(c: Circuit, m: MotorConfig): Layout {
  const pos = new Map<string, { x: number; y: number }>();
  const seg = new Map<string, { x: number; y1: number; y2: number }>();
  const gw = 3 * CH_W + GAP;
  for (const p of PHASES) {
    pos.set(p, { x: 22, y: BUS_Y[p] });
    pos.set(`${p}*`, { x: LEFT - 16, y: BUS_Y[p] });
  }
  let bottom = TOP;
  for (const ch of c.chains) {
    const x = LEFT + (ch.group - 1) * gw + PHASES.indexOf(ch.phase) * CH_W + CH_W / 2;
    let y = TOP;
    ch.elementIds.forEach((id, i) => {
      const e = c.byId.get(id)!;
      if (i === 0) {
        seg.set(id, { x, y1: BUS_Y[ch.phase], y2: TOP });
        pos.set(e.b, { x, y: TOP });
        return;
      }
      const h = H[e.kind] ?? 16;
      seg.set(id, { x, y1: y, y2: y + h });
      y += h;
      if (e.b !== ch.neutral) pos.set(e.b, { x, y });
    });
    bottom = Math.max(bottom, y);
  }
  for (const n of c.neutrals) {
    const chs = c.chains.filter((x) => x.neutral === n);
    const xs = chs.map((ch) => seg.get(ch.elementIds[0])!.x);
    pos.set(n, { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: bottom });
  }
  return { w: LEFT + m.groups * gw + 10, h: bottom + 44, pos, seg, bottom };
}

function stateClass(e: CircuitElement, f: Faults): string {
  const s = f[e.id];
  return s ? `st-${s.kind}` : 'st-normal';
}

export interface SchematicProps {
  circuit: Circuit;
  motor: MotorConfig;
  faults?: Faults;
  bridges?: Bridge[];
  selected?: string | null;
  highlightCoil?: string | null;
  currents?: Map<string, number> | null;
  onElement?: (id: string) => void;
  nodeMode?: boolean;
  picked?: string[];
  onNode?: (n: string) => void;
}

export function Schematic({ circuit: c, motor: m, faults = {}, bridges = [], selected, highlightCoil, currents, onElement, nodeMode, picked = [], onNode }: SchematicProps) {
  const L = layoutCircuit(c, m);
  const press = (fn: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  };
  const hlIds = new Set<string>();
  if (highlightCoil) {
    for (const ch of c.chains) {
      const ids = ch.elementIds;
      ids.forEach((id, i) => {
        if (c.byId.get(id)?.coilId === highlightCoil) {
          hlIds.add(id);
          const prev = ids[i - 1];
          const next = ids[i + 1];
          if (prev && c.byId.get(prev)?.kind === 'solder') hlIds.add(prev);
          if (next && c.byId.get(next)?.kind === 'solder') hlIds.add(next);
        }
      });
    }
  }
  const zero = (id: string) => currents != null && Math.abs(currents.get(id) ?? 0) < 1e-9;
  const gw = 3 * CH_W + GAP;
  return (
    <div className="schem-wrap">
      <svg className="schem" width={L.w} height={L.h} viewBox={`0 0 ${L.w} ${L.h}`} role="img" aria-label="전기 결선도">
        {/* 그룹 배경 */}
        {Array.from({ length: m.groups }, (_, i) => (
          <g key={i}>
            <rect x={LEFT + i * gw - 6} y={86} width={3 * CH_W + 12} height={L.bottom - 70} rx={6} className="grp-bg" />
            <text x={LEFT + i * gw} y={L.h - 6} className="grp-lbl">
              Group {i + 1}
            </text>
          </g>
        ))}
        {/* 단자·버스 */}
        {PHASES.map((p) => {
          const lastX = Math.max(...c.chains.filter((x) => x.phase === p).map((ch) => L.seg.get(ch.elementIds[0])!.x));
          return (
            <g key={p}>
              <line x1={LEFT - 16} x2={lastX} y1={BUS_Y[p]} y2={BUS_Y[p]} stroke={PHASE_COLOR[p]} strokeWidth={2} />
              <circle cx={22} cy={BUS_Y[p]} r={9} fill={PHASE_COLOR[p]} />
              <text x={22} y={BUS_Y[p] + 4} textAnchor="middle" className="term-lbl">
                {p}
              </text>
            </g>
          );
        })}
        {c.elements.map((e) => {
          const cls = `el ${e.kind} ${stateClass(e, faults)} ${selected === e.id ? 'sel' : ''} ${hlIds.has(e.id) ? 'hl' : ''} ${zero(e.id) ? 'zero' : ''}`;
          const st = faults[e.id];
          const act = onElement ? { role: 'button', tabIndex: 0, onClick: () => onElement(e.id), onKeyDown: press(() => onElement(e.id)), 'aria-label': e.label, 'data-el': e.id } : { 'data-el': e.id };
          if (e.kind === 'cable') {
            const y = BUS_Y[e.phase];
            return (
              <g key={e.id} className={cls} {...act}>
                <title>{e.label}</title>
                <line x1={31} x2={LEFT - 16} y1={y} y2={y} className="hit" />
                <line x1={31} x2={LEFT - 16} y1={y} y2={y} className="wire" />
                {st?.kind === 'open' && <text x={(31 + LEFT - 16) / 2} y={y + 4} className="x-mark">×</text>}
              </g>
            );
          }
          const s = L.seg.get(e.id);
          if (!s) return null;
          const mid = (s.y1 + s.y2) / 2;
          const cur = currents?.get(e.id);
          return (
            <g key={e.id} className={cls} {...act}>
              <title>{`${e.label}${e.kind === 'winding' ? ` · ${e.baseOhm} Ω (${e.dcrSource})` : ''}`}</title>
              {e.kind === 'winding' ? (
                <>
                  <rect x={s.x - 18} y={s.y1} width={36} height={s.y2 - s.y1} className="hit" />
                  <rect x={s.x - 15} y={s.y1 + 2} width={30} height={s.y2 - s.y1 - 4} rx={4} className="coil" stroke={PHASE_COLOR[e.phase]} />
                  <text x={s.x} y={mid + 4} textAnchor="middle" className="coil-lbl">
                    {m.coils.find((x) => x.id === e.coilId)?.name}
                  </text>
                  {m.coils.find((x) => x.id === e.coilId)?.polarity === '-' && (
                    <text x={s.x + 11} y={s.y1 + 12} className="pol">−</text>
                  )}
                  {currents && (
                    <text x={s.x + 19} y={mid + 3} className="cur-lbl">
                      {fmtA(Math.abs(cur ?? 0))}
                    </text>
                  )}
                </>
              ) : (
                <>
                  <line x1={s.x} x2={s.x} y1={s.y1} y2={s.y2} className="hit" />
                  <line x1={s.x} x2={s.x} y1={s.y1} y2={s.y2} className="wire" />
                  {e.kind === 'solder' && <circle cx={s.x} cy={mid} r={5.5} className="joint" />}
                </>
              )}
              {st?.kind === 'open' && (
                <text x={s.x - 5} y={mid + 5} className="x-mark">
                  ×
                </text>
              )}
              {st?.kind === 'contact' && (
                <text x={s.x - 6} y={mid + 3} textAnchor="end" className="st-lbl">
                  +{st.addOhm}Ω
                </text>
              )}
              {st?.kind === 'bypass' && (
                <path d={`M${s.x} ${s.y1} h22 V${s.y2} h-22`} className={`jumper ${zero(jumperId(e.id)) ? 'zero' : ''}`} />
              )}
              {st?.kind === 'partial' && (
                <text x={s.x - 17} y={mid + 3} textAnchor="end" className="st-lbl">
                  {st.remainOhm}Ω
                </text>
              )}
              {st?.kind === 'turnShort' && (
                <text x={s.x - 17} y={mid + 3} textAnchor="end" className="st-lbl ts">
                  턴단락
                </text>
              )}
            </g>
          );
        })}
        {/* 중성점 */}
        {c.neutrals.map((n) => {
          const chs = c.chains.filter((x) => x.neutral === n);
          const xs = chs.map((ch) => L.seg.get(ch.elementIds[0])!.x);
          return (
            <g key={n}>
              <line x1={Math.min(...xs)} x2={Math.max(...xs)} y1={L.bottom} y2={L.bottom} className="nbar" />
              <text x={Math.max(...xs) + 6} y={L.bottom + 4} className="n-lbl">
                {n}
              </text>
            </g>
          );
        })}
        {bridges.map((b) => {
          const a = L.pos.get(b.nodeA);
          const z = L.pos.get(b.nodeB);
          if (!a || !z) return null;
          const cx = (a.x + z.x) / 2 + 30;
          const cy = (a.y + z.y) / 2;
          const cur = currents?.get(bridgeElId(b));
          return (
            <g key={b.id} className="bridge">
              <path d={`M${a.x} ${a.y} Q${cx} ${cy} ${z.x} ${z.y}`} />
              <text x={cx - 4} y={cy}>
                {fmt(b.ohm, 2)}Ω{cur != null ? ` ${fmtA(cur)}` : ''}
              </text>
            </g>
          );
        })}
        {nodeMode &&
          [...L.pos.entries()].map(([n, p]) => (
            <rect
              key={n}
              x={p.x - 5}
              y={p.y - 5}
              width={10}
              height={10}
              className={`node-pick ${picked.includes(n) ? 'on' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={`노드 ${n}`}
              data-node={n}
              onClick={() => onNode?.(n)}
              onKeyDown={press(() => onNode?.(n))}
            />
          ))}
      </svg>
    </div>
  );
}

/** 위에서 본 코일 배치도 */
export function CoilLayout({
  motor,
  selected,
  onSelect,
  values,
  legend,
}: {
  motor: MotorConfig;
  selected?: string | null;
  onSelect?: (coil: string) => void;
  values?: Map<string, { signed: number | null; text: string; kind: string }>;
  legend?: string;
}) {
  const maxAbs = values ? Math.max(1, ...[...values.values()].map((v) => Math.abs(v.signed ?? 0))) : 1;
  return (
    <div>
      <div className="layout-row" role="list" aria-label="코일 물리 배치 (위에서 본 순서)">
        {motor.physicalOrder.map((id, i) => {
          const c = motor.coils.find((x) => x.id === id);
          if (!c) return null;
          const v = values?.get(id);
          let bg = `${PHASE_COLOR[c.phase]}22`;
          let fg = 'inherit';
          if (values) {
            if (!v || v.kind === 'missing') bg = 'repeating-linear-gradient(45deg,#e7e5e4 0 5px,#f5f5f4 5px 10px)';
            else if (v.signed != null) {
              const a = Math.min(1, Math.abs(v.signed) / maxAbs);
              bg = v.signed >= 0 ? `rgba(220,38,38,${0.12 + 0.75 * a})` : `rgba(37,99,235,${0.12 + 0.75 * a})`;
              if (a > 0.55) fg = '#fff';
            }
          }
          return (
            <button
              key={id}
              role="listitem"
              className={`coil-box ${selected === id ? 'sel' : ''}`}
              style={{ background: bg, color: fg, borderColor: PHASE_COLOR[c.phase] }}
              onClick={() => onSelect?.(id)}
              data-coil={id}
              title={`위치 ${i + 1} · ${c.name} · G${c.group}-${c.pos}`}
            >
              <span className="cb-n">{c.name}</span>
              <span className="cb-s">{values ? (v?.text ?? '—') : `G${c.group}·${c.pos}`}</span>
            </button>
          );
        })}
      </div>
      {legend && <p className="hint">{legend}</p>}
    </div>
  );
}
