"""열 계산 모듈: 정상상태, Rds(on)-온도 반복 수렴, 소자 간 열 간섭, 과도(시간별) 온도.

모델 요약
- 정상상태: Tj_i = Ta + R_self · P_i + Σ_j R_mutual(i,j) · P_j
- 케이스 온도를 아는 경우: Tj = Tc + P · RθJC  (RθJA 경로와 혼용하지 않음)
- 과도: 소자별 1차 RC (τ = R_self · Cth). 실제 패키지는 다중 시정수이므로
        초기 수 초 이내의 Tj 상승은 과소평가될 수 있음.
- RθJA 와 RθJC 를 단순 합산하지 않는다 (PCB 근사 모드는 RθJC + R_PCB 경로를 명시적으로 구성).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

from .loss_calc import DEVICES, BridgeLoss, compute_bridge_losses, current_samples
from .models import DriveConditions, Mosfet, SimSettings, ThermalConditions

K_CU = 385.0          # W/m·K
PCB_THICK = 1.6e-3    # m
PLATING = 25e-6       # m 비아 도금 두께
TIME_POINTS = [1, 5, 10, 30, 60, 300, 600, 1800, 3600]
TIME_LABELS = ["1초", "5초", "10초", "30초", "1분", "5분", "10분", "30분", "1시간"]

# 2x2 배치 (mm 단위 배수): Q1 Q3 / Q2 Q4
LAYOUT = {"Q1": (0, 0), "Q3": (1, 0), "Q2": (0, 1), "Q4": (1, 1)}


@dataclass
class RthInfo:
    r_self: Optional[float]         # ℃/W 접합-주변 (소자 자신)
    source: str
    approximate: bool
    detail: str = ""
    mutual: Dict[Tuple[str, str], float] = field(default_factory=dict)
    via_case: bool = False          # Tj = Tc + P·RθJC 모드


def pcb_rth_estimate(th: ThermalConditions) -> Tuple[float, str]:
    """PCB 방열 조건으로부터 케이스(노출패드)-주변 열저항 근사 [℃/W].

    경험적 근사식 (정확한 값이 아님):
      h      = 25 W/m²K (자연대류+복사) / 강제냉각 시 25 + 20·√v
      η      = 동박 두께·층수에 따른 확산 효율 (0.5 + 0.2·oz + 0.05·(층수-2), 최대 1)
      A_eff  = 동박면적 × 1.5(FR4 확산 보정) × η
      R_top  = 1 / (h · A_eff)
      R_via  = L / (k · π · d · t) / N
      R_pcb  = R_top ∥ (R_via + R_top)   (하면 동일 면적 동박 가정)
    """
    h = 25.0 + (20.0 * math.sqrt(max(th.air_velocity, 0.0)) if th.forced_air else 0.0)
    eta = min(1.0, 0.5 + 0.2 * th.copper_oz + 0.05 * max(th.pcb_layers - 2, 0))
    area = max(th.copper_area_mm2, 1.0) * 1e-6
    a_eff = area * 1.5 * eta
    r_top = 1.0 / (h * a_eff)
    if th.thermal_vias > 0 and th.pcb_layers >= 2:
        r_one = PCB_THICK / (K_CU * math.pi * th.via_drill_mm * 1e-3 * PLATING)
        r_via = r_one / th.thermal_vias
        r_pcb = 1.0 / (1.0 / r_top + 1.0 / (r_via + r_top))
    else:
        r_via = float("inf")
        r_pcb = r_top
    if th.heatsink and th.heatsink_rth is not None:
        r_pcb = 1.0 / (1.0 / r_pcb + 1.0 / th.heatsink_rth)
    detail = (f"h={h:.0f} W/m²K, η={eta:.2f}, R_top={r_top:.1f}, "
              f"R_via={'∞' if math.isinf(r_via) else f'{r_via:.1f}'}, R_pcb={r_pcb:.1f} ℃/W")
    return r_pcb, detail


def resolve_rth(m: Mosfet, th: ThermalConditions) -> RthInfo:
    if th.case_temp_known and th.case_temp_c is not None:
        rjc = m.get("rth_jc")
        return RthInfo(rjc, "케이스 온도 기준 (Tj = Tc + P·RθJC)", False,
                       "" if rjc is not None else "RθJC 미확인", via_case=True)
    if th.rth_source == "measured":
        if th.rth_measured is None:
            return RthInfo(None, "실측 RθJA", False, "실측 RθJA 미입력")
        info = RthInfo(th.rth_measured, "실측 RθJA", False)
    elif th.rth_source == "pcb_estimate":
        rjc = m.get("rth_jc")
        r_pcb, det = pcb_rth_estimate(th)
        if rjc is None:
            return RthInfo(None, "PCB 근사", True, "RθJC 미확인 → PCB 근사 불가")
        info = RthInfo(rjc + r_pcb, "PCB 근사 (RθJC + R_PCB)", True, det)
    else:
        rja = m.get("rth_ja")
        cond = m.params["rth_ja"].cond
        info = RthInfo(rja, "데이터시트 RθJA", False,
                       ("측정조건: " + cond) if cond else "측정 PCB 조건 미기재 — 실제 보드와 다를 수 있음")
    # 소자 간 열 간섭
    if th.coupling_enabled and info.r_self is not None:
        info.mutual = mutual_matrix(info.r_self, m.get("rth_jc"), th)
    return info


def mutual_matrix(r_self: float, rjc: Optional[float], th: ThermalConditions) -> Dict[Tuple[str, str], float]:
    """인접 소자 간 상호 열저항 [℃/W] (근사). i 의 온도가 j 의 손실로 오르는 정도."""
    s = max(th.spacing_mm, 0.1)
    out = {}
    r_ca = r_self - (rjc or 0.0)
    for a in DEVICES:
        for b in DEVICES:
            if a == b:
                continue
            (x1, y1), (x2, y2) = LAYOUT[a], LAYOUT[b]
            d = s * math.hypot(x1 - x2, y1 - y2)
            if th.coupling_manual is not None:
                out[(a, b)] = th.coupling_manual * (s / d)  # 입력값 = 인접(간격 s) 기준
            else:
                out[(a, b)] = 0.3 * max(r_ca, 0.0) * math.exp(-d / 15.0)
    return out


@dataclass
class SimResult:
    mosfet: Mosfet
    loss: BridgeLoss
    tj: Dict[str, Optional[float]]
    rth: RthInfo
    converged: bool
    iterations: int
    runaway: bool
    transient: Optional[Dict] = None
    warnings: List[Tuple[str, str]] = field(default_factory=list)  # (level, text)
    accuracy: List[str] = field(default_factory=list)

    @property
    def tj_max_dev(self) -> Optional[float]:
        vals = [v for v in self.tj.values() if v is not None]
        return max(vals) if vals else None


def _temps(loss: BridgeLoss, rth: RthInfo, base_t: float) -> Dict[str, float]:
    p = {n: loss.devices[n].total for n in DEVICES}
    out = {}
    for n in DEVICES:
        t = base_t + rth.r_self * p[n]
        if not rth.via_case:
            for o in DEVICES:
                if o != n:
                    t += rth.mutual.get((n, o), 0.0) * p[o] * loss.parallel
        out[n] = t
    return out


def steady_state(m: Mosfet, drive: DriveConditions, th: ThermalConditions, st: SimSettings) -> SimResult:
    rth = resolve_rth(m, th)
    base_t = th.case_temp_c if rth.via_case else drive.ambient_c
    tj = {n: drive.ambient_c for n in DEVICES}
    loss = compute_bridge_losses(m, drive, tj, st.use_generic_rds_curve)
    if rth.r_self is None:
        return SimResult(m, loss, {n: None for n in DEVICES}, rth, False, 0, False)
    converged, runaway, it = True, False, 0
    if st.temp_iteration:
        converged = False
        for it in range(1, st.max_iter + 1):
            new_tj = _temps(loss, rth, base_t)
            if max(new_tj.values()) > 400:
                runaway = True
                tj = new_tj
                break
            # 완화(relaxation)로 수렴 안정화
            tj_next = {n: 0.5 * tj[n] + 0.5 * new_tj[n] if it > 1 else new_tj[n] for n in DEVICES}
            loss = compute_bridge_losses(m, drive, tj_next, st.use_generic_rds_curve)
            delta = max(abs(tj_next[n] - tj[n]) for n in DEVICES)
            tj = tj_next
            if delta < 0.01:
                converged = True
                tj = _temps(loss, rth, base_t)
                break
    else:
        tj = _temps(loss, rth, base_t)
    return SimResult(m, loss, tj, rth, converged, it, runaway)


def transient(m: Mosfet, drive: DriveConditions, th: ThermalConditions, st: SimSettings,
              rth: RthInfo, t_end: Optional[float] = None) -> Dict:
    """1차 RC 과도 온도. Cth 미확인이면 계산하지 않고 사유를 반환한다."""
    cth = m.get("cth")
    assumed = False
    if cth is None and st.assumed_cth is not None:
        cth, assumed = st.assumed_cth, True
    if rth.r_self is None:
        return {"available": False, "reason": "열저항 미확인 → 시간별 온도 계산 불가"}
    if cth is None:
        return {"available": False,
                "reason": "열용량(Cth) 또는 과도 열임피던스(Zθ) 정보가 없어 시간별 온도를 계산할 수 없습니다. "
                          "시뮬레이션 설정에서 '가정 열용량'을 입력하면 가정값으로 계산합니다."}
    tau = rth.r_self * cth
    base_t = th.case_temp_c if rth.via_case else drive.ambient_c
    if t_end is None:
        t_end = max(3600.0, 8 * tau, float(drive.operation_time_s))
    times = [0.0] + [10 ** (math.log10(0.01) + k * (math.log10(t_end) - math.log10(0.01)) / 400) for k in range(401)]
    extra = sorted(set(TIME_POINTS + [float(drive.operation_time_s)]))
    times = sorted(set(times + [float(x) for x in extra if x <= t_end]))
    temps = {n: [base_t] for n in DEVICES}
    cur = {n: base_t for n in DEVICES}
    for k in range(1, len(times)):
        dt = times[k] - times[k - 1]
        loss = compute_bridge_losses(m, drive, cur, st.use_generic_rds_curve) if st.temp_iteration else (
            compute_bridge_losses(m, drive, {n: drive.ambient_c for n in DEVICES}, st.use_generic_rds_curve))
        target = _temps(loss, rth, base_t)
        decay = math.exp(-dt / tau)
        for n in DEVICES:
            cur[n] = target[n] + (cur[n] - target[n]) * decay
            temps[n].append(cur[n])
    table = {}
    for tp in TIME_POINTS + [float(drive.operation_time_s)]:
        idx = min(range(len(times)), key=lambda i: abs(times[i] - tp))
        table[tp] = {n: temps[n][idx] for n in DEVICES}
    return {"available": True, "assumed": assumed, "cth": cth, "tau": tau,
            "times": times, "temps": temps, "table": table}


def evaluate(m: Mosfet, drive: DriveConditions, th: ThermalConditions, st: SimSettings,
             with_transient: bool = True) -> SimResult:
    res = steady_state(m, drive, th, st)
    if with_transient:
        res.transient = transient(m, drive, th, st, res.rth)
    res.warnings = check_warnings(res, drive)
    res.accuracy = accuracy_notes(res, drive, th, st)
    return res


# ---------------------------------------------------------------------------
def check_warnings(res: SimResult, drive: DriveConditions) -> List[Tuple[str, str]]:
    m = res.mosfet
    w: List[Tuple[str, str]] = []
    vds = m.get("vds")
    if vds is None:
        w.append(("주의", "Vds 정격 미확인 → 전압 정격 검토 불가"))
    elif drive.vbus >= vds:
        w.append(("위험", f"DC Bus {drive.vbus:g}V ≥ Vds 정격 {vds:g}V"))
    elif drive.vbus > 0.8 * vds:
        w.append(("경고", f"DC Bus가 Vds의 {drive.vbus / vds * 100:.0f}% → 스위칭 서지 여유 부족 (권장 ≤80%)"))
    npar = res.loss.parallel
    _, ipk, _ = current_samples(drive)
    ipk_dev = ipk / npar
    idr = m.get("id")
    if idr is None:
        w.append(("주의", "Id 정격 미확인"))
    elif ipk_dev > idr:
        w.append(("위험", f"소자 피크 전류 {ipk_dev:.2f}A > Id 정격 {idr:g}A"))
    elif ipk_dev > 0.5 * idr:
        w.append(("경고", f"소자 피크 전류가 Id의 {ipk_dev / idr * 100:.0f}% (Id는 Tc=25℃ 조건값, 실사용 여유 부족)"))
    pmax = res.loss.max_device.total
    pd = m.get("pd_max")
    if pd is not None and pmax > pd:
        w.append(("위험", f"소자 손실 {pmax:.2f}W > Pd Max {pd:g}W"))
    w.append(("정보", "SOA: 스위칭 과도 구간의 V·I 궤적은 데이터시트 SOA 곡선으로 별도 확인 필요"))
    tjm = m.get("tj_max")
    tmax = res.tj_max_dev
    if res.runaway:
        w.append(("위험", "열폭주: Rds(on) 증가 → 손실 증가 → 온도 상승이 발산"))
    if tmax is not None:
        if tjm is None:
            w.append(("주의", "Tj Max 미확인 → 온도 판정 불가"))
        elif tmax > tjm:
            w.append(("위험", f"예상 Tj {tmax:.1f}℃ > Tj Max {tjm:g}℃"))
        elif tmax > tjm - 25:
            w.append(("경고", f"예상 Tj {tmax:.1f}℃ — Tj Max 대비 여유 {tjm - tmax:.1f}℃ (<25℃)"))
    if drive.dead_time_ns is not None:
        tdo, tf = m.get("td_off"), m.get("tf")
        if tdo is not None and tf is not None and drive.dead_time_ns < tdo + tf:
            w.append(("경고", f"데드타임 {drive.dead_time_ns:g}ns < td(off)+tf {tdo + tf:g}ns → 관통전류(Shoot-through) 위험"))
    qcond = m.params["qg"].cond
    if m.get("qg") is not None and qcond and f"{drive.vgs_drive:g}V" not in qcond.replace(" ", ""):
        w.append(("주의", f"Qg 측정 조건({qcond})이 구동 전압 {drive.vgs_drive:g}V와 다를 수 있음 → Qg 재확인"))
    if res.tj_max_dev is not None and not res.converged and not res.runaway:
        w.append(("주의", "온도-손실 반복 계산이 수렴하지 않음"))
    return w


def accuracy_notes(res: SimResult, drive: DriveConditions, th: ThermalConditions, st: SimSettings) -> List[str]:
    from .loss_calc import LOSS_LABELS
    m = res.mosfet
    out = []
    missing = sorted({t for d in res.loss.devices.values() for t in d.missing_terms})
    if missing:
        out.append("계산 제외 항목(데이터 부족): " + ", ".join(LOSS_LABELS[t] for t in missing))
    out.extend(res.loss.notes)
    if res.rth.r_self is None:
        out.append("열저항 없음 → 온도 계산 불가 (" + res.rth.detail + ")")
    else:
        out.append(f"열저항: {res.rth.source} = {res.rth.r_self:.1f} ℃/W"
                   + (" [근사]" if res.rth.approximate else "") + (f" — {res.rth.detail}" if res.rth.detail else ""))
    if res.rth.mutual:
        out.append("소자 간 열 간섭: 경험식 근사" if th.coupling_manual is None else "소자 간 열 간섭: 사용자 입력값")
    if not m.rds_temp_curve:
        out.append("Rds(on)-온도 곡선 미입력 → " +
                   ("일반 경향 가정값 적용 (+0.45%/℃)" if st.use_generic_rds_curve else "온도 보정 미적용 (과소평가)"))
    if drive.sw_mode == "datasheet":
        out.append("스위칭 손실: 데이터시트 tr/tf(저항부하·특정 Rg 측정) 기반 간이 계산 — 실제 회로와 차이 큼")
    if res.transient and res.transient.get("available") and res.transient.get("assumed"):
        out.append(f"과도 열해석: 가정 열용량 {res.transient['cth']:g} J/℃ 사용 [가정값]")
    meas = (th.measured_tj or {})
    for n in DEVICES:
        mv = meas.get(n)
        if mv is not None and res.tj.get(n) is not None:
            out.append(f"{n} 실측 {mv:.1f}℃ vs 계산 {res.tj[n]:.1f}℃ (차이 {res.tj[n] - mv:+.1f}℃)")
    return out
