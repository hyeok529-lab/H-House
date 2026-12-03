"""H-Bridge (Bipolar PWM) MOSFET 전력 손실 계산 모듈.

회로 정의
    Vbus ─┬───────────┬─
          Q1(A 상단)  Q3(B 상단)
          ├── A ─[부하]─ B ──┤
          Q2(A 하단)  Q4(B 하단)
    GND ──┴───────────┴─

Bipolar PWM: Duty D 동안 Q1+Q4 ON (Vab=+Vbus), (1-D) 동안 Q2+Q3 ON (Vab=-Vbus).
출력 평균 전압 = (2D-1)·Vbus, 출력 전압 변동 폭 = 2·Vbus (Vpp).

부하 전류 i > 0 (A→B) 일 때
    - Q1, Q4 : 순방향 도통(D 구간) + 하드 스위칭 (턴온/턴오프 모두 V·I 중첩 발생)
    - Q2, Q3 : (1-D) 구간 역방향 동기정류 도통, 데드타임 동안 바디 다이오드 도통,
               턴온은 ZVS(다이오드가 먼저 도통)라 스위칭 손실 ≈ 0,
               대신 Q1/Q4 턴온 시 이 소자의 바디 다이오드가 역회복(Qrr) → 손실은 하드 턴온 소자에 귀속
i < 0 이면 역할이 반대 (Q2, Q3 가 하드 스위칭).

중복 계산 방지 원칙
    - 역회복 손실: 하드 턴온 이벤트 1회당 1번만, 턴온하는 소자에 귀속
    - Coss 손실: 하드 턴온 이벤트 1회당 1번만, 턴온하는 소자에 귀속
    - 데드타임: 다이오드 도통 시간만큼 채널 도통 시간에서 차감
    - 게이트 손실: 드라이버가 공급하는 Qg·Vgs·Fsw 를 저항 비율로 내부 Rg / 외부 Rg / 드라이버 로 분배
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional

from .models import DriveConditions, Mosfet
from .units import to_si

DEVICES = ["Q1", "Q2", "Q3", "Q4"]
LOSS_TERMS = ["cond", "diode", "sw", "rr", "oss", "gate"]
LOSS_LABELS = {
    "cond": "도통 손실",
    "diode": "데드타임(다이오드) 손실",
    "sw": "스위칭 손실",
    "rr": "역회복 손실",
    "oss": "Coss 손실",
    "gate": "게이트 손실(MOSFET 내부분)",
}

GENERIC_RDS_TC = 0.0045  # 1/℃, 일반 Si 트렌치 MOSFET 경향(가정값): 150℃에서 약 1.75배


@dataclass
class DeviceLoss:
    name: str
    terms: Dict[str, Optional[float]] = field(default_factory=dict)  # W, None=계산불가
    tj_used: float = 25.0
    rds_used_mohm: Optional[float] = None
    hard_switch_frac: float = 0.0  # 하드 스위칭 소자로 동작한 시간 비율

    @property
    def total(self) -> float:
        return sum(v for v in self.terms.values() if v is not None)

    @property
    def missing_terms(self) -> List[str]:
        return [k for k, v in self.terms.items() if v is None]


@dataclass
class BridgeLoss:
    devices: Dict[str, DeviceLoss]
    gate_drive_total: Optional[float]      # 브리지 1개의 드라이버 공급 게이트 전력 (W)
    gate_split: Dict[str, Optional[float]]  # mosfet / rg_ext / driver (브리지 1개)
    parallel: int
    notes: List[str] = field(default_factory=list)

    @property
    def mosfet_total(self) -> float:
        """브리지 1개, MOSFET에서 발생하는 열 (병렬 소자 포함)."""
        return sum(d.total for d in self.devices.values()) * self.parallel

    @property
    def per_mosfet_avg(self) -> float:
        return self.mosfet_total / (4 * self.parallel)

    @property
    def max_device(self) -> DeviceLoss:
        return max(self.devices.values(), key=lambda d: d.total)

    @property
    def external_gate_loss(self) -> float:
        return sum(v for k, v in self.gate_split.items() if k != "mosfet" and v is not None)

    @property
    def circuit_total(self) -> float:
        """브리지 1개 전체 구동회로 열 = MOSFET + 외부 Rg + 드라이버."""
        if self.gate_split.get("mosfet") is None and self.gate_drive_total is not None:
            # 분배 불가 시 게이트 전력 전체를 회로 손실로 계상 (MOSFET 합계에는 미포함)
            return self.mosfet_total + self.gate_drive_total
        return self.mosfet_total + self.external_gate_loss

    def term_sum(self, term: str) -> float:
        return sum((d.terms.get(term) or 0.0) for d in self.devices.values()) * self.parallel


# ---------------------------------------------------------------------------
def rds_factor(m: Mosfet, tj: float, use_generic: bool = True) -> Optional[float]:
    """정규화 Rds(on) 배율 (25℃ = 1.0). 곡선 미입력 시 일반 경향(가정) 또는 None."""
    curve = sorted(m.rds_temp_curve)
    if len(curve) >= 2:
        xs = [p[0] for p in curve]
        ys = [p[1] for p in curve]
        if tj <= xs[0]:
            i = 0
        elif tj >= xs[-1]:
            i = len(xs) - 2
        else:
            i = max(k for k in range(len(xs) - 1) if xs[k] <= tj)
        x0, x1, y0, y1 = xs[i], xs[i + 1], ys[i], ys[i + 1]
        f = y0 + (y1 - y0) * (tj - x0) / (x1 - x0)
        # 25℃ 기준으로 재정규화 (곡선이 25℃=1.0이 아닐 수 있음)
        return f / _interp(xs, ys, 25.0)
    if use_generic:
        return (1.0 + GENERIC_RDS_TC) ** (tj - 25.0)
    return None


def _interp(xs, ys, x):
    if x <= xs[0]:
        return ys[0] + (ys[1] - ys[0]) * (x - xs[0]) / (xs[1] - xs[0])
    if x >= xs[-1]:
        return ys[-2] + (ys[-1] - ys[-2]) * (x - xs[-2]) / (xs[-1] - xs[-2])
    for k in range(len(xs) - 1):
        if xs[k] <= x <= xs[k + 1]:
            return ys[k] + (ys[k + 1] - ys[k]) * (x - xs[k]) / (xs[k + 1] - xs[k])
    return 1.0


def rds25_ohm(m: Mosfet, basis: str) -> (Optional[float], str):
    """선택 기준(TYP/MAX)의 25℃ Rds(on) [Ω] 과 실제 사용한 기준 문자열."""
    if basis == "MAX":
        if m.get("rds_max") is not None:
            return to_si(m.get("rds_max"), "mΩ"), "MAX"
        if m.get("rds_typ") is not None:
            return to_si(m.get("rds_typ"), "mΩ"), "TYP(MAX 미확인)"
    else:
        if m.get("rds_typ") is not None:
            return to_si(m.get("rds_typ"), "mΩ"), "TYP"
        if m.get("rds_max") is not None:
            return to_si(m.get("rds_max"), "mΩ"), "MAX(TYP 미확인)"
    return None, "미확인"


def current_samples(drive: DriveConditions, n: int = 72):
    """부하 전류 시간 샘플 (i[A], 가중치). 저주파 전류 파형 1주기 시간 적분용."""
    I = float(drive.load_current)
    if drive.current_mode == "dc":
        return [(I, 1.0)], I, I
    ipk = I if drive.current_mode == "sine_peak" else I * math.sqrt(2.0)
    samples = [(ipk * math.sin(2 * math.pi * (k + 0.5) / n), 1.0 / n) for k in range(n)]
    return samples, ipk, ipk / math.sqrt(2.0)


def parallel_count(drive: DriveConditions) -> int:
    return max(1, int(drive.mosfet_qty) // 4)


# ---------------------------------------------------------------------------
def switching_energy(m: Mosfet, drive: DriveConditions, v: float, a: float, i_nom: float):
    """하드 스위칭 1주기(턴온+턴오프) 에너지 [J]. 계산 불가 시 (None, 사유)."""
    mode = drive.sw_mode
    if a <= 0:
        return 0.0, ""
    if mode == "measured":
        eon, eoff = m.get("eon_meas"), m.get("eoff_meas")
        if eon is None or eoff is None:
            return None, "실측 Eon/Eoff 미입력"
        scale = a / i_nom if i_nom > 0 else 1.0
        return (to_si(eon, "μJ") + to_si(eoff, "μJ")) * scale, ""
    if mode == "gate_charge":
        qgs, qgd = m.get("qgs"), m.get("qgd")
        vpl = m.get("vplateau")
        rg_int = m.get("rg_int")
        if None in (qgs, qgd, vpl, rg_int) or drive.rg_ext is None or drive.rg_driver is None:
            miss = [n for n, x in (("Qgs", qgs), ("Qgd", qgd), ("Vplateau", vpl), ("Rg(int)", rg_int),
                                   ("외부 Rg", drive.rg_ext), ("드라이버 저항", drive.rg_driver)) if x is None]
            return None, "게이트 전하 모드 입력 부족: " + ", ".join(miss)
        rtot = rg_int + drive.rg_ext + drive.rg_driver
        if rtot <= 0 or drive.vgs_drive <= vpl:
            return None, "게이트 구동 전압이 Plateau 이하 또는 저항 합 0"
        ig_on = (drive.vgs_drive - vpl) / rtot
        ig_off = vpl / rtot
        q_sw = to_si(qgd, "nC") + 0.5 * to_si(qgs, "nC")  # Qgs2 ≈ Qgs/2 근사
        t_on = q_sw / ig_on
        t_off = q_sw / ig_off
        return 0.5 * v * a * (t_on + t_off), ""
    # datasheet
    tr, tf = m.get("tr"), m.get("tf")
    if tr is None or tf is None:
        return None, "tr/tf 미확인"
    return 0.5 * v * a * (to_si(tr, "ns") + to_si(tf, "ns")), ""


def coss_energy(m: Mosfet, v: float):
    """하드 턴온 1회당 Coss 관련 에너지 [J], 근사 여부."""
    eoss = m.get("eoss")
    if eoss is not None:
        # 자기 Eoss 소모 + 상대 소자 Coss 충전 손실(Qoss·V − Eoss) ≈ Eoss (선형 근사) → 2·Eoss
        return 2.0 * to_si(eoss, "μJ"), "Eoss 사용"
    coss = m.get("coss")
    if coss is not None:
        e = to_si(coss, "pF") * v * v  # 2 × 0.5·C·V²
        return e, "Coss 근사(비선형 미반영, 과소평가 가능)"
    return None, "Eoss/Coss 미확인"


def compute_bridge_losses(m: Mosfet, drive: DriveConditions, tj: Dict[str, float],
                          use_generic_rds: bool = True) -> BridgeLoss:
    """MOSFET 1종으로 구성된 H-Bridge 1채널 손실 (소자 1개 기준 값, 병렬 수는 별도)."""
    notes: List[str] = []
    npar = parallel_count(drive)
    if drive.mosfet_qty % 4 != 0:
        notes.append(f"채널당 MOSFET 수량 {drive.mosfet_qty}개는 4의 배수가 아님 → 위치당 {npar}개 병렬로 계산")
    v = float(drive.vbus)
    fsw = to_si(drive.fsw_khz, "kHz")
    D = min(max(drive.duty_pct / 100.0, 0.0), 1.0)
    samples, ipk, irms = current_samples(drive)
    i_nom = ipk

    td = to_si(drive.dead_time_ns, "ns") if drive.dead_time_ns is not None else None
    if td is None:
        notes.append("데드타임 미설정 → 다이오드 도통 손실 계산 불가 (과소평가 가능)")
    elif 2 * td * fsw >= min(D, 1 - D) and 0 < D < 1:
        notes.append("데드타임이 PWM ON 구간 대비 과도하게 김")

    rds25, basis = rds25_ohm(m, drive.rds_basis)
    if basis.startswith("TYP") and drive.rds_basis == "MAX":
        notes.append("Rds(on) MAX 미확인 → TYP 사용 (과소평가 가능)")

    devs: Dict[str, DeviceLoss] = {}
    sw_reason = rr_reason = oss_reason = ""
    for name in DEVICES:
        tjd = tj.get(name, drive.ambient_c)
        f = rds_factor(m, tjd, use_generic_rds)
        rds = rds25 * f if (rds25 is not None and f is not None) else None
        acc = {k: 0.0 for k in LOSS_TERMS}
        unknown = set()
        hard_frac = 0.0
        is_A = name in ("Q1", "Q4")
        for i_s, w in samples:
            a = abs(i_s) / npar
            if a == 0:
                continue
            # 이 순간 이 소자가 하드 스위칭(순방향 능동) 소자인가?
            active = (i_s > 0) == is_A
            d_on = D if is_A else (1 - D)  # 게이트 ON 비율
            if active:
                hard_frac += w
                # 도통 (순방향)
                if rds is None:
                    unknown.add("cond")
                else:
                    acc["cond"] += w * a * a * rds * d_on
                e_sw, why = switching_energy(m, drive, v, a, i_nom / npar)
                if e_sw is None:
                    unknown.add("sw"); sw_reason = why
                else:
                    acc["sw"] += w * e_sw * fsw
                qrr = m.get("qrr")
                if qrr is None:
                    unknown.add("rr"); rr_reason = "Qrr 미확인"
                else:
                    acc["rr"] += w * to_si(qrr, "nC") * v * fsw
                e_oss, why = coss_energy(m, v)
                oss_reason = why
                if e_oss is None:
                    unknown.add("oss")
                else:
                    acc["oss"] += w * e_oss * fsw
            else:
                # 프리휠링: 역방향 동기정류 + 데드타임 다이오드 도통
                t_diode_frac = 2 * td * fsw if td is not None else 0.0
                ch_frac = max(0.0, d_on - t_diode_frac)
                if rds is None:
                    unknown.add("cond")
                else:
                    acc["cond"] += w * a * a * rds * ch_frac
                if td is None:
                    unknown.add("diode")
                elif m.get("vsd") is None:
                    unknown.add("diode")
                else:
                    acc["diode"] += w * m.get("vsd") * a * t_diode_frac
        # 게이트 (전류와 무관, 매 주기 충방전)
        gate_int = _gate_split(m, drive, fsw)[1].get("mosfet")
        if gate_int is None:
            unknown.add("gate")
        else:
            acc["gate"] = gate_int
        terms = {k: (None if k in unknown and acc[k] == 0.0 else acc[k]) for k in LOSS_TERMS}
        # 일부 샘플만 계산 불가한 경우도 None 처리(부분값은 오해 소지)
        for k in unknown:
            terms[k] = None
        devs[name] = DeviceLoss(name, terms, tjd, None if rds is None else rds * 1e3, hard_frac)

    if sw_reason:
        notes.append("스위칭 손실 계산 불가: " + sw_reason)
    if rr_reason:
        notes.append("역회복 손실 계산 불가: " + rr_reason)
    if oss_reason and oss_reason != "Eoss 사용":
        notes.append("Coss 손실: " + oss_reason)

    if drive.topology_mode == "simple":
        # 단순 모드: 브리지 전체 손실을 4개 소자에 균등 분배 (총합은 동일, 중복 없음)
        avg_terms = {}
        for k in LOSS_TERMS:
            vals = [d.terms[k] for d in devs.values()]
            avg_terms[k] = None if any(x is None for x in vals) else sum(vals) / 4.0
        tavg = sum(d.tj_used for d in devs.values()) / 4.0
        rds_avg = None if rds25 is None else rds25 * 1e3 * (rds_factor(m, tavg, use_generic_rds) or 1.0)
        devs = {n: DeviceLoss(n, dict(avg_terms), tavg, rds_avg, 0.5) for n in DEVICES}
        notes.append("단순 모드: 소자별 차이를 무시하고 브리지 손실을 균등 분배")

    gtotal, gsplit = _gate_split(m, drive, fsw)
    bl = BridgeLoss(
        devices=devs,
        gate_drive_total=None if gtotal is None else gtotal * 4 * npar,
        gate_split={k: (None if v_ is None else v_ * 4 * npar) for k, v_ in gsplit.items()},
        parallel=npar,
        notes=notes,
    )
    return bl


def _gate_split(m: Mosfet, drive: DriveConditions, fsw: float):
    """소자 1개 기준 게이트 구동 전력 [W] 과 분배 {mosfet, rg_ext, driver}."""
    qg = m.get("qg")
    if qg is None:
        return None, {"mosfet": None, "rg_ext": None, "driver": None}
    p = to_si(qg, "nC") * drive.vgs_drive * fsw
    rint, rext, rdrv = m.get("rg_int"), drive.rg_ext, drive.rg_driver
    if None in (rint, rext, rdrv) or (rint + rext + rdrv) <= 0:
        return p, {"mosfet": None, "rg_ext": None, "driver": None}
    rt = rint + rext + rdrv
    return p, {"mosfet": p * rint / rt, "rg_ext": p * rext / rt, "driver": p * rdrv / rt}


def required_inputs(drive: DriveConditions) -> Dict[str, List[str]]:
    """현재 설정에서 손실 항목별로 필요한 MOSFET 파라미터."""
    sw = {"datasheet": ["tr", "tf"], "gate_charge": ["qgs", "qgd", "vplateau", "rg_int"],
          "measured": ["eon_meas", "eoff_meas"]}[drive.sw_mode]
    return {
        "도통": ["rds_max" if drive.rds_basis == "MAX" else "rds_typ"],
        "스위칭": sw,
        "역회복": ["qrr"],
        "Coss": ["eoss"],
        "데드타임": ["vsd"],
        "게이트": ["qg", "rg_int"],
        "열": ["rth_ja", "rth_jc", "tj_max"],
        "과도열": ["cth"],
        "정격": ["vds", "id", "pd_max"],
    }
