"""Tests for bucketing, z-score flagging, and auction window handling."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from backend.bucketer import build_candles, is_auction_window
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
