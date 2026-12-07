"""Unit tests for FINRA RegSHO daily short-volume parser, SQLite storage, and trend summaries."""

from __future__ import annotations

from pathlib import Path

from backend.cache import CacheStore
from backend.finra_short import (
    parse_finra_short_volume_text,
    summarize_finra_short_volume,
)


def test_parse_finra_short_volume_text():
    sample = """Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market
20261204|NVDA|46422526.122169|407309|146016837.764331|B,Q,N
20261204|AAPL|12000000|50000|20000000|Q
Total|0|0|0|0|
"""
    rows = parse_finra_short_volume_text(sample)
    assert len(rows) == 2
    sym, sv, sev, tv, mkt = rows[0]
    assert sym == "NVDA"
    assert sv == 46422526.122169
    assert sev == 407309.0
    assert tv == 146016837.764331
    assert mkt == "B,Q,N"


def test_finra_short_summary_trend_and_cache(tmp_path: Path):
    cache = CacheStore(tmp_path / "finra.db")
    # 4 prior days ~42% short, latest day spikes to 60% short
    days = [
        ("2026-12-01", 42_000.0, 100.0, 100_000.0),
        ("2026-12-02", 41_000.0, 100.0, 100_000.0),
        ("2026-12-03", 43_000.0, 100.0, 100_000.0),
        ("2026-12-04", 60_000.0, 200.0, 100_000.0),
    ]
    for d_iso, sv, sev, tv in days:
        cache.upsert_finra_short_volume(d_iso, [("NVDA", sv, sev, tv, "B,Q,N")])

    assert cache.has_finra_short_date("2026-12-04") is True
    assert cache.has_finra_short_date("2026-12-05") is False

    summary = summarize_finra_short_volume(cache, "NVDA", sync_remote=False)
    assert summary["source"] == "finra_regsho"
    assert summary["latest_date"] == "2026-12-04"
    assert summary["short_vol_pct"] == 60.0
    assert summary["trend"] == "HIGH_SHORT_FLOW"
    assert len(summary["history"]) == 4
    assert summary["history"][0]["trade_date"] == "2026-12-01"


def test_finra_sync_fetches_even_when_two_stale_days_already_cached(tmp_path: Path):
    from unittest.mock import patch

    cache = CacheStore(tmp_path / "finra_fresh.db")
    cache.upsert_finra_short_volume("2026-01-02", [("NVDA", 400, 0, 1000, "Q")])
    cache.upsert_finra_short_volume("2026-01-03", [("NVDA", 420, 0, 1000, "Q")])

    with patch("backend.finra_short.sync_recent_finra_short_volume", return_value=1) as mock_sync:
        summarize_finra_short_volume(cache, "NVDA", days=5, sync_remote=True)
        mock_sync.assert_called_once()

