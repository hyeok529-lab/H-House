"""H-Bridge 회로도 위젯: 각 MOSFET 의 예상 온도를 숫자와 색상으로 표시."""

from __future__ import annotations

from typing import Dict, Optional

from PySide6.QtCore import QPointF, QRectF, Qt
from PySide6.QtGui import QBrush, QColor, QFont, QLinearGradient, QPainter, QPen, QPolygonF
from PySide6.QtWidgets import QSizePolicy, QWidget

from .plots import temp_color_rgb


class HBridgeWidget(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setMinimumSize(420, 250)
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Expanding)
        self.tj: Dict[str, Optional[float]] = {}
        self.loss: Dict[str, Optional[float]] = {}
        self.tmin, self.tmax = 25.0, 150.0
        self.vbus, self.current, self.duty = 48.0, 5.0, 50.0
        self.part = ""
        self.current_dir = 1

    def set_data(self, tj, loss, tmin, tmax, vbus, current, duty, part, current_dir=1):
        self.tj, self.loss = tj, loss
        self.tmin, self.tmax = tmin, tmax
        self.vbus, self.current, self.duty, self.part = vbus, current, duty, part
        self.current_dir = current_dir
        self.update()

    def paintEvent(self, ev):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        W, H = self.width(), self.height()
        p.fillRect(self.rect(), QColor("#fbfcfe"))
        cbw = 26  # 컬러바 영역
        w = W - cbw - 60
        sx = w / 520.0
        sy = (H - 48) / 300.0  # 상단 제목 + 하단 주석 영역 확보
        s = min(sx, sy)
        ox = (w - 520 * s) / 2 + 6
        oy = 22

        def P(x, y):
            return QPointF(ox + x * s, oy + y * s)

        wire = QPen(QColor("#2b2f36"), max(1.5, 2 * s))
        p.setPen(wire)
        # 버스 라인
        p.drawLine(P(60, 20), P(460, 20))
        p.drawLine(P(60, 280), P(460, 280))
        f = QFont(self.font())
        f.setPointSizeF(max(7.5, 9 * s))
        f.setBold(True)
        p.setFont(f)
        p.drawText(P(5, 25), f"+{self.vbus:g}V")
        p.drawText(P(5, 285), "GND")
        # 레그 세로선
        for x in (130, 390):
            p.drawLine(P(x, 20), P(x, 280))
        # 부하 (코일)
        p.drawLine(P(130, 150), P(205, 150))
        p.drawLine(P(315, 150), P(390, 150))
        coil = QPen(QColor("#6b4f2a"), max(1.5, 2 * s))
        p.setPen(coil)
        for k in range(4):
            p.drawArc(QRectF(P(205 + k * 27.5, 138), P(232.5 + k * 27.5, 162)), 0, 180 * 16)
        p.setPen(QColor("#444"))
        f2 = QFont(self.font()); f2.setPointSizeF(max(7, 8 * s)); p.setFont(f2)
        p.drawText(QRectF(P(185, 166), P(335, 190)), Qt.AlignCenter, "리니어 모터 (부하)")
        p.drawText(P(112, 145), "A"); p.drawText(P(398, 145), "B")
        # 전류 화살표
        p.setPen(QPen(QColor("#1f5fbf"), max(1.2, 1.5 * s)))
        p.setBrush(QColor("#1f5fbf"))
        y = 118
        x0, x1 = (215, 305) if self.current_dir >= 0 else (305, 215)
        p.drawLine(P(x0, y), P(x1, y))
        d = 8 if self.current_dir >= 0 else -8
        p.drawPolygon(QPolygonF([P(x1, y), P(x1 - d, y - 5), P(x1 - d, y + 5)]))
        p.drawText(QRectF(P(185, 92), P(335, 112)), Qt.AlignCenter, f"I={self.current:g}A, D={self.duty:g}%")

        # MOSFET 블록
        pos = {"Q1": (130, 80), "Q2": (130, 220), "Q3": (390, 80), "Q4": (390, 220)}
        for n, (cx, cy) in pos.items():
            t = self.tj.get(n)
            rect = QRectF(P(cx - 52, cy - 32), P(cx + 52, cy + 32))
            if t is None:
                col = QColor("#d9d9d9")
            else:
                col = QColor(*temp_color_rgb(t, self.tmin, self.tmax))
            p.setPen(QPen(QColor("#222"), 1.2))
            p.setBrush(col)
            p.drawRoundedRect(rect, 6 * s, 6 * s)
            lum = 0.299 * col.red() + 0.587 * col.green() + 0.114 * col.blue()
            p.setPen(QColor("#000" if lum > 140 else "#fff"))
            # 글자 크기를 상자 높이에 비례 (작은 창에서도 겹치지 않게)
            rh = rect.height()
            def font_px(ratio, bold=False):
                ft = QFont(self.font()); ft.setPixelSize(max(7, int(rh * ratio))); ft.setBold(bold); return ft
            third = rh / 3
            p.setFont(font_px(0.24, True))
            p.drawText(QRectF(rect.left(), rect.top(), rect.width(), third), Qt.AlignCenter, n)
            p.setFont(font_px(0.30, True))
            p.drawText(QRectF(rect.left(), rect.top() + third, rect.width(), third), Qt.AlignCenter,
                       "미확인" if t is None else f"{t:.1f} ℃")
            p.setFont(font_px(0.22))
            l = self.loss.get(n)
            p.drawText(QRectF(rect.left(), rect.top() + 2 * third, rect.width(), third), Qt.AlignCenter,
                       "-" if l is None else f"{l * 1e3:.0f} mW")

        # 컬러바
        bx = W - cbw - 44
        by, bh = 22, H - 52
        g = QLinearGradient(0, by + bh, 0, by)
        for k in range(11):
            r, gg, b = temp_color_rgb(self.tmin + (self.tmax - self.tmin) * k / 10, self.tmin, self.tmax)
            g.setColorAt(k / 10, QColor(r, gg, b))
        p.setPen(QPen(QColor("#555"), 0.8))
        p.setBrush(QBrush(g))
        p.drawRect(QRectF(bx, by, 14, bh))
        f6 = QFont(self.font()); f6.setPointSizeF(7.5); p.setFont(f6)
        p.setPen(QColor("#333"))
        for k in range(5):
            t = self.tmin + (self.tmax - self.tmin) * k / 4
            yy = by + bh - bh * k / 4
            p.drawLine(QPointF(bx + 14, yy), QPointF(bx + 18, yy))
            p.drawText(QPointF(bx + 20, yy + 4), f"{t:.0f}℃")
        # 주석
        p.setPen(QColor("#a33"))
        p.drawText(QRectF(4, H - 20, W - 8, 18), Qt.AlignLeft | Qt.AlignVCenter,
                   "※ 열 계산 결과의 색상 시각화이며 유한요소(FEA) 해석 결과가 아닙니다.")
        p.setPen(QColor("#234"))
        f7 = QFont(self.font()); f7.setBold(True); f7.setPointSizeF(8.5); p.setFont(f7)
        p.drawText(QRectF(4, 2, W - 8, 18), Qt.AlignLeft | Qt.AlignVCenter,
                   f"H-Bridge (Bipolar PWM) — {self.part or 'MOSFET 미선택'}")
        p.end()
