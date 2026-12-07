"""Unit tests for rule-based print classification (Lee-Ready + EMO + BVC + Tier 2/3)."""

from __future__ import annotations

import pytest

from backend.classifier import (
    aggregate_bucket_classification,
    classify_print,
    classify_prints,
    compute_bvc_series,
    estimate_adaptive_stale_ms,
    is_retail_subpenny,
    norm_cdf,
)
from backend.models import RawQuote, RawTrade


def _trade(
    ts_ms: int,
    price: float,
    size: float = 10_000,
    prev_price: float | None = None,
    next_price: float | None = None,
    conditions: tuple[str, ...] = ("@",),
    tape: str = "C",
) -> RawTrade:
    return RawTrade(
        ts_ns=ts_ms * 1_000_000,
        price=price,
        size=size,
        exchange="D",
        conditions=conditions,
        tape=tape,
        prev_price=prev_price,
        next_price=next_price,
    )


def _quote(ts_ms: int, bid: float, ask: float) -> RawQuote:
    return RawQuote(ts_ns=ts_ms * 1_000_000, bid=bid, ask=ask, bid_sz=500, ask_sz=500)


def test_at_and_above_ask_is_buy_conf_1():
    q = _quote(1000, 100.00, 100.10)
    res_at = classify_print(_trade(1050, 100.10), q)
    res_above = classify_print(_trade(1050, 100.12), q)
    assert res_at.lr_side == "BUY" and res_at.final_side == "BUY"
    assert res_at.conf == 1.0
    assert res_above.final_side == "BUY" and res_above.conf == 1.0


def test_at_and_below_bid_is_sell_conf_1():
    q = _quote(1000, 100.00, 100.10)
    res_at = classify_print(_trade(1050, 100.00), q)
    res_below = classify_print(_trade(1050, 99.98), q)
    assert res_at.lr_side == "SELL" and res_at.final_side == "SELL"
    assert res_at.conf == 1.0
    assert res_below.final_side == "SELL" and res_below.conf == 1.0


def test_between_mid_and_ask_or_bid_scales_confidence():
    q = _quote(1000, 100.00, 100.10)  # mid = 100.05, half_spread = 0.05
    res_buy = classify_print(_trade(1050, 100.08), q)  # +0.03 above mid -> 0.6
    res_sell = classify_print(_trade(1050, 100.02), q)  # -0.03 below mid -> 0.6
    assert res_buy.final_side == "BUY"
    assert res_buy.conf == pytest.approx(0.6, abs=1e-4)
    assert res_sell.final_side == "SELL"
    assert res_sell.conf == pytest.approx(0.6, abs=1e-4)


def test_midpoint_tick_rule_and_emo_agreement():
    q = _quote(1000, 100.00, 100.10)  # mid = 100.05
    # Up tick confirmed by next trade moving higher -> EMO agrees (conf 0.6)
    res_up = classify_print(_trade(1050, 100.05, prev_price=100.03, next_price=100.07), q)
    assert res_up.lr_side == "BUY"
    assert res_up.emo_side == "BUY"
    assert res_up.conf == pytest.approx(0.6)

    # Down tick with no next price -> falls back cleanly to Lee-Ready tick rule (conf 0.5)
    res_down_lr = classify_print(_trade(1050, 100.05, prev_price=100.07, next_price=None), q)
    assert res_down_lr.lr_side == "SELL"
    assert res_down_lr.emo_side == "SELL"
    assert res_down_lr.conf == pytest.approx(0.5)

    # Bid-ask bounce / conflict: prev < mid but next < mid -> EMO rejects as UNKNOWN
    res_conflict = classify_print(_trade(1050, 100.05, prev_price=100.03, next_price=100.02), q)
    assert res_conflict.lr_side == "BUY"
    assert res_conflict.emo_side == "UNKNOWN"
    assert res_conflict.final_side == "UNKNOWN"

    # Unchanged price -> UNKNOWN
    res_flat = classify_print(_trade(1050, 100.05, prev_price=100.05, next_price=100.05), q)
    assert res_flat.lr_side == "UNKNOWN"
    assert res_flat.final_side == "UNKNOWN"
    assert res_flat.conf == 0.0


def test_bad_or_missing_quote_guards():
    assert classify_print(_trade(1050, 100.05), None).final_side == "UNKNOWN"
    assert classify_print(_trade(1050, 100.05), _quote(1000, 100.05, 100.05)).final_side == "UNKNOWN"
    assert classify_print(_trade(1050, 100.05), _quote(1000, 100.10, 100.05)).final_side == "UNKNOWN"


def test_stale_quote_excluded_from_bucket_tally():
    q_stale = _quote(1000, 100.00, 100.10)
    q_fresh = _quote(3000, 100.00, 100.10)
    t_stale = _trade(2000, 100.10, size=20_000)  # 1000ms > 500ms stale
    t_fresh = _trade(3100, 100.00, size=10_000)  # 100ms <= 500ms fresh

    classified, _ = classify_prints([t_stale, t_fresh], [q_stale, q_fresh], stale_ms=500.0)
    assert classified[0].stale is True
    assert classified[1].stale is False

    agg = aggregate_bucket_classification(classified)
    assert agg["stale_count"] == 1
    assert agg["side"] == "SELL"
    assert agg["sell_pct"] == 100.0


def test_iso_condition_boost():
    q = _quote(1000, 100.00, 100.10)  # mid 100.05
    t_iso = _trade(1050, 100.08, conditions=("@", "F"))
    res = classify_print(t_iso, q)
    assert res.iso is True
    assert res.final_side == "BUY"
    assert res.conf == pytest.approx(0.75, abs=1e-4)


def test_clustering_and_bucket_label_thresholds():
    quotes = [_quote(1000, 100.00, 100.10)]
    prints = [
        _trade(2000, 100.10, size=10_000),   # BUY
        _trade(40_000, 100.10, size=15_000), # BUY within 90s -> cluster 1
        _trade(50_000, 100.00, size=15_000), # SELL -> ~37.5% sell vs 62.5% buy -> BUY (>60%)
    ]
    classified, clusters = classify_prints(prints, quotes, stale_ms=100_000.0, cluster_window_sec=90.0)
    assert len(clusters) == 1
    assert clusters[0]["print_count"] == 2
    assert classified[0].cluster_id == 1 and classified[1].cluster_id == 1
    assert classified[2].cluster_id is None

    agg = aggregate_bucket_classification(classified, bvc_buy_fraction=0.65)
    assert agg["side"] == "BUY"
    assert agg["confidence"] == "HIGH"
    assert agg["bvc_agrees"] is True


def test_mixed_when_below_60_pct():
    quotes = [_quote(1000, 100.00, 100.10)]
    prints = [
        _trade(1100, 100.10, size=11_000),  # BUY 55%
        _trade(1200, 100.00, size=9_000),   # SELL 45%
    ]
    classified, _ = classify_prints(prints, quotes, stale_ms=5000.0)
    agg = aggregate_bucket_classification(classified)
    assert agg["side"] == "MIXED"


def test_bvc_series_monotonic_behavior():
    assert norm_cdf(0.0) == pytest.approx(0.5)
    opens = [100.0] * 10
    closes = [100.0 + i * 0.5 for i in range(10)]
    bvc = compute_bvc_series(closes, opens, window=20)
    assert bvc[0] is None
    assert bvc[-1] is not None and bvc[-1] > 0.7


def test_late_report_and_tape_specific_avg_price_guard():
    q = _quote(1000, 100.00, 100.10)
    # Sold Last (L) and Out of Sequence (Z) -> never match to reporting-time NBBO
    for code in ("L", "Z", "P"):
        res = classify_print(_trade(1050, 100.10, conditions=(code,), tape="C"), q)
        assert res.late_report is True
        assert res.final_side == "UNKNOWN"
        assert res.reason == "LATE_REPORT"

    # Tape A 'B' = Average Price Trade -> UNKNOWN; Tape C 'B' = Bunched Trade -> normal BUY
    res_a = classify_print(_trade(1050, 100.10, conditions=("B",), tape="A"), q)
    assert res_a.late_report is True and res_a.reason == "AVG_PRICE"
    res_c = classify_print(_trade(1050, 100.10, conditions=("B",), tape="C"), q)
    assert res_c.late_report is False and res_c.final_side == "BUY"


def test_adaptive_stale_ms_scales_to_quote_cadence():
    fast_quotes = [_quote(1000 + i * 10, 100.0, 100.1) for i in range(20)]
    assert estimate_adaptive_stale_ms(fast_quotes, min_stale_ms=500.0) == 500.0

    slow_quotes = [_quote(1000 + i * 800, 100.0, 100.1) for i in range(20)]
    assert estimate_adaptive_stale_ms(slow_quotes, min_stale_ms=500.0) == 2000.0


def test_subpenny_retail_detection_and_bucket_exclusion():
    assert is_retail_subpenny(54.32) is False
    assert is_retail_subpenny(54.325) is False
    assert is_retail_subpenny(54.3217) is True
    assert is_retail_subpenny(0.4523) is False  # sub-dollar legal ticks

    quotes = [_quote(1000, 54.30, 54.34)]
    prints = [
        _trade(1100, 54.30, size=10_000),    # institutional SELL
        _trade(1200, 54.3383, size=30_000),  # sub-penny retail fill near ask
    ]
    classified, _ = classify_prints(prints, quotes, stale_ms=5000.0, exclude_retail_subpenny=True)
    assert classified[0].retail_subpenny is False
    assert classified[1].retail_subpenny is True

    agg = aggregate_bucket_classification(classified, exclude_retail_subpenny=True)
    assert agg["retail_count"] == 1
    assert agg["side"] == "SELL"
    assert agg["sell_pct"] == 100.0


def test_adaptive_stale_ms_uses_fallback_lags_when_few_quotes():
    sparse_quotes = [_quote(1000, 100.0, 100.1), _quote(2000, 100.05, 100.15)]
    assert estimate_adaptive_stale_ms(sparse_quotes, min_stale_ms=500.0) == 500.0

    # Fewer than 8 inter-quote gaps: falls back to 1.5 * median trade-to-quote lag
    stale = estimate_adaptive_stale_ms(
        sparse_quotes,
        min_stale_ms=500.0,
        max_stale_ms=3000.0,
        fallback_lags_ms=[1000.0, 1200.0, 1400.0],
    )
    assert stale == 1800.0


def test_bvc_series_resets_across_overnight_gap():
    opens = [100.0, 100.2, 100.4, 100.6, 115.0]
    closes = [100.2, 100.4, 100.6, 100.8, 114.0]  # gap up overnight, then red intraday bar (-1.0)
    times = [0, 60, 120, 180, 60_000]
    bvc_gap = compute_bvc_series(closes, opens, window=20, times=times, max_gap_sec=3600)
    assert bvc_gap[-1] is not None and bvc_gap[-1] < 0.5


def test_nbbo_imbalance_age_decay_and_flicker_stability():
    # Base inside-ask BUY at 50ms: baseline confidence = 0.60
    q_bid_heavy = RawQuote(ts_ns=1_000_000_000, bid=100.00, ask=100.10, bid_sz=900, ask_sz=100)
    res_boost = classify_print(_trade(1050, 100.08), q_bid_heavy, stale_ms=500.0)
    assert res_boost.final_side == "BUY"
    assert "+IMBAL" in res_boost.reason
    assert res_boost.conf == pytest.approx(0.68, abs=1e-4)

    # Opposing heavy ask book -> gently damp confidence
    q_ask_heavy = RawQuote(ts_ns=1_000_000_000, bid=100.00, ask=100.10, bid_sz=100, ask_sz=900)
    res_opp = classify_print(_trade(1050, 100.08), q_ask_heavy, stale_ms=500.0)
    assert "+OPP_BOOK" in res_opp.reason
    assert res_opp.conf < 0.60

    # Quote aging past grace floor (480ms vs 500ms stale cutoff) reduces confidence
    q_bal = _quote(1000, 100.00, 100.10)
    res_aging = classify_print(_trade(1480, 100.08), q_bal, stale_ms=500.0)
    assert res_aging.stale is False
    assert res_aging.conf < 0.60

    # Quote flicker: NBBO stepped DOWN within 50ms prior to inside BUY -> +FLICKER damp
    prev_higher = _quote(980, 100.05, 100.15)
    classified, _ = classify_prints([_trade(1050, 100.08)], [prev_higher, q_bal], stale_ms=500.0)
    assert "+FLICKER" in classified[0].reason
    assert classified[0].conf < 0.60

    # Flat midpoint must NEVER be forced even with strong book skew
    res_mid_flat = classify_print(_trade(1050, 100.05, prev_price=100.05, next_price=100.05), q_bid_heavy)
    assert res_mid_flat.final_side == "UNKNOWN"


def test_bvc_series_with_parkinson_high_low():
    opens = [100.0 + i * 0.2 for i in range(10)]
    closes = [o + 0.3 for o in opens]
    highs = [c + 0.4 for c in closes]
    lows = [o - 0.3 for o in opens]
    bvc = compute_bvc_series(closes, opens, window=10, highs=highs, lows=lows)
    assert bvc[0] is None
    assert all(x is None or (0.0 <= x <= 1.0) for x in bvc)
    assert bvc[-1] is not None and bvc[-1] > 0.5



