@echo off
REM Windows EXE 빌드 (PyInstaller). 프로젝트 폴더에서 실행.
python -m pip install -r requirements.txt pyinstaller
python -m PyInstaller --noconfirm --clean --windowed --name MosfetHBridgeSim ^
  --collect-submodules mosfet_sim ^
  --exclude-module PySide6.QtWebEngineCore --exclude-module PySide6.QtWebEngineWidgets ^
  main.py
echo.
echo 빌드 결과: dist\MosfetHBridgeSim\MosfetHBridgeSim.exe
pause
