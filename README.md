# MOSFET H-Bridge 손실·발열 시뮬레이터

리니어 모터 구동용 H-Bridge(N-ch MOSFET 4개, Bipolar PWM)의 MOSFET 전력 손실과 접합부 온도를 추정하고,
여러 제조사 MOSFET을 **같은 구동 조건**에서 비교하는 Windows용 오프라인 GUI 프로그램입니다.

> ⚠ 계산 결과는 설계 검토용 추정치이며 실제 온도를 보증하지 않습니다. 최종 판단은 실측(열화상·열전대)으로 하십시오.

## 실행

```bat
run.bat                      :: 의존성 설치 후 실행 (Python 3.10+)
build_exe.bat                :: PyInstaller로 dist\MosfetHBridgeSim\MosfetHBridgeSim.exe 생성
python -m pytest tests       :: 계산 검증 테스트
```

MOSFET DB는 `%APPDATA%\MosfetHBridgeSim\mosfet_db.json`에 자동 저장되며, 인터넷 연결은 필요 없습니다.

## 모듈 구성

| 모듈 | 역할 |
|---|---|
| `mosfet_sim/units.py` | 단위 변환 (mΩ·nC·ns·pF·μJ·kHz → SI). 값은 데이터시트 단위로 저장하고 계산 직전에만 변환 |
| `mosfet_sim/models.py` | MOSFET 파라미터(값 / TYP·MAX / 측정 조건), 구동 조건, PCB 방열 조건, 툴팁 |
| `mosfet_sim/database.py` | 로컬 JSON DB, 초기 등록 목록, 필터, 다중 소자 비교·추천 순위 |
| `mosfet_sim/loss_calc.py` | 손실 계산 (도통, 스위칭, 역회복, Coss, 데드타임, 게이트) |
| `mosfet_sim/thermal.py` | 정상상태, Rds(on)-온도 반복 계산, 소자 간 열 간섭, 과도 온도, 경고 |
| `mosfet_sim/file_io.py` | Excel/CSV 가져오기·내보내기, 프로젝트(.mhproj) 저장, 결과 Excel 저장 |
| `mosfet_sim/gui/` | 메인 창, H-Bridge 회로도(온도 색상), 그래프 10종, MOSFET 등록 대화상자 |

## 계산 모델 요약

Bipolar PWM: D 구간에 Q1+Q4, (1−D) 구간에 Q2+Q3가 ON 상태입니다. 출력 평균 전압은 (2D−1)·Vbus, 출력 전압 폭은 2·Vbus(Vpp)입니다.
MOSFET이 차단해야 하는 전압은 **Vbus**이며, 출력 Vpp가 아닙니다.

| 항목 | 식 | 적용 소자 (i > 0 일 때) |
|---|---|---|
| 도통 | I²·Rds(on)(Tj)·도통비율 | Q1·Q4: D, Q2·Q3: (1−D) − 2·tdead·Fsw (역방향 동기정류) |
| 스위칭 | 간이: 0.5·Vbus·I·(tr+tf)·Fsw / 상세: Qgs·Qgd·Vplateau·Rg 기반 / 실측: (Eon+Eoff)·Fsw | 하드 스위칭 소자(Q1·Q4)만. Q2·Q3는 ZVS |
| 역회복 | Qrr·Vbus·Fsw | 하드 턴온 1회당 1번, 턴온하는 소자에 귀속 |
| Coss | 2·Eoss·Fsw (Eoss 없으면 Coss·V²·Fsw 근사, 비선형 미반영) | 하드 턴온 소자 |
| 데드타임 | Vsd·I·2·tdead·Fsw | 프리휠 소자(Q2·Q3) |
| 게이트 | Qg·Vgs·Fsw → Rg(int) : Rg(ext) : R(driver) 비율로 분배 | MOSFET 내부분만 소자 발열에 포함 |

- i < 0 이면 역할이 반대가 됩니다. 정현파 전류는 1주기를 시간 적분해 계산합니다 (Peak/RMS 입력 구분).
- **단순 모드**는 브리지 전체 손실을 4개 소자에 균등하게 나눕니다. 총합은 상세 모드와 같으므로 중복 계산이 없습니다.
- 열: Tj = Ta + Rθ·P + Σ R_mutual·P_other. 케이스 온도를 알면 Tj = Tc + P·RθJC를 쓰며, RθJA와 RθJC는 합산하지 않습니다.
- Rds(on)-Tj 곡선으로 손실과 온도를 반복 계산해 열평형을 구합니다. 발산하면 열폭주로 경고합니다.
- 과도 열해석은 1차 RC(τ = Rθ·Cth)입니다. Cth가 없으면 계산하지 않으며, 가정 열용량을 쓰면 `[가정]`으로 표시합니다.

## 초기 등록 MOSFET 데이터 상태

초기 13종(PJQ45814AP-AU 외)은 **품번·제조사만 등록**되어 있고, 전기·열 파라미터는 모두 `미확인`입니다.
개발 환경에서 제조사 데이터시트 서버(panjit / diodes / vishay / mouser)에 접근할 수 없었고,
"확인되지 않은 데이터는 임의로 생성하지 않는다" 원칙에 따라 값을 넣지 않았습니다.
데이터시트를 확인한 뒤 `MOSFET 수정` 또는 Excel 가져오기로 입력하십시오. 이때 **측정 조건 열**도 함께 기록하십시오.

`DEMO-80V-8mΩ (가상 예시)`는 기능 확인용 가상 데이터이며 실제 부품이 아닙니다. 삭제해도 됩니다.

## 알려진 한계 (다음 단계 확장 대상)

- PCB 열저항 근사식과 소자 간 열 간섭은 경험식입니다. 실측 RθJA나 상호 열저항을 입력하는 것을 권장합니다.
- 과도 열은 단일 시정수 모델이라 초기 수 초 동안의 Tj 상승을 과소평가할 수 있습니다. Zθ Foster 네트워크 입력은 5단계에서 추가할 예정입니다.
- Qrr와 Coss는 측정 조건(If, di/dt, Vds) 보정을 하지 않습니다.
- SOA는 자동 판정하지 않습니다 (데이터시트 곡선으로 별도 확인).
