"""MOSFET 등록/수정 대화상자."""

from __future__ import annotations

from typing import List, Optional

from PySide6.QtCore import Qt
from PySide6.QtGui import QDoubleValidator
from PySide6.QtWidgets import (QComboBox, QDialog, QDialogButtonBox, QGridLayout, QLabel, QLineEdit,
                               QMessageBox, QScrollArea, QVBoxLayout, QWidget)

from ..file_io import curve_to_str, parse_curve
from ..models import KINDS, NUM_FIELDS, TEXT_FIELDS, Mosfet

STATUSES = ["미확인", "부분 확인", "확인", "예시"]


class MosfetDialog(QDialog):
    def __init__(self, parent=None, mosfet: Optional[Mosfet] = None, existing: List[str] = ()):
        super().__init__(parent)
        self.setWindowTitle("MOSFET 등록" if mosfet is None else f"MOSFET 수정 — {mosfet.part_number}")
        self.resize(820, 760)
        self.orig = mosfet
        self.existing = set(existing) - ({mosfet.part_number} if mosfet else set())
        m = mosfet.clone() if mosfet else Mosfet()
        self.m = m

        lay = QVBoxLayout(self)
        hint = QLabel("빈 칸 = <b>미확인</b> (0으로 처리하지 않음). 단위는 표기된 데이터시트 단위로 입력하십시오. "
                      "항목 이름에 마우스를 올리면 의미와 발열 영향이 표시됩니다.")
        hint.setWordWrap(True)
        lay.addWidget(hint)
        sc = QScrollArea()
        sc.setWidgetResizable(True)
        body = QWidget()
        g = QGridLayout(body)
        g.setColumnStretch(3, 1)
        g.setHorizontalSpacing(8)
        r = 0
        self.text_edits = {}
        for key, label, tip in TEXT_FIELDS:
            lb = QLabel(label); lb.setToolTip(tip)
            e = QLineEdit(getattr(m, key)); e.setToolTip(tip)
            g.addWidget(lb, r, 0); g.addWidget(e, r, 1, 1, 3)
            self.text_edits[key] = e
            r += 1
        lb = QLabel("데이터 상태")
        self.status = QComboBox(); self.status.addItems(STATUSES)
        self.status.setCurrentText(m.data_status if m.data_status in STATUSES else "미확인")
        g.addWidget(lb, r, 0); g.addWidget(self.status, r, 1)
        r += 1
        for c, t in enumerate(["파라미터 [단위]", "값", "구분", "측정 조건 (데이터시트 표기 그대로)"]):
            h = QLabel(f"<b>{t}</b>")
            g.addWidget(h, r, c)
        r += 1
        self.num_edits = {}
        val = QDoubleValidator()
        val.setNotation(QDoubleValidator.StandardNotation)
        for key, label, unit, kind, tip in NUM_FIELDS:
            pv = m.params[key]
            lb = QLabel(f"{label} [{unit}]")
            lb.setToolTip(tip)
            e = QLineEdit("" if pv.value is None else f"{pv.value:g}")
            e.setPlaceholderText("미확인")
            e.setValidator(val)
            e.setAlignment(Qt.AlignRight)
            e.setMaximumWidth(110)
            e.setToolTip(tip)
            k = QComboBox(); k.addItems(KINDS); k.setCurrentText(pv.kind or kind); k.setMaximumWidth(80)
            c = QLineEdit(pv.cond); c.setPlaceholderText("예: Vgs=10V, Id=20A, Tj=25℃")
            g.addWidget(lb, r, 0); g.addWidget(e, r, 1); g.addWidget(k, r, 2); g.addWidget(c, r, 3)
            self.num_edits[key] = (e, k, c)
            r += 1
        lb = QLabel("Rds(on) vs Tj 정규화 곡선")
        lb.setToolTip("데이터시트 'Normalized Rds(on) vs Junction Temperature' 그래프에서 읽은 점.\n"
                      "형식: Tj:배율; Tj:배율 ...  예) -50:0.7; 25:1.0; 100:1.4; 150:1.75\n"
                      "비워두면 미확인 → 시뮬레이션 설정에 따라 일반 경향(가정값) 적용.")
        self.curve = QLineEdit(curve_to_str(m.rds_temp_curve))
        self.curve.setPlaceholderText("예) 25:1.0; 75:1.3; 125:1.6; 150:1.75")
        self.curve.setToolTip(lb.toolTip())
        g.addWidget(lb, r, 0); g.addWidget(self.curve, r, 1, 1, 3)
        sc.setWidget(body)
        lay.addWidget(sc)
        bb = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
        bb.button(QDialogButtonBox.Ok).setText("저장")
        bb.button(QDialogButtonBox.Cancel).setText("취소")
        bb.accepted.connect(self._accept)
        bb.rejected.connect(self.reject)
        lay.addWidget(bb)

    def _accept(self):
        m = self.m
        for key, e in self.text_edits.items():
            setattr(m, key, e.text().strip())
        if not m.part_number:
            QMessageBox.warning(self, "입력 오류", "Part Number는 필수입니다.")
            return
        if m.part_number in self.existing:
            QMessageBox.warning(self, "입력 오류", f"'{m.part_number}' 은(는) 이미 등록되어 있습니다.")
            return
        m.data_status = self.status.currentText()
        for key, (e, k, c) in self.num_edits.items():
            t = e.text().strip().replace(",", "")
            try:
                v = float(t) if t else None
            except ValueError:
                QMessageBox.warning(self, "입력 오류", f"{key}: 숫자가 아닙니다 ({t})")
                return
            m.set(key, v, kind=k.currentText(), cond=c.text().strip())
        try:
            m.rds_temp_curve = parse_curve(self.curve.text())
            if len(m.rds_temp_curve) == 1:
                raise ValueError("2점 이상 필요")
        except Exception as ex:
            QMessageBox.warning(self, "입력 오류", f"Rds-Tj 곡선 형식 오류: {ex}")
            return
        # 기본 타당성 점검 (단위 실수 방지)
        rt, rm = m.get("rds_typ"), m.get("rds_max")
        msgs = []
        if rt is not None and rm is not None and rt > rm:
            msgs.append("Rds(on) TYP > MAX")
        if rm is not None and rm < 0.1:
            msgs.append("Rds(on)이 0.1mΩ 미만 — Ω 단위로 입력하지 않았는지 확인 (mΩ 단위)")
        for key, lim, unit in (("tr", 5000, "ns"), ("tf", 5000, "ns"), ("qg", 2000, "nC"), ("coss", 1e5, "pF")):
            v = m.get(key)
            if v is not None and (v > lim or v < 0):
                msgs.append(f"{key} = {v:g} {unit} — 단위 확인 필요")
        if msgs and QMessageBox.question(self, "값 확인", "다음 항목을 확인하십시오:\n- " + "\n- ".join(msgs)
                                         + "\n\n그대로 저장하시겠습니까?") != QMessageBox.Yes:
            return
        self.accept()
