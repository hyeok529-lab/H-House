"""데이터 모델: MOSFET 파라미터, 구동 조건, PCB 방열 조건, 시뮬레이션 설정.

원칙
- 입력되지 않은 값은 0이 아니라 None(미확인)으로 보관한다.
- 값은 데이터시트 표기 단위로 저장한다 (units.py 에서 SI 변환).
- 각 파라미터마다 TYP/MAX/MIN 구분과 측정 조건 문자열을 별도로 저장한다.
"""

from __future__ import annotations

import copy
from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional, Tuple

# ---------------------------------------------------------------------------
# MOSFET 파라미터 메타데이터
# key, 표시명, 단위, 기본 구분, 툴팁(의미 + 발열 영향)
# ---------------------------------------------------------------------------
TEXT_FIELDS = [
    ("part_number", "Part Number", "모델명(품번). 릴/포장 접미사(-13, _R2 등)까지 구매 품번과 일치시키십시오."),
    ("manufacturer", "Manufacturer", "제조사."),
    ("package", "Package", "패키지 종류 및 크기(mm). 예: DFN5x6 (5.0×6.0mm). 패키지가 방열 경로(노출 패드)를 결정합니다."),
    ("datasheet_url", "Datasheet URL", "데이터시트 출처 URL. 값 검증 추적을 위해 반드시 기록하십시오."),
    ("datasheet_rev", "Datasheet Rev.", "데이터시트 개정 번호/날짜. 개정에 따라 수치가 바뀔 수 있습니다."),
    ("notes", "비고", "확인 상태, 특이사항 등."),
]

# (key, label, unit, default_kind, tooltip)
NUM_FIELDS: List[Tuple[str, str, str, str, str]] = [
    ("vds", "Vds", "V", "MAX",
     "드레인-소스 정격 전압 (Drain-Source Breakdown Voltage).\n"
     "DC Bus + 스위칭 서지(링잉)보다 커야 합니다. 일반적으로 Bus의 1.25~1.5배 이상 권장.\n"
     "발열 영향: 정격이 높은 소자일수록 같은 다이 크기에서 Rds(on)이 커지는 경향."),
    ("id", "Id", "A", "MAX",
     "연속 드레인 전류 (Continuous Drain Current).\n"
     "주의: 보통 Tc=25℃(케이스를 이상적으로 25℃ 유지) 조건의 값으로, 실제 PCB에서 흘릴 수 있는 전류보다 훨씬 큽니다.\n"
     "실사용 한계는 Id가 아니라 접합부 온도(Tj)로 판단하십시오."),
    ("rds_typ", "Rds(on) TYP", "mΩ", "TYP",
     "ON 상태 드레인-소스 저항 대표값 (Typical).\n"
     "도통 손실 Pcond = I² × Rds(on) × D 에 직접 비례 → 전류가 큰 저주파 구동에서 발열의 주원인.\n"
     "측정 조건(Vgs=10V, Id, Tj=25℃)을 반드시 확인하십시오."),
    ("rds_max", "Rds(on) MAX", "mΩ", "MAX",
     "ON 상태 저항 최대값 (Maximum, Tj=25℃).\n설계 검토(최악 조건)에는 MAX 사용을 권장합니다."),
    ("qg", "Qg", "nC", "TYP",
     "총 게이트 전하량 (Total Gate Charge).\n"
     "게이트 구동 손실 Pgate = Qg × Vgs × Fsw. 이 손실의 대부분은 드라이버와 게이트 저항에서 발생합니다.\n"
     "측정 Vgs(예: 10V)가 실제 구동 전압과 다르면 값이 달라집니다."),
    ("qgd", "Qgd", "nC", "TYP",
     "게이트-드레인 전하량 (Miller 전하).\n"
     "전압 전이 시간(= Qgd / 게이트 전류)을 결정 → 스위칭 손실에 가장 큰 영향을 주는 게이트 전하 성분."),
    ("qgs", "Qgs", "nC", "TYP",
     "게이트-소스 전하량.\n전류 상승 구간(Miller plateau 이전)의 시간을 결정 → 스위칭 손실 일부에 영향."),
    ("vth", "Vgs(th)", "V", "TYP",
     "게이트 문턱 전압 (Gate Threshold Voltage).\n"
     "드라이브 전압과 문턱 전압 차이가 작으면 게이트 전류가 작아져 스위칭이 느려지고 손실 증가."),
    ("vplateau", "Vplateau", "V", "TYP",
     "Miller plateau 전압 (게이트 전하 곡선의 평탄 구간 전압).\n"
     "상세(게이트 전하 기반) 스위칭 손실 계산에 사용. 데이터시트 Gate Charge 그래프에서 읽습니다."),
    ("rg_int", "Rg(int)", "Ω", "TYP",
     "내부 게이트 저항.\n게이트 구동 손실 중 MOSFET 내부에서 발생하는 비율을 계산하는 데 사용합니다."),
    ("tr", "tr", "ns", "TYP",
     "상승 시간 (Rise Time). 데이터시트는 보통 저항 부하·특정 Rg 조건 측정값.\n"
     "간이 스위칭 손실 Psw ≈ 0.5 × V × I × (tr + tf) × Fsw 에 사용."),
    ("tf", "tf", "ns", "TYP",
     "하강 시간 (Fall Time). tr과 함께 간이 스위칭 손실 계산에 사용.\n실제 회로의 Rg·드라이버가 다르면 값이 크게 달라집니다."),
    ("td_on", "td(on)", "ns", "TYP",
     "턴온 지연 시간. 손실에는 직접 영향 적음. 데드타임 설정 검토에 참고."),
    ("td_off", "td(off)", "ns", "TYP",
     "턴오프 지연 시간. 데드타임이 td(off)+tf 보다 짧으면 상·하단 동시 도통(Shoot-through) 위험."),
    ("qrr", "Qrr", "nC", "TYP",
     "바디 다이오드 역회복 전하량 (Reverse Recovery Charge).\n"
     "상대편 소자가 하드 턴온될 때 Prr ≈ Qrr × Vbus × Fsw 의 손실을 발생시킵니다.\n"
     "측정 조건(If, di/dt)에 크게 의존합니다."),
    ("ciss", "Ciss", "pF", "TYP",
     "입력 커패시턴스 (Cgs+Cgd). 게이트 구동 부하."),
    ("coss", "Coss", "pF", "TYP",
     "출력 커패시턴스 (Cds+Cgd).\n하드 턴온 시 저장 에너지가 소자 내부에서 소모됩니다.\n"
     "주의: Coss는 Vds에 따라 크게 변하는 비선형 값입니다(저전압에서 수 배 큼)."),
    ("crss", "Crss", "pF", "TYP",
     "역전달 커패시턴스 (Cgd, Miller 커패시턴스). 작을수록 전압 전이가 빠름."),
    ("eoss", "Eoss", "μJ", "TYP",
     "출력 커패시턴스 저장 에너지.\n있으면 Coss 근사보다 우선 사용합니다 (비선형성이 반영된 값)."),
    ("vsd", "Vsd", "V", "TYP",
     "바디 다이오드 순방향 전압.\n데드타임 동안 다이오드 도통 손실 Pdt = Vsd × I × (2 × tdead) × Fsw 에 사용."),
    ("rth_ja", "RθJA", "℃/W", "TYP",
     "접합부-주변 열저항.\n주의: 데이터시트 값은 특정 PCB(예: 1in² 2oz 동박) 조건의 측정값입니다.\n"
     "실제 보드와 다르면 온도 예측이 크게 틀립니다. 측정 조건을 반드시 기록하십시오."),
    ("rth_jc", "RθJC", "℃/W", "TYP",
     "접합부-케이스(노출 패드) 열저항. 패키지 고유값에 가까움.\n케이스 온도 Tc를 알 때 Tj = Tc + P × RθJC."),
    ("rth_ca", "RθCA", "℃/W", "TYP",
     "케이스-주변 열저항 (PCB·히트싱크 등 실장 조건에 의존).\n"
     "RθJA와 RθJC를 단순 합산하지 마십시오 (서로 다른 측정 조건)."),
    ("tj_max", "Tj Max", "℃", "MAX",
     "최대 접합부 온도. 일반 150℃, 차량용 175℃. 설계 시 20~25℃ 이상 여유 권장."),
    ("pd_max", "Pd Max", "W", "MAX",
     "최대 허용 소비 전력. 대부분 Tc=25℃ 조건이라 실제 PCB에서는 이 값을 소비할 수 없습니다."),
    ("cth", "Thermal Capacitance", "J/℃", "TYP",
     "열용량 (소자+주변 동박의 집중 열용량).\n시간에 따른 온도 계산(τ = Rθ × Cth)에 필요. 데이터시트에 거의 없으므로 실측 또는 Zθ 곡선에서 추정."),
    ("eon_meas", "Eon (실측)", "μJ", "MEAS",
     "실측 턴온 에너지 (이중 펄스 시험 등). '실측 Eon/Eoff' 모드에서 사용. 측정 Vds, Id를 조건란에 기록."),
    ("eoff_meas", "Eoff (실측)", "μJ", "MEAS",
     "실측 턴오프 에너지. '실측 Eon/Eoff' 모드에서 사용."),
]

NUM_FIELD_MAP = {f[0]: f for f in NUM_FIELDS}
TEXT_FIELD_MAP = {f[0]: f for f in TEXT_FIELDS}
KINDS = ["", "TYP", "MAX", "MIN", "MEAS"]


def label_with_unit(key: str) -> str:
    f = NUM_FIELD_MAP[key]
    return f"{f[1]} [{f[2]}]" if f[2] not in ("", "-") else f[1]


@dataclass
class ParamValue:
    value: Optional[float] = None  # None = 미확인
    kind: str = ""                 # TYP / MAX / MIN / MEAS
    cond: str = ""                 # 측정 조건 (예: "Vgs=10V, Id=20A, Tj=25℃")

    def to_dict(self) -> dict:
        return {"value": self.value, "kind": self.kind, "cond": self.cond}

    @staticmethod
    def from_dict(d) -> "ParamValue":
        if d is None:
            return ParamValue()
        if isinstance(d, (int, float)):
            return ParamValue(float(d))
        v = d.get("value")
        return ParamValue(None if v is None or v == "" else float(v),
                          d.get("kind", "") or "", d.get("cond", "") or "")


@dataclass
class Mosfet:
    part_number: str = ""
    manufacturer: str = ""
    package: str = ""
    datasheet_url: str = ""
    datasheet_rev: str = ""
    notes: str = ""
    params: Dict[str, ParamValue] = field(default_factory=dict)
    # 정규화 Rds(on) vs Tj 곡선: [(Tj ℃, 배율)], 비어 있으면 미확인
    rds_temp_curve: List[Tuple[float, float]] = field(default_factory=list)
    data_status: str = "미확인"  # 확인 / 부분 확인 / 미확인 / 예시

    def __post_init__(self):
        for key, _, _, kind, _ in NUM_FIELDS:
            if key not in self.params:
                self.params[key] = ParamValue(None, kind, "")

    def get(self, key: str) -> Optional[float]:
        p = self.params.get(key)
        return None if p is None else p.value

    def set(self, key: str, value: Optional[float], kind: Optional[str] = None, cond: Optional[str] = None):
        p = self.params.setdefault(key, ParamValue())
        p.value = value
        if kind is not None:
            p.kind = kind
        if cond is not None:
            p.cond = cond

    def missing(self, keys) -> List[str]:
        return [k for k in keys if self.get(k) is None]

    def to_dict(self) -> dict:
        return {
            "part_number": self.part_number, "manufacturer": self.manufacturer,
            "package": self.package, "datasheet_url": self.datasheet_url,
            "datasheet_rev": self.datasheet_rev, "notes": self.notes,
            "data_status": self.data_status,
            "params": {k: v.to_dict() for k, v in self.params.items()},
            "rds_temp_curve": [list(p) for p in self.rds_temp_curve],
        }

    @staticmethod
    def from_dict(d: dict) -> "Mosfet":
        m = Mosfet(
            part_number=d.get("part_number", ""), manufacturer=d.get("manufacturer", ""),
            package=d.get("package", ""), datasheet_url=d.get("datasheet_url", ""),
            datasheet_rev=d.get("datasheet_rev", ""), notes=d.get("notes", ""),
            data_status=d.get("data_status", "미확인"),
            params={k: ParamValue.from_dict(v) for k, v in (d.get("params") or {}).items()},
            rds_temp_curve=[(float(a), float(b)) for a, b in (d.get("rds_temp_curve") or [])],
        )
        return m

    def clone(self) -> "Mosfet":
        return copy.deepcopy(self)


# ---------------------------------------------------------------------------
# 구동 조건
# ---------------------------------------------------------------------------
CURRENT_MODES = {
    "dc": "일정 전류 (DC, 방향 고정)",
    "sine_peak": "정현파 전류 — Peak 값 입력",
    "sine_rms": "정현파 전류 — RMS 값 입력",
}

SW_MODES = {
    "datasheet": "간이: 데이터시트 tr/tf",
    "gate_charge": "상세: 게이트 전하(Qgs/Qgd) + Rg",
    "measured": "실측: Eon/Eoff 입력값",
}

TOPOLOGY_MODES = {
    "simple": "단순: 브리지 손실을 4개 소자에 균등 분배",
    "detailed": "상세: 전류 방향별 소자 역할 반영",
}


@dataclass
class DriveConditions:
    vbus: float = 48.0              # V  (DC Bus, 출력 Vpp = 2×Vbus)
    load_current: float = 5.0       # A
    current_mode: str = "dc"
    fsw_khz: float = 20.0           # kHz (주기는 자동 연동)
    duty_pct: float = 50.0          # %  (Q1/Q4 ON 비율)
    vgs_drive: float = 10.0         # V
    ambient_c: float = 25.0         # ℃
    mosfet_qty: int = 4             # EA (채널당 4 기본, 채널 수와 별개 관리)
    channels: int = 1               # EA
    rg_ext: Optional[float] = None  # Ω  (미설정 가능)
    rg_driver: Optional[float] = None  # Ω 드라이버 출력 저항 (미설정 가능)
    dead_time_ns: Optional[float] = None  # ns (미설정 가능)
    operation_time_s: float = 60.0  # sec
    rds_basis: str = "MAX"          # TYP / MAX
    sw_mode: str = "datasheet"
    topology_mode: str = "detailed"

    @property
    def period_us(self) -> float:
        return 1e3 / self.fsw_khz

    @property
    def vout_pp(self) -> float:
        return 2.0 * self.vbus

    def to_dict(self):
        return asdict(self)

    @staticmethod
    def from_dict(d) -> "DriveConditions":
        base = DriveConditions()
        for k, v in (d or {}).items():
            if hasattr(base, k):
                setattr(base, k, v)
        return base


THERMAL_SOURCES = {
    "datasheet": "데이터시트 RθJA (측정 PCB 조건 확인 필요)",
    "measured": "실측 RθJA 직접 입력",
    "pcb_estimate": "PCB 조건 근사 (RθJC + PCB 경험식)",
}


@dataclass
class ThermalConditions:
    rth_source: str = "datasheet"
    rth_measured: Optional[float] = None    # ℃/W 실측 RθJA
    pcb_layers: int = 4
    copper_oz: float = 2.0
    copper_area_mm2: float = 400.0          # 소자 1개당 방열 동박 면적
    thermal_vias: int = 9
    via_drill_mm: float = 0.3
    spacing_mm: float = 10.0                # MOSFET 간 중심 간격
    heatsink: bool = False
    heatsink_rth: Optional[float] = None    # ℃/W (TIM 포함, 소자 1개 기준)
    forced_air: bool = False
    air_velocity: float = 1.0               # m/s
    coupling_enabled: bool = True
    coupling_manual: Optional[float] = None  # 인접 소자 간 상호 열저항 ℃/W (직접 입력)
    case_temp_known: bool = False
    case_temp_c: Optional[float] = None
    measured_tj: Dict[str, Optional[float]] = field(default_factory=dict)  # 실측 비교용

    def to_dict(self):
        return asdict(self)

    @staticmethod
    def from_dict(d) -> "ThermalConditions":
        base = ThermalConditions()
        for k, v in (d or {}).items():
            if hasattr(base, k):
                setattr(base, k, v)
        return base


@dataclass
class SimSettings:
    temp_iteration: bool = True        # Rds(on)-온도 반복 계산
    use_generic_rds_curve: bool = True  # 곡선 미입력 시 일반 경향(가정) 적용
    assumed_cth: Optional[float] = None  # J/℃ 가정 열용량 (사용 시 '가정값' 표시)
    max_iter: int = 50

    def to_dict(self):
        return asdict(self)

    @staticmethod
    def from_dict(d) -> "SimSettings":
        base = SimSettings()
        for k, v in (d or {}).items():
            if hasattr(base, k):
                setattr(base, k, v)
        return base
