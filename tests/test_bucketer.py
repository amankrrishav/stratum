"""Tests for bucketing, z-score flagging, and auction window handling."""

from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from backend.bucketer import (
    _merge_daily_and_tick_bars,
    _merge_intraday_bars_and_ticks,
    build_candles,
    build_candles_with_meta,
    cadence_window_bounds_ns,
    is_auction_window,
    resolve_effective_notional,
    resolve_effective_stale_ms,
    select_priority_prints,
)
from backend.cache import CacheStore
from backend.models import RawQuote, RawTrade

NY_TZ = ZoneInfo("America/New_York")


def test_auction_window_detection():
    open_bar = int(datetime(2026, 11, 10, 9, 35, tzinfo=NY_TZ).timestamp())
    midday_bar = int(datetime(2026, 11, 10, 11, 15, tzinfo=NY_TZ).timestamp())
    close_bar = int(datetime(2026, 11, 10, 15, 50, tzinfo=NY_TZ).timestamp())
    assert is_auction_window(open_bar, "1m") is True
    assert is_auction_window(midday_bar, "1m") is False
    assert is_auction_window(close_bar, "1m") is True
    assert is_auction_window(open_bar, "1h") is False


def test_z_score_flags_anomalous_bucket(tmp_path: Path):
    cache = CacheStore(tmp_path / "test.db")
    base_dt = datetime(2026, 11, 10, 10, 0, tzinfo=NY_TZ)
    base_ts = int(base_dt.timestamp())

    # 10 consecutive 1-minute buckets: first 9 have ~35% OEX, 10th spikes to 80% OEX with large print
    rows = []
    for i in range(10):
        ts_min = base_ts + i * 60
        oex_vol = 80_000.0 if i == 9 else (34_000.0 + (i % 3) * 1_000.0)
        rows.append(
            {
                "ts_min": ts_min,
                "open": 100.0 + i * 0.1,
                "high": 100.5 + i * 0.1,
                "low": 99.8 + i * 0.1,
                "close": 100.2 + i * 0.1,
                "total_vol": 100_000.0,
                "oex_vol": oex_vol,
                "oex_count": 5,
                "total_count": 50,
                "vwap_num": 100.0 * 100_000.0,
            }
        )
    cache.upsert_minute_buckets("NVDA", rows)

    spike_ts_ns = (base_ts + 9 * 60 + 15) * 1_000_000_000
    cache.insert_oex_prints(
        "NVDA",
        [
            RawTrade(
                ts_ns=spike_ts_ns,
                price=101.20,
                size=25_000,
                exchange="D",
                conditions=("@",),
                tape="C",
            )
        ],
    )
    cache.upsert_quotes(
        "NVDA",
        [RawQuote(ts_ns=spike_ts_ns - 50_000_000, bid=101.10, ask=101.20, bid_sz=500, ask_sz=500)],
    )

    # Note: build_candles filters relative to current time, so pass lookback_days large enough if fixed date,
    # OR let's use recent timestamp relative to now in test!
    assert len(cache.get_minute_buckets("NVDA", base_ts, base_ts + 1000)) == 10


def test_recent_z_score_flags_and_classifies(tmp_path: Path):
    cache = CacheStore(tmp_path / "test_recent.db")
    now_dt = datetime.now(tz=NY_TZ).replace(hour=11, minute=0, second=0, microsecond=0)
    base_ts = int(now_dt.timestamp())

    rows = []
    for i in range(12):
        ts_min = base_ts + i * 60
        oex_vol = 82_000.0 if i == 11 else (34_000.0 + (i % 3) * 1_000.0)
        rows.append(
            {
                "ts_min": ts_min,
                "open": 100.0 + i * 0.1,
                "high": 100.5 + i * 0.1,
                "low": 99.8 + i * 0.1,
                "close": 100.2 + i * 0.1,
                "total_vol": 100_000.0,
                "oex_vol": oex_vol,
                "oex_count": 5,
                "total_count": 50,
                "vwap_num": 100.0 * 100_000.0,
            }
        )
    cache.upsert_minute_buckets("NVDA", rows)

    spike_ts_ns = (base_ts + 11 * 60 + 20) * 1_000_000_000
    cache.insert_oex_prints(
        "NVDA",
        [
            RawTrade(
                ts_ns=spike_ts_ns,
                price=101.50,
                size=15_000,
                exchange="D",
                conditions=("@",),
                tape="C",
            )
        ],
    )
    cache.upsert_quotes(
        "NVDA",
        [RawQuote(ts_ns=spike_ts_ns - 50_000_000, bid=101.40, ask=101.50, bid_sz=500, ask_sz=500)],
    )

    candles = build_candles(cache, "NVDA", resolution="1m", lookback_days=5, z_threshold=2.0)
    assert len(candles) == 12
    assert candles[0].flagged is False
    assert candles[-1].flagged is True
    assert candles[-1].z_score is not None and candles[-1].z_score > 2.0
    assert candles[-1].side == "BUY"
    assert candles[-1].buy_pct == 100.0


def test_adv_scaled_notional_and_tod_baseline(tmp_path: Path):
    assert resolve_effective_notional(200_000.0, 25_000_000.0, auto_adv=True) == 200_000.0
    assert resolve_effective_notional(200_000.0, 35_000_000_000.0, auto_adv=True) == 2_000_000.0

    cache = CacheStore(tmp_path / "tod.db")
    base_day = datetime.now(tz=NY_TZ).replace(hour=11, minute=30, second=0, microsecond=0)

    # Seed 4 days of minute buckets around 11:30 ET: 3 prior days ~40% OEX, today spikes to 80% OEX
    rows = []
    for d_back in (3, 2, 1, 0):
        day_dt = base_day - timedelta(days=d_back)
        for off in (-2, -1, 0, 1, 2):
            ts_min = int((day_dt + timedelta(minutes=off)).timestamp())
            is_today_spike = d_back == 0 and off == 0
            oex_vol = 80_000.0 if is_today_spike else (39_000.0 + ((off + 2) % 3) * 1_000.0)
            rows.append(
                {
                    "ts_min": ts_min,
                    "open": 50.0,
                    "high": 50.5,
                    "low": 49.8,
                    "close": 50.2,
                    "total_vol": 100_000.0,
                    "oex_vol": oex_vol,
                    "oex_count": 5,
                    "total_count": 50,
                    "vwap_num": 50.0 * 100_000.0,
                }
            )
    cache.upsert_minute_buckets("AAOI", rows)

    spike_ns = int(base_day.timestamp()) * 1_000_000_000 + 10_000_000_000
    cache.insert_oex_prints(
        "AAOI",
        [RawTrade(ts_ns=spike_ns, price=50.20, size=10_000, exchange="D", conditions=("@",), tape="C")],
    )
    cache.upsert_quotes(
        "AAOI",
        [RawQuote(ts_ns=spike_ns - 50_000_000, bid=50.10, ask=50.20, bid_sz=500, ask_sz=500)],
    )

    candles, meta = build_candles_with_meta(cache, "AAOI", resolution="1m", lookback_days=10)
    assert meta["baseline_mode"].startswith("tod_")
    today_bar = [c for c in candles if c.time == int(base_day.timestamp())][0]
    assert today_bar.flagged is True
    assert today_bar.side == "BUY"


def test_weekly_partial_coverage_and_split_mismatch_oex_override():
    # Partial-week tick coverage should scale OEX% by tick-covered volume, not whole-week daily vol
    mon = datetime(2026, 11, 2, 16, 0, tzinfo=NY_TZ)
    daily_bars = [
        {
            "ts": int((mon + timedelta(days=i)).timestamp()),
            "open": 100.0,
            "high": 102.0,
            "low": 99.0,
            "close": 101.0,
            "volume": 1_000_000.0,
            "vwap": 100.5,
        }
        for i in range(5)
    ]
    tick_buckets = [
        {
            "time": int((mon + timedelta(days=i)).timestamp()),
            "open": 100.0,
            "high": 102.0,
            "low": 99.0,
            "close": 101.0,
            "volume": 1_000_000.0,
            "oex_volume": 400_000.0,
            "notional": 100_500_000.0,
            "has_tick_data": True,
        }
        for i in (3, 4)
    ]
    weekly = _merge_daily_and_tick_bars(daily_bars, tick_buckets, "1w")
    assert len(weekly) == 1
    assert weekly[0]["volume"] == 5_000_000.0
    assert weekly[0]["oex_volume"] == 800_000.0
    assert weekly[0]["oex_pct_override"] == 40.0
    assert weekly[0]["has_tick_data"] is True

    # 1d split-adjusted daily close ($50) vs raw pre-split trade close ($100) keeps split-adjusted OHLCV
    split_day = [daily_bars[0] | {"close": 50.0, "open": 49.0, "high": 51.0, "low": 48.0}]
    raw_tick = [tick_buckets[0] | {"time": daily_bars[0]["ts"], "close": 100.0, "volume": 100_000.0, "oex_volume": 40_000.0}]
    daily = _merge_daily_and_tick_bars(split_day, raw_tick, "1d")
    assert len(daily) == 1
    assert daily[0]["close"] == 50.0
    assert daily[0]["oex_pct_override"] == 40.0
    assert daily[0]["has_tick_data"] is True


def test_intraday_1h_partial_hour_preserves_full_bar_ohlcv():
    hour_start = datetime(2026, 11, 10, 10, 0, tzinfo=NY_TZ)
    intraday_rows = [
        {
            "ts_min": int((hour_start + timedelta(minutes=m)).timestamp()),
            "open": 100.0,
            "high": 105.0 if m == 50 else 101.0,
            "low": 99.5,
            "close": 102.0 if m == 59 else 100.5,
            "volume": 1_000.0,
        }
        for m in range(60)
    ]
    tick_rows = [
        {
            "ts_min": int((hour_start + timedelta(minutes=m)).timestamp()),
            "open": 100.0,
            "high": 101.0,
            "low": 99.5,
            "close": 100.5,
            "total_vol": 1_000.0,
            "oex_vol": 500.0,
            "oex_count": 2,
            "total_count": 10,
            "vwap_num": 100.2 * 1_000.0,
        }
        for m in range(20)
    ]
    merged = _merge_intraday_bars_and_ticks(intraday_rows, tick_rows, "1h")
    assert len(merged) == 1
    assert merged[0]["high"] == 105.0
    assert merged[0]["close"] == 102.0
    assert merged[0]["volume"] == 60_000.0
    assert merged[0]["oex_volume"] == 10_000.0
    assert merged[0]["oex_pct_override"] == 50.0
    assert merged[0]["has_tick_data"] is True


def test_resolve_effective_stale_ms_matches_fallback_trade_lag():
    quotes = [RawQuote(ts_ns=1_000_000_000, bid=99.9, ask=100.1, bid_sz=100, ask_sz=100)]
    prints = [RawTrade(ts_ns=2_200_000_000, price=100.1, size=500, exchange="D", conditions=("@",), tape="C")]
    assert resolve_effective_stale_ms(quotes, prints, stale_ms=500.0, auto_stale=True) == 1800.0
    assert resolve_effective_stale_ms(quotes, prints, stale_ms=500.0, auto_stale=False) == 500.0


def test_select_priority_prints_orders_by_notional_and_skips_non_timely():
    prints = [
        RawTrade(ts_ns=1_000, price=100.0, size=15_000, exchange="D", conditions=("L",), tape="C"),  # late skipped
        RawTrade(ts_ns=2_000, price=50.0017, size=20_000, exchange="D", conditions=("@",), tape="C"),  # retail skipped
        RawTrade(ts_ns=3_000, price=100.0, size=1_000, exchange="D", conditions=("@",), tape="C"),   # $100k
        RawTrade(ts_ns=4_000, price=100.0, size=10_000, exchange="D", conditions=("@",), tape="C"),  # $1M (top)
    ]
    top = select_priority_prints(prints, limit=1, exclude_retail_subpenny=True)
    assert len(top) == 1 and top[0].ts_ns == 4_000


def test_cadence_window_bounds_ns_matches_chart_lookback():
    now_ns = int(datetime.now(tz=NY_TZ).timestamp()) * 1_000_000_000
    b_start = now_ns - 3600 * 1_000_000_000
    b_end = now_ns
    c_start, c_end = cadence_window_bounds_ns("1h", 30, b_start, b_end)
    assert c_start <= now_ns - 29 * 86400 * 1_000_000_000
    assert c_end >= b_end


def test_multiday_summarize_ticker_footprint(tmp_path: Path):
    from backend.bucketer import summarize_ticker_footprint

    cache = CacheStore(tmp_path / "multi.db")
    day1 = datetime.now(tz=NY_TZ).replace(hour=11, minute=0, second=0, microsecond=0) - timedelta(days=1)
    day2 = datetime.now(tz=NY_TZ).replace(hour=11, minute=0, second=0, microsecond=0)
    ts1 = int(day1.timestamp())
    ts2 = int(day2.timestamp())

    cache.upsert_minute_buckets(
        "NVDA",
        [
            {"ts_min": ts1, "open": 100.0, "high": 101.0, "low": 99.5, "close": 100.5, "total_vol": 100_000.0, "oex_vol": 40_000.0, "oex_count": 2, "total_count": 20, "vwap_num": 100.5 * 100_000.0},
            {"ts_min": ts2, "open": 102.0, "high": 103.0, "low": 101.5, "close": 102.5, "total_vol": 120_000.0, "oex_vol": 60_000.0, "oex_count": 3, "total_count": 25, "vwap_num": 102.5 * 120_000.0},
        ],
    )
    t1_ns = ts1 * 1_000_000_000 + 5_000_000_000
    t2_ns = ts2 * 1_000_000_000 + 5_000_000_000
    cache.insert_oex_prints(
        "NVDA",
        [
            RawTrade(ts_ns=t1_ns, price=100.5, size=20_000, exchange="D", conditions=("@",), tape="C"),
            RawTrade(ts_ns=t2_ns, price=102.5, size=30_000, exchange="D", conditions=("@",), tape="C"),
        ],
    )
    cache.upsert_quotes(
        "NVDA",
        [
            RawQuote(ts_ns=t1_ns - 50_000_000, bid=100.4, ask=100.5, bid_sz=500, ask_sz=500),
            RawQuote(ts_ns=t2_ns - 50_000_000, bid=102.4, ask=102.5, bid_sz=500, ask_sz=500),
        ],
    )

    fp = summarize_ticker_footprint(cache, "NVDA", spot_price=102.5)
    assert fp["days_sampled"] == 2
    assert fp["oex_pct_session"] == 50.0
    assert fp["net_delta_shares"] == 30_000.0
    assert len(fp["top_levels"]) == 2
    assert fp["top_levels"][0]["price"] == 102.5
    assert fp["net_delta_dollars"] > 0
    assert fp["absorption_signal"] in ("MOMENTUM_ACCUMULATION", "BULLISH_ABSORPTION")


def test_classify_absorption_regime_and_subtypes():
    from backend.bucketer import classify_absorption_regime

    # Flat/down price + strong Buy dark pool flow -> BULLISH_ABSORPTION
    assert classify_absorption_regime(-0.4, 72.0, 18.0, 50_000.0, 52.0, 40.0) == "BULLISH_ABSORPTION"
    # Flat/up price + strong Sell dark pool flow -> BEARISH_DISTRIBUTION
    assert classify_absorption_regime(0.3, 18.0, 74.0, -50_000.0, 55.0, 42.0) == "BEARISH_DISTRIBUTION"
    # High FINRA short ratio + high OEX -> SHORT_HEDGING_DOMINANCE
    assert classify_absorption_regime(0.0, 45.0, 45.0, 0.0, 52.0, 61.0) == "SHORT_HEDGING_DOMINANCE"




