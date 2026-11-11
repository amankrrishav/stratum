"""Tests for AlpacaFetcher streaming pagination, condition exclusions, and nanosecond parsing."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

from backend.cache import CacheStore
from backend.config import Settings
from backend.fetcher import AlpacaFetcher, parse_ts_ns, session_bounds_utc


def test_parse_ts_ns_nanosecond_precision():
    t1 = parse_ts_ns("2026-11-10T14:32:01.482910111Z")
    t2 = parse_ts_ns("2026-11-10T14:32:01.482910222Z")
    assert t2 - t1 == 111


def test_delayed_sip_clamps_recent_end():
    now_utc = datetime.now(timezone.utc)
    today = now_utc.date()
    bounds = session_bounds_utc(today, feed="delayed_sip", buffer_minutes=16)
    if bounds is not None:
        _, end_utc = bounds
        assert end_utc <= now_utc - timedelta(minutes=15, seconds=50)


def test_streaming_pagination_captures_prev_next_and_excludes_conditions(tmp_path: Path):
    cfg = Settings(alpaca_api_key="test_key", alpaca_secret_key="test_sec", cache_dir=tmp_path / "c")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    page1 = {
        "trades": {
            "NVDA": [
                # Odd lot 'I' -> excluded completely
                {"t": "2026-11-09T15:00:01.000000000Z", "p": 140.00, "s": 50, "x": "D", "c": ["I"], "z": "C"},
                # Lit trade -> sets prev_price = 141.00
                {"t": "2026-11-09T15:00:02.000000000Z", "p": 141.00, "s": 500, "x": "Q", "c": ["@"], "z": "C"},
                # Large dark print (D) -> stored with prev=141.00, next will come from page 2!
                {"t": "2026-11-09T15:00:03.000000000Z", "p": 141.05, "s": 12000, "x": "D", "c": ["@", "F"], "z": "C"},
            ]
        },
        "next_page_token": "tok2",
    }
    page2 = {
        "trades": {
            "NVDA": [
                # Extended hours 'T' -> excluded
                {"t": "2026-11-09T15:00:04.000000000Z", "p": 139.00, "s": 200, "x": "Q", "c": ["T"], "z": "C"},
                # Next valid consolidated trade -> sets next_price = 141.10 on the D print!
                {"t": "2026-11-09T15:00:05.000000000Z", "p": 141.10, "s": 400, "x": "N", "c": ["@"], "z": "C"},
            ]
        },
        "next_page_token": None,
    }

    mock_client = MagicMock()
    mock_client.get.side_effect = [
        {"D": "FINRA ADF", "Q": "NASDAQ OMX"},
        {"@": "Regular Sale", "I": "Odd Lot Trade", "T": "Extended Hours"},
        {"@": "Regular Sale", "I": "Odd Lot Trade"},
        {"@": "Regular Sale", "I": "Odd Lot Trade", "F": "Intermarket Sweep Order"},
        page1,
        page2,
    ]
    fetcher._client = mock_client

    fetcher.verify_meta_once()
    res = fetcher.fetch_trading_day_trades("NVDA", date(2026, 11, 9), force=True)

    assert res["pages"] == 2
    assert res["total_trades"] == 3  # 500 + 12000 + 400 (I and T excluded)
    assert res["oex_stored"] == 1

    prints = cache.get_oex_prints("NVDA", 0, 2**62)
    assert len(prints) == 1
    assert prints[0].prev_price == 141.00
    assert prints[0].next_price == 141.10
    assert prints[0].conditions == ("@", "F")

    m_rows = cache.get_minute_buckets("NVDA", 0, 10**12)
    assert len(m_rows) == 1
    assert m_rows[0]["total_vol"] == 12900.0
    assert m_rows[0]["oex_vol"] == 12000.0


def test_sync_us_listed_assets_excludes_otc_and_untradable(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKtest", alpaca_secret_key="sec", cache_dir=tmp_path / "a")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    def _asset(sym: str, name: str, exch: str, tradable: bool = True):
        a = MagicMock()
        a.symbol = sym
        a.name = name
        a.exchange = exch
        a.tradable = tradable
        return a

    mock_assets = [
        _asset("NVDA", "NVIDIA Corporation", "NASDAQ", True),
        _asset("ASPU", "Aspen Group Inc", "OTC", True),
        _asset("DEAD", "Delisted Co", "NYSE", False),
        _asset("SPY", "SPDR S&P 500 ETF Trust", "ARCA", True),
    ]
    with patch("backend.fetcher.TradingClient") as tc_cls:
        tc_cls.return_value.get_all_assets.return_value = mock_assets
        stored = fetcher.sync_us_listed_assets(force=True)

    assert stored == 2
    assert cache.search_assets("ASPU") == []
    assert cache.search_assets("DEAD") == []
    res = cache.search_assets("nvidia")
    assert len(res) == 1 and res[0]["symbol"] == "NVDA" and res[0]["exchange"] == "NASDAQ"
