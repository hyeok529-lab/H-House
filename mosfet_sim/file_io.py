"""파일 관리: MOSFET DB Excel/CSV 가져오기·내보내기, 프로젝트 저장/불러오기, 결과 저장.

Excel/CSV 열 구성 (한 행 = MOSFET 1개)
  Part Number | Manufacturer | Package | ... | Vds [V] | Rds(on) TYP [mΩ] | ... |
  Vds 구분 | Vds 조건 | ... | Rds-Tj 곡선
- 값 열의 단위는 헤더 [ ] 안의 표기 단위 (mΩ, nC, ns, pF, μJ ...) 로 고정 → 단위 혼동 방지
- 빈 칸 = 미확인 (0 으로 처리하지 않음)
- Rds-Tj 곡선 형식: "25:1.0; 75:1.3; 125:1.6"
"""

from __future__ import annotations

import csv
import json
import re
from typing import List, Optional, Tuple

from .loss_calc import DEVICES, LOSS_LABELS, LOSS_TERMS
from .models import (NUM_FIELDS, TEXT_FIELDS, DriveConditions, Mosfet, SimSettings, ThermalConditions,
                     label_with_unit)

CURVE_COL = "Rds-Tj 곡선 (Tj:배율; ...)"
STATUS_COL = "데이터 상태"


def headers() -> List[str]:
    h = [f[1] for f in TEXT_FIELDS] + [STATUS_COL]
    h += [label_with_unit(f[0]) for f in NUM_FIELDS]
    h += [f"{f[1]} 구분" for f in NUM_FIELDS]
    h += [f"{f[1]} 조건" for f in NUM_FIELDS]
    h += [CURVE_COL]
    return h


def mosfet_to_row(m: Mosfet) -> list:
    row = [getattr(m, f[0]) for f in TEXT_FIELDS] + [m.data_status]
    row += [m.get(f[0]) for f in NUM_FIELDS]
    row += [m.params[f[0]].kind for f in NUM_FIELDS]
    row += [m.params[f[0]].cond for f in NUM_FIELDS]
    row += [curve_to_str(m.rds_temp_curve)]
    return row


def curve_to_str(curve) -> str:
    return "; ".join(f"{t:g}:{f:g}" for t, f in curve)


def parse_curve(s: str) -> List[Tuple[float, float]]:
    out = []
    for part in re.split(r"[;\n]", s or ""):
        part = part.strip()
        if not part:
            continue
        a, b = re.split(r"[:=,]", part, maxsplit=1)
        out.append((float(a), float(b)))
    return sorted(out)


def _num(v) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "")
    if s in ("", "-", "미확인", "N/A", "n/a", "NA"):
        return None
    return float(s)


def rows_to_mosfets(header: List[str], rows: List[list]) -> Tuple[List[Mosfet], List[str]]:
    """헤더 이름 기반 매핑 (열 순서가 달라도 됨). 반환: (MOSFET 목록, 오류 메시지)."""
    idx = {str(h).strip(): i for i, h in enumerate(header) if h is not None}
    errors = []
    out = []
    for rn, row in enumerate(rows, start=2):
        def cell(name):
            i = idx.get(name)
            return row[i] if i is not None and i < len(row) else None
        pn = cell("Part Number")
        if pn is None or str(pn).strip() == "":
            continue
        m = Mosfet()
        for key, label, _ in TEXT_FIELDS:
            v = cell(label)
            setattr(m, key, "" if v is None else str(v).strip())
        st = cell(STATUS_COL)
        m.data_status = str(st).strip() if st else "미확인"
        for key, label, unit, kind, _ in NUM_FIELDS:
            try:
                val = _num(cell(label_with_unit(key)))
            except ValueError:
                errors.append(f"{rn}행 {label_with_unit(key)}: 숫자가 아님 → 미확인 처리")
                val = None
            k = cell(f"{label} 구분")
            c = cell(f"{label} 조건")
            m.set(key, val, kind=str(k).strip() if k else kind, cond=str(c).strip() if c else "")
        try:
            m.rds_temp_curve = parse_curve(str(cell(CURVE_COL) or ""))
        except Exception:
            errors.append(f"{rn}행 Rds-Tj 곡선 형식 오류 → 무시")
        out.append(m)
    return out, errors


# Excel --------------------------------------------------------------------
def export_db_excel(path: str, items: List[Mosfet]):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "MOSFET_DB"
    hs = headers()
    ws.append(hs)
    for m in items:
        ws.append(mosfet_to_row(m))
    fill = PatternFill("solid", fgColor="1F3A5F")
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = fill
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 32
    for i, h in enumerate(hs, start=1):
        ws.column_dimensions[get_column_letter(i)].width = max(10, min(28, len(h) + 4))
    ws.freeze_panes = "B2"
    info = wb.create_sheet("안내")
    for line in [
        "빈 칸은 '미확인'으로 처리됩니다 (0으로 처리하지 않음).",
        "단위는 각 열 헤더의 [ ] 안 표기 단위를 따릅니다. 예: Rds(on) [mΩ], Qg [nC], tr [ns], Coss [pF], Eoss [μJ].",
        "구분 열: TYP / MAX / MIN / MEAS(실측).  조건 열: 데이터시트 측정 조건 (예: Vgs=10V, Id=20A, Tj=25℃).",
        "Rds-Tj 곡선: 'Tj:배율' 을 ; 로 구분. 예: 25:1.0; 75:1.3; 125:1.6",
        "RθJA 조건 열에는 데이터시트의 측정 PCB 조건(예: 1in² 2oz FR4)을 반드시 기록하십시오.",
    ]:
        info.append([line])
    info.column_dimensions["A"].width = 110
    wb.save(path)


def import_db_excel(path: str) -> Tuple[List[Mosfet], List[str]]:
    from openpyxl import load_workbook
    wb = load_workbook(path, data_only=True, read_only=True)
    ws = wb["MOSFET_DB"] if "MOSFET_DB" in wb.sheetnames else wb.worksheets[0]
    rows = [list(r) for r in ws.iter_rows(values_only=True)]
    wb.close()
    if not rows:
        return [], ["빈 파일"]
    return rows_to_mosfets(rows[0], rows[1:])


# CSV ----------------------------------------------------------------------
def export_db_csv(path: str, items: List[Mosfet]):
    with open(path, "w", newline="", encoding="utf-8-sig") as f:  # BOM: Windows Excel 한글 깨짐 방지
        w = csv.writer(f)
        w.writerow(headers())
        for m in items:
            w.writerow(["" if v is None else v for v in mosfet_to_row(m)])


def import_db_csv(path: str) -> Tuple[List[Mosfet], List[str]]:
    for enc in ("utf-8-sig", "cp949"):
        try:
            with open(path, newline="", encoding=enc) as f:
                rows = list(csv.reader(f))
            break
        except UnicodeDecodeError:
            continue
    else:
        return [], ["인코딩을 인식할 수 없음 (UTF-8 또는 CP949 필요)"]
    if not rows:
        return [], ["빈 파일"]
    return rows_to_mosfets(rows[0], rows[1:])


# 프로젝트 -------------------------------------------------------------------
def save_project(path: str, name: str, drive: DriveConditions, th: ThermalConditions, st: SimSettings,
                 items: List[Mosfet], selected: str, reference: str):
    data = {"format": "mosfet-hbridge-project", "version": 1, "project_name": name,
            "drive": drive.to_dict(), "thermal": th.to_dict(), "settings": st.to_dict(),
            "selected": selected, "reference": reference,
            "mosfets": [m.to_dict() for m in items]}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)


def load_project(path: str):
    with open(path, "r", encoding="utf-8") as f:
        d = json.load(f)
    if d.get("format") != "mosfet-hbridge-project":
        raise ValueError("프로젝트 파일 형식이 아닙니다")
    return (d.get("project_name", ""), DriveConditions.from_dict(d.get("drive")),
            ThermalConditions.from_dict(d.get("thermal")), SimSettings.from_dict(d.get("settings")),
            [Mosfet.from_dict(x) for x in d.get("mosfets", [])], d.get("selected", ""), d.get("reference", ""))


# 결과 저장 -----------------------------------------------------------------
def export_results_excel(path: str, project: str, drive: DriveConditions, rows, selected_res=None):
    """비교 결과 + 선택 소자 상세를 Excel로 저장."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    from . import DISCLAIMER

    wb = Workbook()
    ws = wb.active
    ws.title = "비교 결과"
    ws.append([f"프로젝트: {project}"])
    ws.append([f"조건: Vbus {drive.vbus:g}V (출력 {drive.vout_pp:g}Vpp), I {drive.load_current:g}A "
               f"({drive.current_mode}), Fsw {drive.fsw_khz:g}kHz, Duty {drive.duty_pct:g}%, "
               f"Vgs {drive.vgs_drive:g}V, Ta {drive.ambient_c:g}℃, 채널 {drive.channels}, 채널당 MOSFET {drive.mosfet_qty}EA"])
    ws.append([DISCLAIMER])
    ws.append([])
    hdr = ["추천순위", "Part Number", "제조사", "패키지", "Vds [V]", "Id [A]", "Rds(on) [mΩ]", "Qg [nC]",
           "Qgd [nC]", "tr [ns]", "tf [ns]", "Qrr [nC]", "RθJA [℃/W]", "RθJC [℃/W]",
           "도통 손실 [W]", "스위칭 손실 [W]", "최대소자 손실 [W]", "브리지 MOSFET 손실 [W]",
           "최대 ΔT [℃]", "최대 Tj [℃]", "기준 대비 손실 감소율 [%]", "FOM Rds×Qg [mΩ·nC]",
           "FOM Rds×Qgd [mΩ·nC]", "비고"]
    ws.append(hdr)
    hrow = ws.max_row
    for r in rows:
        m, res = r.m, r.res
        tmax = res.tj_max_dev
        rds = m.get("rds_max") if drive.rds_basis == "MAX" else m.get("rds_typ")
        ws.append([r.rank, m.part_number, m.manufacturer, m.package, m.get("vds"), m.get("id"), rds,
                   m.get("qg"), m.get("qgd"), m.get("tr"), m.get("tf"), m.get("qrr"), m.get("rth_ja"),
                   m.get("rth_jc"), res.loss.term_sum("cond"), res.loss.term_sum("sw"),
                   res.loss.max_device.total, res.loss.mosfet_total,
                   None if tmax is None else tmax - drive.ambient_c, tmax, r.reduction_pct,
                   r.fom_qg, r.fom_qgd, r.rank_reason])
    for c in ws[hrow]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="1F3A5F")
        c.alignment = Alignment(horizontal="center", wrap_text=True)
    for i in range(1, len(hdr) + 1):
        ws.column_dimensions[get_column_letter(i)].width = 14
    ws.column_dimensions["B"].width = 26
    for row in ws.iter_rows(min_row=hrow + 1):
        for c in row:
            if isinstance(c.value, float):
                c.number_format = "0.000"

    if selected_res is not None:
        d = wb.create_sheet("선택 소자 상세")
        d.append([f"MOSFET: {selected_res.mosfet.part_number}"])
        d.append(["손실 항목 [W]"] + DEVICES)
        for t in LOSS_TERMS:
            d.append([LOSS_LABELS[t]] + [selected_res.loss.devices[n].terms.get(t) for n in DEVICES])
        d.append(["합계"] + [selected_res.loss.devices[n].total for n in DEVICES])
        d.append(["Tj [℃]"] + [selected_res.tj.get(n) for n in DEVICES])
        d.append([])
        d.append(["브리지 1채널 MOSFET 손실 [W]", selected_res.loss.mosfet_total])
        d.append(["브리지 1채널 구동회로 전체 [W]", selected_res.loss.circuit_total])
        d.append([f"전체 {drive.channels}채널 [W]", selected_res.loss.circuit_total * drive.channels])
        d.append([f"운전 {drive.operation_time_s:g}초 열에너지 [J]",
                  selected_res.loss.circuit_total * drive.channels * drive.operation_time_s])
        d.append([])
        d.append(["경고"])
        for lv, t in selected_res.warnings:
            d.append([lv, t])
        d.append(["계산 정확도/가정"])
        for t in selected_res.accuracy:
            d.append([t])
        tr = selected_res.transient
        if tr and tr.get("available"):
            d.append([])
            d.append(["시간 [s]"] + DEVICES + (["(가정 열용량)"] if tr["assumed"] else []))
            for tp, vals in tr["table"].items():
                d.append([tp] + [vals[n] for n in DEVICES])
        d.column_dimensions["A"].width = 40
    wb.save(path)
