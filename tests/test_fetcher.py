"""Tests for AlpacaFetcher streaming pagination, condition exclusions, and nanosecond parsing."""

from __future__ import annotations

import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

from backend.cache import CacheStore
from backend.config import Settings
from backend.fetcher import (
    MACRO_BENCHMARKS,
    NY_TZ,
    AlpacaFetcher,
    parse_ts_ns,
    parse_yahoo_macro_quote,
    session_bounds_utc,
)
from backend.models import RawTrade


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


def test_same_nanosecond_split_fills_preserved_by_trade_id(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKtest", alpaca_secret_key="sec", cache_dir=tmp_path / "c")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    page = {
        "trades": {
            "NVDA": [
                {"i": 1000, "t": "2026-11-09T15:00:02.000000000Z", "p": 141.00, "s": 500, "x": "Q", "c": ["@"], "z": "C"},
                {"i": 1001, "t": "2026-11-09T15:00:03.000000000Z", "p": 141.05, "s": 5000, "x": "D", "c": ["@"], "z": "C"},
                {"i": 1002, "t": "2026-11-09T15:00:03.000000000Z", "p": 141.05, "s": 5000, "x": "D", "c": ["@"], "z": "C"},
                {"i": 1003, "t": "2026-11-09T15:00:04.000000000Z", "p": 141.10, "s": 400, "x": "N", "c": ["@"], "z": "C"},
            ]
        },
        "next_page_token": None,
    }
    mock_client = MagicMock()
    mock_client.get.side_effect = [
        {"D": "FINRA ADF", "Q": "NASDAQ OMX"},
        {"@": "Regular Sale"},
        {"@": "Regular Sale"},
        {"@": "Regular Sale"},
        page,
    ]
    fetcher._client = mock_client
    fetcher.verify_meta_once()
    res = fetcher.fetch_trading_day_trades("NVDA", date(2026, 11, 9), force=True)

    assert res["oex_stored"] == 2
    prints = cache.get_oex_prints("NVDA", 0, 2**62)
    assert len(prints) == 2
    assert {p.trade_id for p in prints} == {1001, 1002}


def test_legacy_oex_prints_migration_adds_trade_id_without_data_loss(tmp_path: Path):
    db_path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE oex_prints (
            symbol      TEXT NOT NULL,
            ts_ns       INTEGER NOT NULL,
            price       REAL NOT NULL,
            size        REAL NOT NULL,
            exchange    TEXT NOT NULL,
            conditions  TEXT NOT NULL,
            tape        TEXT NOT NULL,
            prev_price  REAL,
            next_price  REAL,
            PRIMARY KEY (symbol, ts_ns, price, size)
        );
        INSERT INTO oex_prints VALUES ('NVDA', 1000000000, 140.0, 500.0, 'D', '@', 'C', 139.9, 140.1);
        INSERT INTO oex_prints VALUES ('NVDA', 2000000000, 141.0, 600.0, 'D', '@', 'C', 140.9, 141.1);
        """
    )
    conn.commit()
    conn.close()

    cache = CacheStore(db_path)
    with cache._conn() as c:
        cols = {row["name"] for row in c.execute("PRAGMA table_info(oex_prints)").fetchall()}
    assert "trade_id" in cols

    prints = cache.get_oex_prints("NVDA", 0, 2**62)
    assert len(prints) == 2

    # Adding a new same-ns/same-price/same-size split fill with distinct trade_id must not collide with migrated trade_id=0
    inserted = cache.insert_oex_prints(
        "NVDA",
        [RawTrade(ts_ns=1_000_000_000, price=140.0, size=500.0, exchange="D", conditions=("@",), tape="C", trade_id=42)],
    )
    assert inserted == 1
    assert len(cache.get_oex_prints("NVDA", 0, 2**62)) == 3


def test_needs_latest_day_refresh_checks_latest_session_seal(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKtest", alpaca_secret_key="sec", cache_dir=tmp_path / "d")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)
    fetcher._client = MagicMock()
    latest = date(2020, 1, 2)

    with patch("backend.fetcher.recent_weekdays", return_value=[latest]):
        # Older date cached, but latest session missing -> needs refresh
        cache.log_fetch("NVDA", "2020-01-01", 1, 10, 1, 1, "ok")
        assert fetcher.needs_latest_day_refresh("NVDA") is True

        # Latest day fetched mid-session before 16:17 ET seal -> unsealed & stale -> needs refresh
        midday_ts = int(datetime(2020, 1, 2, 13, 0, tzinfo=NY_TZ).timestamp())
        cache.log_fetch("NVDA", latest.isoformat(), 1, 10, 1, 1, "ok")
        with cache._conn() as c:
            c.execute(
                "UPDATE fetch_log SET fetched_at = ? WHERE symbol = ? AND trade_date = ?",
                (midday_ts, "NVDA", latest.isoformat()),
            )
        assert fetcher.needs_latest_day_refresh("NVDA") is True

        # Once fetched after close + (buffer+1)m seal, latest day (even holiday_or_empty) stays sealed
        sealed_ts = int(datetime(2020, 1, 2, 16, 20, tzinfo=NY_TZ).timestamp())
        with cache._conn() as c:
            c.execute(
                "UPDATE fetch_log SET fetched_at = ?, status = 'holiday_or_empty' WHERE symbol = ? AND trade_date = ?",
                (sealed_ts, "NVDA", latest.isoformat()),
            )
        assert fetcher.needs_latest_day_refresh("NVDA") is False


def test_late_report_and_avg_price_do_not_pollute_adjacent_tick_prices(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKtest", alpaca_secret_key="sec", cache_dir=tmp_path / "e")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    page = {
        "trades": {
            "NVDA": [
                {"i": 1, "t": "2026-11-09T15:00:01.000000000Z", "p": 141.00, "s": 500, "x": "Q", "c": ["@"], "z": "C"},
                # Late OEX print at stale price -> stored, but must NOT reset prev_price
                {"i": 2, "t": "2026-11-09T15:00:02.000000000Z", "p": 95.00, "s": 2000, "x": "D", "c": ["L"], "z": "C"},
                # Timely OEX print -> must inherit prev_price=141.00 (not 95.00!)
                {"i": 3, "t": "2026-11-09T15:00:03.000000000Z", "p": 141.05, "s": 2000, "x": "D", "c": ["@"], "z": "C"},
                # Tape C avg-price VWAP 'W' -> must NOT set pending OEX print's next_price to 90.00!
                {"i": 4, "t": "2026-11-09T15:00:04.000000000Z", "p": 90.00, "s": 1000, "x": "Q", "c": ["W"], "z": "C"},
                # Next timely lit print -> sets pending OEX print's next_price = 141.10
                {"i": 5, "t": "2026-11-09T15:00:05.000000000Z", "p": 141.10, "s": 500, "x": "N", "c": ["@"], "z": "C"},
            ]
        },
        "next_page_token": None,
    }
    mock_client = MagicMock()
    mock_client.get.side_effect = [
        {"D": "FINRA ADF", "Q": "NASDAQ OMX"},
        {"@": "Regular Sale"},
        {"@": "Regular Sale"},
        {"@": "Regular Sale"},
        page,
    ]
    fetcher._client = mock_client
    fetcher.verify_meta_once()
    fetcher.fetch_trading_day_trades("NVDA", date(2026, 11, 9), force=True)

    prints = cache.get_oex_prints("NVDA", 0, 2**62)
    assert len(prints) == 2
    assert prints[0].trade_id == 2 and prints[0].prev_price is None and prints[0].next_price is None
    assert prints[1].trade_id == 3 and prints[1].prev_price == 141.00 and prints[1].next_price == 141.10


def test_quote_pagination_truncation_and_notional_cluster_priority(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKtest", alpaca_secret_key="sec", cache_dir=tmp_path / "f")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)
    fetcher._client = MagicMock()

    # Cluster 1 around 10s..13s gets truncated after 4 quote pages stopping at t=11s -> tail print t=13s stays unprobed
    t10 = parse_ts_ns("2026-11-09T15:00:10.000000000Z")
    t13 = parse_ts_ns("2026-11-09T15:00:13.000000000Z")
    trunc_pages = [
        {
            "quotes": {
                "NVDA": [
                    {"t": "2026-11-09T15:00:11.000000000Z", "bp": 100.0, "ap": 100.1, "bs": 10, "as": 10}
                ]
            },
            "next_page_token": "more",
        }
        for _ in range(4)
    ]
    with patch.object(fetcher, "_api_get", side_effect=trunc_pages):
        calls = fetcher.ensure_quotes_for_prints(
            "NVDA",
            [
                RawTrade(ts_ns=t10, price=100.05, size=5000, exchange="D", conditions=("@",), tape="C"),
                RawTrade(ts_ns=t13, price=100.05, size=5000, exchange="D", conditions=("@",), tape="C"),
            ],
            max_api_calls=10,
        )
    assert calls == 4
    assert fetcher._is_probed("NVDA", t10) is True
    assert fetcher._is_probed("NVDA", t13) is False

    # Separate clusters under tight max_api_calls=1: highest-notional cluster queried first
    small_ts = parse_ts_ns("2026-11-09T15:10:00.000000000Z")
    big_ts = parse_ts_ns("2026-11-09T15:20:00.000000000Z")
    seen_ends: list[str] = []

    def _cap_mock(path, params):
        seen_ends.append(params["end"])
        return {
            "quotes": {"NVDA": [{"t": "2026-11-09T15:20:00.000000000Z", "bp": 100.0, "ap": 100.1, "bs": 10, "as": 10}]},
            "next_page_token": None,
        }

    with patch.object(fetcher, "_api_get", side_effect=_cap_mock):
        fetcher.ensure_quotes_for_prints(
            "NVDA",
            [
                RawTrade(ts_ns=small_ts, price=100.0, size=100, exchange="D", conditions=("@",), tape="C"),
                RawTrade(ts_ns=big_ts, price=100.0, size=20_000, exchange="D", conditions=("@",), tape="C"),
            ],
            max_api_calls=1,
        )
    assert len(seen_ends) == 1 and "15:20:00" in seen_ends[0]


def test_today_holiday_after_close_sealed_same_day(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKtest", alpaca_secret_key="sec", cache_dir=tmp_path / "g")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    class _FixedDT(datetime):
        @classmethod
        def now(cls, tz=None):
            fixed = datetime(2020, 1, 2, 22, 0, tzinfo=timezone.utc)  # 17:00 ET (past close + 16m)
            return fixed.astimezone(tz) if tz else fixed

    mock_client = MagicMock()
    mock_client.get.side_effect = [
        {"D": "FINRA ADF"},
        {"@": "Regular Sale"},
        {"@": "Regular Sale"},
        {"@": "Regular Sale"},
        {"trades": {"NVDA": []}, "next_page_token": None},
    ]
    fetcher._client = mock_client
    fetcher.verify_meta_once()

    with patch("backend.fetcher.datetime", _FixedDT):
        fetcher.fetch_trading_day_trades("NVDA", date(2020, 1, 2), force=True)

    with cache._conn() as c:
        row = c.execute(
            "SELECT status FROM fetch_log WHERE symbol = 'NVDA' AND trade_date = '2020-01-02'"
        ).fetchone()
    assert row is not None and row["status"] == "holiday_or_empty"


def test_parse_yahoo_macro_quote_and_offline_fallback(tmp_path: Path):
    # Verify true 1-day prior close is used instead of 5d chartPreviousClose
    t_prev = int(datetime(2026, 11, 10, 14, 30, tzinfo=NY_TZ).timestamp())
    t_cur = int(datetime(2026, 11, 11, 14, 30, tzinfo=NY_TZ).timestamp())
    sample = {
        "chart": {
            "result": [
                {
                    "meta": {
                        "regularMarketPrice": 4.998,
                        "regularMarketTime": t_cur,
                        "exchangeTimezoneName": "America/Chicago",
                        "chartPreviousClose": 4.837,
                    },
                    "timestamp": [t_prev, t_cur],
                    "indicators": {"quote": [{"close": [4.983, 4.998]}]},
                }
            ]
        }
    }
    tnx_spec = [s for s in MACRO_BENCHMARKS if s["id"] == "US10Y"][0]
    parsed = parse_yahoo_macro_quote(tnx_spec, sample)
    assert parsed is not None
    assert parsed["price"] == 4.998
    assert parsed["prev_close"] == 4.983
    assert parsed["change"] == 0.015
    assert parsed["unit"] == "%"

    cfg = Settings(alpaca_api_key="", alpaca_secret_key="", cache_dir=tmp_path / "m")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    fake_resp = MagicMock(status_code=200)
    fake_resp.json.return_value = sample
    with patch("backend.fetcher.httpx.Client") as cli_cls:
        cli_cls.return_value.__enter__.return_value.get.return_value = fake_resp
        live = fetcher.get_macro_benchmarks(ttl_seconds=60)
    assert live["source"] == "live"
    assert len(live["items"]) == 5

    # Invalidate RAM cache and simulate network outage -> falls back to persisted SQLite snapshot
    fetcher._macro_cache = None
    with patch("backend.fetcher.httpx.Client") as cli_cls:
        cli_cls.return_value.__enter__.return_value.get.side_effect = RuntimeError("offline")
        cached = fetcher.get_macro_benchmarks(ttl_seconds=60)
    assert cached["source"] == "cached"
    assert cached["items"][4]["price"] == 4.998


def test_get_fetch_status_reports_queued_and_aborted_page_flush(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKTEST", alpaca_secret_key="SECTEST", cache_dir=tmp_path / "q")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    # Queued behind another active symbol must STILL report in_progress=True for NBIS
    fetcher.fetch_in_progress = True
    fetcher.fetch_symbol = "NVDA"
    with fetcher._bg_lock:
        fetcher._active_bg.add("NBIS")
        fetcher._symbol_messages["NBIS"] = "Starting NBIS SIP stream..."

    in_prog, msg = fetcher.get_fetch_status("NBIS")
    assert in_prog is True
    assert "NVDA" in msg

    # Clean up active state and verify page-1 progressive minute bucket flush + early abort
    fetcher.fetch_in_progress = False
    fetcher.fetch_symbol = ""
    with fetcher._bg_lock:
        fetcher._active_bg.discard("NBIS")

    page1 = {
        "trades": {
            "NBIS": [
                {"t": "2026-11-09T14:35:00Z", "p": 31.5, "s": 500, "x": "D", "c": [], "z": "C", "i": 10},
                {"t": "2026-11-09T14:35:05Z", "p": 31.6, "s": 200, "x": "Q", "c": [], "z": "C", "i": 11},
            ]
        },
        "next_page_token": "p2",
    }
    calls = 0

    def _fake_get(_path, _params):
        nonlocal calls
        calls += 1
        return page1

    fetcher._api_get = _fake_get  # type: ignore[method-assign]
    fetcher.get_excluded_conditions_by_tape = lambda: {"A": set(), "B": set(), "C": set(), "": set()}  # type: ignore[method-assign]

    res = fetcher.fetch_trading_day_trades(
        "NBIS",
        date(2026, 11, 9),
        force=True,
        should_abort=lambda: calls >= 1,
    )
    assert res["aborted"] is True
    assert calls == 1
    # Page 1 already flushed minute buckets into SQLite without waiting for page 5
    buckets = cache.get_minute_buckets("NBIS", 0, 2**50)
    assert len(buckets) == 1
    assert buckets[0]["oex_vol"] == 500.0


def test_lit_only_tick_rule_ignores_subpenny_and_consecutive_oex_prints(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKTEST", alpaca_secret_key="SECTEST", cache_dir=tmp_path / "lit")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    page = {
        "trades": {
            "NVDA": [
                # True lit trade @ 140.00 -> sets prev_lit_price = 140.00
                {"i": 1, "t": "2026-11-09T15:00:01.000000000Z", "p": 140.00, "s": 500, "x": "Q", "c": ["@"], "z": "C"},
                # Retail sub-penny D fill @ 139.9123 -> must NOT become prev_price for institutional block
                {"i": 2, "t": "2026-11-09T15:00:02.000000000Z", "p": 139.9123, "s": 500, "x": "D", "c": ["@"], "z": "C"},
                # Back-to-back institutional D prints -> both get prev=140.00 and next=140.20 (skipping second D print!)
                {"i": 3, "t": "2026-11-09T15:00:03.000000000Z", "p": 140.10, "s": 10_000, "x": "D", "c": ["@"], "z": "C"},
                {"i": 4, "t": "2026-11-09T15:00:04.000000000Z", "p": 140.15, "s": 12_000, "x": "D", "c": ["@"], "z": "C"},
                # Next timely lit print @ 140.20 -> resolves BOTH pending D prints cleanly
                {"i": 5, "t": "2026-11-09T15:00:05.000000000Z", "p": 140.20, "s": 400, "x": "N", "c": ["@"], "z": "C"},
            ]
        },
        "next_page_token": None,
    }
    fetcher._api_get = lambda _p, _q: page  # type: ignore[method-assign]
    fetcher.get_excluded_conditions_by_tape = lambda: {"A": set(), "B": set(), "C": set(), "": set()}  # type: ignore[method-assign]

    fetcher.fetch_trading_day_trades("NVDA", date(2026, 11, 9), force=True)
    prints = cache.get_oex_prints("NVDA", 0, 2**62)
    by_id = {p.trade_id: p for p in prints}
    assert by_id[3].prev_price == 140.00 and by_id[3].next_price == 140.20
    assert by_id[4].prev_price == 140.00 and by_id[4].next_price == 140.20


def test_oddlot_and_ext_hours_subtypes_tracked_without_skewing_consolidated_vol(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKTEST", alpaca_secret_key="SECTEST", cache_dir=tmp_path / "sub")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    page = {
        "trades": {
            "NVDA": [
                # Small odd-lot I on D (not >= $50k) -> counted in oddlot_oex_vol only
                {"i": 10, "t": "2026-11-09T15:00:01Z", "p": 140.0, "s": 50, "x": "D", "c": ["I"], "z": "C"},
                # Institutional notional odd-lot I on D (90 * $700 = $63k >= $50k) -> ALSO stored as OEX print
                {"i": 11, "t": "2026-11-09T15:00:02Z", "p": 700.0, "s": 90, "x": "D", "c": ["I"], "z": "C"},
                # Extended-hours T on D -> counted in ext_oex_vol
                {"i": 12, "t": "2026-11-09T15:00:03Z", "p": 140.0, "s": 400, "x": "D", "c": ["T"], "z": "C"},
                # Regular consolidated print creates the minute bucket
                {"i": 13, "t": "2026-11-09T15:00:04Z", "p": 140.5, "s": 1000, "x": "Q", "c": ["@"], "z": "C"},
            ]
        },
        "next_page_token": None,
    }
    fetcher._api_get = lambda _p, _q: page  # type: ignore[method-assign]
    fetcher.get_excluded_conditions_by_tape = lambda: {"A": {"I", "T", "U"}, "B": {"I", "T", "U"}, "C": {"I", "T", "U"}, "": {"I", "T", "U"}}  # type: ignore[method-assign]

    res = fetcher.fetch_trading_day_trades("NVDA", date(2026, 11, 9), force=True)
    assert res["oex_stored"] == 1
    m_rows = cache.get_minute_buckets("NVDA", 0, 2**50)
    assert len(m_rows) == 1
    assert m_rows[0]["total_vol"] == 1000.0
    assert m_rows[0]["oex_vol"] == 0.0
    assert m_rows[0]["oddlot_oex_vol"] == 140.0
    assert m_rows[0]["ext_oex_vol"] == 400.0


def test_parse_yahoo_ticker_profile_date_aligned_prev_close():
    from backend.fetcher import parse_yahoo_ticker_profile

    # Pre-close session: market time is Dec 8 10:00 ET, daily bars only include Dec 4 & Dec 7 yet
    chart_payload = {
        "chart": {
            "result": [
                {
                    "meta": {
                        "exchangeTimezoneName": "America/New_York",
                        "regularMarketPrice": 145.0,
                        "regularMarketTime": 1796742000,  # 2026-12-08 10:00:00 ET
                    },
                    "timestamp": [
                        1796396400,  # 2026-12-04 10:00 ET
                        1796655600,  # 2026-12-07 10:00 ET
                    ],
                    "indicators": {
                        "quote": [
                            {
                                "close": [135.0, 140.0],
                                "volume": [10_000_000, 12_000_000],
                            }
                        ]
                    },
                }
            ]
        }
    }
    parsed = parse_yahoo_ticker_profile("NVDA", chart_payload, None)
    assert parsed is not None
    # Prior session close must be 140.0 (Dec 7), NOT 135.0 (Dec 4)!
    assert parsed["prev_close"] == 140.0
    assert parsed["change"] == 5.0
    assert parsed["change_pct"] == 3.57


def test_fetch_recent_days_reports_preempted_when_priority_switches(tmp_path: Path):
    cfg = Settings(alpaca_api_key="PKTEST", alpaca_secret_key="SECTEST", cache_dir=tmp_path / "preempt")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)
    fetcher._priority_symbol = "NVDA"
    res = fetcher.fetch_recent_days("AMD", days=1, is_bg_auto=True)
    assert res["preempted"] is True
    assert res["dates_fetched"] == []


def test_get_macro_benchmarks_falls_back_to_query2_on_429(tmp_path: Path):
    from unittest.mock import patch

    cfg = Settings(alpaca_api_key="", alpaca_secret_key="", cache_dir=tmp_path / "macro")
    cache = CacheStore(cfg.db_path)
    fetcher = AlpacaFetcher(cfg, cache)

    class _Resp:
        def __init__(self, code, data):
            self.status_code = code
            self._d = data

        def json(self):
            return self._d

    class _Client:
        def __init__(self, *a, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, params=None):
            if "query1.finance.yahoo.com" in url:
                return _Resp(429, {})
            return _Resp(
                200,
                {
                    "chart": {
                        "result": [
                            {
                                "meta": {
                                    "exchangeTimezoneName": "America/New_York",
                                    "regularMarketPrice": 5850.0,
                                    "regularMarketTime": 1796742000,
                                },
                                "timestamp": [1796655600, 1796742000],
                                "indicators": {"quote": [{"close": [5800.0, 5850.0]}]},
                            }
                        ]
                    }
                },
            )

    with patch("backend.fetcher.httpx.Client", _Client):
        out = fetcher.get_macro_benchmarks(ttl_seconds=0)
    assert out["source"] == "live"
    assert len(out["items"]) == 5
    assert all(item["price"] == 5850.0 for item in out["items"])







