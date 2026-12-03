"""MOSFET 데이터베이스 (로컬 JSON 저장) 및 다중 소자 비교."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Dict, List, Optional

from .models import DriveConditions, Mosfet, SimSettings, ThermalConditions
from .thermal import SimResult, evaluate

_UNVERIFIED = ("초기 등록 시 제조사 데이터시트 서버 접근이 불가하여 파라미터를 입력하지 않았습니다. "
               "공식 데이터시트를 확인한 뒤 값을 입력하십시오 (임의 값 생성 금지 원칙).")

# (품번, 제조사, 비고)
INITIAL_PARTS = [
    ("PJQ45814AP-AU", "PANJIT", ""),
    ("XP10NA011LH", "YAGEO XSEMI", "유통사 검색 시 XP10NA011H(TO-252)만 확인됨 → 'LH' 품번 실존 여부 및 패키지 확인 필요."),
    ("PJQ45810AP-AU", "PANJIT", ""),
    ("PJQ45810P-AU", "PANJIT", ""),
    ("XP8N8R0H", "YAGEO XSEMI", ""),
    ("PSMQE090N08LS2", "PANJIT", "제조사 제품 페이지 요약: 80V N-ch, 55A, DFN3333S-8L — 데이터시트 원문으로 재확인 후 입력."),
    ("PJQ55808-AU", "PANJIT", ""),
    ("DMTH8012LPS-13", "Diodes Incorporated", "기본 품번 DMTH8012LPS, '-13'은 릴 포장 코드."),
    ("XP10NA8R2LH", "YAGEO XSEMI", ""),
    ("SQS186ENW-T1_GE3", "Vishay Siliconix", "'-T1_GE3'은 포장/친환경 코드."),
    ("PJQ55810-AU", "PANJIT", ""),
    ("DMTH10H016LSSQ-13", "Diodes Incorporated", "기본 품번 DMTH10H016LSSQ, '-13'은 릴 포장 코드."),
    ("PSMQE070N08LS2", "PANJIT", ""),
]


def demo_part() -> Mosfet:
    """동작 확인용 가상 예시 소자. 실제 부품이 아니며 비교 결과를 설계에 사용하지 말 것."""
    m = Mosfet(part_number="DEMO-80V-8mΩ (가상 예시)", manufacturer="(예시)", package="DFN5x6 (가상)",
               notes="기능 확인용 가상 데이터. 실제 부품 아님. 삭제해도 무방.", data_status="예시")
    vals = {"vds": 80, "id": 60, "rds_typ": 6.5, "rds_max": 8.0, "qg": 30, "qgd": 7, "qgs": 9,
            "vth": 3.0, "vplateau": 4.8, "rg_int": 1.2, "tr": 12, "tf": 10, "td_on": 12, "td_off": 28,
            "qrr": 45, "ciss": 2100, "coss": 350, "crss": 15, "eoss": None, "vsd": 0.85,
            "rth_ja": 50, "rth_jc": 1.5, "tj_max": 175, "pd_max": 100, "cth": None}
    for k, v in vals.items():
        m.set(k, v, cond="가상 예시값")
    m.set("rth_ja", 50, cond="가상 예시 (1in² 2oz FR4 가정)")
    m.set("qg", 30, cond="가상 예시 Vgs=10V")
    m.set("rds_max", 8.0, cond="가상 예시 Vgs=10V, Tj=25℃")
    m.rds_temp_curve = [(-50, 0.7), (25, 1.0), (75, 1.25), (125, 1.55), (175, 1.9)]
    return m


def initial_db() -> List[Mosfet]:
    out = []
    for pn, mfr, note in INITIAL_PARTS:
        out.append(Mosfet(part_number=pn, manufacturer=mfr, notes=(note + " " if note else "") + _UNVERIFIED,
                          data_status="미확인"))
    out.append(demo_part())
    return out


class MosfetDatabase:
    def __init__(self, path: Optional[str] = None):
        self.path = path
        self.items: List[Mosfet] = []

    @staticmethod
    def default_path() -> str:
        base = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), ".config")
        d = os.path.join(base, "MosfetHBridgeSim")
        os.makedirs(d, exist_ok=True)
        return os.path.join(d, "mosfet_db.json")

    def load(self) -> "MosfetDatabase":
        if self.path and os.path.exists(self.path):
            with open(self.path, "r", encoding="utf-8") as f:
                data = json.load(f)
            self.items = [Mosfet.from_dict(d) for d in data.get("mosfets", [])]
        else:
            self.items = initial_db()
        return self

    def save(self, path: Optional[str] = None):
        path = path or self.path
        if not path:
            return
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "mosfets": [m.to_dict() for m in self.items]}, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)

    # CRUD ------------------------------------------------------------------
    def find(self, pn: str) -> Optional[Mosfet]:
        return next((m for m in self.items if m.part_number == pn), None)

    def upsert(self, m: Mosfet, old_pn: Optional[str] = None):
        key = old_pn or m.part_number
        for i, x in enumerate(self.items):
            if x.part_number == key:
                self.items[i] = m
                return
        self.items.append(m)

    def remove(self, pn: str):
        self.items = [m for m in self.items if m.part_number != pn]

    def manufacturers(self) -> List[str]:
        return sorted({m.manufacturer for m in self.items if m.manufacturer})

    def packages(self) -> List[str]:
        return sorted({m.package for m in self.items if m.package})

    def filtered(self, text: str = "", mfr: str = "", pkg: str = "",
                 vmin: Optional[float] = None, vmax: Optional[float] = None) -> List[Mosfet]:
        out = []
        for m in self.items:
            if text and text.lower() not in m.part_number.lower():
                continue
            if mfr and m.manufacturer != mfr:
                continue
            if pkg and m.package != pkg:
                continue
            v = m.get("vds")
            if (vmin is not None or vmax is not None) and v is None:
                continue
            if vmin is not None and v < vmin:
                continue
            if vmax is not None and v > vmax:
                continue
            out.append(m)
        return out


# ---------------------------------------------------------------------------
@dataclass
class CompareRow:
    m: Mosfet
    res: SimResult
    reduction_pct: Optional[float]
    fom_qg: Optional[float]
    fom_qgd: Optional[float]
    rank: Optional[int] = None
    rank_reason: str = ""


def compare(items: List[Mosfet], drive: DriveConditions, th: ThermalConditions, st: SimSettings,
            reference_pn: Optional[str] = None) -> List[CompareRow]:
    rows = []
    for m in items:
        res = evaluate(m, drive, th, st, with_transient=False)
        rds = m.get("rds_typ") if m.get("rds_typ") is not None else m.get("rds_max")
        fq = rds * m.get("qg") if rds is not None and m.get("qg") is not None else None
        fqd = rds * m.get("qgd") if rds is not None and m.get("qgd") is not None else None
        rows.append(CompareRow(m, res, None, fq, fqd))
    ref = next((r for r in rows if r.m.part_number == reference_pn), None)
    if ref is not None and _has_loss(ref) and ref.res.loss.mosfet_total > 0:
        base = ref.res.loss.mosfet_total
        for r in rows:
            if _has_loss(r):
                r.reduction_pct = (base - r.res.loss.mosfet_total) / base * 100.0
    # 추천 순위: 위험 경고 없음 + 손실 계산 가능 → 최대 Tj(없으면 총손실) 오름차순
    cands = []
    for r in rows:
        if not _has_loss(r):
            r.rank_reason = "데이터 부족"
            continue
        if any(lv == "위험" for lv, _ in r.res.warnings):
            r.rank_reason = "정격 위험"
            continue
        # 누락 손실항 수 (게이트 내부분은 미미하므로 제외) — 누락이 많을수록 손실이 과소평가되어 순위 뒤로
        incomplete = len({t for d in r.res.loss.devices.values() for t in d.missing_terms} - {"gate"})
        key = (incomplete,
               r.res.tj_max_dev if r.res.tj_max_dev is not None else 1e9,
               r.res.loss.mosfet_total)
        cands.append((key, r))
    cands.sort(key=lambda x: x[0])
    for i, (key, r) in enumerate(cands, 1):
        r.rank = i
        r.rank_reason = f"손실항 {key[0]}개 누락(과소평가)" if key[0] else ("Tj 기준" if key[1] < 1e9 else "손실 기준(Tj 미산출)")
    return rows


def _has_loss(r: CompareRow) -> bool:
    """도통 손실이라도 계산 가능해야 비교 의미가 있음."""
    return all(d.terms.get("cond") is not None for d in r.res.loss.devices.values())
