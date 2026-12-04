"""메인 윈도우."""

from __future__ import annotations

import os
import traceback
from typing import Dict, List, Optional

from PySide6.QtCore import QSettings, Qt, QTimer
from PySide6.QtGui import QAction, QColor, QDoubleValidator, QFont, QKeySequence
from PySide6.QtWidgets import (QAbstractItemView, QCheckBox, QComboBox, QDoubleSpinBox, QFileDialog, QFormLayout,
                               QFrame, QGroupBox, QHBoxLayout, QHeaderView, QLabel, QLineEdit, QListWidget,
                               QListWidgetItem, QMainWindow, QMessageBox, QPushButton, QScrollArea, QSpinBox,
                               QSplitter, QStatusBar, QTableWidget, QTableWidgetItem, QTabWidget, QToolBar,
                               QVBoxLayout, QWidget)

from .. import APP_NAME, DISCLAIMER, __version__
from ..database import MosfetDatabase, compare
from ..file_io import (export_db_csv, export_db_excel, export_results_excel, import_db_csv, import_db_excel,
                       load_project, save_project)
from ..loss_calc import DEVICES, LOSS_LABELS, LOSS_TERMS, current_samples, required_inputs
from ..models import (CURRENT_MODES, NUM_FIELD_MAP, NUM_FIELDS, SW_MODES, THERMAL_SOURCES, TOPOLOGY_MODES,
                      DriveConditions, SimSettings, ThermalConditions)
from ..thermal import TIME_LABELS, TIME_POINTS, evaluate, pcb_rth_estimate
from ..units import fmt
from . import plots
from .mosfet_dialog import MosfetDialog
from .schematic import HBridgeWidget

LEVEL_COLORS = {"위험": "#c62828", "경고": "#e67e00", "주의": "#8a6d00", "정보": "#456"}

STYLE = """
QMainWindow, QWidget { color: #1a1f27; }
QMainWindow { background: #eef1f5; }
QLineEdit { background: #ffffff; color: #1a1f27; border: 1px solid #b8c0ca; border-radius: 2px;
            padding: 1px 3px; min-height: 18px; }
QLineEdit:focus { border: 1px solid #2f6fc0; }
QComboBox QAbstractItemView { background: #ffffff; color: #1a1f27; selection-background-color: #cfe0f7;
                              selection-color: #1a1f27; }
QListWidget { background: #ffffff; }
QScrollArea, QScrollArea > QWidget > QWidget { background: #eef1f5; }
QStatusBar { color: #1a1f27; }
QToolBar QLineEdit { background: #ffffff; color: #1a1f27; }
QGroupBox { font-weight: bold; border: 1px solid #c5ccd6; border-radius: 4px; margin-top: 10px;
            background: #ffffff; padding: 6px 4px 4px 4px; }
QGroupBox::title { subcontrol-origin: margin; left: 8px; padding: 0 4px; color: #1f3a5f; }
QToolBar { background: #1f3a5f; spacing: 4px; padding: 3px; border: none; }
QToolBar QToolButton { color: white; padding: 4px 8px; border-radius: 3px; }
QToolBar QToolButton:hover { background: #2f5585; }
QToolBar QLabel { color: #dfe7f1; }
QHeaderView::section { color: #1a1f27; background: #dfe5ee; padding: 3px; border: 0px; border-right: 1px solid #c5ccd6;
                       border-bottom: 1px solid #c5ccd6; font-weight: bold; }
QTableWidget { color: #1a1f27; gridline-color: #e1e5ea; background: white; alternate-background-color: #f6f8fb; }
QTableWidget::item:selected { background: #cfe0f7; color: black; }
QTabWidget::pane { border: 1px solid #c5ccd6; background: white; }
QTabBar::tab { color: #1a1f27; padding: 4px 8px; background: #dfe5ee; border: 1px solid #c5ccd6; border-bottom: none; }
QTabBar::tab:selected { background: white; font-weight: bold; }
QPushButton#run { background: #2e7d32; color: white; font-weight: bold; padding: 4px 12px; border-radius: 3px; }
QLabel#disclaimer { color: #8a1c1c; }
QLabel#summary { color: #1a1f27; background: #f8fafc; border: 1px solid #c5ccd6; border-radius: 3px; padding: 4px; }
"""


def apply_light_theme(app):
    """Windows 다크 모드 등 시스템 색상과 무관하게 밝은 테마로 고정.

    Fusion 스타일은 OS 팔레트(다크 모드면 흰 글씨)를 그대로 받아오는데, 이 프로그램의 스타일시트는
    밝은 배경을 지정하므로 '흰 배경 + 흰 글씨'가 되어 글자가 사라진다. 팔레트를 명시적으로 고정해 방지한다.
    """
    from PySide6.QtGui import QPalette
    try:  # Qt 6.8+: OS 색 구성표 추종 해제
        app.styleHints().setColorScheme(Qt.ColorScheme.Light)
    except Exception:
        pass
    pal = QPalette()
    colors = {
        QPalette.Window: "#eef1f5", QPalette.WindowText: "#1a1f27", QPalette.Base: "#ffffff",
        QPalette.AlternateBase: "#f6f8fb", QPalette.Text: "#1a1f27", QPalette.Button: "#f3f5f8",
        QPalette.ButtonText: "#1a1f27", QPalette.BrightText: "#ffffff", QPalette.Highlight: "#2f6fc0",
        QPalette.HighlightedText: "#ffffff", QPalette.ToolTipBase: "#ffffdc", QPalette.ToolTipText: "#1a1f27",
        QPalette.PlaceholderText: "#9aa3ad", QPalette.Link: "#1f5fbf", QPalette.Light: "#ffffff",
        QPalette.Midlight: "#e3e7ec", QPalette.Mid: "#b8c0ca", QPalette.Dark: "#8a939e", QPalette.Shadow: "#5a626c",
    }
    for role, c in colors.items():
        pal.setColor(QPalette.All, role, QColor(c))
    for role in (QPalette.WindowText, QPalette.Text, QPalette.ButtonText):
        pal.setColor(QPalette.Disabled, role, QColor("#9aa3ad"))
    app.setPalette(pal)


class OptLine(QLineEdit):
    """빈 값(=미설정)을 허용하는 숫자 입력."""

    def __init__(self, value: Optional[float] = None, placeholder="미설정", parent=None):
        super().__init__(parent)
        v = QDoubleValidator()
        v.setNotation(QDoubleValidator.StandardNotation)
        self.setValidator(v)
        self.setPlaceholderText(placeholder)
        self.setAlignment(Qt.AlignRight)
        self.set_value(value)

    def value(self) -> Optional[float]:
        t = self.text().strip().replace(",", "")
        try:
            return float(t) if t else None
        except ValueError:
            return None

    def set_value(self, v):
        self.setText("" if v is None else f"{v:g}")


class NumItem(QTableWidgetItem):
    """숫자 정렬 가능한 셀. None 은 '미확인'으로 표시하고 정렬 시 항상 뒤로."""

    def __init__(self, v: Optional[float], text: Optional[str] = None, digits=3):
        super().__init__(text if text is not None else ("미확인" if v is None else _num_text(v, digits)))
        self.v = v
        self.setTextAlignment(Qt.AlignRight | Qt.AlignVCenter)
        if v is None:
            self.setForeground(QColor("#999"))

    def __lt__(self, other):
        if isinstance(other, NumItem):
            a, b = self.v, other.v
            asc = True
            tw = self.tableWidget()
            if tw is not None:
                asc = tw.horizontalHeader().sortIndicatorOrder() == Qt.AscendingOrder
            if a is None and b is None:
                return False
            if a is None:
                return not asc
            if b is None:
                return asc
            return a < b
        return super().__lt__(other)


def _num_text(v, digits=3):
    if isinstance(v, int) or (abs(v) >= 100 and float(v).is_integer()):
        return f"{v:g}"
    if abs(v) >= 100:
        return f"{v:.1f}"
    return f"{v:.{digits}f}" if abs(v) < 10 else f"{v:.2f}"


def dspin(val, lo, hi, step, dec, suffix=""):
    s = QDoubleSpinBox()
    s.setRange(lo, hi)
    s.setDecimals(dec)
    s.setSingleStep(step)
    s.setValue(val)
    s.setAlignment(Qt.AlignRight)
    s.setKeyboardTracking(False)
    if suffix:
        s.setSuffix(" " + suffix)
    return s


def ispin(val, lo, hi, suffix=""):
    s = QSpinBox()
    s.setRange(lo, hi)
    s.setValue(val)
    s.setAlignment(Qt.AlignRight)
    s.setKeyboardTracking(False)
    if suffix:
        s.setSuffix(" " + suffix)
    return s


class MainWindow(QMainWindow):
    COMPARE_COLS = [
        ("rank", "추천\n순위"), ("pn", "모델명"), ("mfr", "제조사"), ("pkg", "패키지"), ("status", "데이터\n상태"),
        ("vds", "Vds\n[V]"), ("id", "Id\n[A]"), ("rds", "Rds(on)\n[mΩ]"), ("qg", "Qg\n[nC]"), ("qgd", "Qgd\n[nC]"),
        ("trtf", "tr / tf\n[ns]"), ("qrr", "Qrr\n[nC]"), ("rja", "RθJA\n[℃/W]"), ("rjc", "RθJC\n[℃/W]"),
        ("pcond", "도통 손실\n[W/브리지]"), ("psw", "스위칭 손실\n[W/브리지]"), ("ptot", "전체 손실\n[W/브리지]"),
        ("pmax", "최대 소자\n손실 [W]"), ("dt", "최대 ΔT\n[℃]"), ("tj", "최대 Tj\n[℃]"),
        ("red", "기준 대비\n손실 감소 [%]"), ("fom1", "FOM\nRds×Qg"), ("fom2", "FOM\nRds×Qgd"), ("note", "비고"),
    ]

    def __init__(self, db_path: Optional[str] = None):
        super().__init__()
        self.setWindowTitle(f"{APP_NAME}  v{__version__}")
        self.resize(1680, 1000)
        self.setStyleSheet(STYLE)
        self.db = MosfetDatabase(db_path or MosfetDatabase.default_path()).load()
        self.project_path: Optional[str] = None
        self.selected_pn: str = ""
        self.reference_pn: str = ""
        self.rows = []
        self.sel_res = None
        self._loading = False
        self._dirty_tabs = set()

        self.timer = QTimer(self)
        self.timer.setSingleShot(True)
        self.timer.setInterval(250)
        self.timer.timeout.connect(self.recalc)

        self._build_toolbar()
        self._build_ui()
        self.setStatusBar(QStatusBar())
        demo = next((m for m in self.db.items if m.data_status == "예시"), None)
        self.selected_pn = demo.part_number if demo else (self.db.items[0].part_number if self.db.items else "")
        self.reference_pn = self.selected_pn
        self._refresh_filters()
        self.recalc()

    # ------------------------------------------------------------------ UI
    def _build_toolbar(self):
        tb = QToolBar("main")
        tb.setMovable(False)
        self.addToolBar(tb)
        tb.addWidget(QLabel(" 프로젝트명 "))
        self.project_name = QLineEdit("리니어 모터 H-Bridge")
        self.project_name.setFixedWidth(220)
        tb.addWidget(self.project_name)
        tb.addSeparator()

        def act(text, slot, shortcut=None, tip=""):
            a = QAction(text, self)
            a.triggered.connect(slot)
            if shortcut:
                a.setShortcut(QKeySequence(shortcut))
            a.setToolTip(tip or text)
            tb.addAction(a)
            return a

        act("새 프로젝트", self.new_project, "Ctrl+N")
        act("프로젝트 저장", self.save_project, "Ctrl+S")
        act("불러오기", self.open_project, "Ctrl+O")
        tb.addSeparator()
        act("MOSFET 등록", self.add_mosfet, "Ctrl+M")
        act("MOSFET 수정", self.edit_mosfet, "Ctrl+E")
        act("MOSFET 삭제", self.delete_mosfet)
        tb.addSeparator()
        act("Excel 가져오기", lambda: self.import_db("xlsx"))
        act("Excel 내보내기", lambda: self.export_db("xlsx"))
        act("CSV 가져오기", lambda: self.import_db("csv"))
        act("CSV 내보내기", lambda: self.export_db("csv"))
        act("결과 저장", self.export_results, tip="비교 결과와 선택 소자 상세를 Excel로 저장")
        tb.addSeparator()
        run = act("▶ 시뮬레이션 실행", self.recalc, "F5", "입력 변경 시 자동 갱신됩니다. F5로 강제 재계산.")
        run.setFont(QFont(self.font().family(), -1, QFont.Bold))

    def _build_ui(self):
        left = self._build_left()
        center = self._build_center()
        right = self._build_right()
        top = QSplitter(Qt.Horizontal)
        top.addWidget(left)
        top.addWidget(center)
        top.addWidget(right)
        top.setStretchFactor(1, 1)
        self._split_top = top
        bottom = self._build_bottom()
        vs = QSplitter(Qt.Vertical)
        vs.addWidget(top)
        vs.addWidget(bottom)
        self._split_v = vs
        self._sized = False
        wrap = QWidget()
        lay = QVBoxLayout(wrap)
        lay.setContentsMargins(4, 4, 4, 2)
        lay.addWidget(vs)
        disc = QLabel("⚠ " + DISCLAIMER)
        disc.setObjectName("disclaimer")
        lay.addWidget(disc)
        self.setCentralWidget(wrap)

    def showEvent(self, ev):
        super().showEvent(ev)
        if not self._sized:  # 최초 표시 시 실제 창 크기에 비례해 영역 배분 (모니터·배율 대응)
            self._sized = True
            W, H = max(self.width(), 800), max(self.height(), 500)
            left = max(300, int(W * 0.21))
            right = max(330, int(W * 0.24))
            self._split_top.setSizes([left, W - left - right, right])
            self._split_v.setSizes([int(H * 0.66), int(H * 0.34)])
            self._split_center.setSizes([int(H * 0.66 * 0.5), int(H * 0.66 * 0.5)])

    def _build_left(self):
        w = QWidget()
        v = QVBoxLayout(w)
        v.setContentsMargins(2, 2, 2, 2)
        d = DriveConditions()
        # 공통 구동 조건 ------------------------------------------------------
        g = QGroupBox("공통 구동 조건")
        f = QFormLayout(g)
        f.setLabelAlignment(Qt.AlignRight)
        self.in_vbus = dspin(d.vbus, 1, 1000, 1, 1, "V")
        self.in_vbus.setToolTip("DC Bus 전압. MOSFET이 차단해야 하는 전압 = Vbus (출력 Vpp 아님).")
        self.lbl_vpp = QLabel()
        self.in_cur = dspin(d.load_current, 0, 500, 0.5, 2, "A")
        self.in_cmode = QComboBox()
        for k, t in CURRENT_MODES.items():
            self.in_cmode.addItem(t, k)
        self.in_cmode.setToolTip("DC: 방향 고정 일정 전류 (정지 추력 등, 최악 조건).\n"
                                 "정현파: 모터 저주파 교류 전류. Peak/RMS 구분 입력 (Ipk = √2 × Irms).\n"
                                 "손실은 전류 파형 1주기에 대한 시간 적분으로 계산합니다.")
        self.lbl_cur = QLabel()
        self.in_fsw = dspin(d.fsw_khz, 0.1, 2000, 1, 2, "kHz")
        self.in_per = dspin(d.period_us, 0.5, 10000, 1, 3, "μs")
        self.in_per.setToolTip("PWM 주기 = 1 / 주파수 (자동 연동)")
        self.in_duty = dspin(d.duty_pct, 0, 100, 1, 1, "%")
        self.in_duty.setToolTip("Q1·Q4 ON 비율 D. 출력 평균 전압 = (2D − 1) × Vbus. 50% → 평균 0V.")
        self.in_vgs = dspin(d.vgs_drive, 1, 25, 0.5, 1, "V")
        self.in_ta = dspin(d.ambient_c, -40, 125, 1, 1, "℃")
        self.in_ch = ispin(d.channels, 1, 64, "EA")
        self.in_ch.setToolTip("H-Bridge 채널(브리지) 수. 전체 손실 = 채널당 손실 × 채널 수.")
        self.in_qty = ispin(d.mosfet_qty, 4, 64, "EA")
        self.in_qty.setSingleStep(4)
        self.in_qty.setToolTip("채널당 MOSFET 수량. 기본 4개. 8개면 위치당 2개 병렬(이상적 전류 분배 가정).")
        self.lbl_qty = QLabel()
        self.in_rg = OptLine(None)
        self.in_rg.setToolTip("외부 게이트 저항 [Ω]. 미설정 시 게이트 손실 분배·상세 스위칭 계산 불가.")
        self.in_rdrv = OptLine(None)
        self.in_rdrv.setToolTip("게이트 드라이버 출력 저항 [Ω] (드라이버 데이터시트의 Rsource/Rsink 평균).")
        self.in_dt = OptLine(None)
        self.in_dt.setToolTip("데드타임 [ns]. 이 시간 동안 바디 다이오드가 도통하여 Vsd × I 손실 발생.\n"
                              "미설정 시 다이오드 손실 계산에서 제외(과소평가)됩니다.")
        self.in_op = dspin(d.operation_time_s, 0.1, 360000, 10, 1, "sec")
        self.in_rdsb = QComboBox()
        self.in_rdsb.addItems(["MAX", "TYP"])
        self.in_rdsb.setToolTip("도통 손실 계산에 사용할 Rds(on) 기준. 설계 검토는 MAX 권장.")
        rows = [("DC Bus 전압", self.in_vbus), ("출력 전압 범위", self.lbl_vpp), ("부하 전류", self.in_cur),
                ("전류 조건", self.in_cmode), ("", self.lbl_cur), ("PWM 주파수", self.in_fsw),
                ("PWM 주기", self.in_per), ("Duty (Q1·Q4)", self.in_duty), ("게이트 구동 전압", self.in_vgs),
                ("주변 온도", self.in_ta), ("H-Bridge 채널 수", self.in_ch), ("채널당 MOSFET 수량", self.in_qty),
                ("", self.lbl_qty), ("외부 게이트 저항 [Ω]", self.in_rg), ("드라이버 출력저항 [Ω]", self.in_rdrv),
                ("데드타임 [ns]", self.in_dt), ("운전 시간", self.in_op), ("Rds(on) 기준", self.in_rdsb)]
        for a, b in rows:
            f.addRow(a, b)
        for lb in (self.lbl_vpp, self.lbl_cur, self.lbl_qty):
            lb.setStyleSheet("color:#456; font-weight:normal;")
        v.addWidget(g)

        # PCB 방열 ------------------------------------------------------------
        t = ThermalConditions()
        g = QGroupBox("PCB 방열 조건")
        f = QFormLayout(g)
        f.setLabelAlignment(Qt.AlignRight)
        self.in_rsrc = QComboBox()
        for k, tx in THERMAL_SOURCES.items():
            self.in_rsrc.addItem(tx, k)
        self.in_rmeas = OptLine(None, "미입력")
        self.in_rmeas.setToolTip("실제 보드에서 측정한 RθJA [℃/W] (가장 신뢰도 높음).")
        self.in_layers = ispin(t.pcb_layers, 1, 32, "층")
        self.in_oz = dspin(t.copper_oz, 0.5, 6, 0.5, 1, "oz")
        self.in_oz.setToolTip("동박 두께. 1oz ≈ 35μm, 2oz ≈ 70μm.")
        self.in_area = dspin(t.copper_area_mm2, 10, 100000, 50, 0, "mm²")
        self.in_area.setToolTip("소자 1개당 방열 동박 면적 (상면 기준). 645mm² = 1in².")
        self.in_vias = ispin(t.thermal_vias, 0, 500, "EA")
        self.in_viad = dspin(t.via_drill_mm, 0.1, 1.0, 0.05, 2, "mm")
        self.in_space = dspin(t.spacing_mm, 1, 200, 1, 1, "mm")
        self.in_space.setToolTip("MOSFET 중심 간 간격 (2×2 배치 가정: Q1 Q3 / Q2 Q4).")
        self.in_hs = QCheckBox("히트싱크 사용")
        self.in_hsr = OptLine(None, "Rθ 미입력")
        self.in_hsr.setToolTip("히트싱크 열저항 [℃/W] (TIM 포함, 소자 1개 기준). PCB 근사 모드에서 병렬 경로로 반영.")
        self.in_forced = QCheckBox("강제 냉각 (팬)")
        self.in_air = dspin(t.air_velocity, 0, 20, 0.5, 1, "m/s")
        self.in_coup = QCheckBox("소자 간 열 간섭 반영")
        self.in_coup.setChecked(True)
        self.in_coupm = OptLine(None, "자동(근사)")
        self.in_coupm.setToolTip("인접 소자(간격 = 입력 간격) 간 상호 열저항 [℃/W]. 실측값 입력 권장.")
        self.in_tc_known = QCheckBox("케이스 온도 알고 있음")
        self.in_tc = OptLine(None, "Tc [℃]")
        self.in_tc.setToolTip("Tc를 알면 Tj = Tc + P × RθJC 로 계산 (RθJA 경로 미사용).")
        self.lbl_pcb = QLabel()
        self.lbl_pcb.setWordWrap(True)
        self.lbl_pcb.setStyleSheet("color:#456; font-weight:normal;")
        for a, b in [("열저항 기준", self.in_rsrc), ("실측 RθJA [℃/W]", self.in_rmeas), ("PCB Layer 수", self.in_layers),
                     ("동박 두께", self.in_oz), ("방열 동박 면적", self.in_area), ("Thermal Via 수량", self.in_vias),
                     ("Via 드릴 직경", self.in_viad), ("MOSFET 간격", self.in_space), ("", self.in_hs),
                     ("히트싱크 Rθ [℃/W]", self.in_hsr), ("", self.in_forced), ("풍속", self.in_air),
                     ("", self.in_coup), ("상호 열저항 [℃/W]", self.in_coupm), ("", self.in_tc_known),
                     ("케이스 온도 [℃]", self.in_tc), ("PCB 근사", self.lbl_pcb)]:
            f.addRow(a, b)
        v.addWidget(g)

        # 시뮬레이션 설정 -------------------------------------------------------
        g = QGroupBox("시뮬레이션 설정")
        f = QFormLayout(g)
        f.setLabelAlignment(Qt.AlignRight)
        self.in_swm = QComboBox()
        for k, tx in SW_MODES.items():
            self.in_swm.addItem(tx, k)
        self.in_swm.setToolTip("간이: 데이터시트 tr/tf (저항부하 측정값이라 실제와 차이 큼)\n"
                               "상세: Qgs/Qgd, Vplateau, Rg(int+ext+driver)로 전이 시간 계산\n"
                               "실측: 이중펄스 시험 등으로 측정한 Eon/Eoff 사용")
        self.in_topo = QComboBox()
        for k, tx in TOPOLOGY_MODES.items():
            self.in_topo.addItem(tx, k)
        self.in_topo.setCurrentIndex(1)
        self.in_iter = QCheckBox("Rds(on)-온도 반복 계산 (열평형)")
        self.in_iter.setChecked(True)
        self.in_gen = QCheckBox("곡선 미입력 시 일반 경향 적용 [가정]")
        self.in_gen.setChecked(True)
        self.in_gen.setToolTip("Rds(on) vs Tj 곡선이 없으면 +0.45%/℃ (150℃에서 약 1.75배) 가정값 적용.")
        self.in_cth = OptLine(None, "미사용")
        self.in_cth.setToolTip("Cth 미입력 소자에 사용할 가정 열용량 [J/℃]. 사용 시 결과에 '가정값' 표시.")
        for a, b in [("스위칭 손실 계산", self.in_swm), ("소자 분배 모델", self.in_topo), ("", self.in_iter),
                     ("", self.in_gen), ("가정 열용량 [J/℃]", self.in_cth)]:
            f.addRow(a, b)
        v.addWidget(g)

        g = QGroupBox("실측 온도 비교 (선택 소자)")
        f = QFormLayout(g)
        self.in_meas = {}
        for n in DEVICES:
            e = OptLine(None, "실측 Tj/Tc [℃]")
            self.in_meas[n] = e
            f.addRow(n, e)
        v.addWidget(g)
        v.addStretch(1)

        # 신호 연결
        for wd in (self.in_vbus, self.in_cur, self.in_duty, self.in_vgs, self.in_ta, self.in_op, self.in_oz,
                   self.in_area, self.in_viad, self.in_space, self.in_air):
            wd.valueChanged.connect(self.schedule)
        for wd in (self.in_ch, self.in_qty, self.in_layers, self.in_vias):
            wd.valueChanged.connect(self.schedule)
        for wd in (self.in_cmode, self.in_rdsb, self.in_rsrc, self.in_swm, self.in_topo):
            wd.currentIndexChanged.connect(self.schedule)
        for wd in (self.in_hs, self.in_forced, self.in_coup, self.in_tc_known, self.in_iter, self.in_gen):
            wd.toggled.connect(self.schedule)
        for wd in [self.in_rg, self.in_rdrv, self.in_dt, self.in_rmeas, self.in_hsr, self.in_coupm, self.in_tc,
                   self.in_cth] + list(self.in_meas.values()):
            wd.textChanged.connect(self.schedule)
        self.in_fsw.valueChanged.connect(self._fsw_changed)
        self.in_per.valueChanged.connect(self._per_changed)

        for fl in w.findChildren(QFormLayout):
            fl.setFieldGrowthPolicy(QFormLayout.AllNonFixedFieldsGrow)
        for wd in w.findChildren(QWidget):
            if isinstance(wd, (QDoubleSpinBox, QSpinBox, QLineEdit, QComboBox)):
                wd.setMinimumWidth(110)
        sc = QScrollArea()
        sc.setWidgetResizable(True)
        sc.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        sc.setWidget(w)
        sc.setMinimumWidth(350)
        sc.setFrameShape(QFrame.NoFrame)
        return sc

    def _fsw_changed(self, v):
        if v > 0:
            self.in_per.blockSignals(True)
            self.in_per.setValue(1e3 / v)
            self.in_per.blockSignals(False)
        self.schedule()

    def _per_changed(self, v):
        if v > 0:
            self.in_fsw.blockSignals(True)
            self.in_fsw.setValue(1e3 / v)
            self.in_fsw.blockSignals(False)
        self.schedule()

    def _build_center(self):
        w = QWidget()
        v = QVBoxLayout(w)
        v.setContentsMargins(2, 2, 2, 2)
        top = QHBoxLayout()
        self.schem = HBridgeWidget()
        self.schem.setMinimumSize(320, 190)
        top.addWidget(self.schem, 3)
        self.summary = QLabel()
        self.summary.setObjectName("summary")
        self.summary.setTextFormat(Qt.RichText)
        self.summary.setAlignment(Qt.AlignTop | Qt.AlignLeft)
        self.summary.setMinimumWidth(250)
        self.summary.setWordWrap(True)
        ssc = QScrollArea()
        ssc.setWidgetResizable(True)
        ssc.setFrameShape(QFrame.NoFrame)
        ssc.setWidget(self.summary)
        ssc.setMinimumWidth(270)
        ssc.setMaximumWidth(360)
        top.addWidget(ssc, 2)
        tw = QWidget()
        tw.setLayout(top)
        tw.setMinimumHeight(200)

        self.tabs = QTabWidget()
        self.pc_time = plots.PlotCanvas()
        self.time_table = QTableWidget()
        tt = QWidget(); tl = QHBoxLayout(tt); tl.setContentsMargins(0, 0, 0, 0)
        tl.addWidget(self.pc_time, 3); tl.addWidget(self.time_table, 2)
        self.pc_iloss = plots.PlotCanvas()
        self.pc_itemp = plots.PlotCanvas()
        it = QWidget(); il = QHBoxLayout(it); il.setContentsMargins(0, 0, 0, 0)
        il.addWidget(self.pc_iloss); il.addWidget(self.pc_itemp)
        self.pc_freq = plots.PlotCanvas()
        self.pc_duty = plots.PlotCanvas()
        self.pc_mloss = plots.PlotCanvas()
        self.pc_mtemp = plots.PlotCanvas()
        self.pc_rq = plots.PlotCanvas()
        self.pc_qd = plots.PlotCanvas()
        self.loss_table = QTableWidget()
        self.tab_widgets = [
            ("① 시간-온도", tt), ("②③ 전류", it), ("④ 주파수", self.pc_freq), ("⑤ Duty", self.pc_duty),
            ("⑥ 손실 비교", self.pc_mloss), ("⑦ 온도 비교", self.pc_mtemp), ("⑨ Rds–Qg", self.pc_rq),
            ("⑩ Q1~Q4", self.pc_qd), ("손실 표", self.loss_table),
        ]
        for name, wd in self.tab_widgets:
            self.tabs.addTab(wd, name)
        tips = ["시간에 따른 MOSFET 온도", "전류에 따른 전력 손실 / 온도 상승", "PWM 주파수에 따른 발열",
                "Duty에 따른 MOSFET별 발열", "MOSFET 모델별 전력 손실 비교", "MOSFET 모델별 예상 온도 비교",
                "Rds(on)과 Qg 상관관계", "H-Bridge Q1~Q4 온도 분포", "소자별 손실 상세 표"]
        for i, t in enumerate(tips):
            self.tabs.setTabToolTip(i, t)
        self.tabs.currentChanged.connect(lambda i: self._update_tab(i))
        sp = QSplitter(Qt.Vertical)
        sp.addWidget(tw)
        sp.addWidget(self.tabs)
        sp.setSizes([290, 390])
        self._split_center = sp
        v.addWidget(sp)
        return w

    def _build_right(self):
        w = QWidget()
        v = QVBoxLayout(w)
        v.setContentsMargins(2, 2, 2, 2)
        g = QGroupBox("MOSFET 상세 파라미터")
        gl = QVBoxLayout(g)
        self.sel_combo = QComboBox()
        self.sel_combo.currentIndexChanged.connect(self._sel_combo_changed)
        gl.addWidget(self.sel_combo)
        self.param_table = QTableWidget(0, 3)
        self.param_table.setHorizontalHeaderLabels(["항목", "값", "구분 / 측정 조건"])
        self.param_table.verticalHeader().setVisible(False)
        self.param_table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeToContents)
        self.param_table.horizontalHeader().setSectionResizeMode(1, QHeaderView.Interactive); self.param_table.setColumnWidth(1, 95)
        self.param_table.horizontalHeader().setSectionResizeMode(2, QHeaderView.Stretch)
        self.param_table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.param_table.setAlternatingRowColors(True)
        self.param_table.verticalHeader().setDefaultSectionSize(20)
        self.param_table.doubleClicked.connect(lambda *_: self.edit_mosfet())
        self.param_table.setToolTip("더블클릭하여 수정")
        self.param_table.setMinimumHeight(300)
        gl.addWidget(self.param_table)
        v.addWidget(g, 4)
        g = QGroupBox("손실 구성 비율")
        gl = QVBoxLayout(g)
        self.pc_pie = plots.PlotCanvas(toolbar=False, figsize=(3.6, 2.2))
        self.pc_pie.setMinimumHeight(170)
        gl.addWidget(self.pc_pie)
        v.addWidget(g, 2)
        g = QGroupBox("정격 초과 경고")
        gl = QVBoxLayout(g)
        self.warn_list = QListWidget()
        self.warn_list.setWordWrap(True)
        gl.addWidget(self.warn_list)
        v.addWidget(g, 2)
        g = QGroupBox("계산 정확도 및 누락 데이터")
        gl = QVBoxLayout(g)
        self.acc_list = QListWidget()
        self.acc_list.setWordWrap(True)
        gl.addWidget(self.acc_list)
        v.addWidget(g, 3)
        sc = QScrollArea()
        sc.setWidgetResizable(True)
        sc.setWidget(w)
        sc.setFrameShape(QFrame.NoFrame)
        sc.setMinimumWidth(380)
        return sc

    def _build_bottom(self):
        g = QGroupBox("MOSFET 비교 테이블 · 추천 순위 · 기존 소자 대비 개선율 (동일 구동 조건)")
        v = QVBoxLayout(g)
        h = QHBoxLayout()
        self.f_text = QLineEdit()
        self.f_text.setPlaceholderText("모델명 검색")
        self.f_text.setFixedWidth(170)
        self.f_mfr = QComboBox(); self.f_mfr.setMinimumWidth(150)
        self.f_pkg = QComboBox(); self.f_pkg.setMinimumWidth(120)
        self.f_vmin = OptLine(None, "Vds ≥"); self.f_vmin.setFixedWidth(70)
        self.f_vmax = OptLine(None, "Vds ≤"); self.f_vmax.setFixedWidth(70)
        self.ref_combo = QComboBox(); self.ref_combo.setMinimumWidth(200)
        self.ref_combo.setToolTip("기존(현재 사용) 소자. 손실 감소율의 기준이 됩니다.")
        for wd, lb in ((self.f_text, "검색"), (self.f_mfr, "제조사"), (self.f_pkg, "패키지"),
                       (self.f_vmin, "전압 정격"), (self.f_vmax, "~"), (self.ref_combo, "기준(기존) 소자")):
            h.addWidget(QLabel(lb))
            h.addWidget(wd)
        h.addStretch(1)
        b_add = QPushButton("등록"); b_add.clicked.connect(self.add_mosfet)
        b_edit = QPushButton("수정"); b_edit.clicked.connect(self.edit_mosfet)
        b_dup = QPushButton("복제"); b_dup.clicked.connect(self.duplicate_mosfet)
        b_del = QPushButton("삭제"); b_del.clicked.connect(self.delete_mosfet)
        for b in (b_add, b_edit, b_dup, b_del):
            h.addWidget(b)
        v.addLayout(h)
        self.f_text.textChanged.connect(self.schedule)
        self.f_mfr.currentIndexChanged.connect(self.schedule)
        self.f_pkg.currentIndexChanged.connect(self.schedule)
        self.f_vmin.textChanged.connect(self.schedule)
        self.f_vmax.textChanged.connect(self.schedule)
        self.ref_combo.currentIndexChanged.connect(self._ref_changed)

        self.cmp = QTableWidget(0, len(self.COMPARE_COLS))
        self.cmp.setHorizontalHeaderLabels([c[1] for c in self.COMPARE_COLS])
        self.cmp.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.cmp.setSelectionMode(QAbstractItemView.SingleSelection)
        self.cmp.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.cmp.setAlternatingRowColors(True)
        self.cmp.setSortingEnabled(True)
        self.cmp.verticalHeader().setVisible(False)
        self.cmp.verticalHeader().setDefaultSectionSize(21)
        hh = self.cmp.horizontalHeader()
        hh.setMinimumHeight(38)
        hh.setSectionResizeMode(QHeaderView.Interactive)
        widths = {"rank": 44, "pn": 190, "mfr": 130, "pkg": 100, "status": 66, "note": 260, "trtf": 72}
        for i, (k, _) in enumerate(self.COMPARE_COLS):
            self.cmp.setColumnWidth(i, widths.get(k, 74))
        hh.setStretchLastSection(True)
        hh.setToolTip("열 머리글 클릭: 오름차순/내림차순 정렬 (미확인은 항상 아래)")
        self.cmp.itemSelectionChanged.connect(self._cmp_selected)
        self.cmp.doubleClicked.connect(lambda *_: self.edit_mosfet())
        v.addWidget(self.cmp)
        return g

    # --------------------------------------------------------------- 입력 수집
    def schedule(self, *_):
        if not self._loading:
            self.timer.start()

    def read_drive(self) -> DriveConditions:
        return DriveConditions(
            vbus=self.in_vbus.value(), load_current=self.in_cur.value(), current_mode=self.in_cmode.currentData(),
            fsw_khz=self.in_fsw.value(), duty_pct=self.in_duty.value(), vgs_drive=self.in_vgs.value(),
            ambient_c=self.in_ta.value(), mosfet_qty=self.in_qty.value(), channels=self.in_ch.value(),
            rg_ext=self.in_rg.value(), rg_driver=self.in_rdrv.value(), dead_time_ns=self.in_dt.value(),
            operation_time_s=self.in_op.value(), rds_basis=self.in_rdsb.currentText(),
            sw_mode=self.in_swm.currentData(), topology_mode=self.in_topo.currentData())

    def read_thermal(self) -> ThermalConditions:
        return ThermalConditions(
            rth_source=self.in_rsrc.currentData(), rth_measured=self.in_rmeas.value(),
            pcb_layers=self.in_layers.value(), copper_oz=self.in_oz.value(), copper_area_mm2=self.in_area.value(),
            thermal_vias=self.in_vias.value(), via_drill_mm=self.in_viad.value(), spacing_mm=self.in_space.value(),
            heatsink=self.in_hs.isChecked(), heatsink_rth=self.in_hsr.value(), forced_air=self.in_forced.isChecked(),
            air_velocity=self.in_air.value(), coupling_enabled=self.in_coup.isChecked(),
            coupling_manual=self.in_coupm.value(), case_temp_known=self.in_tc_known.isChecked(),
            case_temp_c=self.in_tc.value(), measured_tj={n: e.value() for n, e in self.in_meas.items()})

    def read_settings(self) -> SimSettings:
        return SimSettings(temp_iteration=self.in_iter.isChecked(), use_generic_rds_curve=self.in_gen.isChecked(),
                           assumed_cth=self.in_cth.value())

    def apply_inputs(self, d: DriveConditions, t: ThermalConditions, s: SimSettings):
        self._loading = True
        try:
            self.in_vbus.setValue(d.vbus); self.in_cur.setValue(d.load_current)
            self.in_cmode.setCurrentIndex(max(0, self.in_cmode.findData(d.current_mode)))
            self.in_fsw.setValue(d.fsw_khz); self.in_per.setValue(1e3 / d.fsw_khz)
            self.in_duty.setValue(d.duty_pct); self.in_vgs.setValue(d.vgs_drive); self.in_ta.setValue(d.ambient_c)
            self.in_qty.setValue(d.mosfet_qty); self.in_ch.setValue(d.channels)
            self.in_rg.set_value(d.rg_ext); self.in_rdrv.set_value(d.rg_driver); self.in_dt.set_value(d.dead_time_ns)
            self.in_op.setValue(d.operation_time_s); self.in_rdsb.setCurrentText(d.rds_basis)
            self.in_swm.setCurrentIndex(max(0, self.in_swm.findData(d.sw_mode)))
            self.in_topo.setCurrentIndex(max(0, self.in_topo.findData(d.topology_mode)))
            self.in_rsrc.setCurrentIndex(max(0, self.in_rsrc.findData(t.rth_source)))
            self.in_rmeas.set_value(t.rth_measured); self.in_layers.setValue(t.pcb_layers)
            self.in_oz.setValue(t.copper_oz); self.in_area.setValue(t.copper_area_mm2)
            self.in_vias.setValue(t.thermal_vias); self.in_viad.setValue(t.via_drill_mm)
            self.in_space.setValue(t.spacing_mm); self.in_hs.setChecked(t.heatsink); self.in_hsr.set_value(t.heatsink_rth)
            self.in_forced.setChecked(t.forced_air); self.in_air.setValue(t.air_velocity)
            self.in_coup.setChecked(t.coupling_enabled); self.in_coupm.set_value(t.coupling_manual)
            self.in_tc_known.setChecked(t.case_temp_known); self.in_tc.set_value(t.case_temp_c)
            for n, e in self.in_meas.items():
                e.set_value((t.measured_tj or {}).get(n))
            self.in_iter.setChecked(s.temp_iteration); self.in_gen.setChecked(s.use_generic_rds_curve)
            self.in_cth.set_value(s.assumed_cth)
        finally:
            self._loading = False

    # --------------------------------------------------------------- 계산/갱신
    def recalc(self):
        try:
            self._recalc()
        except Exception as ex:  # GUI 가 죽지 않도록
            traceback.print_exc()
            self.statusBar().showMessage(f"계산 오류: {ex}", 10000)

    def _recalc(self):
        d, t, s = self.read_drive(), self.read_thermal(), self.read_settings()
        self.drive, self.th, self.st = d, t, s
        # 보조 표시
        self.lbl_vpp.setText(f"−{d.vbus:g} ~ +{d.vbus:g} V  ({d.vout_pp:g} Vpp)")
        _, ipk, irms = current_samples(d)
        self.lbl_cur.setText(f"Peak {ipk:.2f} A / RMS {irms:.2f} A")
        npar = max(1, d.mosfet_qty // 4)
        self.lbl_qty.setText(f"위치당 {npar}개 병렬, 전체 {d.mosfet_qty * d.channels} EA"
                             + ("  ⚠ 4의 배수 아님" if d.mosfet_qty % 4 else ""))
        rp, det = pcb_rth_estimate(t)
        self.lbl_pcb.setText(f"R_PCB ≈ {rp:.1f} ℃/W [근사]")
        self.lbl_pcb.setToolTip(det)

        items = self.db.filtered(self.f_text.text().strip(), self.f_mfr.currentData() or "",
                                 self.f_pkg.currentData() or "", self.f_vmin.value(), self.f_vmax.value())
        self.rows = compare(items, d, t, s, self.reference_pn)
        sel = self.db.find(self.selected_pn)
        self.sel_res = evaluate(sel, d, t, s) if sel else None
        self._fill_compare()
        self._fill_selected()
        self._dirty_tabs = set(range(self.tabs.count()))
        self._update_tab(self.tabs.currentIndex())
        self.statusBar().showMessage(
            f"계산 완료 — 비교 {len(self.rows)}종, 선택: {self.selected_pn or '없음'}", 4000)

    def _update_tab(self, i):
        if i not in self._dirty_tabs or not hasattr(self, "drive"):
            return
        self._dirty_tabs.discard(i)
        d, t, s = self.drive, self.th, self.st
        sel = self.db.find(self.selected_pn)
        name = self.tabs.tabText(i)
        try:
            if name.startswith("①"):
                plots.plot_transient(self.pc_time, self.sel_res, d)
                self._fill_time_table()
            elif name.startswith("②"):
                plots.plot_vs_current(self.pc_iloss, self.pc_itemp, sel, d, t, s)
            elif name.startswith("④"):
                plots.plot_vs_freq(self.pc_freq, sel, d, t, s)
            elif name.startswith("⑤"):
                plots.plot_vs_duty(self.pc_duty, sel, d, t, s)
            elif name.startswith("⑥"):
                plots.plot_model_loss(self.pc_mloss, self.rows, self.selected_pn)
            elif name.startswith("⑦"):
                plots.plot_model_temp(self.pc_mtemp, self.rows, d)
            elif name.startswith("⑨"):
                plots.plot_rds_qg(self.pc_rq, [r.m for r in self.rows], self.selected_pn, d.rds_basis)
            elif name.startswith("⑩"):
                plots.plot_q_dist(self.pc_qd, self.sel_res, d)
            elif name.startswith("손실"):
                self._fill_loss_table()
        except Exception as ex:
            traceback.print_exc()
            self.statusBar().showMessage(f"그래프 오류: {ex}", 10000)

    def _fill_time_table(self):
        tb = self.time_table
        res = self.sel_res
        tb.clear()
        tr = res.transient if res else None
        if not tr or not tr.get("available"):
            tb.setRowCount(1); tb.setColumnCount(1)
            tb.setHorizontalHeaderLabels(["시간별 온도"])
            it = QTableWidgetItem("계산 불가: " + (tr.get("reason", "") if tr else "결과 없음"))
            tb.setItem(0, 0, it)
            tb.horizontalHeader().setSectionResizeMode(0, QHeaderView.Stretch)
            tb.setWordWrap(True)
            tb.resizeRowsToContents()
            return
        labels = TIME_LABELS + [f"운전 {self.drive.operation_time_s:g}s", "정상상태"]
        keys = TIME_POINTS + [float(self.drive.operation_time_s), None]
        tb.verticalHeader().setDefaultSectionSize(20)
        tb.setWordWrap(False)
        tb.setRowCount(len(labels)); tb.setColumnCount(5)
        tb.setHorizontalHeaderLabels(["시간"] + [f"{n} [℃]" for n in DEVICES])
        tjm = res.mosfet.get("tj_max")
        for r, (lb, k) in enumerate(zip(labels, keys)):
            tb.setItem(r, 0, QTableWidgetItem(lb + (" [가정]" if tr["assumed"] else "")))
            vals = tr["table"][k] if k is not None else res.tj
            for c, n in enumerate(DEVICES, start=1):
                it = NumItem(vals[n], digits=1)
                if tjm is not None and vals[n] is not None and vals[n] > tjm:
                    it.setBackground(QColor("#f8c9c9"))
                tb.setItem(r, c, it)
        tb.verticalHeader().setVisible(False)
        tb.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
        tb.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeToContents)
        tb.resizeRowsToContents()

    def _fill_loss_table(self):
        tb = self.loss_table
        res = self.sel_res
        tb.clear()
        if res is None:
            tb.setRowCount(0); return
        rows = LOSS_TERMS + ["total", "rds", "tj"]
        tb.setRowCount(len(rows)); tb.setColumnCount(6)
        tb.setHorizontalHeaderLabels(["항목"] + [f"{n} [W]" for n in DEVICES] + ["브리지 합계 [W]"])
        names = dict(LOSS_LABELS, total="소자 합계", rds="적용 Rds(on) [mΩ]", tj="Tj [℃]")
        for r, k in enumerate(rows):
            tb.setItem(r, 0, QTableWidgetItem(names[k]))
            for c, n in enumerate(DEVICES, start=1):
                dv = res.loss.devices[n]
                v = dv.total if k == "total" else dv.rds_used_mohm if k == "rds" else res.tj.get(n) if k == "tj" \
                    else dv.terms.get(k)
                tb.setItem(r, c, NumItem(v, digits=4 if k in LOSS_TERMS or k == "total" else 2))
            if k in LOSS_TERMS:
                miss = any(res.loss.devices[n].terms.get(k) is None for n in DEVICES)
                tb.setItem(r, 5, NumItem(None if miss else res.loss.term_sum(k), digits=4))
            elif k == "total":
                tb.setItem(r, 5, NumItem(res.loss.mosfet_total, digits=4))
        tb.verticalHeader().setVisible(False)
        tb.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch)
        tb.verticalHeader().setDefaultSectionSize(21)

    def _fill_compare(self):
        tb = self.cmp
        tb.setSortingEnabled(False)
        tb.blockSignals(True)
        tb.setRowCount(len(self.rows))
        d = self.drive
        sel_row = -1
        for r, row in enumerate(self.rows):
            m, res = row.m, row.res
            rds = m.get("rds_max") if d.rds_basis == "MAX" else m.get("rds_typ")
            has = all(x.terms.get("cond") is not None for x in res.loss.devices.values())
            tmax = res.tj_max_dev
            tr_, tf_ = m.get("tr"), m.get("tf")
            miss = sorted({LOSS_LABELS[t] for x in res.loss.devices.values() for t in x.missing_terms})
            note = row.rank_reason
            if miss and has:
                note += " / 누락: " + ", ".join(miss)
            danger = [t for lv, t in res.warnings if lv == "위험"]
            if danger:
                note = "⚠ " + danger[0] + " / " + note
            vals = {
                "rank": NumItem(row.rank, "-" if row.rank is None else str(row.rank)),
                "pn": QTableWidgetItem(m.part_number), "mfr": QTableWidgetItem(m.manufacturer),
                "pkg": QTableWidgetItem(m.package or "미확인"), "status": QTableWidgetItem(m.data_status),
                "vds": NumItem(m.get("vds")), "id": NumItem(m.get("id")), "rds": NumItem(rds),
                "qg": NumItem(m.get("qg")), "qgd": NumItem(m.get("qgd")),
                "trtf": NumItem(None if tr_ is None or tf_ is None else tr_ + tf_,
                                "미확인" if tr_ is None or tf_ is None else f"{tr_:g} / {tf_:g}"),
                "qrr": NumItem(m.get("qrr")), "rja": NumItem(m.get("rth_ja")), "rjc": NumItem(m.get("rth_jc")),
                "pcond": NumItem(res.loss.term_sum("cond") if has else None),
                "psw": NumItem(None if any(x.terms.get("sw") is None for x in res.loss.devices.values())
                               else res.loss.term_sum("sw")),
                "ptot": NumItem(res.loss.mosfet_total if has else None),
                "pmax": NumItem(res.loss.max_device.total if has else None),
                "dt": NumItem(None if tmax is None else tmax - d.ambient_c, digits=1),
                "tj": NumItem(tmax, digits=1),
                "red": NumItem(row.reduction_pct, digits=1),
                "fom1": NumItem(row.fom_qg, digits=1), "fom2": NumItem(row.fom_qgd, digits=1),
                "note": QTableWidgetItem(note),
            }
            tjm = m.get("tj_max")
            if tmax is not None and tjm is not None:
                vals["tj"].setBackground(QColor("#f8c9c9" if tmax > tjm else "#ffe3b3" if tmax > tjm - 25 else "#d7f0d7"))
            if row.reduction_pct is not None:
                vals["red"].setForeground(QColor("#1b7a1b" if row.reduction_pct > 0.05 else
                                                 "#b71c1c" if row.reduction_pct < -0.05 else "#333"))
            if m.part_number == self.reference_pn:
                vals["pn"].setText(m.part_number + "  (기준)")
            if m.data_status in ("미확인", "예시"):
                vals["status"].setForeground(QColor("#b26a00" if m.data_status == "예시" else "#999"))
            vals["pn"].setData(Qt.UserRole, m.part_number)
            vals["pn"].setToolTip(m.notes or m.part_number)
            vals["note"].setToolTip(note)
            for c, (k, _) in enumerate(self.COMPARE_COLS):
                tb.setItem(r, c, vals[k])
            if m.part_number == self.selected_pn:
                sel_row = r
        tb.setSortingEnabled(True)
        if sel_row >= 0:
            # 정렬 후 위치 재탐색
            for r in range(tb.rowCount()):
                if tb.item(r, 1).data(Qt.UserRole) == self.selected_pn:
                    tb.selectRow(r)
                    break
        tb.blockSignals(False)

    def _fill_selected(self):
        res = self.sel_res
        d = self.drive
        # 선택 콤보
        self.sel_combo.blockSignals(True)
        self.sel_combo.clear()
        for m in self.db.items:
            self.sel_combo.addItem(f"{m.part_number}  [{m.data_status}]", m.part_number)
        self.sel_combo.setCurrentIndex(max(0, self.sel_combo.findData(self.selected_pn)))
        self.sel_combo.blockSignals(False)
        # 파라미터 표
        pt = self.param_table
        m = res.mosfet if res else None
        if m is None:
            pt.setRowCount(0)
        else:
            text_rows = [("제조사", m.manufacturer, ""), ("패키지", m.package or "미확인", ""),
                         ("데이터 상태", m.data_status, ""), ("데이터시트", m.datasheet_url or "미기재", m.datasheet_rev)]
            pt.setRowCount(len(text_rows) + len(NUM_FIELDS) + 1)
            r = 0
            for a, b, c in text_rows:
                pt.setItem(r, 0, QTableWidgetItem(a)); pt.setItem(r, 1, QTableWidgetItem(b))
                pt.setItem(r, 2, QTableWidgetItem(c)); r += 1
            need = {k for ks in required_inputs(d).values() for k in ks}
            for key, label, unit, kind, tip in NUM_FIELDS:
                pv = m.params[key]
                a = QTableWidgetItem(f"{label} [{unit}]"); a.setToolTip(tip)
                b = NumItem(pv.value, digits=3)
                if pv.value is None and key in need:
                    b.setBackground(QColor("#fff0c2"))
                    b.setToolTip("현재 계산 설정에서 필요한 값이 미확인입니다.")
                c = QTableWidgetItem(" / ".join(x for x in (pv.kind, pv.cond) if x))
                c.setToolTip(c.text())
                pt.setItem(r, 0, a); pt.setItem(r, 1, b); pt.setItem(r, 2, c); r += 1
            from ..file_io import curve_to_str
            pt.setItem(r, 0, QTableWidgetItem("Rds-Tj 곡선"))
            pt.setItem(r, 1, QTableWidgetItem(curve_to_str(m.rds_temp_curve) or "미확인"))
            pt.setItem(r, 2, QTableWidgetItem("" if m.rds_temp_curve else "미입력 시 설정에 따라 가정값"))
        # 회로도 + 요약
        if res is not None:
            tjm = m.get("tj_max") or 150.0
            tj = res.tj
            has_loss = all(x.terms.get("cond") is not None for x in res.loss.devices.values())
            self.schem.set_data(tj, {n: (res.loss.devices[n].total if has_loss else None) for n in DEVICES},
                                d.ambient_c, max(tjm, d.ambient_c + 10), d.vbus, d.load_current, d.duty_pct,
                                m.part_number, 1)
            self._fill_summary(res)
        else:
            self.schem.set_data({}, {}, d.ambient_c, 150, d.vbus, d.load_current, d.duty_pct, "")
            self.summary.setText("MOSFET을 선택하십시오.")
        plots.plot_breakdown(self.pc_pie, res if res and all(
            x.terms.get("cond") is not None for x in res.loss.devices.values()) else None)
        # 경고
        self.warn_list.clear()
        if res:
            order = {"위험": 0, "경고": 1, "주의": 2, "정보": 3}
            for lv, t in sorted(res.warnings, key=lambda x: order.get(x[0], 9)):
                it = QListWidgetItem(f"[{lv}] {t}")
                it.setForeground(QColor(LEVEL_COLORS.get(lv, "#333")))
                if lv == "위험":
                    f = it.font(); f.setBold(True); it.setFont(f)
                self.warn_list.addItem(it)
        # 정확도
        self.acc_list.clear()
        if res:
            miss_all = []
            for grp, keys in required_inputs(d).items():
                ms = [NUM_FIELD_MAP[k][1] for k in keys if m.get(k) is None]
                if ms:
                    miss_all.append(f"{grp}: " + ", ".join(ms))
            conf = self._confidence(res)
            it = QListWidgetItem(f"계산 신뢰도: {conf}")
            f = it.font(); f.setBold(True); it.setFont(f)
            self.acc_list.addItem(it)
            if m.data_status in ("미확인", "예시"):
                it = QListWidgetItem(f"데이터 상태 '{m.data_status}' — 설계 판단에 사용 금지, 데이터시트 확인 필요")
                it.setForeground(QColor("#b26a00"))
                self.acc_list.addItem(it)
            if miss_all:
                it = QListWidgetItem("미확인 데이터 → " + " | ".join(miss_all))
                it.setForeground(QColor("#8a6d00"))
                self.acc_list.addItem(it)
            for t in res.accuracy:
                self.acc_list.addItem(QListWidgetItem("• " + t))

    def _confidence(self, res) -> str:
        m = res.mosfet
        if m.data_status == "예시":
            return "참고 불가 (가상 예시 데이터)"
        if any(res.loss.devices[n].terms.get("cond") is None for n in DEVICES):
            return "계산 불가 (Rds(on) 미확인)"
        miss = {t for dv in res.loss.devices.values() for t in dv.missing_terms}
        if res.tj_max_dev is None:
            return "낮음 (온도 계산 불가)"
        if miss or res.rth.approximate or self.drive.sw_mode == "datasheet":
            return "보통 (일부 근사/누락 포함)"
        return "높음 (단, 실측 검증 필요)"

    def _fill_summary(self, res):
        d = self.drive
        L = res.loss
        has = all(x.terms.get("cond") is not None for x in L.devices.values())
        if not has:
            self.summary.setText(f"<b>{res.mosfet.part_number}</b><br><span style='color:#b00'>Rds(on) 미확인 → "
                                 f"손실 계산 불가</span><br>MOSFET 수정에서 데이터시트 값을 입력하십시오.")
            return
        mx = L.max_device
        tmax = res.tj_max_dev
        gate = L.gate_drive_total
        circ = L.circuit_total
        lines = [
            f"<b style='font-size:10pt'>{res.mosfet.part_number}</b>",
            "<table width='100%' cellspacing=0 cellpadding=1>",
            _tr("MOSFET 1개 평균", fmt(L.per_mosfet_avg, "W")),
            _tr(f"최대 소자 ({mx.name})", fmt(mx.total, "W")),
            _tr("Q1 / Q2", f"{L.devices['Q1'].total:.3f} / {L.devices['Q2'].total:.3f} W"),
            _tr("Q3 / Q4", f"{L.devices['Q3'].total:.3f} / {L.devices['Q4'].total:.3f} W"),
            _tr("브리지 MOSFET 합", fmt(L.mosfet_total, "W")),
            _tr("게이트 구동 전력", fmt(gate, "W") + (" *" if L.gate_split.get("mosfet") is None
                                                  and gate is not None else "")),
            _tr("└ 외부Rg+드라이버", fmt(L.external_gate_loss, "W") if L.gate_split.get("mosfet") is not None else "미산출"),
            _tr("구동회로 1채널", fmt(circ, "W")),
            _tr(f"전체 {d.channels}채널", fmt(circ * d.channels, "W")),
            _tr(f"{d.operation_time_s:g}초 열에너지", fmt(circ * d.channels * d.operation_time_s, "J")),
            _tr("최대 Tj", "미확인" if tmax is None else f"<b>{tmax:.1f} ℃</b>"),
            _tr("적용 열저항", "미확인" if res.rth.r_self is None else f"{res.rth.r_self:.1f} ℃/W"
                + (" [근사]" if res.rth.approximate else "")),
            _tr("열평형 반복", ("수렴" if res.converged else "미적용") + f" ({res.iterations}회)"),
            "</table>",
            ("<div style='color:#777; font-size:8pt'>* Rg 미설정 → 게이트 손실 분배 불가</div>"
             if L.gate_split.get("mosfet") is None and gate is not None else ""),
        ]
        self.summary.setText("".join(lines))

    # --------------------------------------------------------------- 이벤트
    def _cmp_selected(self):
        r = self.cmp.currentRow()
        if r < 0:
            return
        it = self.cmp.item(r, 1)
        pn = it.data(Qt.UserRole) if it else None
        if pn and pn != self.selected_pn:
            self.selected_pn = pn
            self.schedule()

    def _sel_combo_changed(self, i):
        pn = self.sel_combo.itemData(i)
        if pn and pn != self.selected_pn:
            self.selected_pn = pn
            self.schedule()

    def _ref_changed(self, i):
        pn = self.ref_combo.itemData(i)
        if pn is not None and pn != self.reference_pn:
            self.reference_pn = pn
            self.schedule()

    def _refresh_filters(self):
        self._loading = True
        for combo, vals, cur in ((self.f_mfr, self.db.manufacturers(), self.f_mfr.currentData()),
                                 (self.f_pkg, self.db.packages(), self.f_pkg.currentData())):
            combo.blockSignals(True)
            combo.clear()
            combo.addItem("전체", "")
            for v in vals:
                combo.addItem(v, v)
            combo.setCurrentIndex(max(0, combo.findData(cur)))
            combo.blockSignals(False)
        self.ref_combo.blockSignals(True)
        self.ref_combo.clear()
        self.ref_combo.addItem("(없음)", "")
        for m in self.db.items:
            self.ref_combo.addItem(m.part_number, m.part_number)
        self.ref_combo.setCurrentIndex(max(0, self.ref_combo.findData(self.reference_pn)))
        self.ref_combo.blockSignals(False)
        self._loading = False

    def _db_changed(self):
        try:
            self.db.save()
        except Exception as ex:
            QMessageBox.warning(self, "저장 실패", f"MOSFET DB 저장 실패: {ex}")
        self._refresh_filters()
        self.recalc()

    # --------------------------------------------------------------- MOSFET CRUD
    def add_mosfet(self):
        dlg = MosfetDialog(self, None, [m.part_number for m in self.db.items])
        if dlg.exec():
            self.db.upsert(dlg.m)
            self.selected_pn = dlg.m.part_number
            self._db_changed()

    def edit_mosfet(self):
        m = self.db.find(self.selected_pn)
        if m is None:
            QMessageBox.information(self, "MOSFET 수정", "수정할 MOSFET을 선택하십시오.")
            return
        dlg = MosfetDialog(self, m, [x.part_number for x in self.db.items])
        if dlg.exec():
            old = m.part_number
            self.db.upsert(dlg.m, old_pn=old)
            if self.reference_pn == old:
                self.reference_pn = dlg.m.part_number
            self.selected_pn = dlg.m.part_number
            self._db_changed()

    def duplicate_mosfet(self):
        m = self.db.find(self.selected_pn)
        if m is None:
            return
        c = m.clone()
        base = c.part_number + " (복사)"
        name, k = base, 2
        while self.db.find(name):
            name = f"{base} {k}"; k += 1
        c.part_number = name
        self.db.upsert(c)
        self.selected_pn = name
        self._db_changed()

    def delete_mosfet(self):
        m = self.db.find(self.selected_pn)
        if m is None:
            return
        if QMessageBox.question(self, "삭제 확인", f"'{m.part_number}' 을(를) 삭제하시겠습니까?") != QMessageBox.Yes:
            return
        self.db.remove(m.part_number)
        self.selected_pn = self.db.items[0].part_number if self.db.items else ""
        if self.reference_pn == m.part_number:
            self.reference_pn = ""
        self._db_changed()

    # --------------------------------------------------------------- 파일
    def import_db(self, kind):
        flt = "Excel (*.xlsx)" if kind == "xlsx" else "CSV (*.csv)"
        path, _ = QFileDialog.getOpenFileName(self, "MOSFET 데이터 가져오기", "", flt)
        if not path:
            return
        try:
            items, errs = import_db_excel(path) if kind == "xlsx" else import_db_csv(path)
        except Exception as ex:
            QMessageBox.critical(self, "가져오기 실패", str(ex))
            return
        new = sum(1 for m in items if self.db.find(m.part_number) is None)
        upd = len(items) - new
        msg = f"{len(items)}개 MOSFET: 신규 {new}개, 기존 품번 덮어쓰기 {upd}개."
        if errs:
            msg += "\n\n경고:\n" + "\n".join(errs[:15])
        if QMessageBox.question(self, "가져오기 확인", msg + "\n\n진행하시겠습니까?") != QMessageBox.Yes:
            return
        for m in items:
            self.db.upsert(m)
        self._db_changed()

    def export_db(self, kind):
        flt = "Excel (*.xlsx)" if kind == "xlsx" else "CSV (*.csv)"
        path, _ = QFileDialog.getSaveFileName(self, "MOSFET 데이터 내보내기", f"mosfet_db.{kind}", flt)
        if not path:
            return
        try:
            (export_db_excel if kind == "xlsx" else export_db_csv)(path, self.db.items)
            self.statusBar().showMessage(f"내보내기 완료: {path}", 5000)
        except Exception as ex:
            QMessageBox.critical(self, "내보내기 실패", str(ex))

    def export_results(self):
        path, _ = QFileDialog.getSaveFileName(self, "시뮬레이션 결과 저장", f"{self.project_name.text()}_결과.xlsx",
                                              "Excel (*.xlsx)")
        if not path:
            return
        try:
            export_results_excel(path, self.project_name.text(), self.drive, self.rows, self.sel_res)
            self.statusBar().showMessage(f"결과 저장 완료: {path}", 5000)
        except Exception as ex:
            QMessageBox.critical(self, "저장 실패", str(ex))

    def new_project(self):
        if QMessageBox.question(self, "새 프로젝트", "입력 조건을 기본값으로 초기화합니다. (MOSFET DB는 유지)") != QMessageBox.Yes:
            return
        self.project_path = None
        self.project_name.setText("새 프로젝트")
        self.apply_inputs(DriveConditions(), ThermalConditions(), SimSettings())
        self.recalc()

    def save_project(self):
        path = self.project_path
        if not path:
            path, _ = QFileDialog.getSaveFileName(self, "프로젝트 저장", f"{self.project_name.text()}.mhproj",
                                                  "H-Bridge 프로젝트 (*.mhproj)")
            if not path:
                return
        try:
            save_project(path, self.project_name.text(), self.read_drive(), self.read_thermal(), self.read_settings(),
                         self.db.items, self.selected_pn, self.reference_pn)
            self.project_path = path
            self.statusBar().showMessage(f"프로젝트 저장: {path}", 5000)
        except Exception as ex:
            QMessageBox.critical(self, "저장 실패", str(ex))

    def open_project(self):
        path, _ = QFileDialog.getOpenFileName(self, "프로젝트 불러오기", "", "H-Bridge 프로젝트 (*.mhproj)")
        if not path:
            return
        try:
            name, d, t, s, items, sel, ref = load_project(path)
        except Exception as ex:
            QMessageBox.critical(self, "불러오기 실패", str(ex))
            return
        r = QMessageBox.question(self, "MOSFET 데이터",
                                 f"프로젝트에 MOSFET {len(items)}종이 포함되어 있습니다.\n"
                                 "현재 DB에 병합하시겠습니까? (같은 품번은 프로젝트 값으로 덮어씀)\n"
                                 "아니오: 조건만 불러오기")
        if r == QMessageBox.Yes:
            for m in items:
                self.db.upsert(m)
            self.db.save()
        self.project_path = path
        self.project_name.setText(name)
        self.selected_pn = sel if self.db.find(sel) else self.selected_pn
        self.reference_pn = ref if self.db.find(ref) else self.reference_pn
        self.apply_inputs(d, t, s)
        self._refresh_filters()
        self.recalc()


def _tr(a, b):
    return (f"<tr><td style='color:#456; padding-right:6px; white-space:nowrap'>{a}</td>"
            f"<td align=right style='white-space:nowrap'>{b}</td></tr>")
