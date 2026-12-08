"""Integration tests for FastAPI routes without external network calls."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.config import Settings
from backend.main import create_app


def _client(tmp_path: Path) -> TestClient:
    cfg = Settings(
        alpaca_api_key="",
        alpaca_secret_key="",
        cache_dir=tmp_path / "cache",
    )
    return TestClient(create_app(cfg))


def test_health_and_defaults(tmp_path: Path):
    client = _client(tmp_path)
    h = client.get("/api/health")
    assert h.status_code == 200
    assert h.json()["product"] == "Stratum"
    assert h.json()["parent_company"] == "Askrovane Pvt Ltd"
    assert h.json()["organization"] == "Askrovane Pvt Ltd"
    assert h.json()["off_exchange_code"] == "D"

    d = client.get("/api/defaults")
    assert d.status_code == 200
    assert "NVDA" in d.json()["tickers"]
    assert "NBIS" in d.json()["tickers"]


def test_exchanges_verified_d_finra(tmp_path: Path):
    client = _client(tmp_path)
    r = client.get("/api/exchanges")
    assert r.status_code == 200
    data = r.json()
    assert data["off_exchange_code"] == "D"
    assert data["finra_label"] == "FINRA ADF"


def test_demo_candles_and_bucket_detail(tmp_path: Path):
    client = _client(tmp_path)
    for res in ("1m", "1h", "1d", "1w", "1M", "1Y"):
        r = client.get(f"/api/candles?symbol=NVDA&resolution={res}")
        assert r.status_code == 200
        body = r.json()
        assert body["mode"] == "demo_sample"
        assert len(body["candles"]) > 0
        times = [c["time"] for c in body["candles"]]
        assert times == sorted(set(times)), f"Non-ascending or duplicate times for {res}"

    r_1h = client.get("/api/candles?symbol=NVDA&resolution=1h").json()
    flagged = [c for c in r_1h["candles"] if c["flagged"]]
    assert len(flagged) >= 1

    bucket_ts = flagged[0]["time"]
    detail = client.get(f"/api/trades?symbol=NVDA&resolution=1h&bucket_time={bucket_ts}")
    assert detail.status_code == 200
    d_body = detail.json()
    assert len(d_body["trades"]) > 0
    assert d_body["side"] in ("BUY", "SELL", "MIXED", "UNKNOWN")


def test_search_us_listed_ranking_and_fallback(tmp_path: Path):
    client = _client(tmp_path)
    # Seed asset cache directly via app.state.cache
    app = client.app  # type: ignore[attr-defined]
    app.state.cache.replace_assets(
        [
            ("AAPL", "Apple Inc.", "NASDAQ"),
            ("AAOI", "Applied Optoelectronics Inc.", "NASDAQ"),
            ("APP", "AppLovin Corporation", "NASDAQ"),
            ("PLTR", "Palantir Technologies Inc.", "NYSE"),
        ]
    )

    r_sym = client.get("/api/search?q=app").json()["results"]
    assert r_sym[0]["symbol"] == "APP"  # exact match ranks first
    assert any(x["symbol"] == "AAPL" for x in r_sym)  # name match included

    r_name = client.get("/api/search?q=palantir").json()["results"]
    assert len(r_name) == 1 and r_name[0]["symbol"] == "PLTR" and r_name[0]["exchange"] == "NYSE"


def test_fetch_rejects_blank_or_oversized_symbol(tmp_path: Path):
    client = _client(tmp_path)
    assert client.post("/api/fetch", json={"symbol": ""}).status_code == 422
    assert client.post("/api/fetch", json={"symbol": "   "}).status_code == 400
    assert client.post("/api/fetch", json={"symbol": "TOOLONGSYMBOL1"}).status_code == 422


def test_macro_endpoint_returns_benchmarks(tmp_path: Path):
    client = _client(tmp_path)
    app = client.app  # type: ignore[attr-defined]
    mock_payload = {
        "items": [
            {
                "id": "SPX",
                "label": "S&P 500",
                "symbol": "^GSPC",
                "proxy_symbol": "SPY",
                "price": 7628.74,
                "prev_close": 7520.93,
                "change": 107.81,
                "change_pct": 1.43,
                "unit": "",
                "as_of": 1794407400,
            },
            {
                "id": "US10Y",
                "label": "US 10Y",
                "symbol": "^TNX",
                "proxy_symbol": "IEF",
                "price": 4.998,
                "prev_close": 4.983,
                "change": 0.015,
                "change_pct": 0.30,
                "unit": "%",
                "as_of": 1794403200,
            },
        ],
        "source": "live",
        "updated_at": 1794407500,
    }
    with patch.object(app.state.fetcher, "get_macro_benchmarks", return_value=mock_payload):
        res = client.get("/api/macro")
    assert res.status_code == 200
    body = res.json()
    assert body["source"] == "live"
    assert [x["id"] for x in body["items"]] == ["SPX", "US10Y"]


def test_status_reports_queued_symbol_in_progress(tmp_path: Path):
    client = _client(tmp_path)
    app = client.app  # type: ignore[attr-defined]
    fetcher = app.state.fetcher
    fetcher.fetch_in_progress = True
    fetcher.fetch_symbol = "NVDA"
    with fetcher._bg_lock:
        fetcher._active_bg.add("NBIS")
        fetcher._symbol_messages["NBIS"] = "Starting NBIS SIP stream..."
    try:
        res = client.get("/api/status", params={"symbol": "NBIS"})
        assert res.status_code == 200
        body = res.json()
        assert body["fetch_in_progress"] is True
        assert "NVDA" in body["fetch_message"]
    finally:
        fetcher.fetch_in_progress = False
        fetcher.fetch_symbol = ""
        with fetcher._bg_lock:
            fetcher._active_bg.discard("NBIS")
            fetcher._symbol_messages.pop("NBIS", None)


def test_ticker_profile_endpoint(tmp_path: Path):
    client = _client(tmp_path)
    app = client.app  # type: ignore[attr-defined]
    mock_profile = {
        "symbol": "NVDA",
        "name": "NVIDIA Corporation",
        "exchange": "NMS",
        "sector": "Technology",
        "industry": "Semiconductors",
        "quote_type": "EQUITY",
        "price": 142.50,
        "prev_close": 140.00,
        "change": 2.50,
        "change_pct": 1.79,
        "day_high": 144.00,
        "day_low": 139.80,
        "day_volume": 42000000.0,
        "w52_high": 150.00,
        "w52_low": 45.00,
        "news": [
            {
                "id": "news-1",
                "title": "NVIDIA Launches Next-Gen Architecture",
                "publisher": "Reuters",
                "link": "https://example.com/news1",
                "publish_time": 1794400000,
            }
        ],
        "source": "live",
        "updated_at": 1794407500,
    }
    with patch.object(app.state.fetcher, "get_ticker_profile", return_value=mock_profile):
        res = client.get("/api/ticker-profile", params={"symbol": "NVDA"})
    assert res.status_code == 200
    body = res.json()
    assert body["symbol"] == "NVDA"
    assert body["name"] == "NVIDIA Corporation"
    assert body["price"] == 142.50
    assert body["change_pct"] == 1.79
    assert body["sector"] == "Technology"
    assert len(body["news"]) == 1
    assert body["news"][0]["publisher"] == "Reuters"
    assert "top_levels" in body
    assert "oex_pct_session" in body


def test_ticker_intel_endpoint(tmp_path: Path):
    cfg = Settings(
        alpaca_api_key="",
        alpaca_secret_key="",
        cache_dir=tmp_path / "cache",
    )
    app = create_app(cfg)
    client = TestClient(app)
    res = client.get("/api/ticker-intel", params={"symbol": "NVDA"})
    assert res.status_code == 200
    body = res.json()
    assert body["symbol"] == "NVDA"
    assert "key_facts" in body
    assert "key_stats" in body
    assert "analyst_ratings" in body
    assert "darkpool_footprint" in body
    assert "technicals" in body
    assert "earnings" in body
    assert "financials" in body
    assert "company_profile" in body
    assert "news" in body


def test_cold_candles_seed_partial_failure_does_not_500(tmp_path: Path):
    client = _client(tmp_path)
    app = client.app  # type: ignore[attr-defined]
    fetcher = app.state.fetcher
    app.state.cache.upsert_daily_bars(
        "NVDA",
        [{"ts": 1700000000, "open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "volume": 1_000_000.0}],
    )
    with patch.object(type(fetcher), "is_configured", new=property(lambda self: True)), patch.object(
        fetcher, "fetch_intraday_bars", side_effect=RuntimeError("simulated timeout")
    ), patch.object(fetcher, "needs_latest_day_refresh", return_value=False):
        res = client.get("/api/candles", params={"symbol": "NVDA", "resolution": "1h"})
    assert res.status_code == 200
    body = res.json()
    assert body["symbol"] == "NVDA"
    assert "simulated timeout" in (body["warning"] or "")


def test_scanner_endpoints_and_warm_route(tmp_path: Path):
    client = _client(tmp_path)
    app = client.app  # type: ignore[attr-defined]
    app.state.cache.upsert_finra_short_volume(
        "2026-12-03", [("AMD", 400_000, 0, 1_000_000, "Q")]
    )
    app.state.cache.upsert_finra_short_volume(
        "2026-12-04", [("AMD", 900_000, 0, 1_500_000, "Q")]
    )

    wl = client.get("/api/scanner?mode=watchlist&symbols=NVDA,AMD&sync_finra=false")
    assert wl.status_code == 200
    wl_body = wl.json()
    assert wl_body["mode"] == "watchlist"
    assert wl_body["count"] == 2
    assert {x["symbol"] for x in wl_body["items"]} == {"NVDA", "AMD"}

    mv = client.get("/api/scanner?mode=finra_movers&min_total_vol=500000&sync_finra=false")
    assert mv.status_code == 200
    mv_body = mv.json()
    assert mv_body["mode"] == "finra_movers"
    assert mv_body["count"] == 1
    assert mv_body["items"][0]["symbol"] == "AMD"

    warm = client.post("/api/scanner/warm", json={"symbols": ["NVDA"], "days": 1})
    assert warm.status_code == 200
    assert warm.json()["started"] is False


def test_sse_streams_and_cache_maintenance_endpoints(tmp_path: Path):
    client = _client(tmp_path)

    with client.stream("GET", "/api/stream/status?symbol=NVDA&once=true") as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/event-stream")
        assert resp.headers.get("x-accel-buffering") == "no"
        raw_status = "".join(resp.iter_text())
    assert "event: status" in raw_status
    assert '"symbol":"NVDA"' in raw_status or '"symbol": "NVDA"' in raw_status

    with client.stream("GET", "/api/stream/scanner?symbols=NVDA,AMD&once=true") as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/event-stream")
        raw_scan = "".join(resp.iter_text())
    assert "event: scanner" in raw_scan
    assert "NVDA" in raw_scan

    stats = client.get("/api/cache/stats")
    assert stats.status_code == 200
    assert stats.json()["journal_mode"] == "wal"

    pruned = client.post("/api/cache/prune", json={"keep_days": 45, "prune_quotes_days": 14})
    assert pruned.status_code == 200
    assert pruned.json()["total_deleted"] == 0


def test_candles_auto_fetch_false_skips_blocking_quote_enrichment(tmp_path: Path):
    client = _client(tmp_path)
    app = client.app  # type: ignore[attr-defined]
    fetcher = app.state.fetcher
    with patch.object(type(fetcher), "is_configured", new=property(lambda self: True)), patch.object(
        fetcher, "ensure_quotes_for_prints"
    ) as mock_quotes:
        res = client.get("/api/candles?symbol=NVDA&resolution=1h&auto_fetch=false")
        assert res.status_code == 200
        mock_quotes.assert_not_called()


def test_ticker_intel_auto_recomputes_after_local_bars_written(tmp_path: Path):
    client = _client(tmp_path)
    app = client.app  # type: ignore[attr-defined]
    fetcher = app.state.fetcher
    sample_profile = {
        "symbol": "AMD",
        "name": "Advanced Micro Devices",
        "exchange": "NASDAQ",
        "sector": "Technology",
        "industry": "Semiconductors",
        "price": 180.0,
        "prev_close": 176.0,
        "change": 4.0,
        "change_pct": 2.27,
        "day_high": 181.0,
        "day_low": 175.0,
        "day_volume": 12_000_000.0,
        "w52_high": 220.0,
        "w52_low": 120.0,
        "news": [],
        "source": "live",
    }
    empty_nasdaq = {
        "analyst": {"symbol": "AMD", "consensus_rating": "BUY", "consensus_score": 4.5, "price_target_avg": 210.0, "price_target_high": 250.0, "price_target_low": 170.0, "buy_count": 10, "hold_count": 2, "sell_count": 0, "total_analysts": 12, "analysts_table": [], "company_info": {}, "source": "nasdaq"},
        "earnings_fin": {"upcoming_earnings": {"date": "Dec 2026", "consensus_eps_estimate": 2.5}, "earnings_history": [], "income_statement": {}, "balance_sheet": {}, "source": "nasdaq"},
        "market_stats": {"pe_forward": 35.0, "peg_ratio": 1.8, "institutional_ownership_pct": 80.0},
    }
    empty_sec = {"symbol": "AMD", "income_statement": {}, "balance_sheet": {}, "eps_history": [], "source": "unavailable"}

    with patch.object(fetcher, "get_ticker_profile", return_value=sample_profile), patch(
        "backend.intelligence.fetch_nasdaq_comprehensive", return_value=empty_nasdaq
    ), patch("backend.intelligence.fetch_sec_edgar_fundamentals", return_value=empty_sec), patch(
        "backend.intelligence.summarize_finra_short_volume", return_value={}
    ):
        r1 = client.get("/api/ticker-intel?symbol=AMD")
        assert r1.status_code == 200
        b1 = r1.json()
        assert len(b1["technicals"]["oscillators"]) == 0
        assert b1["analyst_ratings"]["price_target_avg"] == 210.0
        assert b1["key_stats"]["valuation"]["pe_forward"] == 35.0

        # Now seed daily bars and minute buckets without force=true -> Technicals & Footprint fill immediately
        base_ts = 1_700_000_000
        bars = [
            {"ts": base_ts + i * 86400, "open": 150.0 + i * 0.4, "high": 151.0 + i * 0.4, "low": 149.0 + i * 0.4, "close": 150.5 + i * 0.4, "volume": 1_000_000.0}
            for i in range(60)
        ]
        app.state.cache.upsert_daily_bars("AMD", bars)
        app.state.cache.upsert_daily_bars("SPY", bars)

        r2 = client.get("/api/ticker-intel?symbol=AMD")
        assert r2.status_code == 200
        b2 = r2.json()
        assert len(b2["technicals"]["oscillators"]) > 0
        assert len(b2["technicals"]["moving_averages"]) > 0
        assert b2["key_stats"]["share_structure"]["beta_5y"] == 1.0


def test_ticker_profile_uses_alpaca_news_when_yahoo_search_rate_limited(tmp_path: Path):
    cfg = Settings(
        alpaca_api_key="test-key",
        alpaca_secret_key="test-secret",
        cache_dir=tmp_path / "cache",
    )
    app = create_app(cfg)
    client = TestClient(app)
    chart_ok = {
        "chart": {
            "result": [
                {
                    "meta": {
                        "regularMarketPrice": 210.5,
                        "chartPreviousClose": 205.0,
                        "fullExchangeName": "NASDAQ",
                        "longName": "Apple Inc.",
                    },
                    "indicators": {"quote": [{"close": [210.5], "high": [212.0], "low": [208.0], "volume": [5_000_000.0]}]},
                }
            ]
        }
    }
    alpaca_ok = {
        "news": [
            {
                "headline": "Apple Unveils Next-Gen Silicon",
                "source": "MarketWire",
                "url": "https://example.com/aapl-news",
                "created_at": "2026-12-08T14:00:00Z",
            }
        ]
    }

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
        def get(self, url, params=None, headers=None):
            if "chart/" in url:
                return _Resp(200, chart_ok)
            if "finance/search" in url:
                return _Resp(429, {})
            if "alpaca.markets/v1beta1/news" in url:
                return _Resp(200, alpaca_ok)
            return _Resp(404, {})

    with patch("backend.fetcher.httpx.Client", _Client):
        res = client.get("/api/ticker-profile?symbol=AAPL")
    assert res.status_code == 200
    body = res.json()
    assert body["price"] == 210.5
    assert len(body["news"]) == 1
    assert body["news"][0]["title"] == "Apple Unveils Next-Gen Silicon"
    assert body["news"][0]["publisher"] == "MarketWire"







