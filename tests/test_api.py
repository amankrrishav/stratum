"""Integration tests for FastAPI routes without external network calls."""

from __future__ import annotations

from pathlib import Path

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
