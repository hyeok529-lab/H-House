"""MOSFET H-Bridge Power Loss & Thermal Simulator — 실행 진입점."""
import os
import sys


def main():
    # PyInstaller EXE 에서도 패키지 경로 인식
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    if base not in sys.path:
        sys.path.insert(0, base)
    from PySide6.QtGui import QFont
    from PySide6.QtWidgets import QApplication

    from mosfet_sim.gui.main_window import MainWindow, apply_light_theme

    app = QApplication(sys.argv)
    app.setStyle("Fusion")
    apply_light_theme(app)  # Windows 다크 모드에서도 글자가 보이도록 밝은 테마 고정
    f = QFont("Malgun Gothic", 9)
    app.setFont(f)
    w = MainWindow()
    w.showMaximized()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
