"""Official SEC EDGAR XBRL CompanyFacts & Submissions parser for real US fundamentals."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date
import logging
import threading
import time
from typing import Any, Optional

import httpx

logger = logging.getLogger(__name__)

SEC_HEADERS = {
    "User-Agent": "Stratum/1.0 (Askrovane Pvt Ltd; research@askrovane.com)",
    "Accept-Encoding": "gzip, deflate",
    "Accept": "application/json",
}

_CIK_MEM_LOCK = threading.Lock()
_CIK_FETCH_LOCK = threading.Lock()
_CIK_MEM_MAP: Optional[tuple[float, dict[str, dict[str, str]]]] = None

REVENUE_TAGS = (
    "Revenues",
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
    "SalesRevenueNet",
    "RevenuesNetOfInterestExpense",
    "InterestAndDividendIncomeOperating",
    "RealEstateRevenueNet",
)
COST_OF_REV_TAGS = (
    "CostOfGoodsAndServicesSold",
    "CostOfRevenue",
    "CostOfGoodsSold",
    "CostOfServices",
)
GROSS_PROFIT_TAGS = ("GrossProfit",)
OPERATING_INC_TAGS = ("OperatingIncomeLoss",)
NET_INC_TAGS = ("NetIncomeLoss", "ProfitLoss")
EPS_DILUTED_TAGS = ("EarningsPerShareDiluted",)
EPS_BASIC_TAGS = ("EarningsPerShareBasic",)

SHARES_DEI_TAGS = ("EntityCommonStockSharesOutstanding",)
SHARES_GAAP_TAGS = (
    "CommonStockSharesOutstanding",
    "WeightedAverageNumberOfDilutedSharesOutstanding",
)
CASH_TAGS = (
    "CashAndCashEquivalentsAtCarryingValue",
    "CashCashEquivalentsAndShortTermInvestments",
)
DEBT_TOTAL_TAGS = ("LongTermDebt", "DebtAndCapitalLeaseObligations")
DEBT_NONCURRENT_TAGS = ("LongTermDebtNoncurrent",)
DEBT_CURRENT_TAGS = ("LongTermDebtCurrent", "ShortTermBorrowings", "DebtCurrent")
EQUITY_TAGS = (
    "StockholdersEquity",
    "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
)
ASSET_TAGS = ("Assets",)

# IFRS fallback tags for foreign private issuers (20-F / 6-K filers)
IFRS_REVENUE_TAGS = ("Revenue", "RevenueFromContractsWithCustomers")
IFRS_COST_OF_REV_TAGS = ("CostOfSales",)
IFRS_GROSS_PROFIT_TAGS = ("GrossProfit",)
IFRS_OP_INC_TAGS = ("ProfitLossFromOperatingActivities",)
IFRS_NET_INC_TAGS = ("ProfitLoss", "ProfitLossAttributableToOwnersOfParent")
IFRS_EPS_DILUTED_TAGS = ("DilutedEarningsLossPerShare",)
IFRS_EPS_BASIC_TAGS = ("BasicEarningsLossPerShare",)
IFRS_CASH_TAGS = ("CashAndCashEquivalents",)
IFRS_EQUITY_TAGS = ("Equity", "EquityAttributableToOwnersOfParent")
IFRS_ASSET_TAGS = ("Assets",)
IFRS_DEBT_NONCURRENT_TAGS = ("NoncurrentFinancialLiabilities", "NoncurrentLeaseLiabilities")
IFRS_DEBT_CURRENT_TAGS = ("CurrentFinancialLiabilities", "CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings")
IFRS_SHARES_TAGS = ("NumberOfSharesIssued", "WeightedAverageNumberOfOrdinaryShares")


def _parse_iso_date(s: Optional[str]) -> Optional[date]:
    if not s:
        return None
    try:
        return date.fromisoformat(str(s)[:10])
    except ValueError:
        return None


def _collect_unit_entries(
    facts: dict[str, Any],
    taxonomy: str,
    tags: tuple[str, ...],
    unit: str,
) -> list[dict[str, Any]]:
    tax_obj = facts.get(taxonomy) or {}
    out: list[dict[str, Any]] = []
    for priority, tag in enumerate(tags):
        tag_obj = tax_obj.get(tag)
        if not tag_obj:
            continue
        rows = (tag_obj.get("units") or {}).get(unit) or []
        for r in rows:
            if r.get("val") is None:
                continue
            out.append({**r, "_priority": priority})
    return out


def _extract_latest_instant(
    facts: dict[str, Any],
    taxonomy: str,
    tags: tuple[str, ...],
    unit: str,
) -> Optional[float]:
    entries = _collect_unit_entries(facts, taxonomy, tags, unit)
    if not entries:
        return None
    valid = [e for e in entries if e.get("end")]
    if not valid:
        return None
    valid.sort(key=lambda e: (str(e.get("end") or ""), -e["_priority"], str(e.get("filed") or "")))
    try:
        return float(valid[-1]["val"])
    except (TypeError, ValueError):
        return None


def _extract_instant_with_fallback(
    facts: dict[str, Any],
    us_tags: tuple[str, ...],
    unit: str,
    ifrs_tags: tuple[str, ...] = (),
) -> Optional[float]:
    val = _extract_latest_instant(facts, "us-gaap", us_tags, unit)
    if val is None and ifrs_tags:
        val = _extract_latest_instant(facts, "ifrs-full", ifrs_tags, unit)
    return val


def _extract_quarterly_flow(
    facts: dict[str, Any],
    tags: tuple[str, ...],
    unit: str = "USD",
    ifrs_tags: tuple[str, ...] = (),
) -> dict[str, Any]:
    """Reconstruct discrete single-quarter series (end_date -> dict) plus latest annual FY fallback."""
    entries = _collect_unit_entries(facts, "us-gaap", tags, unit)
    if not entries and ifrs_tags:
        entries = _collect_unit_entries(facts, "ifrs-full", ifrs_tags, unit)
    if not entries:
        return {"quarters": [], "annual_latest": None}

    by_span: dict[tuple[str, str], dict[str, Any]] = {}
    for e in entries:
        s_str = e.get("start")
        e_str = e.get("end")
        s_dt = _parse_iso_date(s_str)
        e_dt = _parse_iso_date(e_str)
        if not s_dt or not e_dt or e_dt <= s_dt:
            continue
        days = (e_dt - s_dt).days
        key = (str(s_str)[:10], str(e_str)[:10])
        rank = (str(e.get("filed") or ""), -e["_priority"])
        prev = by_span.get(key)
        if prev is None or rank > prev["_rank"]:
            by_span[key] = {
                "start": key[0],
                "end": key[1],
                "days": days,
                "val": float(e["val"]),
                "fp": str(e.get("fp") or ""),
                "fy": e.get("fy"),
                "form": str(e.get("form") or ""),
                "_rank": rank,
            }

    discrete_by_end: dict[str, dict[str, Any]] = {}
    cumul_by_start: dict[str, list[dict[str, Any]]] = {}

    for rec in by_span.values():
        d = rec["days"]
        if 65 <= d <= 115:
            prev_q = discrete_by_end.get(rec["end"])
            if prev_q is None or rec["_rank"] > prev_q["_rank"]:
                discrete_by_end[rec["end"]] = rec
        elif 140 <= d <= 395:
            cumul_by_start.setdefault(rec["start"], []).append(rec)

    # Reconstruct missing quarters (Q2/Q3 from 6M/9M YTD, Q4 from FY - 9M)
    for start_str, spans in cumul_by_start.items():
        spans.sort(key=lambda r: r["days"])
        # Chain YTD spans sharing same fiscal year start
        prev_cum: Optional[dict[str, Any]] = None
        # Seed prev_cum from Q1 matching start_str if present
        q1_match = [q for q in discrete_by_end.values() if q["start"] == start_str]
        if q1_match:
            q1_match.sort(key=lambda r: r["days"])
            prev_cum = q1_match[0]

        for sp in spans:
            if prev_cum is not None and sp["end"] > prev_cum["end"]:
                s_p = _parse_iso_date(prev_cum["end"])
                s_c = _parse_iso_date(sp["end"])
                if s_p and s_c:
                    gap_days = (s_c - s_p).days
                    if 65 <= gap_days <= 115 and sp["end"] not in discrete_by_end:
                        derived_val = sp["val"] - prev_cum["val"]
                        fp_lbl = "Q4" if sp["days"] >= 330 else sp["fp"]
                        discrete_by_end[sp["end"]] = {
                            "start": prev_cum["end"],
                            "end": sp["end"],
                            "days": gap_days,
                            "val": derived_val,
                            "fp": fp_lbl,
                            "fy": sp["fy"],
                            "form": sp["form"],
                            "_rank": sp["_rank"],
                        }
            if sp["days"] < 320:
                prev_cum = sp

    quarters = sorted(discrete_by_end.values(), key=lambda r: r["end"])
    annuals = sorted(
        (rec for rec in by_span.values() if 330 <= rec["days"] <= 395),
        key=lambda r: (r["end"], r["_rank"]),
    )
    return {
        "quarters": quarters,
        "annual_latest": annuals[-1] if annuals else None,
    }


def _compute_ttm(flow_data: dict[str, Any]) -> Optional[float]:
    quarters = flow_data.get("quarters") or []
    if len(quarters) >= 4:
        tail4 = quarters[-4:]
        # Sanity: 4 recent quarters shouldn't span more than ~430 days total
        s_dt = _parse_iso_date(tail4[0]["start"])
        e_dt = _parse_iso_date(tail4[-1]["end"])
        if s_dt and e_dt and 300 <= (e_dt - s_dt).days <= 430:
            return round(sum(float(q["val"]) for q in tail4), 2)
    annual = flow_data.get("annual_latest")
    if annual is not None:
        return round(float(annual["val"]), 2)
    return None


def parse_sec_company_facts(
    symbol: str,
    facts_json: Optional[dict[str, Any]],
    submissions_json: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Extract GAAP TTM income statement, margins, balance sheet, shares, EPS history, and profile."""
    sym = symbol.upper().strip()
    facts = (facts_json or {}).get("facts") or {}

    rev_flow = _extract_quarterly_flow(facts, REVENUE_TAGS, "USD", IFRS_REVENUE_TAGS)
    gp_flow = _extract_quarterly_flow(facts, GROSS_PROFIT_TAGS, "USD", IFRS_GROSS_PROFIT_TAGS)
    op_flow = _extract_quarterly_flow(facts, OPERATING_INC_TAGS, "USD", IFRS_OP_INC_TAGS)
    ni_flow = _extract_quarterly_flow(facts, NET_INC_TAGS, "USD", IFRS_NET_INC_TAGS)
    eps_flow = _extract_quarterly_flow(facts, EPS_DILUTED_TAGS, "USD/shares", IFRS_EPS_DILUTED_TAGS)
    if not (eps_flow.get("quarters") or eps_flow.get("annual_latest")):
        eps_flow = _extract_quarterly_flow(facts, EPS_BASIC_TAGS, "USD/shares", IFRS_EPS_BASIC_TAGS)

    rev_ttm = _compute_ttm(rev_flow)
    gp_ttm = _compute_ttm(gp_flow)
    if gp_ttm is None and rev_ttm is not None:
        cost_flow = _extract_quarterly_flow(facts, COST_OF_REV_TAGS, "USD", IFRS_COST_OF_REV_TAGS)
        cost_ttm = _compute_ttm(cost_flow)
        if cost_ttm is not None:
            gp_ttm = round(rev_ttm - cost_ttm, 2)

    op_ttm = _compute_ttm(op_flow)
    ni_ttm = _compute_ttm(ni_flow)
    eps_ttm = _compute_ttm(eps_flow)

    gross_margin_pct = round((gp_ttm / rev_ttm) * 100.0, 2) if (rev_ttm and rev_ttm > 0 and gp_ttm is not None) else None
    operating_margin_pct = round((op_ttm / rev_ttm) * 100.0, 2) if (rev_ttm and rev_ttm > 0 and op_ttm is not None) else None
    net_margin_pct = round((ni_ttm / rev_ttm) * 100.0, 2) if (rev_ttm and rev_ttm > 0 and ni_ttm is not None) else None

    # Shares Outstanding (DEI latest first, then US-GAAP, then IFRS)
    shares_out = _extract_latest_instant(facts, "dei", SHARES_DEI_TAGS, "shares")
    if shares_out is None:
        shares_out = _extract_instant_with_fallback(facts, SHARES_GAAP_TAGS, "shares", IFRS_SHARES_TAGS)

    cash = _extract_instant_with_fallback(facts, CASH_TAGS, "USD", IFRS_CASH_TAGS)
    equity = _extract_instant_with_fallback(facts, EQUITY_TAGS, "USD", IFRS_EQUITY_TAGS)
    assets = _extract_instant_with_fallback(facts, ASSET_TAGS, "USD", IFRS_ASSET_TAGS)

    total_debt = _extract_latest_instant(facts, "us-gaap", DEBT_TOTAL_TAGS, "USD")
    if total_debt is None:
        nc = _extract_instant_with_fallback(facts, DEBT_NONCURRENT_TAGS, "USD", IFRS_DEBT_NONCURRENT_TAGS) or 0.0
        cur = _extract_instant_with_fallback(facts, DEBT_CURRENT_TAGS, "USD", IFRS_DEBT_CURRENT_TAGS) or 0.0
        if nc > 0.0 or cur > 0.0:
            total_debt = nc + cur

    # Recent Quarterly EPS Actuals (newest first, up to 8 quarters)
    eps_quarters = eps_flow.get("quarters") or []
    eps_history = []
    for q in reversed(eps_quarters[-8:]):
        fy = q.get("fy")
        fp = q.get("fp") or "Q"
        q_lbl = f"{fp} FY{str(fy)[-2:]}" if fy else str(q["end"])[:7]
        eps_history.append(
            {
                "fiscal_quarter": q_lbl,
                "report_date": q["end"],
                "eps_est": None,
                "eps_actual": round(float(q["val"]), 2),
                "eps_surprise": None,
                "eps_surprise_pct": None,
                "no_of_estimates": "SEC",
            }
        )

    sub = submissions_json or {}
    addr = (sub.get("addresses") or {}).get("business") or {}
    city = str(addr.get("city") or "").strip()
    state = str(addr.get("stateOrCountry") or "").strip()
    hq = f"{city.title()}, {state}" if (city and state) else (city.title() or state or None)
    exchanges = sub.get("exchanges") or []
    entity_name = sub.get("name") or (facts_json or {}).get("entityName") or sym

    return {
        "symbol": sym,
        "entity_name": entity_name,
        "exchange": str(exchanges[0]).upper() if exchanges else None,
        "sic_description": sub.get("sicDescription") or None,
        "headquarters": hq,
        "website": sub.get("website") or sub.get("investorWebsite") or None,
        "shares_outstanding": shares_out,
        "eps_ttm": eps_ttm,
        "income_statement": {
            "total_revenue": rev_ttm,
            "gross_profit": gp_ttm,
            "operating_income": op_ttm,
            "net_income": ni_ttm,
            "gross_margin_pct": gross_margin_pct,
            "operating_margin_pct": operating_margin_pct,
            "net_margin_pct": net_margin_pct,
        },
        "balance_sheet": {
            "cash_and_equivalents": cash,
            "total_debt": total_debt,
            "total_assets": assets,
            "total_liabilities": None,
            "stockholders_equity": equity,
        },
        "eps_history": eps_history,
        "source": "sec_edgar" if facts else "unavailable",
    }


def _load_cik_map(cache_store) -> dict[str, dict[str, str]]:
    global _CIK_MEM_MAP
    now_mono = time.monotonic()
    with _CIK_MEM_LOCK:
        if _CIK_MEM_MAP and (now_mono - _CIK_MEM_MAP[0]) < 86400:
            return _CIK_MEM_MAP[1]

    cached = cache_store.get_meta("sec_company_tickers_v1", max_age_sec=86400 * 7) if cache_store else None
    if isinstance(cached, dict) and cached:
        with _CIK_MEM_LOCK:
            _CIK_MEM_MAP = (now_mono, cached)
        return cached

    with _CIK_FETCH_LOCK:
        with _CIK_MEM_LOCK:
            if _CIK_MEM_MAP and (time.monotonic() - _CIK_MEM_MAP[0]) < 86400:
                return _CIK_MEM_MAP[1]
        cached = cache_store.get_meta("sec_company_tickers_v1", max_age_sec=86400 * 7) if cache_store else None
        if isinstance(cached, dict) and cached:
            with _CIK_MEM_LOCK:
                _CIK_MEM_MAP = (time.monotonic(), cached)
            return cached

        mapping: dict[str, dict[str, str]] = {}
        try:
            with httpx.Client(timeout=httpx.Timeout(10.0, connect=3.0), headers=SEC_HEADERS) as client:
                res = client.get("https://www.sec.gov/files/company_tickers.json")
                if res.status_code == 200:
                    raw = res.json()
                    for entry in raw.values():
                        tkr = str(entry.get("ticker") or "").upper().strip()
                        cik = str(entry.get("cik_str") or "").strip()
                        if tkr and cik:
                            mapping[tkr] = {
                                "cik": cik.zfill(10),
                                "title": str(entry.get("title") or ""),
                            }
        except Exception as exc:
            logger.debug("SEC company_tickers fetch failed: %s", exc)

        if mapping:
            if cache_store:
                cache_store.set_meta("sec_company_tickers_v1", mapping)
            with _CIK_MEM_LOCK:
                _CIK_MEM_MAP = (time.monotonic(), mapping)
        return mapping


def fetch_sec_edgar_fundamentals(cache_store, symbol: str) -> dict[str, Any]:
    """Fetch and cache parsed SEC EDGAR CompanyFacts & Submissions for `symbol`."""
    sym = symbol.upper().strip()
    cache_key = f"sec_edgar_v2_{sym}"
    if cache_store:
        cached = cache_store.get_meta(cache_key, max_age_sec=86400)
        if isinstance(cached, dict) and (cached.get("source") == "sec_edgar" or cached.get("is_non_filer")):
            return cached

    cik_map = _load_cik_map(cache_store)
    entry = cik_map.get(sym) or cik_map.get(sym.replace(".", "-"))
    if not entry:
        empty = parse_sec_company_facts(sym, None, None)
        if cache_store and cik_map:
            # Cache confirmed ETF / non-filer miss so we don't repeatedly probe SEC
            empty["is_non_filer"] = True
            cache_store.set_meta(cache_key, empty)
        return empty

    cik = entry["cik"]
    facts_url = f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"
    subs_url = f"https://data.sec.gov/submissions/CIK{cik}.json"

    def _get_json(url: str) -> Optional[dict[str, Any]]:
        try:
            with httpx.Client(timeout=httpx.Timeout(12.0, connect=3.0), headers=SEC_HEADERS) as c:
                r = c.get(url)
                return r.json() if r.status_code == 200 else None
        except Exception as exc:
            logger.debug("SEC fetch failed (%s): %s", url, exc)
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_facts = pool.submit(_get_json, facts_url)
        f_subs = pool.submit(_get_json, subs_url)
        facts_json = f_facts.result()
        subs_json = f_subs.result()

    parsed = parse_sec_company_facts(sym, facts_json, subs_json)
    # Only persist to long-term cache when companyfacts downloaded (never cache partial timeouts for 24h)
    if cache_store and facts_json:
        cache_store.set_meta(cache_key, parsed)
    return parsed
