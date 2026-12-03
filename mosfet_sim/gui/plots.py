"""Matplotlib 그래프 (Qt 임베드)."""

from __future__ import annotations

import copy
from typing import List, Optional

import matplotlib

matplotlib.use("QtAgg")
from matplotlib import font_manager, rcParams  # noqa: E402
from matplotlib.backends.backend_qtagg import FigureCanvasQTAgg, NavigationToolbar2QT  # noqa: E402
from matplotlib.figure import Figure  # noqa: E402
from PySide6.QtWidgets import QVBoxLayout, QWidget  # noqa: E402

from ..loss_calc import DEVICES, LOSS_LABELS, LOSS_TERMS  # noqa: E402
from ..models import DriveConditions, SimSettings, ThermalConditions  # noqa: E402
from ..thermal import TIME_LABELS, TIME_POINTS, evaluate  # noqa: E402


def setup_fonts():
    avail = {f.name for f in font_manager.fontManager.ttflist}
    fam = [f for f in ("Malgun Gothic", "NanumGothic", "Noto Sans CJK KR", "WenQuanYi Zen Hei") if f in avail]
    rcParams["font.family"] = fam + ["DejaVu Sans"]
    rcParams["axes.unicode_minus"] = False
    rcParams["font.size"] = 8.5
    rcParams["axes.titlesize"] = 9.5
    rcParams["axes.grid"] = True
    rcParams["grid.alpha"] = 0.3
    rcParams["axes.spines.top"] = False
    rcParams["axes.spines.right"] = False


setup_fonts()

# 소자·손실 항목 색상 (색각 이상자도 구분 가능한 팔레트)
DEV_COLORS = {"Q1": "#1f77b4", "Q2": "#ff7f0e", "Q3": "#2ca02c", "Q4": "#d62728"}
TERM_COLORS = {"cond": "#3b6fb6", "diode": "#8c6bb1", "sw": "#e4572e", "rr": "#f3a712",
               "oss": "#29a19c", "gate": "#7f7f7f"}


class PlotCanvas(QWidget):
    def __init__(self, parent=None, toolbar=True, figsize=(5, 3)):
        super().__init__(parent)
        self.fig = Figure(figsize=figsize, dpi=100, layout="constrained")
        self.canvas = FigureCanvasQTAgg(self.fig)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(0)
        if toolbar:
            tb = NavigationToolbar2QT(self.canvas, self)
            tb.setIconSize(tb.iconSize() * 0.75)
            lay.addWidget(tb)
        lay.addWidget(self.canvas)

    def clear(self):
        self.fig.clear()
        return self.fig.add_subplot(111)

    def message(self, text: str):
        ax = self.clear()
        ax.axis("off")
        ax.text(0.5, 0.5, text, ha="center", va="center", wrap=True, fontsize=9, color="#555")
        self.canvas.draw_idle()

    def draw(self):
        self.canvas.draw_idle()


# ---------------------------------------------------------------------------
def plot_transient(pc: PlotCanvas, res, drive: DriveConditions):
    tr = res.transient if res else None
    if not tr or not tr.get("available"):
        pc.message(tr.get("reason", "결과 없음") if tr else "결과 없음")
        return
    ax = pc.clear()
    for n in DEVICES:
        ax.plot(tr["times"], tr["temps"][n], label=n, color=DEV_COLORS[n], lw=1.4)
    ax.set_xscale("log")
    ax.set_xlim(0.1, tr["times"][-1])
    from matplotlib.ticker import FuncFormatter
    ax.xaxis.set_major_formatter(FuncFormatter(lambda x, _: f"{x:g}"))
    tjm = res.mosfet.get("tj_max")
    if tjm is not None:
        ax.axhline(tjm, color="red", ls="--", lw=1)
        ax.text(0.12, tjm, f" Tj Max {tjm:g}℃", color="red", va="bottom", fontsize=8)
    ax.axvline(drive.operation_time_s, color="#555", ls=":", lw=1)
    ax.text(drive.operation_time_s, ax.get_ylim()[0], f" 운전 {drive.operation_time_s:g}s", fontsize=7.5, color="#555",
            rotation=90, va="bottom")
    for tp, lb in zip(TIME_POINTS, TIME_LABELS):
        ax.axvline(tp, color="#ccc", lw=0.5)
    ax.set_xlabel("시간 [s] (로그 축)")
    ax.set_ylabel("접합부 온도 Tj [℃]")
    title = f"시간에 따른 MOSFET 온도 — τ = {tr['tau']:.1f} s"
    if tr["assumed"]:
        title += "  [가정 열용량 사용]"
    ax.set_title(title)
    ax.legend(loc="center right", ncol=1, fontsize=8)
    pc.draw()


def _sweep(m, drive, th, st, attr, values, transform=None):
    out = []
    for v in values:
        d = copy.copy(drive)
        setattr(d, attr, v)
        out.append(evaluate(m, d, th, st, with_transient=False))
    return out


def plot_vs_current(pc_loss: PlotCanvas, pc_temp: PlotCanvas, m, drive, th, st):
    if m is None:
        pc_loss.message("MOSFET 선택 필요"); pc_temp.message("MOSFET 선택 필요"); return
    imax = max(drive.load_current * 2.0, 1.0)
    xs = [imax * k / 24 for k in range(1, 25)]
    rs = _sweep(m, drive, th, st, "load_current", xs)
    if any(d.terms.get("cond") is None for d in rs[0].loss.devices.values()):
        pc_loss.message("Rds(on) 미확인 → 전류 스윕 불가"); pc_temp.message("Rds(on) 미확인"); return
    ax = pc_loss.clear()
    bottoms = [0.0] * len(xs)
    for t in LOSS_TERMS:
        ys = [r.loss.term_sum(t) for r in rs]
        if max(ys) <= 0:
            continue
        ax.fill_between(xs, bottoms, [b + y for b, y in zip(bottoms, ys)], color=TERM_COLORS[t], alpha=0.8,
                        label=LOSS_LABELS[t], lw=0)
        bottoms = [b + y for b, y in zip(bottoms, ys)]
    ax.axvline(drive.load_current, color="k", ls=":", lw=1)
    ax.set_xlabel("부하 전류 [A]")
    ax.set_ylabel("브리지 1채널 MOSFET 손실 [W]")
    ax.set_title(f"전류에 따른 전력 손실 — {m.part_number}")
    ax.legend(fontsize=7.5, loc="upper left")
    pc_loss.draw()

    ax = pc_temp.clear()
    if rs[0].tj_max_dev is None:
        pc_temp.message("열저항 미확인 → 온도 계산 불가"); return
    for n in DEVICES:
        ax.plot(xs, [r.tj[n] - drive.ambient_c if r.tj[n] is not None else None for r in rs], label=n,
                color=DEV_COLORS[n], lw=1.4)
    ax.axvline(drive.load_current, color="k", ls=":", lw=1)
    tjm = m.get("tj_max")
    if tjm is not None:
        ax.axhline(tjm - drive.ambient_c, color="red", ls="--", lw=1, label="Tj Max 도달")
    ax.set_xlabel("부하 전류 [A]")
    ax.set_ylabel("온도 상승 ΔT [℃]")
    ax.set_title("전류에 따른 온도 상승 (정상상태)")
    ax.legend(fontsize=7.5, ncol=3)
    pc_temp.draw()


def plot_vs_freq(pc: PlotCanvas, m, drive, th, st):
    if m is None:
        pc.message("MOSFET 선택 필요"); return
    xs = [2, 5, 10, 15, 20, 30, 40, 50, 60, 80, 100, 150, 200]
    if drive.fsw_khz not in xs:
        xs = sorted(xs + [drive.fsw_khz])
    rs = _sweep(m, drive, th, st, "fsw_khz", xs)
    if rs[0].loss.devices["Q1"].terms.get("cond") is None:
        pc.message("Rds(on) 미확인 → 주파수 스윕 불가"); return
    ax = pc.clear()
    ax.plot(xs, [r.loss.mosfet_total for r in rs], "o-", color="#3b6fb6", ms=3, label="브리지 MOSFET 손실")
    ax.plot(xs, [r.loss.term_sum("cond") for r in rs], "--", color="#3b6fb6", lw=1, label="도통 손실")
    sw = [r.loss.term_sum("sw") + r.loss.term_sum("rr") + r.loss.term_sum("oss") for r in rs]
    ax.plot(xs, sw, "--", color="#e4572e", lw=1, label="스위칭+역회복+Coss")
    ax.set_xlabel("PWM 주파수 [kHz]")
    ax.set_ylabel("손실 [W]")
    ax.axvline(drive.fsw_khz, color="k", ls=":", lw=1)
    ax.set_title(f"PWM 주파수에 따른 발열 변화 — {m.part_number}")
    if rs[0].tj_max_dev is not None:
        ax2 = ax.twinx()
        ax2.plot(xs, [r.tj_max_dev for r in rs], "s-", color="#d62728", ms=3, label="최대 Tj")
        ax2.set_ylabel("최대 Tj [℃]", color="#d62728")
        ax2.grid(False)
        ax2.spines["right"].set_visible(True)
    ax.legend(fontsize=7.5, loc="upper left")
    pc.draw()


def plot_vs_duty(pc: PlotCanvas, m, drive, th, st):
    if m is None:
        pc.message("MOSFET 선택 필요"); return
    xs = [5 * k for k in range(1, 20)]
    rs = _sweep(m, drive, th, st, "duty_pct", xs)
    if rs[0].loss.devices["Q1"].terms.get("cond") is None:
        pc.message("Rds(on) 미확인 → Duty 스윕 불가"); return
    ax = pc.clear()
    use_t = rs[0].tj_max_dev is not None
    for n in DEVICES:
        ys = [(r.tj[n] if use_t else r.loss.devices[n].total) for r in rs]
        ax.plot(xs, ys, label=n, color=DEV_COLORS[n], lw=1.5, ls="-" if n in ("Q1", "Q2") else "--")
    ax.axvline(drive.duty_pct, color="k", ls=":", lw=1)
    ax.set_xlabel("Duty (Q1·Q4 ON 비율) [%]   [출력 평균 전압 = (2D-1)·Vbus]")
    ax.set_ylabel("접합부 온도 Tj [℃]" if use_t else "소자 손실 [W]")
    mode = "단순 모드: 균등 분배" if drive.topology_mode == "simple" else "상세 모드"
    ax.set_title(f"Duty에 따른 MOSFET별 발열 ({mode})")
    ax.legend(fontsize=7.5, ncol=4)
    pc.draw()


def plot_model_loss(pc: PlotCanvas, rows, selected_pn: str):
    rows = [r for r in rows if all(d.terms.get("cond") is not None for d in r.res.loss.devices.values())]
    if not rows:
        pc.message("비교 가능한 MOSFET 없음 (Rds(on) 등 데이터 입력 필요)"); return
    rows = sorted(rows, key=lambda r: r.res.loss.mosfet_total)
    ax = pc.clear()
    names = [r.m.part_number for r in rows]
    left = [0.0] * len(rows)
    for t in LOSS_TERMS:
        ys = [r.res.loss.term_sum(t) for r in rows]
        if max(ys) <= 0:
            continue
        ax.barh(names, ys, left=left, color=TERM_COLORS[t], label=LOSS_LABELS[t], height=0.6)
        left = [a + b for a, b in zip(left, ys)]
    for i, r in enumerate(rows):
        miss = {t for d in r.res.loss.devices.values() for t in d.missing_terms}
        ax.text(left[i], i, f" {left[i]:.2f} W" + (" *누락" if miss else ""), va="center", fontsize=7.5)
    for lbl in ax.get_yticklabels():
        if lbl.get_text() == selected_pn:
            lbl.set_fontweight("bold")
    ax.invert_yaxis()
    ax.set_xlabel("브리지 1채널 MOSFET 손실 [W]")
    ax.set_title("MOSFET 모델별 전력 손실 비교 (*누락: 일부 손실항 데이터 없음)")
    ax.set_xlim(0, max(left) * 1.18)
    ax.legend(fontsize=7, loc="upper left", bbox_to_anchor=(1.01, 1.0), frameon=False)
    pc.draw()


def plot_model_temp(pc: PlotCanvas, rows, drive):
    rows = [r for r in rows if r.res.tj_max_dev is not None]
    if not rows:
        pc.message("온도 비교 가능한 MOSFET 없음 (Rds(on), RθJA 등 입력 필요)"); return
    rows = sorted(rows, key=lambda r: r.res.tj_max_dev)
    ax = pc.clear()
    names = [r.m.part_number for r in rows]
    vals = [r.res.tj_max_dev for r in rows]
    cols = [temp_color_hex(v, drive.ambient_c, r.m.get("tj_max") or 150) for v, r in zip(vals, rows)]
    ax.barh(names, vals, color=cols, height=0.6, edgecolor="#333", lw=0.4)
    for i, r in enumerate(rows):
        tjm = r.m.get("tj_max")
        ax.text(vals[i], i, f" {vals[i]:.1f}℃" + (f" / {tjm:g}" if tjm else ""), va="center", fontsize=7.5)
        if tjm:
            ax.plot([tjm, tjm], [i - 0.35, i + 0.35], color="red", lw=1.5)
    ax.axvline(drive.ambient_c, color="#555", ls=":", lw=1)
    ax.invert_yaxis()
    ax.set_xlabel("최대 접합부 온도 Tj [℃]  (빨간 눈금: 각 소자 Tj Max)")
    ax.set_title("MOSFET 모델별 예상 온도 비교 (정상상태)")
    pc.draw()


def plot_breakdown(pc: PlotCanvas, res):
    if res is None:
        pc.message("결과 없음"); return
    vals = [(LOSS_LABELS[t], res.loss.term_sum(t), TERM_COLORS[t]) for t in LOSS_TERMS]
    vals = [v for v in vals if v[1] > 0]
    if not vals:
        pc.message("손실 계산 불가 (데이터 부족)"); return
    ax = pc.clear()
    tot = sum(v[1] for v in vals)
    wedges, _ = ax.pie([v[1] for v in vals], colors=[v[2] for v in vals], startangle=90, counterclock=False,
                       wedgeprops=dict(width=0.42, edgecolor="white"))
    ax.text(0, 0, f"{tot:.2f} W\n(브리지)", ha="center", va="center", fontsize=8.5, fontweight="bold")
    ax.legend(wedges, [f"{v[0]} {v[1] / tot * 100:.0f}%" for v in vals], fontsize=7, loc="center left",
              bbox_to_anchor=(0.95, 0.5), frameon=False)
    ax.set_title("손실 구성 비율", fontsize=9)
    ax.axis("equal")
    pc.draw()


def plot_rds_qg(pc: PlotCanvas, items, selected_pn: str, basis: str):
    pts = []
    for m in items:
        rds = m.get("rds_max") if basis == "MAX" else m.get("rds_typ")
        rds = rds if rds is not None else (m.get("rds_typ") or m.get("rds_max"))
        if rds is not None and m.get("qg") is not None:
            pts.append((m, rds, m.get("qg")))
    if not pts:
        pc.message("Rds(on)과 Qg가 모두 입력된 MOSFET 없음"); return
    ax = pc.clear()
    for m, r, q in pts:
        sel = m.part_number == selected_pn
        ax.scatter(r, q, s=60 if sel else 30, color="#d62728" if sel else "#3b6fb6", edgecolor="k", lw=0.4, zorder=3)
        ax.annotate(m.part_number, (r, q), fontsize=7, xytext=(4, 3), textcoords="offset points")
    # 등 FOM 곡선
    rmin = min(p[1] for p in pts) * 0.6
    rmax = max(p[1] for p in pts) * 1.4
    for fom in sorted({round(p[1] * p[2], -1) for p in pts})[:4]:
        if fom <= 0:
            continue
        xs = [rmin + (rmax - rmin) * k / 50 for k in range(51)]
        ax.plot(xs, [fom / x for x in xs], color="#bbb", lw=0.7, ls="--", zorder=1)
        ax.text(xs[-1], fom / xs[-1], f"FOM {fom:g}", fontsize=6.5, color="#888")
    ax.set_xlabel(f"Rds(on) [mΩ] ({basis})")
    ax.set_ylabel("Qg [nC]")
    ax.set_title("Rds(on) – Qg 상관관계 (왼쪽 아래일수록 우수, 점선 = 등 FOM)")
    pc.draw()


def plot_q_dist(pc: PlotCanvas, res, drive):
    if res is None or res.tj_max_dev is None:
        pc.message("온도 계산 불가 (열저항 또는 손실 데이터 부족)"); return
    ax = pc.clear()
    tjm = res.mosfet.get("tj_max") or 150
    vals = [res.tj[n] for n in DEVICES]
    ax.bar(DEVICES, vals, color=[temp_color_hex(v, drive.ambient_c, tjm) for v in vals], edgecolor="#333", lw=0.5)
    for i, n in enumerate(DEVICES):
        ax.text(i, vals[i], f"{vals[i]:.1f}℃\n{res.loss.devices[n].total:.3f}W", ha="center", va="bottom", fontsize=8)
    ax.axhline(drive.ambient_c, color="#555", ls=":", lw=1)
    if res.mosfet.get("tj_max") is not None:
        ax.axhline(tjm, color="red", ls="--", lw=1)
    ax.set_ylim(min(drive.ambient_c - 5, min(vals) - 5), max(vals) * 1.15 + 5)
    ax.set_ylabel("Tj [℃]")
    ax.set_title("H-Bridge Q1~Q4 온도 분포 (열 계산 결과 시각화, FEA 아님)")
    pc.draw()


# ---------------------------------------------------------------------------
_STOPS = [(0.0, (40, 90, 220)), (0.25, (40, 180, 90)), (0.5, (235, 220, 40)), (0.75, (245, 140, 30)),
          (1.0, (220, 30, 30))]


def temp_color_rgb(t: float, tmin: float, tmax: float):
    """파랑 → 녹색 → 노랑 → 주황 → 빨강."""
    if tmax <= tmin:
        tmax = tmin + 1
    x = min(max((t - tmin) / (tmax - tmin), 0.0), 1.0)
    for (x0, c0), (x1, c1) in zip(_STOPS, _STOPS[1:]):
        if x <= x1:
            f = (x - x0) / (x1 - x0)
            return tuple(int(c0[i] + (c1[i] - c0[i]) * f) for i in range(3))
    return _STOPS[-1][1]


def temp_color_hex(t, tmin, tmax):
    r, g, b = temp_color_rgb(t, tmin, tmax)
    return f"#{r:02x}{g:02x}{b:02x}"
