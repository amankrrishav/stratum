"""Tests for SEC EDGAR XBRL parser, beta calculation, and non-fabricated intelligence stats."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from backend.cache import CacheStore
from backend.intelligence import (
    IntelligenceService,
    _compute_beta_vs_benchmark,
    _fallback_analyst_data,
    _parse_nasdaq_comprehensive,
    _parse_tipranks_payload,
    aggregate_exhaustive_key_stats,
    fetch_nasdaq_comprehensive,
    synthesize_key_facts,
)
from backend.sec_edgar import fetch_sec_edgar_fundamentals, parse_sec_company_facts


def test_parse_sec_company_facts_derives_q4_gross_profit_ttm_and_balance_sheet():
    sample_facts = {
        "entityName": "ACME CORP",
        "facts": {
            "dei": {
                "EntityCommonStockSharesOutstanding": {
                    "units": {
                        "shares": [{"end": "2026-06-30", "val": 1_000_000_000, "filed": "2026-08-01"}]
                    }
                }
            },
            "us-gaap": {
                "Revenues": {
                    "units": {
                        "USD": [
                            # Prior FY Q1/Q2/Q3/FY -> yields Q4 = 100B - 70B = 30B
                            {"start": "2025-01-01", "end": "2025-03-31", "val": 20e9, "fp": "Q1", "fy": 2025, "filed": "2025-05-01"},
                            {"start": "2025-04-01", "end": "2025-06-30", "val": 24e9, "fp": "Q2", "fy": 2025, "filed": "2025-08-01"},
                            {"start": "2025-01-01", "end": "2025-09-30", "val": 70e9, "fp": "Q3", "fy": 2025, "filed": "2025-11-01"},
                            {"start": "2025-07-01", "end": "2025-09-30", "val": 26e9, "fp": "Q3", "fy": 2025, "filed": "2025-11-01"},
                            {"start": "2025-01-01", "end": "2025-12-31", "val": 100e9, "fp": "FY", "fy": 2025, "filed": "2026-02-15"},
                            # Current year Q1 & Q2
                            {"start": "2026-01-01", "end": "2026-03-31", "val": 25e9, "fp": "Q1", "fy": 2026, "filed": "2026-05-01"},
                            {"start": "2026-04-01", "end": "2026-06-30", "val": 29e9, "fp": "Q2", "fy": 2026, "filed": "2026-08-01"},
                        ]
                    }
                },
                # Omit GrossProfit intentionally -> verify Revenue - CostOfRevenue derivation!
                "CostOfRevenue": {
                    "units": {
                        "USD": [
                            {"start": "2025-07-01", "end": "2025-09-30", "val": 10e9, "fp": "Q3", "fy": 2025, "filed": "2025-11-01"},
                            {"start": "2025-10-01", "end": "2025-12-31", "val": 12e9, "fp": "Q4", "fy": 2025, "filed": "2026-02-15"},
                            {"start": "2026-01-01", "end": "2026-03-31", "val": 9e9, "fp": "Q1", "fy": 2026, "filed": "2026-05-01"},
                            {"start": "2026-04-01", "end": "2026-06-30", "val": 11e9, "fp": "Q2", "fy": 2026, "filed": "2026-08-01"},
                        ]
                    }
                },
                "NetIncomeLoss": {
                    "units": {
                        "USD": [
                            {"start": "2025-07-01", "end": "2025-09-30", "val": 5e9, "fp": "Q3", "fy": 2025, "filed": "2025-11-01"},
                            {"start": "2025-10-01", "end": "2025-12-31", "val": 6e9, "fp": "Q4", "fy": 2025, "filed": "2026-02-15"},
                            {"start": "2026-01-01", "end": "2026-03-31", "val": 7e9, "fp": "Q1", "fy": 2026, "filed": "2026-05-01"},
                            {"start": "2026-04-01", "end": "2026-06-30", "val": 8e9, "fp": "Q2", "fy": 2026, "filed": "2026-08-01"},
                        ]
                    }
                },
                "EarningsPerShareDiluted": {
                    "units": {
                        "USD/shares": [
                            {"start": "2025-07-01", "end": "2025-09-30", "val": 5.0, "fp": "Q3", "fy": 2025, "filed": "2025-11-01"},
                            {"start": "2025-10-01", "end": "2025-12-31", "val": 6.0, "fp": "Q4", "fy": 2025, "filed": "2026-02-15"},
                            {"start": "2026-01-01", "end": "2026-03-31", "val": 7.0, "fp": "Q1", "fy": 2026, "filed": "2026-05-01"},
                            {"start": "2026-04-01", "end": "2026-06-30", "val": 8.0, "fp": "Q2", "fy": 2026, "filed": "2026-08-01"},
                        ]
                    }
                },
                "CashAndCashEquivalentsAtCarryingValue": {"units": {"USD": [{"end": "2026-06-30", "val": 15e9}]}},
                "LongTermDebt": {"units": {"USD": [{"end": "2026-06-30", "val": 5e9}]}},
                "StockholdersEquity": {"units": {"USD": [{"end": "2026-06-30", "val": 50e9}]}},
                "Assets": {"units": {"USD": [{"end": "2026-06-30", "val": 100e9}]}},
            },
        },
    }
    subs = {"name": "Acme Corp", "exchanges": ["NYSE"], "sicDescription": "Software", "addresses": {"business": {"city": "AUSTIN", "stateOrCountry": "TX"}}}

    parsed = parse_sec_company_facts("ACME", sample_facts, subs)
    assert parsed["source"] == "sec_edgar"
    assert parsed["headquarters"] == "Austin, TX"
    assert parsed["exchange"] == "NYSE"
    assert parsed["shares_outstanding"] == 1_000_000_000
    assert parsed["eps_ttm"] == 26.0
    # TTM Rev = 26 + 30(derived Q4) + 25 + 29 = 110B; Cost = 10 + 12 + 9 + 11 = 42B -> GP = 68B
    inc = parsed["income_statement"]
    assert inc["total_revenue"] == 110e9
    assert inc["gross_profit"] == 68e9
    assert inc["net_income"] == 26e9

    stats = aggregate_exhaustive_key_stats(
        "ACME",
        spot_price=260.0,
        profile={},
        analyst={},
        earnings_fin={},
        footprint={},
        sec_data=parsed,
        beta_val=1.25,
    )
    assert stats["valuation"]["market_cap"] == 260e9
    assert stats["valuation"]["enterprise_value"] == 250e9  # 260B + 5B debt - 15B cash
    assert stats["valuation"]["pe_trailing"] == 10.0  # 260 / 26
    assert stats["profitability"]["roe_pct"] == 52.0  # 26B / 50B
    assert stats["profitability"]["roa_pct"] == 26.0  # 26B / 100B
    assert stats["share_structure"]["beta_5y"] == 1.25


def test_missing_upstream_never_fabricates_constants():
    fb = _fallback_analyst_data("TEST")
    assert fb["consensus_score"] is None
    assert fb["consensus_rating"] == "UNAVAILABLE"
    assert fb["total_analysts"] == 0

    stats = aggregate_exhaustive_key_stats("TEST", spot_price=100.0, profile={}, analyst=fb, earnings_fin={}, footprint={})
    assert stats["valuation"]["pe_trailing"] is None
    assert stats["valuation"]["pe_forward"] is None
    assert stats["profitability"]["roe_pct"] is None
    assert stats["share_structure"]["short_percent_of_float"] is None
    assert stats["share_structure"]["beta_5y"] is None


def test_rolling_beta_calculation():
    bench = []
    asset = []
    p_m = 100.0
    p_a = 100.0
    for i in range(60):
        r_m = 0.01 if i % 2 == 0 else -0.006
        r_a = 1.5 * r_m
        p_m *= 1.0 + r_m
        p_a *= 1.0 + r_a
        ts = 1_700_000_000 + i * 86400
        bench.append({"ts": ts, "close": p_m})
        asset.append({"ts": ts, "close": p_a})
    assert _compute_beta_vs_benchmark(asset, bench, min_points=40) == 1.5


def test_empty_tipranks_and_null_cluster_safety():
    empty_parsed = _parse_tipranks_payload("XOM", {})
    assert empty_parsed["source"] == "unavailable"
    assert empty_parsed["consensus_rating"] == "UNAVAILABLE"
    assert empty_parsed["total_analysts"] == 0
    assert empty_parsed["company_info"]["industry"] is None

    # Verify synthesize_key_facts tolerates None price cluster without crashing
    facts = synthesize_key_facts(
        symbol="XOM",
        spot_price=118.0,
        prev_close=117.0,
        change=1.0,
        change_pct=0.85,
        day_high=None,
        day_low=None,
        day_volume=1_000_000,
        adv_vol_20d=1_000_000,
        rvol=1.0,
        footprint={"top_levels": [{"price": None, "notional": 0.0}]},
        technicals={"summary_rating": "NEUTRAL"},
        analyst=empty_parsed,
    )
    assert any(f["tag"] == "PRICE ACTION" for f in facts)
    assert not any(f["tag"] == "ANALYST TARGET" for f in facts)


def test_parse_nasdaq_comprehensive_analyst_holdings_short_and_eps_order():
    raw = {
        "targetprice": {
            "consensusOverview": {
                "lowPriceTarget": 540.0,
                "highPriceTarget": 1250.0,
                "priceTarget": 669.46,
                "buy": 28,
                "hold": 4,
                "sell": 0,
            }
        },
        "ratings": {
            "meanRatingType": "Buy",
            "brokerNames": ["GOLDMAN SACHS", "MORGAN STANLEY"],
        },
        "forecast": {
            "quarterlyForecast": {
                "rows": [
                    {"fiscalEnd": "Dec 2026", "consensusEPSForecast": 2.59, "noOfEstimates": 15},
                    {"fiscalEnd": "Mar 2027", "consensusEPSForecast": 2.85, "noOfEstimates": 14},
                ]
            },
            "yearlyForecast": {
                "rows": [{"fiscalEnd": "Dec 2026", "consensusEPSForecast": 6.93}]
            },
        },
        "surprise": {
            "earningsSurpriseTable": {
                "rows": [
                    {"fiscalQtrEnd": "Sep 2026", "dateReported": "11/3/2026", "eps": 1.84, "consensusForecast": "1.68", "percentageSurprise": "9.52"},
                    {"fiscalQtrEnd": "Jun 2026", "dateReported": "8/4/2026", "eps": 1.40, "consensusForecast": "1.45", "percentageSurprise": "-3.45"},
                ]
            }
        },
        "peg": {
            "pegr": {"pegValue": 2.15},
            "per": {"peRatioChart": [{"x": "2025 Actual", "y": 90.0}, {"x": "2026 Estimates", "y": 42.5}]},
        },
        "profile": {
            "CompanyName": {"value": "Advanced Micro Devices, Inc."},
            "Sector": {"value": "Technology"},
            "Industry": {"value": "Semiconductors"},
            "CompanyDescription": {"value": "High-performance computing leader."},
            "CompanyUrl": {"value": "https://www.amd.com"},
        },
        "inst": {
            "ownershipSummary": {
                "SharesOutstandingPCT": {"value": "82.89%"},
                "ShareoutstandingTotal": {"value": "1,640"},
            }
        },
        "short": {
            "shortInterestTable": {
                "rows": [{"settlementDate": "11/13/2026", "interest": "49,011,074", "daysToCover": 1.03}]
            }
        },
        "summary": {
            "summaryData": {
                "Exchange": {"value": "NASDAQ-GS"},
                "MarketCap": {"value": "694,030,162,621"},
                "FiftTwoWeekHighLow": {"value": "$658.52/$188.22"},
                "TodayHighLow": {"value": "$445.35/$414.68"},
                "ShareVolume": {"value": "13,772,831"},
                "PreviousClose": {"value": "$428.69"},
                "Yield": {"value": "0.50%"},
            }
        },
        "financials": {
            "incomeStatementTable": {
                "rows": [
                    {"value1": "Total Revenue", "value2": "$34,639,000"},
                    {"value1": "Gross Profit", "value2": "$17,000,000"},
                    {"value1": "Operating Income", "value2": "$4,000,000"},
                    {"value1": "Net Income", "value2": "$4,300,000"},
                ]
            },
            "balanceSheetTable": {
                "rows": [
                    {"value1": "Cash and Cash Equivalents", "value2": "$5,539,000"},
                    {"value1": "Total Assets", "value2": "$76,926,000"},
                    {"value1": "Long-Term Debt", "value2": "$2,000,000"},
                    {"value1": "Total Equity", "value2": "$60,000,000"},
                ]
            },
        },
    }

    parsed = _parse_nasdaq_comprehensive("AMD", raw)
    analyst = parsed["analyst"]
    assert analyst["source"] == "nasdaq"
    assert analyst["consensus_rating"] == "BUY"
    assert analyst["consensus_score"] == 4.8  # (5*28 + 3*4)/32 = 4.75 -> 4.8
    assert analyst["price_target_avg"] == 669.46
    assert analyst["total_analysts"] == 32
    assert [r["firm"] for r in analyst["analysts_table"]] == ["GOLDMAN SACHS", "MORGAN STANLEY"]

    hist = parsed["earnings_fin"]["earnings_history"]
    # Chronologically newest-first: future estimates above reported actuals
    assert [r["fiscal_quarter"] for r in hist] == ["Mar 2027", "Dec 2026", "Sep 2026", "Jun 2026"]
    assert hist[2]["eps_actual"] == 1.84
    assert hist[2]["eps_surprise"] == 0.16

    stats = aggregate_exhaustive_key_stats(
        "AMD",
        spot_price=430.0,
        profile={},
        analyst=analyst,
        earnings_fin=parsed["earnings_fin"],
        footprint={},
        sec_data={},
        beta_val=1.42,
        market_stats=parsed["market_stats"],
    )
    assert stats["valuation"]["pe_forward"] == 42.5
    assert stats["valuation"]["peg_ratio"] == 2.15
    assert stats["valuation"]["enterprise_value"] is not None
    assert stats["profitability"]["dividend_yield_pct"] == 0.5
    assert stats["share_structure"]["institutional_ownership_pct"] == 82.89
    assert stats["share_structure"]["short_interest"] == 49011074.0
    assert stats["share_structure"]["days_to_cover"] == 1.03
    assert stats["share_structure"]["shares_outstanding"] == 1_640_000_000.0
    assert stats["trading_liquidity"]["w52_high"] == 658.52
    assert stats["trading_liquidity"]["w52_low"] == 188.22


def test_sec_edgar_ifrs_fallback_and_no_poisoned_timeout_cache(tmp_path: Path):
    ifrs_facts = {
        "entityName": "Nebius Group N.V.",
        "facts": {
            "ifrs-full": {
                "Revenue": {
                    "units": {
                        "USD": [
                            {"start": "2025-01-01", "end": "2025-12-31", "val": 500_000_000, "fp": "FY", "fy": 2025},
                        ]
                    }
                },
                "ProfitLoss": {
                    "units": {
                        "USD": [
                            {"start": "2025-01-01", "end": "2025-12-31", "val": 50_000_000, "fp": "FY", "fy": 2025},
                        ]
                    }
                },
                "CashAndCashEquivalents": {"units": {"USD": [{"end": "2025-12-31", "val": 2_000_000_000}]}},
                "Assets": {"units": {"USD": [{"end": "2025-12-31", "val": 5_000_000_000}]}},
                "Equity": {"units": {"USD": [{"end": "2025-12-31", "val": 4_000_000_000}]}},
                "NumberOfSharesIssued": {"units": {"shares": [{"end": "2025-12-31", "val": 250_000_000}]}},
            }
        },
    }
    parsed = parse_sec_company_facts("NBIS", ifrs_facts, {"exchanges": ["NASDAQ"]})
    assert parsed["source"] == "sec_edgar"
    assert parsed["income_statement"]["total_revenue"] == 500_000_000.0
    assert parsed["shares_outstanding"] == 250_000_000.0
    assert parsed["balance_sheet"]["cash_and_equivalents"] == 2_000_000_000.0

    # Verify transient facts failure (when submissions succeeds) does NOT write a 24h poison cache entry
    cache = CacheStore(tmp_path / "sec.db")
    try:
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
            def get(self, url):
                if "companyfacts" in url:
                    return _Resp(503, {})
                return _Resp(200, {"name": "Nebius", "exchanges": ["NASDAQ"]})

        with patch("backend.sec_edgar._load_cik_map", return_value={"NBIS": {"cik": "0001513845", "title": "Nebius"}}), patch(
            "backend.sec_edgar.httpx.Client", _Client
        ):
            out = fetch_sec_edgar_fundamentals(cache, "NBIS")
            assert out["source"] == "unavailable"
            assert cache.get_meta("sec_edgar_v2_NBIS") is None
    finally:
        cache.close()


def test_nasdaq_per_endpoint_stale_fallback_retention(tmp_path: Path):
    cache = CacheStore(tmp_path / "nasdaq.db")
    try:
        cache.set_meta(
            "nasdaq_raw_v1_KO",
            {
                "targetprice": {"consensusOverview": {"priceTarget": 75.0, "buy": 12, "hold": 2, "sell": 0}},
                "summary": {"summaryData": {"Yield": {"value": "2.95%"}}},
            },
        )

        class _Resp:
            def __init__(self, code, payload):
                self.status_code = code
                self._p = payload
            def json(self):
                return self._p

        class _Client:
            def __init__(self, *a, **kw):
                pass
            def __enter__(self):
                return self
            def __exit__(self, *a):
                return False
            def get(self, url):
                if "/summary" in url:
                    return _Resp(200, {"data": {"summaryData": {"Yield": {"value": "3.05%"}}}})
                return _Resp(500, {})

        with patch("backend.intelligence.httpx.Client", _Client):
            res = fetch_nasdaq_comprehensive(cache, "KO")
        # Live summary updated to 3.05% while targetprice retained 75.0 from persisted fallback!
        assert res["market_stats"]["dividend_yield_pct"] == 3.05
        assert res["analyst"]["price_target_avg"] == 75.0
        assert res["analyst"]["buy_count"] == 12
    finally:
        cache.close()


def test_intelligence_service_recomputes_when_local_bars_and_prints_land(tmp_path: Path):
    cache = CacheStore(tmp_path / "svc.db")

    class _DummyFetcher:
        is_configured = False
        def get_ticker_profile(self, sym: str):
            return {
                "symbol": sym,
                "name": "Test Co",
                "exchange": "NASDAQ",
                "sector": "Tech",
                "industry": "Software",
                "price": 150.0,
                "prev_close": 148.0,
                "change": 2.0,
                "change_pct": 1.35,
                "day_high": 151.0,
                "day_low": 147.0,
                "day_volume": 2_000_000.0,
                "w52_high": 160.0,
                "w52_low": 95.0,
                "news": [],
                "source": "live",
            }

    svc = IntelligenceService(cache, _DummyFetcher())
    nasdaq_mock = _parse_nasdaq_comprehensive(
        "PLTR",
        {"targetprice": {"consensusOverview": {"priceTarget": 180.0, "buy": 10, "hold": 5, "sell": 1}}},
    )
    sec_mock = parse_sec_company_facts("PLTR", None, None)

    try:
        with patch("backend.intelligence.fetch_nasdaq_comprehensive", return_value=nasdaq_mock) as m_nas, patch(
            "backend.intelligence.fetch_sec_edgar_fundamentals", return_value=sec_mock
        ), patch("backend.intelligence.summarize_finra_short_volume", return_value={}):
            first = svc.get_ticker_intelligence("PLTR")
            assert len(first["technicals"]["oscillators"]) == 0
            assert len(first["technicals"]["moving_averages"]) == 0
            assert first["darkpool_footprint"]["oex_volume_session"] == 0.0
            assert m_nas.call_count == 1

            # Simulate /api/candles + SIP background landing daily_bars & minute_buckets afterwards
            import time as _t
            now_s = int(_t.time())
            base_ts = now_s - 65 * 86400
            bars = [
                {
                    "ts": base_ts + i * 86400,
                    "open": 100.0 + i * 0.5,
                    "high": 101.0 + i * 0.5,
                    "low": 99.0 + i * 0.5,
                    "close": 100.0 + i * 0.5,
                    "volume": 1_000_000.0,
                }
                for i in range(60)
            ]
            cache.upsert_daily_bars("PLTR", bars)
            cache.upsert_daily_bars("SPY", bars)
            cache.upsert_minute_buckets(
                "PLTR",
                [
                    {
                        "ts_min": now_s - 3600,
                        "open": 149.0,
                        "high": 150.0,
                        "low": 148.5,
                        "close": 150.0,
                        "total_vol": 500_000.0,
                        "oex_vol": 200_000.0,
                        "oex_count": 120,
                        "total_count": 600,
                        "vwap_num": 500_000.0 * 149.5,
                    }
                ],
            )

            # Even immediately (within 60s mem-cache TTL, force_refresh=False), local sections recompute!
            second = svc.get_ticker_intelligence("PLTR")
            assert m_nas.call_count == 1  # No redundant HTTP re-fetch
            assert len(second["technicals"]["oscillators"]) > 0
            assert len(second["technicals"]["moving_averages"]) > 0
            assert second["key_stats"]["share_structure"]["beta_5y"] == 1.0
            assert second["darkpool_footprint"]["oex_volume_session"] == 200_000.0
            assert second["analyst_ratings"]["price_target_avg"] == 180.0
    finally:
        svc.stop()
        cache.close()
