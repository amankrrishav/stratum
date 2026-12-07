"""Tests for SEC EDGAR XBRL parser, beta calculation, and non-fabricated intelligence stats."""

from __future__ import annotations

from backend.intelligence import (
    _compute_beta_vs_benchmark,
    _fallback_analyst_data,
    _parse_tipranks_payload,
    aggregate_exhaustive_key_stats,
    synthesize_key_facts,
)
from backend.sec_edgar import parse_sec_company_facts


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
