"""손실·열 계산 검증 (손계산 대조)."""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from mosfet_sim.database import compare, demo_part, initial_db
from mosfet_sim.file_io import (export_db_csv, export_db_excel, export_results_excel, import_db_csv,
                                import_db_excel, load_project, save_project)
from mosfet_sim.loss_calc import compute_bridge_losses
from mosfet_sim.models import DriveConditions, Mosfet, SimSettings, ThermalConditions
from mosfet_sim.thermal import evaluate, pcb_rth_estimate
from mosfet_sim.units import freq_to_period_us, period_us_to_freq, to_si


def flat_part():
    m = demo_part()
    m.rds_temp_curve = [(25, 1.0), (175, 1.0)]  # 온도 영향 제거
    return m


def T25():
    return {n: 25.0 for n in ("Q1", "Q2", "Q3", "Q4")}


def test_units():
    assert to_si(8.0, "mΩ") == pytest.approx(0.008)
    assert to_si(30, "nC") == pytest.approx(30e-9)
    assert to_si(350, "pF") == pytest.approx(350e-12)
    assert to_si(20, "kHz") == 20000
    assert to_si(None, "mΩ") is None
    assert freq_to_period_us(20) == pytest.approx(50)
    assert period_us_to_freq(50) == pytest.approx(20)


def test_hand_calc_dc():
    m = flat_part()
    d = DriveConditions(dead_time_ns=200)
    bl = compute_bridge_losses(m, d, T25())
    q1, q2 = bl.devices["Q1"], bl.devices["Q2"]
    assert q1.terms["cond"] == pytest.approx(5 ** 2 * 0.008 * 0.5)
    assert q1.terms["sw"] == pytest.approx(0.5 * 48 * 5 * 22e-9 * 20e3)
    assert q1.terms["rr"] == pytest.approx(45e-9 * 48 * 20e3)
    assert q1.terms["oss"] == pytest.approx(350e-12 * 48 ** 2 * 20e3)
    # 프리휠 소자: ZVS, 데드타임 다이오드
    assert q2.terms["sw"] == 0 and q2.terms["rr"] == 0
    assert q2.terms["diode"] == pytest.approx(0.85 * 5 * 2 * 200e-9 * 20e3)
    assert q2.terms["cond"] == pytest.approx(25 * 0.008 * (0.5 - 2 * 200e-9 * 20e3))


def test_no_double_count_simple_equals_detailed_total():
    m = flat_part()
    d1 = DriveConditions(dead_time_ns=200, topology_mode="detailed")
    d2 = DriveConditions(dead_time_ns=200, topology_mode="simple")
    a = compute_bridge_losses(m, d1, T25()).mosfet_total
    b = compute_bridge_losses(m, d2, T25()).mosfet_total
    assert a == pytest.approx(b)


def test_sine_rms_vs_peak():
    m = flat_part()
    a = compute_bridge_losses(m, DriveConditions(current_mode="sine_rms", load_current=5 / math.sqrt(2)), T25())
    b = compute_bridge_losses(m, DriveConditions(current_mode="sine_peak", load_current=5), T25())
    assert a.mosfet_total == pytest.approx(b.mosfet_total)
    # 정현파: 도통 = Irms² 기반 → 브리지 도통 합 = 2 × Irms² × R  (각 시점 두 소자 직렬)
    assert a.term_sum("cond") == pytest.approx(2 * (5 / math.sqrt(2)) ** 2 * 0.008, rel=1e-3)
    # 정현파에선 대칭 → Q1 = Q2
    assert a.devices["Q1"].total == pytest.approx(a.devices["Q2"].total, rel=1e-6)


def test_missing_not_zero():
    m = Mosfet(part_number="X")
    bl = compute_bridge_losses(m, DriveConditions(), T25())
    assert bl.devices["Q1"].terms["cond"] is None
    assert bl.devices["Q1"].terms["sw"] is None
    res = evaluate(m, DriveConditions(), ThermalConditions(), SimSettings())
    assert res.tj["Q1"] is None


def test_parallel_and_channels():
    m = flat_part()
    one = compute_bridge_losses(m, DriveConditions(), T25())
    two = compute_bridge_losses(m, DriveConditions(mosfet_qty=8), T25())
    assert two.parallel == 2
    # 도통 손실 합: 병렬 2개면 소자 전류 1/2 → 손실 합계 1/2
    assert two.term_sum("cond") == pytest.approx(one.term_sum("cond") / 2)


def test_gate_split():
    m = flat_part()
    d = DriveConditions(rg_ext=4.7, rg_driver=2.0)
    bl = compute_bridge_losses(m, d, T25())
    p = 30e-9 * 10 * 20e3 * 4
    assert bl.gate_drive_total == pytest.approx(p)
    assert sum(bl.gate_split.values()) == pytest.approx(p)
    assert bl.gate_split["mosfet"] == pytest.approx(p * 1.2 / 7.9)


def test_steady_and_iteration():
    m = flat_part()
    st = SimSettings(temp_iteration=False)
    th = ThermalConditions(coupling_enabled=False)
    res = evaluate(m, DriveConditions(dead_time_ns=200), th, st)
    p = res.loss.devices["Q1"].total
    assert res.tj["Q1"] == pytest.approx(25 + p * 50)
    # 온도 보정 적용 시 더 높아야 함
    m2 = demo_part()
    r2 = evaluate(m2, DriveConditions(dead_time_ns=200), th, SimSettings())
    assert r2.converged and r2.tj["Q1"] > res.tj["Q1"]


def test_case_temp_mode():
    m = flat_part()
    th = ThermalConditions(case_temp_known=True, case_temp_c=60.0)
    res = evaluate(m, DriveConditions(), th, SimSettings(temp_iteration=False))
    assert res.tj["Q1"] == pytest.approx(60 + res.loss.devices["Q1"].total * 1.5)


def test_transient():
    m = flat_part()
    th = ThermalConditions(coupling_enabled=False)
    res = evaluate(m, DriveConditions(), th, SimSettings(temp_iteration=False))
    assert not res.transient["available"]
    res = evaluate(m, DriveConditions(), th, SimSettings(temp_iteration=False, assumed_cth=2.0))
    tr = res.transient
    assert tr["available"] and tr["assumed"]
    tau = 50 * 2.0
    p = res.loss.devices["Q1"].total
    assert tr["table"][60]["Q1"] == pytest.approx(25 + p * 50 * (1 - math.exp(-60 / tau)), rel=1e-3)


def test_warnings():
    m = flat_part()
    r = evaluate(m, DriveConditions(vbus=75), ThermalConditions(), SimSettings())
    assert any(lv == "경고" and "서지" in t for lv, t in r.warnings)
    r = evaluate(m, DriveConditions(vbus=90), ThermalConditions(), SimSettings())
    assert any(lv == "위험" for lv, t in r.warnings)


def test_pcb_estimate_reasonable():
    r, _ = pcb_rth_estimate(ThermalConditions(copper_area_mm2=645, copper_oz=2, pcb_layers=2, thermal_vias=9))
    assert 10 < r < 80


def test_compare_and_io(tmp_path):
    items = initial_db()
    rows = compare(items, DriveConditions(dead_time_ns=200), ThermalConditions(), SimSettings(),
                   reference_pn=items[-1].part_number)
    demo = [r for r in rows if r.m.data_status == "예시"][0]
    assert demo.rank == 1 and demo.reduction_pct == pytest.approx(0.0)
    assert all(r.rank is None for r in rows if r.m.data_status == "미확인")
    for fn, ex, im in (("db.xlsx", export_db_excel, import_db_excel), ("db.csv", export_db_csv, import_db_csv)):
        p = str(tmp_path / fn)
        ex(p, items)
        back, errs = im(p)
        assert not errs and len(back) == len(items)
        assert back[-1].get("rds_max") == 8.0 and back[-1].rds_temp_curve == items[-1].rds_temp_curve
        assert back[0].get("rds_max") is None  # 미확인 유지
        assert back[-1].params["rth_ja"].cond == items[-1].params["rth_ja"].cond
    pp = str(tmp_path / "p.mhproj")
    save_project(pp, "테스트", DriveConditions(), ThermalConditions(), SimSettings(), items, "a", "b")
    name, d, th, st, its, sel, ref = load_project(pp)
    assert name == "테스트" and len(its) == len(items) and d.vbus == 48
    res = evaluate(items[-1], DriveConditions(), ThermalConditions(), SimSettings(assumed_cth=1.0))
    export_results_excel(str(tmp_path / "r.xlsx"), "t", DriveConditions(), rows, res)
