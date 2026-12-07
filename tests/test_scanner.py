"""Unit tests for Phase 3 multi-ticker scanner, RegSHO movers, and SQLite persistence maintenance."""

from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from backend.cache import CacheStore
from backend.config import Settings
from backend.fetcher import AlpacaFetcher
from backend.models import RawQuote, RawTrade
from backend.scanner import compute_anomaly_score, scan_finra_short_movers, scan_watchlist


def _setup(tmp_path: Path) -> tuple[CacheStore, AlpacaFetcher]:
    cfg = Settings(alpaca_api_key="", alpaca_secret_key="", cache_dir=tmp_path / "cache")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)
    return cache, fetcher


def test_compute_anomaly_score_and_tags():
    score_high, tags_high = compute_anomaly_score(
        max_z_score=3.2,
        flagged_buckets=3,
        oex_pct=56.0,
        absorption_signal="BULLISH_ABSORPTION",
        buy_pct=72.0,
        sell_pct=18.0,
        iso_count=4,
        iso_notional=1_500_000.0,
        short_vol_pct=58.0,
        short_trend="HIGH_SHORT_FLOW",
        rvol=2.1,
    )
    score_low, tags_low = compute_anomaly_score(
        max_z_score=0.4,
        flagged_buckets=0,
        oex_pct=30.0,
        absorption_signal="BALANCED_FLOW",
        buy_pct=48.0,
        sell_pct=45.0,
        iso_count=0,
        iso_notional=0.0,
        short_vol_pct=41.0,
        short_trend="BALANCED",
        rvol=0.9,
    )
    assert 75.0 <= score_high <= 100.0
    assert score_high > score_low
    assert "BULLISH ABSORPTION" in tags_high
    assert "Z +3.2σ" in tags_high
    assert "4 ISO" in tags_high
    assert tags_low == []


def test_scan_watchlist_offline_and_seeded_sorting(tmp_path: Path):
    cache, fetcher = _setup(tmp_path)
    cache.upsert_finra_short_volume(
        "2026-12-04",
        [
            ("NVDA", 600_000, 1_000, 1_000_000, "B,Q,N"),
            ("AMD", 350_000, 500, 1_000_000, "B,Q,N"),
        ],
    )
    res = scan_watchlist(
        cache,
        fetcher,
        symbols=["NVDA", "AMD"],
        sort_by="short_pct",
        sync_finra=False,
    )
    assert res["mode"] == "watchlist"
    assert res["count"] == 2
    assert res["items"][0]["symbol"] == "NVDA"
    assert res["items"][0]["finra_short_pct"] == 60.0
    assert res["items"][1]["finra_short_pct"] == 35.0


def test_scan_finra_short_movers_ranks_spikes_and_covering(tmp_path: Path):
    cache, _ = _setup(tmp_path)
    cache.replace_assets(
        [
            ("SMCI", "Super Micro Computer", "NASDAQ"),
            ("PLTR", "Palantir Technologies", "NYSE"),
            ("TINY", "Illiquid Microcap", "NASDAQ"),
        ]
    )
    # 3 prior baseline days at ~40% short for SMCI, 60% short for PLTR
    for d in ("2026-12-01", "2026-12-02", "2026-12-03"):
        cache.upsert_finra_short_volume(
            d,
            [
                ("SMCI", 800_000, 0, 2_000_000, "Q"),
                ("PLTR", 1_200_000, 0, 2_000_000, "N"),
                ("TINY", 10_000, 0, 20_000, "Q"),
            ],
        )
    # Latest day: SMCI spikes to 64% short (+24%), PLTR drops to 32% (-28% covering)
    cache.upsert_finra_short_volume(
        "2026-12-04",
        [
            ("SMCI", 1_920_000, 25_000, 3_000_000, "Q"),
            ("PLTR", 960_000, 0, 3_000_000, "N"),
            ("TINY", 45_000, 0, 50_000, "Q"),
        ],
    )

    out = scan_finra_short_movers(cache, min_total_vol=500_000, limit=10, sync_finra=False)
    assert out["mode"] == "finra_movers"
    assert out["latest_date"] == "2026-12-04"
    syms = [x["symbol"] for x in out["items"]]
    assert "SMCI" in syms and "PLTR" in syms
    assert "TINY" not in syms  # filtered out by min_total_vol
    by_sym = {x["symbol"]: x for x in out["items"]}
    assert by_sym["SMCI"]["trend"] in ("ELEVATED_EXEMPT", "HIGH_SHORT_FLOW", "RISING_SHORT")
    assert by_sym["SMCI"]["delta_short_pct"] > 20.0
    assert by_sym["PLTR"]["trend"] == "COVERING_DROP"
    assert by_sym["PLTR"]["delta_short_pct"] < -20.0


def test_cache_health_and_pruning_preserves_recent_and_daily_baselines(tmp_path: Path):
    cache, _ = _setup(tmp_path)
    now_sec = int(time.time())
    old_sec = now_sec - 60 * 86400
    recent_sec = now_sec - 2 * 86400

    cache.upsert_daily_bars(
        "NVDA",
        [
            {"ts": now_sec - 200 * 86400, "open": 90, "high": 95, "low": 88, "close": 94, "volume": 1_000_000},
            {"ts": recent_sec, "open": 130, "high": 135, "low": 129, "close": 134, "volume": 1_200_000},
        ],
    )
    cache.upsert_minute_buckets(
        "NVDA",
        [
            {
                "ts_min": (old_sec // 60) * 60,
                "open": 90,
                "high": 91,
                "low": 89,
                "close": 90,
                "total_vol": 1000,
                "oex_vol": 400,
                "oex_count": 2,
                "total_count": 5,
                "vwap_num": 90000,
            },
            {
                "ts_min": (recent_sec // 60) * 60,
                "open": 130,
                "high": 132,
                "low": 129,
                "close": 131,
                "total_vol": 2000,
                "oex_vol": 900,
                "oex_count": 3,
                "total_count": 8,
                "vwap_num": 262000,
            },
        ],
    )
    cache.insert_oex_prints(
        "NVDA",
        [
            RawTrade(ts_ns=old_sec * 1_000_000_000, price=90.0, size=2000, exchange="D", conditions=(" ",), tape="C"),
            RawTrade(ts_ns=recent_sec * 1_000_000_000, price=131.0, size=2000, exchange="D", conditions=(" ",), tape="C"),
        ],
    )
    cache.upsert_quotes(
        "NVDA",
        [
            RawQuote(ts_ns=(now_sec - 20 * 86400) * 1_000_000_000, bid=99.0, ask=99.1, bid_sz=10, ask_sz=10),
            RawQuote(ts_ns=recent_sec * 1_000_000_000, bid=130.9, ask=131.0, bid_sz=10, ask_sz=10),
        ],
    )
    old_date = (datetime.now(timezone.utc) - timedelta(days=45)).date().isoformat()
    recent_date = (datetime.now(timezone.utc) - timedelta(days=2)).date().isoformat()
    cache.upsert_finra_short_volume(old_date, [("NVDA", 100, 0, 200, "Q")])
    cache.upsert_finra_short_volume(recent_date, [("NVDA", 150, 0, 300, "Q")])
    cache.log_fetch("NVDA", old_date, 1, 100, 5)
    cache.log_fetch("NVDA", recent_date, 1, 200, 8)

    pruned = cache.prune_old_data(keep_days=30, prune_quotes_days=7, finra_keep_days=14)
    assert pruned["deleted"]["minute_buckets"] == 1
    assert pruned["deleted"]["oex_prints"] == 1
    assert pruned["deleted"]["quotes"] == 1
    assert pruned["deleted"]["finra_short_volume"] == 1
    assert pruned["deleted"]["fetch_log"] == 1
    assert pruned["deleted"]["daily_bars"] == 0
    assert cache.get_cached_dates("NVDA") == [recent_date]

    health = cache.get_cache_health()
    assert health["journal_mode"] == "wal"
    assert health["table_counts"]["minute_buckets"] == 1
    assert health["table_counts"]["oex_prints"] == 1
    assert health["table_counts"]["quotes"] == 1
    assert health["table_counts"]["daily_bars"] == 2
    assert health["table_counts"]["finra_short_volume"] == 1


def test_fetcher_warm_symbols_background_queue(tmp_path: Path):
    cache, fetcher = _setup(tmp_path)
    seen: list[str] = []

    def _fake_fetch(sym: str, **_kwargs):
        seen.append(sym)
        return {"symbol": sym, "dates_fetched": [], "trades_processed": 0, "oex_prints_stored": 0}

    with patch.object(type(fetcher), "is_configured", new=property(lambda self: True)), patch.object(
        fetcher, "needs_latest_day_refresh", return_value=True
    ), patch.object(fetcher, "fetch_recent_days", side_effect=_fake_fetch):
        res = fetcher.warm_symbols(["NVDA", "AMD", "NVDA"], days=1)
        assert res["started"] is True
        assert res["queued_symbols"] == ["NVDA", "AMD"]
        # Wait briefly for daemon worker to drain 2-item mocked queue
        for _ in range(40):
            if not fetcher.get_scanner_warm_status()["running"]:
                break
            time.sleep(0.05)

    assert seen == ["NVDA", "AMD"]
