"""단위 변환 모듈.

모든 데이터는 '데이터시트 표기 단위'(mΩ, nC, ns, pF, μJ, kHz ...)로 저장하고,
계산 직전에만 이 모듈을 통해 SI 단위(Ω, C, s, F, J, Hz)로 변환한다.
변환 계수를 한 곳에 모아 단위 오류(예: mΩ를 Ω로 착각)를 방지한다.
"""

from __future__ import annotations

from typing import Optional

# 표기 단위 -> SI 배율
UNIT_SCALE = {
    "V": 1.0,
    "A": 1.0,
    "W": 1.0,
    "Ω": 1.0,
    "mΩ": 1e-3,
    "nC": 1e-9,
    "ns": 1e-9,
    "μs": 1e-6,
    "pF": 1e-12,
    "μJ": 1e-6,
    "kHz": 1e3,
    "Hz": 1.0,
    "℃": 1.0,
    "℃/W": 1.0,
    "J/℃": 1.0,
    "%": 1e-2,
    "mm": 1e-3,
    "mm²": 1e-6,
    "μm": 1e-6,
    "oz": 1.0,
    "sec": 1.0,
    "EA": 1.0,
    "-": 1.0,
    "": 1.0,
}


def to_si(value: Optional[float], unit: str) -> Optional[float]:
    """표기 단위 값을 SI로 변환. None(미확인)은 None 그대로 반환한다."""
    if value is None:
        return None
    if unit not in UNIT_SCALE:
        raise KeyError(f"알 수 없는 단위: {unit}")
    return float(value) * UNIT_SCALE[unit]


def from_si(value: Optional[float], unit: str) -> Optional[float]:
    if value is None:
        return None
    return float(value) / UNIT_SCALE[unit]


def freq_to_period_us(f_khz: float) -> float:
    """PWM 주파수[kHz] -> 주기[μs]."""
    if f_khz <= 0:
        raise ValueError("주파수는 0보다 커야 합니다")
    return 1e3 / f_khz


def period_us_to_freq(t_us: float) -> float:
    """PWM 주기[μs] -> 주파수[kHz]."""
    if t_us <= 0:
        raise ValueError("주기는 0보다 커야 합니다")
    return 1e3 / t_us


def fmt(value: Optional[float], unit: str = "", digits: int = 3) -> str:
    """표시용 포맷. None은 '미확인'으로 표시."""
    if value is None:
        return "미확인"
    av = abs(value)
    if av != 0 and (av >= 1e5 or av < 1e-3):
        s = f"{value:.{digits}g}"
    elif av >= 100:
        s = f"{value:.1f}"
    elif av >= 10:
        s = f"{value:.2f}"
    else:
        s = f"{value:.3f}"
    return f"{s} {unit}".strip()
