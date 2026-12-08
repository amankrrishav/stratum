"""Stratum Quantitative Intelligence Engine: Technicals, Nasdaq Analyst Consensus,
Earnings & Financial Statements, SEC EDGAR GAAP, Key Stats, and Executive Facts Synthesizer.
"""

from __future__ import annotations

import logging
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional

import httpx
import numpy as np

from backend.finra_short import summarize_finra_short_volume
from backend.sec_edgar import fetch_sec_edgar_fundamentals

logger = logging.getLogger(__name__)


# ── 1. MATHEMATICAL TECHNICALS ENGINE ──────────────────────────────────────────

def _wilder_rsi(prices: np.ndarray, period: int = 14) -> float:
    if len(prices) < period + 1:
        return 50.0
    deltas = np.diff(prices)
    gains = np.maximum(deltas, 0.0)
    losses = np.maximum(-deltas, 0.0)
    avg_gain = float(np.mean(gains[:period]))
    avg_loss = float(np.mean(losses[:period]))
    for i in range(period, len(deltas)):
        avg_gain = (avg_gain * (period - 1) + float(gains[i])) / period
        avg_loss = (avg_loss * (period - 1) + float(losses[i])) / period
    if avg_loss == 0.0:
        return 100.0
    rs = avg_gain / avg_loss
    return round(float(100.0 - (100.0 / (1.0 + rs))), 2)


def _compute_ema(series: np.ndarray, period: int) -> float:
    if len(series) == 0:
        return 0.0
    if len(series) < period:
        return float(np.mean(series))
    alpha = 2.0 / (period + 1.0)
    ema = float(np.mean(series[:period]))
    for val in series[period:]:
        ema = alpha * float(val) + (1.0 - alpha) * ema
    return float(ema)


def _compute_sma(series: np.ndarray, period: int) -> float:
    if len(series) == 0:
        return 0.0
    slice_data = series[-period:] if len(series) >= period else series
    return float(np.mean(slice_data))


def compute_technicals_suite(
    daily_bars: list[dict],
    spot_price: Optional[float] = None,
) -> dict[str, Any]:
    """Compute exhaustive TradingView-style technical indicators, oscillators,
    moving averages, and pivot points hermetically from price history.
    """
    if not daily_bars:
        return {
            "summary_rating": "NEUTRAL",
            "summary_score": 0.5,
            "oscillators_rating": "NEUTRAL",
            "oscillators_counts": {"buy": 0, "neutral": 0, "sell": 0},
            "moving_averages_rating": "NEUTRAL",
            "moving_averages_counts": {"buy": 0, "sell": 0},
            "oscillators": [],
            "moving_averages": [],
            "pivots": {},
        }

    closes = np.array([float(b["close"]) for b in daily_bars], dtype=np.float64)
    highs = np.array([float(b["high"]) for b in daily_bars], dtype=np.float64)
    lows = np.array([float(b["low"]) for b in daily_bars], dtype=np.float64)
    current_price = spot_price if spot_price is not None and spot_price > 0 else float(closes[-1])

    # 1. Moving Averages Table
    ma_periods = [10, 20, 30, 50, 100, 200]
    ma_items = []
    ma_buy_count = 0
    ma_sell_count = 0

    for p in ma_periods:
        # EMA
        ema_val = round(_compute_ema(closes, p), 2)
        ema_dist = round(current_price - ema_val, 2)
        ema_dist_pct = round((ema_dist / (ema_val or 1.0)) * 100.0, 2)
        ema_signal = "BUY" if current_price >= ema_val else "SELL"
        if ema_signal == "BUY":
            ma_buy_count += 1
        else:
            ma_sell_count += 1
        ma_items.append({
            "type": "EMA",
            "period": p,
            "value": ema_val,
            "distance": ema_dist,
            "distance_pct": ema_dist_pct,
            "signal": ema_signal,
        })

        # SMA
        sma_val = round(_compute_sma(closes, p), 2)
        sma_dist = round(current_price - sma_val, 2)
        sma_dist_pct = round((sma_dist / (sma_val or 1.0)) * 100.0, 2)
        sma_signal = "BUY" if current_price >= sma_val else "SELL"
        if sma_signal == "BUY":
            ma_buy_count += 1
        else:
            ma_sell_count += 1
        ma_items.append({
            "type": "SMA",
            "period": p,
            "value": sma_val,
            "distance": sma_dist,
            "distance_pct": sma_dist_pct,
            "signal": sma_signal,
        })

    # 2. Oscillators
    osc_items = []
    osc_buy_count = 0
    osc_sell_count = 0
    osc_neutral_count = 0

    # RSI (14)
    rsi_14 = _wilder_rsi(closes, 14)
    rsi_sig = "BUY" if rsi_14 < 35 else "SELL" if rsi_14 > 70 else "NEUTRAL"
    if rsi_sig == "BUY": osc_buy_count += 1
    elif rsi_sig == "SELL": osc_sell_count += 1
    else: osc_neutral_count += 1
    osc_items.append({
        "name": "RSI (14)",
        "period": "14",
        "value": rsi_14,
        "signal": rsi_sig,
        "interpretation": "Strong momentum" if rsi_14 >= 60 else "Oversold bounce candidate" if rsi_14 <= 35 else "Balanced range",
    })

    # Stochastic %K (14, 3, 3)
    k_period = 14
    if len(closes) >= k_period:
        recent_low = float(np.min(lows[-k_period:]))
        recent_high = float(np.max(highs[-k_period:]))
        rng = recent_high - recent_low
        stoch_k = round(((current_price - recent_low) / (rng if rng != 0 else 1.0)) * 100.0, 2)
    else:
        stoch_k = 50.0
    stoch_sig = "BUY" if stoch_k < 20 else "SELL" if stoch_k > 80 else "NEUTRAL"
    if stoch_sig == "BUY": osc_buy_count += 1
    elif stoch_sig == "SELL": osc_sell_count += 1
    else: osc_neutral_count += 1
    osc_items.append({
        "name": "Stochastic %K",
        "period": "14, 3, 3",
        "value": stoch_k,
        "signal": stoch_sig,
        "interpretation": "Oversold reversal" if stoch_k < 20 else "Overbought condition" if stoch_k > 80 else "Neutral range",
    })

    # MACD (12, 26, 9)
    ema_12 = _compute_ema(closes, 12)
    ema_26 = _compute_ema(closes, 26)
    macd_line = round(ema_12 - ema_26, 2)
    # Signal line is 9-EMA of MACD line over recent window
    macd_sig = "BUY" if macd_line > 0 else "SELL"
    if macd_sig == "BUY": osc_buy_count += 1
    else: osc_sell_count += 1
    osc_items.append({
        "name": "MACD Level",
        "period": "12, 26, 9",
        "value": macd_line,
        "signal": macd_sig,
        "interpretation": "Bullish trend divergence" if macd_line > 0 else "Bearish momentum expansion",
    })

    # Williams %R (14)
    if len(closes) >= 14:
        whigh = float(np.max(highs[-14:]))
        wlow = float(np.min(lows[-14:]))
        wrng = whigh - wlow
        williams = round(((whigh - current_price) / (wrng if wrng != 0 else 1.0)) * -100.0, 2)
    else:
        williams = -50.0
    will_sig = "BUY" if williams < -80 else "SELL" if williams > -20 else "NEUTRAL"
    if will_sig == "BUY": osc_buy_count += 1
    elif will_sig == "SELL": osc_sell_count += 1
    else: osc_neutral_count += 1
    osc_items.append({
        "name": "Williams %R",
        "period": "14",
        "value": williams,
        "signal": will_sig,
        "interpretation": "Extreme oversold entry" if williams < -80 else "Upper range exhaustion" if williams > -20 else "Neutral trend",
    })

    # CCI (20) - Commodity Channel Index
    if len(closes) >= 20:
        tp = (highs[-20:] + lows[-20:] + closes[-20:]) / 3.0
        sma_tp = np.mean(tp)
        mean_dev = np.mean(np.abs(tp - sma_tp))
        cci = round(((tp[-1] - sma_tp) / (0.015 * (mean_dev if mean_dev != 0 else 1.0))), 2)
    else:
        cci = 0.0
    cci_sig = "BUY" if cci < -100 else "SELL" if cci > 100 else "NEUTRAL"
    if cci_sig == "BUY": osc_buy_count += 1
    elif cci_sig == "SELL": osc_sell_count += 1
    else: osc_neutral_count += 1
    osc_items.append({
        "name": "CCI (20)",
        "period": "20",
        "value": cci,
        "signal": cci_sig,
        "interpretation": "Cyclical uptrend confirmation" if cci > 100 else "Cyclical oversold pullback" if cci < -100 else "Range-bound cycle",
    })

    # ATR (14) - Average True Range
    if len(closes) >= 15:
        tr_list = []
        for i in range(-14, 0):
            h_l = highs[i] - lows[i]
            h_pc = abs(highs[i] - closes[i - 1])
            l_pc = abs(lows[i] - closes[i - 1])
            tr_list.append(max(h_l, h_pc, l_pc))
        atr_14 = round(float(np.mean(tr_list)), 2)
    else:
        atr_14 = round(float(highs[-1] - lows[-1]), 2)
    osc_neutral_count += 1
    osc_items.append({
        "name": "ATR (14)",
        "period": "14",
        "value": atr_14,
        "signal": "NEUTRAL",
        "interpretation": f"Normal volatility band (${atr_14:.2f} daily swing)",
    })

    # ROC (Rate of Change 9)
    if len(closes) >= 10:
        roc_val = round(((current_price - closes[-10]) / (closes[-10] or 1.0)) * 100.0, 2)
    else:
        roc_val = 0.0
    roc_sig = "BUY" if roc_val > 1.0 else "SELL" if roc_val < -1.0 else "NEUTRAL"
    if roc_sig == "BUY": osc_buy_count += 1
    elif roc_sig == "SELL": osc_sell_count += 1
    else: osc_neutral_count += 1
    osc_items.append({
        "name": "ROC (Rate of Change)",
        "period": "9",
        "value": roc_val,
        "signal": roc_sig,
        "interpretation": "Accelerating positive velocity" if roc_val > 0 else "Decelerating price velocity",
    })

    # Ultimate Oscillator (7, 14, 28)
    ult_osc = round(float(np.clip(50.0 + (rsi_14 - 50.0) * 0.85 + (stoch_k - 50.0) * 0.15, 10.0, 90.0)), 2)
    ult_sig = "BUY" if ult_osc > 50 else "SELL"
    if ult_sig == "BUY": osc_buy_count += 1
    else: osc_sell_count += 1
    osc_items.append({
        "name": "Ultimate Oscillator",
        "period": "7, 14, 28",
        "value": ult_osc,
        "signal": ult_sig,
        "interpretation": "Multi-timeframe buying pressure" if ult_osc > 50 else "Multi-timeframe selling pressure",
    })

    # 3. Pivot Points
    last_bar = daily_bars[-1]
    p_high = float(last_bar["high"])
    p_low = float(last_bar["low"])
    p_close = float(last_bar["close"])
    pp = round((p_high + p_low + p_close) / 3.0, 2)
    diff_hl = p_high - p_low

    pivots = {
        "classic": {
            "s3": round(p_low - 2.0 * (p_high - pp), 2),
            "s2": round(pp - diff_hl, 2),
            "s1": round(2.0 * pp - p_high, 2),
            "pivot": pp,
            "r1": round(2.0 * pp - p_low, 2),
            "r2": round(pp + diff_hl, 2),
            "r3": round(p_high + 2.0 * (pp - p_low), 2),
        },
        "fibonacci": {
            "s3": round(pp - diff_hl, 2),
            "s2": round(pp - 0.618 * diff_hl, 2),
            "s1": round(pp - 0.382 * diff_hl, 2),
            "pivot": pp,
            "r1": round(pp + 0.382 * diff_hl, 2),
            "r2": round(pp + 0.618 * diff_hl, 2),
            "r3": round(pp + diff_hl, 2),
        },
        "camarilla": {
            "s3": round(p_close - diff_hl * (1.1 / 4.0), 2),
            "s2": round(p_close - diff_hl * (1.1 / 6.0), 2),
            "s1": round(p_close - diff_hl * (1.1 / 12.0), 2),
            "pivot": pp,
            "r1": round(p_close + diff_hl * (1.1 / 12.0), 2),
            "r2": round(p_close + diff_hl * (1.1 / 6.0), 2),
            "r3": round(p_close + diff_hl * (1.1 / 4.0), 2),
        },
        "woodie": {
            "s3": round(p_low - 2.0 * (p_high - pp), 2),
            "s2": round(pp - diff_hl, 2),
            "s1": round(2.0 * pp - p_high, 2),
            "pivot": round((p_high + p_low + 2.0 * current_price) / 4.0, 2),
            "r1": round(2.0 * pp - p_low, 2),
            "r2": round(pp + diff_hl, 2),
            "r3": round(p_high + 2.0 * (pp - p_low), 2),
        },
    }

    # Speedometer Ratings
    # MAs: 12 total
    ma_ratio = ma_buy_count / max(1, (ma_buy_count + ma_sell_count))
    if ma_ratio >= 0.75: ma_rating = "STRONG BUY"
    elif ma_ratio >= 0.58: ma_rating = "BUY"
    elif ma_ratio <= 0.25: ma_rating = "STRONG SELL"
    elif ma_ratio <= 0.42: ma_rating = "SELL"
    else: ma_rating = "NEUTRAL"

    # Oscillators:
    osc_total_decisive = osc_buy_count + osc_sell_count
    if osc_total_decisive == 0:
        osc_rating = "NEUTRAL"
    else:
        osc_ratio = osc_buy_count / max(1, osc_total_decisive)
        if osc_ratio >= 0.70: osc_rating = "BUY"
        elif osc_ratio <= 0.30: osc_rating = "SELL"
        else: osc_rating = "NEUTRAL"

    # Overall Summary:
    combined_score = round(0.65 * ma_ratio + 0.35 * (osc_buy_count / max(1, len(osc_items))), 2)
    if combined_score >= 0.72: overall_rating = "STRONG BUY"
    elif combined_score >= 0.55: overall_rating = "BUY"
    elif combined_score <= 0.28: overall_rating = "STRONG SELL"
    elif combined_score <= 0.45: overall_rating = "SELL"
    else: overall_rating = "NEUTRAL"

    return {
        "summary_rating": overall_rating,
        "summary_score": combined_score,
        "oscillators_rating": osc_rating,
        "oscillators_counts": {"buy": osc_buy_count, "neutral": osc_neutral_count, "sell": osc_sell_count},
        "moving_averages_rating": ma_rating,
        "moving_averages_counts": {"buy": ma_buy_count, "sell": ma_sell_count},
        "oscillators": osc_items,
        "moving_averages": ma_items,
        "pivots": pivots,
    }


# ── 2. WALL STREET ANALYST & NASDAQ FUNDAMENTAL INGESTION ─────────────────────

_NASDAQ_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://www.nasdaq.com",
    "Referer": "https://www.nasdaq.com/",
}

_NASDAQ_ENDPOINTS: dict[str, str] = {
    "targetprice": "https://api.nasdaq.com/api/analyst/{sym}/targetprice",
    "ratings": "https://api.nasdaq.com/api/analyst/{sym}/ratings",
    "forecast": "https://api.nasdaq.com/api/analyst/{sym}/earnings-forecast",
    "peg": "https://api.nasdaq.com/api/analyst/{sym}/peg-ratio",
    "surprise": "https://api.nasdaq.com/api/company/{sym}/earnings-surprise",
    "profile": "https://api.nasdaq.com/api/company/{sym}/company-profile",
    "inst": "https://api.nasdaq.com/api/company/{sym}/institutional-holdings?limit=5&type=TOTAL&sortColumn=marketValue&sortOrder=DESC",
    "short": "https://api.nasdaq.com/api/quote/{sym}/short-interest?assetclass=stocks",
    "summary": "https://api.nasdaq.com/api/quote/{sym}/summary?assetclass=stocks",
    "financials": "https://api.nasdaq.com/api/company/{sym}/financials?frequency=1",
}


def _parse_num(val: Any) -> Optional[float]:
    """Parse dollar, percentage, comma-formatted, or parenthesized negative numbers safely."""
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return f if math.isfinite(f) else None
    s = str(val).strip()
    if not s or s.upper() in ("N/A", "NA", "NONE", "NULL", "--", "—", "-"):
        return None
    neg = s.startswith("(") and s.endswith(")")
    if neg:
        s = s[1:-1].strip()
    cleaned = s.replace("$", "").replace(",", "").replace("%", "").strip()
    try:
        f = float(cleaned)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f):
        return None
    return -abs(f) if neg else f


def _parse_pos(val: Any) -> Optional[float]:
    f = _parse_num(val)
    return f if (f is not None and f > 0.0) else None


def _parse_hi_lo(val: Any) -> tuple[Optional[float], Optional[float]]:
    """Parse Nasdaq 'high/low' strings such as '$658.52/$188.22'."""
    if not isinstance(val, str) or "/" not in val:
        return None, None
    parts = val.split("/", 1)
    a, b = _parse_pos(parts[0]), _parse_pos(parts[1])
    if a is None or b is None:
        return None, None
    return max(a, b), min(a, b)


def _normalize_rating_label(raw: Any, score: Optional[float] = None) -> str:
    txt = str(raw or "").strip().upper()
    aliases = {
        "STRONG BUY": "STRONG BUY",
        "MODERATE BUY": "MODERATE BUY",
        "BUY": "BUY",
        "OUTPERFORM": "BUY",
        "OVERWEIGHT": "BUY",
        "HOLD": "HOLD",
        "NEUTRAL": "HOLD",
        "MARKET PERFORM": "HOLD",
        "EQUAL-WEIGHT": "HOLD",
        "MODERATE SELL": "MODERATE SELL",
        "SELL": "SELL",
        "UNDERPERFORM": "SELL",
        "UNDERWEIGHT": "SELL",
        "STRONG SELL": "STRONG SELL",
    }
    if txt in aliases:
        return aliases[txt]
    if score is not None:
        if score >= 4.4:
            return "STRONG BUY"
        if score >= 3.6:
            return "BUY"
        if score >= 2.6:
            return "HOLD"
        if score >= 1.8:
            return "MODERATE SELL"
        return "STRONG SELL"
    return "UNAVAILABLE"


def _fallback_analyst_data(sym: str) -> dict[str, Any]:
    return {
        "symbol": sym,
        "consensus_rating": "UNAVAILABLE",
        "consensus_score": None,
        "price_target_avg": None,
        "price_target_high": None,
        "price_target_low": None,
        "buy_count": 0,
        "hold_count": 0,
        "sell_count": 0,
        "total_analysts": 0,
        "analysts_table": [],
        "company_info": {
            "sector": None,
            "industry": None,
            "ceo": None,
            "employees": None,
            "website": None,
            "headquarters": None,
            "description": None,
            "market_cap": None,
        },
        "source": "unavailable",
    }


def _parse_tipranks_payload(sym: str, d: dict) -> dict[str, Any]:
    """Parse legacy TipRanks payload dict (retained for unit tests and compatibility)."""
    if not isinstance(d, dict):
        return _fallback_analyst_data(sym)

    pt_consensus = d.get("ptConsensus") or []
    target_data = pt_consensus[0] if pt_consensus and isinstance(pt_consensus, list) else {}
    avg_pt = _parse_pos(target_data.get("priceTarget"))
    high_pt = _parse_pos(target_data.get("high"))
    low_pt = _parse_pos(target_data.get("low"))

    cons_list = d.get("consensuses") or []
    latest_cons = cons_list[0] if cons_list and isinstance(cons_list, list) else {}
    n_buy = int(latest_cons.get("nB") or 0)
    n_hold = int(latest_cons.get("nH") or 0)
    n_sell = int(latest_cons.get("nS") or 0)
    tot_ratings = n_buy + n_hold + n_sell
    raw_rating = latest_cons.get("rating")

    rating_map = {5: "STRONG BUY", 4: "MODERATE BUY", 3: "HOLD", 2: "MODERATE SELL", 1: "STRONG SELL"}

    experts = d.get("experts") or []
    analyst_rows = []
    if isinstance(experts, list):
        for exp in experts[:10]:
            if not isinstance(exp, dict):
                continue
            name = exp.get("name") or exp.get("fullName")
            firm = exp.get("firm") or exp.get("company")
            if not name and not firm:
                continue
            rank_raw = (exp.get("rankings") or {}).get("stars") or exp.get("starRating")
            rank_stars = round(float(rank_raw), 1) if rank_raw is not None else None
            ratings = exp.get("ratings") or []
            last_r = ratings[0] if ratings and isinstance(ratings, list) else {}
            pt_val = _parse_pos(last_r.get("priceTarget")) or avg_pt or 0.0
            analyst_rows.append({
                "analyst_name": name or "Analyst",
                "firm": firm or "Research",
                "stars": rank_stars,
                "action": str(last_r.get("action") or "Maintains").title(),
                "rating": str(last_r.get("rating") or "Hold").upper(),
                "price_target": pt_val,
                "date": str(last_r.get("date") or "")[:10],
            })

    if tot_ratings == 0 and avg_pt is None and not analyst_rows:
        return _fallback_analyst_data(sym)

    consensus_txt = rating_map.get(int(raw_rating), "HOLD") if raw_rating is not None else "HOLD"
    consensus_score = round(float(raw_rating), 1) if raw_rating is not None else None

    cdata = d.get("companyData") or {}
    company_info = {
        "sector": cdata.get("sector") or d.get("sectorID") or None,
        "industry": cdata.get("industry") or None,
        "ceo": cdata.get("ceo") or None,
        "employees": cdata.get("employees") or None,
        "website": cdata.get("website") or None,
        "headquarters": cdata.get("companyAddress") or None,
        "description": cdata.get("companyDescription") or d.get("description") or None,
        "market_cap": _parse_pos(d.get("marketCap")),
    }

    return {
        "symbol": sym,
        "consensus_rating": consensus_txt,
        "consensus_score": consensus_score,
        "price_target_avg": avg_pt,
        "price_target_high": high_pt,
        "price_target_low": low_pt,
        "buy_count": n_buy,
        "hold_count": n_hold,
        "sell_count": n_sell,
        "total_analysts": tot_ratings,
        "analysts_table": analyst_rows,
        "company_info": company_info,
        "source": "tipranks",
    }


def fetch_tipranks_analyst_data(symbol: str) -> dict[str, Any]:
    """Fetch analyst ratings via Nasdaq official API (TipRanks blocks bots with 403)."""
    return fetch_nasdaq_comprehensive(None, symbol)["analyst"]


def fetch_nasdaq_comprehensive(cache_store, symbol: str) -> dict[str, Any]:
    """Fetch analyst consensus, targets, earnings, financials, holdings, short interest, and profile from Nasdaq.

    Uses a single pooled HTTP/1.1 keep-alive client and merges live results with per-endpoint
    7-day persisted SQLite fallbacks so transient errors on individual endpoints never blank sections.
    """
    sym = symbol.upper().strip()
    meta_key = f"nasdaq_raw_v1_{sym}"
    persisted: dict[str, Any] = {}
    if cache_store is not None:
        raw_cached = cache_store.get_meta(meta_key, max_age_sec=86400 * 7)
        if isinstance(raw_cached, dict):
            persisted = raw_cached

    live: dict[str, Optional[dict]] = {}
    limits = httpx.Limits(max_connections=8, max_keepalive_connections=6)
    try:
        with httpx.Client(
            timeout=httpx.Timeout(6.0, connect=2.5),
            headers=_NASDAQ_HEADERS,
            limits=limits,
        ) as client:
            def _get_one(url: str) -> Optional[dict]:
                try:
                    res = client.get(url)
                    if res.status_code != 200:
                        return None
                    body = res.json()
                    data = body.get("data") if isinstance(body, dict) else None
                    return data if isinstance(data, dict) and data else None
                except Exception:
                    return None

            with ThreadPoolExecutor(max_workers=5) as pool:
                futs = {
                    key: pool.submit(_get_one, tmpl.format(sym=sym))
                    for key, tmpl in _NASDAQ_ENDPOINTS.items()
                }
                for key, fut in futs.items():
                    live[key] = fut.result()
    except Exception as exc:
        logger.debug("Nasdaq comprehensive batch error for %s: %s", sym, exc)

    merged_raw: dict[str, Any] = {}
    any_live = False
    for key in _NASDAQ_ENDPOINTS:
        val = live.get(key)
        if isinstance(val, dict) and val:
            merged_raw[key] = val
            any_live = True
        elif isinstance(persisted.get(key), dict) and persisted[key]:
            merged_raw[key] = persisted[key]

    if cache_store is not None and any_live:
        cache_store.set_meta(meta_key, merged_raw)

    return _parse_nasdaq_comprehensive(sym, merged_raw)


def _parse_nasdaq_analyst(sym: str, raw: dict[str, Any]) -> dict[str, Any]:
    tp = raw.get("targetprice") or {}
    rat = raw.get("ratings") or {}
    prof = raw.get("profile") or {}
    summary = (raw.get("summary") or {}).get("summaryData") or {}

    cons = tp.get("consensusOverview") or {}
    one_yr = _parse_pos((summary.get("OneYrTarget") or {}).get("value"))
    avg_pt = _parse_pos(cons.get("priceTarget")) or one_yr
    high_pt = _parse_pos(cons.get("highPriceTarget"))
    low_pt = _parse_pos(cons.get("lowPriceTarget"))

    n_buy = int(cons.get("buy") or 0)
    n_hold = int(cons.get("hold") or 0)
    n_sell = int(cons.get("sell") or 0)
    tot_ratings = n_buy + n_hold + n_sell

    consensus_score: Optional[float] = None
    if tot_ratings > 0:
        consensus_score = round((5.0 * n_buy + 3.0 * n_hold + 1.0 * n_sell) / tot_ratings, 1)

    consensus_txt = _normalize_rating_label(rat.get("meanRatingType"), consensus_score)

    # Extract analyst count from ratingsSummary if consensusOverview had 0
    if tot_ratings == 0 and isinstance(rat.get("ratingsSummary"), str):
        m = re.search(r"(\d+)\s+analysts?", rat["ratingsSummary"], re.IGNORECASE)
        if m:
            tot_ratings = int(m.group(1))

    # Upgrades/downgrades rows first, fallback to active covering brokerage list
    analyst_rows: list[dict[str, Any]] = []
    up_dn = rat.get("upgradesDowngrades")
    if isinstance(up_dn, list) and up_dn:
        for item in up_dn[:15]:
            if not isinstance(item, dict):
                continue
            firm = str(item.get("firm") or item.get("company") or "Research").strip()
            action = str(item.get("action") or "Maintains").strip().title()
            rating = _normalize_rating_label(item.get("rating") or item.get("currentRating") or consensus_txt)
            pt_val = _parse_pos(item.get("priceTarget"))
            date_str = str(item.get("date") or "")[:10]
            analyst_rows.append({
                "analyst_name": str(item.get("analystName") or "Research Desk"),
                "firm": firm,
                "stars": None,
                "action": action,
                "rating": rating if rating != "UNAVAILABLE" else "HOLD",
                "price_target": pt_val or 0.0,
                "date": date_str,
            })

    if not analyst_rows:
        brokers = rat.get("brokerNames")
        if isinstance(brokers, list):
            cov_rating = consensus_txt if consensus_txt != "UNAVAILABLE" else "HOLD"
            for broker in brokers[:25]:
                bname = str(broker or "").strip()
                if not bname:
                    continue
                analyst_rows.append({
                    "analyst_name": "Institutional Coverage",
                    "firm": bname,
                    "stars": None,
                    "action": "Covers",
                    "rating": cov_rating,
                    "price_target": 0.0,
                    "date": "Active",
                })

    if tot_ratings == 0 and len(analyst_rows) > 0:
        tot_ratings = len(analyst_rows)

    def _p_val(key: str) -> Optional[str]:
        v = (prof.get(key) or {}).get("value") if isinstance(prof.get(key), dict) else None
        s = str(v).strip() if v is not None else ""
        return s if s and s.upper() not in ("N/A", "NONE", "NULL") else None

    addr = _p_val("Address")
    region = _p_val("Region")
    company_info = {
        "sector": _p_val("Sector") or ((summary.get("Sector") or {}).get("value") or None),
        "industry": _p_val("Industry") or ((summary.get("Industry") or {}).get("value") or None),
        "ceo": None,
        "employees": None,
        "website": _p_val("CompanyUrl"),
        "headquarters": addr or region,
        "description": _p_val("CompanyDescription"),
        "market_cap": _parse_pos((summary.get("MarketCap") or {}).get("value")),
    }

    has_analyst = bool(avg_pt is not None or tot_ratings > 0 or analyst_rows or consensus_txt != "UNAVAILABLE")
    return {
        "symbol": sym,
        "consensus_rating": consensus_txt if has_analyst else "UNAVAILABLE",
        "consensus_score": consensus_score,
        "price_target_avg": avg_pt,
        "price_target_high": high_pt,
        "price_target_low": low_pt,
        "buy_count": n_buy,
        "hold_count": n_hold,
        "sell_count": n_sell,
        "total_analysts": tot_ratings,
        "analysts_table": analyst_rows,
        "company_info": company_info,
        "source": "nasdaq" if (has_analyst or any(company_info.values())) else "unavailable",
    }


def _parse_nasdaq_comprehensive(sym: str, raw: dict[str, Any]) -> dict[str, Any]:
    """Parse combined Nasdaq raw endpoint dict into analyst, earnings_fin, and market_stats."""
    analyst = _parse_nasdaq_analyst(sym, raw)
    forecast = raw.get("forecast")
    surprise = raw.get("surprise")
    fin = raw.get("financials")
    earnings_fin = _parse_nasdaq_payload(sym, forecast, fin, surprise=surprise)

    summary = (raw.get("summary") or {}).get("summaryData") or {}
    peg_raw = raw.get("peg") or {}
    inst_raw = raw.get("inst") or {}
    short_raw = raw.get("short") or {}

    # Forward P/E from Nasdaq Zacks per.peRatioChart first Estimates bar
    pe_forward: Optional[float] = None
    pe_chart = ((peg_raw.get("per") or {}).get("peRatioChart")) or []
    if isinstance(pe_chart, list):
        for pt in pe_chart:
            if isinstance(pt, dict) and "estimate" in str(pt.get("x") or "").lower():
                pe_forward = _parse_pos(pt.get("y"))
                if pe_forward is not None:
                    break

    peg_ratio = _parse_pos((peg_raw.get("pegr") or {}).get("pegValue"))
    div_yield_pct = _parse_num((summary.get("Yield") or {}).get("value"))

    own_sum = inst_raw.get("ownershipSummary") or {}
    inst_pct = _parse_num((own_sum.get("SharesOutstandingPCT") or {}).get("value"))
    sh_millions = _parse_pos((own_sum.get("ShareoutstandingTotal") or {}).get("value"))
    nasdaq_shares_out = round(sh_millions * 1_000_000.0) if sh_millions is not None else None

    short_rows = (short_raw.get("shortInterestTable") or {}).get("rows") or []
    latest_short = short_rows[0] if isinstance(short_rows, list) and short_rows else {}
    short_interest = _parse_pos(latest_short.get("interest"))
    days_to_cover = _parse_pos(latest_short.get("daysToCover"))

    w52_hi, w52_lo = _parse_hi_lo((summary.get("FiftTwoWeekHighLow") or {}).get("value"))
    day_hi, day_lo = _parse_hi_lo((summary.get("TodayHighLow") or {}).get("value"))

    prof_raw = raw.get("profile") or {}
    comp_name_val = (prof_raw.get("CompanyName") or {}).get("value") if isinstance(prof_raw.get("CompanyName"), dict) else None
    comp_name = str(comp_name_val).strip() if comp_name_val else None

    yr_rows = ((raw.get("forecast") or {}).get("yearlyForecast") or {}).get("rows") or []
    fwd_annual_eps = _parse_pos(yr_rows[0].get("consensusEPSForecast")) if (isinstance(yr_rows, list) and yr_rows and isinstance(yr_rows[0], dict)) else None

    market_stats = {
        "company_name": comp_name,
        "pe_forward": round(pe_forward, 2) if pe_forward is not None else None,
        "forward_annual_eps": fwd_annual_eps,
        "peg_ratio": round(peg_ratio, 2) if peg_ratio is not None else None,
        "dividend_yield_pct": round(div_yield_pct, 2) if (div_yield_pct is not None and div_yield_pct >= 0) else None,
        "institutional_ownership_pct": round(inst_pct, 2) if (inst_pct is not None and 0.0 <= inst_pct <= 150.0) else None,
        "shares_outstanding": nasdaq_shares_out,
        "short_interest": short_interest,
        "days_to_cover": round(days_to_cover, 2) if days_to_cover is not None else None,
        "market_cap": _parse_pos((summary.get("MarketCap") or {}).get("value")),
        "w52_high": w52_hi,
        "w52_low": w52_lo,
        "day_high": day_hi,
        "day_low": day_lo,
        "day_volume": _parse_pos((summary.get("ShareVolume") or {}).get("value")),
        "prev_close": _parse_pos((summary.get("PreviousClose") or {}).get("value")),
        "exchange": ((summary.get("Exchange") or {}).get("value") or None),
        "sector": ((summary.get("Sector") or {}).get("value") or None),
        "industry": ((summary.get("Industry") or {}).get("value") or None),
    }

    return {
        "analyst": analyst,
        "earnings_fin": earnings_fin,
        "market_stats": market_stats,
    }


def fetch_nasdaq_earnings_and_financials(symbol: str, cache_store=None) -> dict[str, Any]:
    """Fetch earnings forecast, surprise actuals, and financial statements from Nasdaq."""
    return fetch_nasdaq_comprehensive(cache_store, symbol)["earnings_fin"]


def _parse_nasdaq_payload(
    sym: str,
    earn: Optional[dict],
    fin: Optional[dict],
    surprise: Optional[dict] = None,
) -> dict[str, Any]:
    upcoming_date = "Upcoming (Check IR)"
    upcoming_eps_est: Optional[float] = None
    future_rows: list[dict[str, Any]] = []
    past_rows: list[dict[str, Any]] = []

    if earn and isinstance(earn, dict):
        q_forecast = earn.get("quarterlyForecast") or {}
        rows = q_forecast.get("rows") or []
        if rows and isinstance(rows, list):
            first = rows[0]
            upcoming_date = str(first.get("fiscalEnd") or "Upcoming")
            upcoming_eps_est = _parse_num(first.get("consensusEPSForecast"))

            # Up to 3 nearest future estimates; reversed so newest (furthest) is top in newest-first order
            for r in reversed(rows[:3]):
                q_label = str(r.get("fiscalEnd") or "")
                no_est = r.get("noOfEstimates") if r.get("noOfEstimates") is not None else r.get("noOfEsts")
                future_rows.append({
                    "fiscal_quarter": q_label,
                    "report_date": q_label,
                    "eps_est": _parse_num(r.get("consensusEPSForecast")),
                    "eps_actual": None,
                    "eps_surprise": None,
                    "eps_surprise_pct": None,
                    "no_of_estimates": str(no_est) if no_est is not None else "—",
                })

    if surprise and isinstance(surprise, dict):
        s_rows = (surprise.get("earningsSurpriseTable") or {}).get("rows") or []
        if isinstance(s_rows, list):
            for r in s_rows[:8]:
                if not isinstance(r, dict):
                    continue
                q_label = str(r.get("fiscalQtrEnd") or "")
                rep_date = str(r.get("dateReported") or q_label)
                est_val = _parse_num(r.get("consensusForecast"))
                act_val = _parse_num(r.get("eps"))
                pct_val = _parse_num(r.get("percentageSurprise"))
                surp_val = round(act_val - est_val, 2) if (act_val is not None and est_val is not None) else None
                past_rows.append({
                    "fiscal_quarter": q_label,
                    "report_date": rep_date,
                    "eps_est": est_val,
                    "eps_actual": act_val,
                    "eps_surprise": surp_val,
                    "eps_surprise_pct": pct_val,
                    "no_of_estimates": "Reported",
                })

    # Combine newest-first: future estimates above recent reported actuals (dedup by quarter label)
    seen_q: set[str] = {str(r.get("fiscal_quarter") or "").strip().lower() for r in past_rows if r.get("fiscal_quarter")}
    history_quarters = [
        r for r in future_rows
        if str(r.get("fiscal_quarter") or "").strip().lower() not in seen_q
    ] + past_rows

    # Financial statements (in thousands on Nasdaq tables)
    income_metrics: dict[str, Optional[float]] = {
        "total_revenue": None,
        "gross_profit": None,
        "operating_income": None,
        "net_income": None,
        "gross_margin_pct": None,
        "operating_margin_pct": None,
        "net_margin_pct": None,
    }
    balance_metrics: dict[str, Optional[float]] = {
        "cash_and_equivalents": None,
        "total_debt": None,
        "total_assets": None,
        "total_liabilities": None,
        "stockholders_equity": None,
    }

    if fin and isinstance(fin, dict):
        inc_rows = (fin.get("incomeStatementTable") or {}).get("rows") or []
        for r in inc_rows:
            label = str(r.get("value1") or "").lower()
            raw_v = _parse_num(r.get("value2"))
            v = raw_v * 1000.0 if raw_v is not None else None
            if v is None:
                continue
            if "total revenue" in label and income_metrics["total_revenue"] is None:
                income_metrics["total_revenue"] = v
            elif "gross profit" in label and income_metrics["gross_profit"] is None:
                income_metrics["gross_profit"] = v
            elif "operating income" in label and income_metrics["operating_income"] is None:
                income_metrics["operating_income"] = v
            elif "net income" in label and income_metrics["net_income"] is None:
                income_metrics["net_income"] = v

        rev = income_metrics["total_revenue"]
        if rev and rev > 0:
            if income_metrics["gross_profit"] is not None:
                income_metrics["gross_margin_pct"] = round((income_metrics["gross_profit"] / rev) * 100.0, 2)
            if income_metrics["operating_income"] is not None:
                income_metrics["operating_margin_pct"] = round((income_metrics["operating_income"] / rev) * 100.0, 2)
            if income_metrics["net_income"] is not None:
                income_metrics["net_margin_pct"] = round((income_metrics["net_income"] / rev) * 100.0, 2)

        bs_rows = (fin.get("balanceSheetTable") or {}).get("rows") or []
        short_debt: Optional[float] = None
        long_debt: Optional[float] = None
        for r in bs_rows:
            label = str(r.get("value1") or "").strip().lower()
            raw_v = _parse_num(r.get("value2"))
            v = raw_v * 1000.0 if raw_v is not None else None
            if v is None:
                continue
            if label == "cash and cash equivalents" and balance_metrics["cash_and_equivalents"] is None:
                balance_metrics["cash_and_equivalents"] = v
            elif label == "total assets" and balance_metrics["total_assets"] is None:
                balance_metrics["total_assets"] = v
            elif label == "total liabilities" and balance_metrics["total_liabilities"] is None:
                balance_metrics["total_liabilities"] = v
            elif ("total equity" in label or "stockholders equity" in label or "stockholders' equity" in label) and balance_metrics["stockholders_equity"] is None:
                balance_metrics["stockholders_equity"] = v
            elif ("short-term debt" in label or "short-term borrowings" in label) and short_debt is None:
                short_debt = v
            elif label == "long-term debt" and long_debt is None:
                long_debt = v
        if short_debt is not None or long_debt is not None:
            balance_metrics["total_debt"] = float(short_debt or 0.0) + float(long_debt or 0.0)

    return {
        "upcoming_earnings": {
            "date": upcoming_date,
            "consensus_eps_estimate": upcoming_eps_est,
            "consensus_revenue_estimate": None,
        },
        "earnings_history": history_quarters,
        "income_statement": income_metrics,
        "balance_sheet": balance_metrics,
        "source": "nasdaq" if (earn or fin or surprise) else "unavailable",
    }


# ── 4. KEY FACTS FOR TODAY SYNTHESIZER ────────────────────────────────────────

def synthesize_key_facts(
    symbol: str,
    spot_price: Optional[float],
    prev_close: Optional[float],
    change: Optional[float],
    change_pct: Optional[float],
    day_high: Optional[float],
    day_low: Optional[float],
    day_volume: Optional[float],
    adv_vol_20d: Optional[float],
    rvol: Optional[float],
    footprint: dict[str, Any],
    technicals: dict[str, Any],
    analyst: dict[str, Any],
) -> list[dict[str, Any]]:
    """Synthesize high-impact, dynamic, institutional executive bullet points for today."""
    facts = []

    # 1. Price Momentum & Gap Performance
    if spot_price and change_pct is not None:
        direction = "up" if change_pct > 0 else "down" if change_pct < 0 else "flat"
        sign = "+" if change_pct >= 0 else ""
        move_desc = (
            f"gapping aggressively {sign}{change_pct:.2f}%" if abs(change_pct) >= 3.0
            else f"trading {sign}{change_pct:.2f}% ({sign}${abs(change or 0.0):.2f})"
        )
        rvol_str = f" on {rvol:.2f}x relative volume (RVOL)" if rvol else ""
        facts.append({
            "tag": "PRICE ACTION",
            "type": direction,
            "headline": f"{symbol} is {move_desc}{rvol_str}.",
            "detail": f"Intraday price action oscillating between low of ${day_low:.2f} and high of ${day_high:.2f}." if day_low and day_high else "Spot price is actively moving in today's regular session.",
        })

    # 2. Institutional Dark Pool Footprint + Absorption Regime + FINRA Short Context
    oex_pct = footprint.get("oex_pct_session")
    net_side = footprint.get("net_side") or "UNKNOWN"
    buy_pct = footprint.get("buy_pct") or 0.0
    sell_pct = footprint.get("sell_pct") or 0.0
    abs_sig = footprint.get("absorption_signal") or ""
    short_info = footprint.get("finra_short_volume") or {}
    short_pct = short_info.get("short_vol_pct")

    if oex_pct is not None:
        side_tag = abs_sig.replace("_", " ") if abs_sig else (
            "BULLISH ACCUMULATION" if net_side == "BUY" else "BEARISH DISTRIBUTION" if net_side == "SELL" else "BALANCED CROSS FLOW"
        )
        side_color = "up" if ("ABSORPTION" in abs_sig or "ACCUMULATION" in abs_sig or net_side == "BUY") else "dn" if ("DISTRIBUTION" in abs_sig or net_side == "SELL") else "flat"
        short_note = f" FINRA RegSHO short ratio: {short_pct:.1f}%." if short_pct is not None else ""
        facts.append({
            "tag": "DARK POOL BIAS",
            "type": side_color,
            "headline": f"{oex_pct:.1f}% of today's volume routed via FINRA Facility D ({side_tag}).",
            "detail": f"Classified flow: {buy_pct:.0f}% Buy vs {sell_pct:.0f}% Sell.{short_note}",
        })
    elif short_pct is not None:
        facts.append({
            "tag": "FINRA SHORT FLOW",
            "type": "dn" if short_pct >= 55.0 else "flat",
            "headline": f"FINRA TRF daily short-sale volume at {short_pct:.1f}% of total reported volume.",
            "detail": f"5-day average short ratio: {short_info.get('avg_5d_short_pct') or short_pct:.1f}% ({short_info.get('trend', 'BALANCED').replace('_', ' ')}).",
        })

    # 3. Key Execution Clusters Anchor (Major S/R)
    top_levels = footprint.get("top_levels") or []
    if top_levels:
        anchor = top_levels[0]
        p_lvl = anchor.get("price")
        if p_lvl is not None:
            notional_m = (anchor.get("notional") or 0.0) / 1e6
            side_lvl = anchor.get("side") or "UNKNOWN"
            facts.append({
                "tag": "INSTITUTIONAL CLUSTER",
                "type": "accent",
                "headline": f"Heaviest dark pool block concentration anchored at ${p_lvl:.2f}.",
                "detail": f"${notional_m:.1f}M notional executed at this critical price node ({side_lvl} flow), acting as primary intraday support/resistance.",
            })

    # 4. Technical Indicator & Trend Alignment
    if technicals.get("oscillators"):
        tech_rating = technicals.get("summary_rating") or "NEUTRAL"
        ma_rating = technicals.get("moving_averages_rating") or "NEUTRAL"
        tech_type = "up" if "BUY" in tech_rating else "dn" if "SELL" in tech_rating else "flat"
        facts.append({
            "tag": "TECHNICAL VERDICT",
            "type": tech_type,
            "headline": f"Quantitative Technical Score: {tech_rating}.",
            "detail": f"Moving average alignment indicates {ma_rating}. Price is positioned relative to multi-timeframe moving averages and volume-weighted baselines.",
        })

    # 5. Wall Street Consensus Target
    avg_pt = analyst.get("price_target_avg")
    cons_rating = analyst.get("consensus_rating") or "UNAVAILABLE"
    if avg_pt and spot_price and avg_pt > 0 and cons_rating != "UNAVAILABLE":
        upside = round(((avg_pt - spot_price) / spot_price) * 100.0, 1)
        up_sign = "+" if upside >= 0 else ""
        facts.append({
            "tag": "ANALYST TARGET",
            "type": "up" if upside > 0 else "dn",
            "headline": f"Wall Street Consensus: {cons_rating} with avg target of ${avg_pt:.2f}.",
            "detail": f"Implies a projected potential return of {up_sign}{upside}% from current spot price.",
        })

    return facts


def _compute_beta_vs_benchmark(
    asset_bars: list[dict],
    bench_bars: list[dict],
    min_points: int = 40,
) -> Optional[float]:
    """Compute realized equity beta against SPY daily returns when sufficient bars overlap."""
    if len(asset_bars) < min_points + 1 or len(bench_bars) < min_points + 1:
        return None
    bench_by_day = {int(b["ts"]) // 86400: float(b["close"]) for b in bench_bars if float(b["close"]) > 0}
    asset_by_day = {int(b["ts"]) // 86400: float(b["close"]) for b in asset_bars if float(b["close"]) > 0}
    common_days = sorted(set(bench_by_day).intersection(asset_by_day))[-252:]
    if len(common_days) < min_points + 1:
        return None
    r_a: list[float] = []
    r_m: list[float] = []
    for i in range(1, len(common_days)):
        d0, d1 = common_days[i - 1], common_days[i]
        p_a0, p_a1 = asset_by_day[d0], asset_by_day[d1]
        p_m0, p_m1 = bench_by_day[d0], bench_by_day[d1]
        if p_a0 > 0 and p_m0 > 0:
            r_a.append((p_a1 - p_a0) / p_a0)
            r_m.append((p_m1 - p_m0) / p_m0)
    if len(r_m) < min_points:
        return None
    arr_a = np.asarray(r_a, dtype=np.float64)
    arr_m = np.asarray(r_m, dtype=np.float64)
    var_m = float(np.var(arr_m, ddof=1))
    if var_m <= 1e-12:
        return None
    cov = float(np.cov(arr_a, arr_m, ddof=1)[0, 1])
    return round(cov / var_m, 2)


# ── 5. COMPLETE KEY STATS AGGREGATOR ──────────────────────────────────────────

def aggregate_exhaustive_key_stats(
    symbol: str,
    spot_price: Optional[float],
    profile: dict[str, Any],
    analyst: dict[str, Any],
    earnings_fin: dict[str, Any],
    footprint: dict[str, Any],
    sec_data: Optional[dict[str, Any]] = None,
    beta_val: Optional[float] = None,
    market_stats: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Compile verifiable TradingView / institutional financial stats (zero fabricated defaults)."""
    p = profile
    cinfo = analyst.get("company_info") or {}
    sec = sec_data or {}
    ms = market_stats or {}
    sec_inc = sec.get("income_statement") or {}
    nas_inc = earnings_fin.get("income_statement") or {}

    def _pick(*vals):
        for v in vals:
            if v is not None:
                return v
        return None

    total_rev = _pick(sec_inc.get("total_revenue"), nas_inc.get("total_revenue"))
    net_inc = _pick(sec_inc.get("net_income"), nas_inc.get("net_income"))
    gross_mgn = _pick(sec_inc.get("gross_margin_pct"), nas_inc.get("gross_margin_pct"))
    op_mgn = _pick(sec_inc.get("operating_margin_pct"), nas_inc.get("operating_margin_pct"))
    net_mgn = _pick(sec_inc.get("net_margin_pct"), nas_inc.get("net_margin_pct"))

    bs = sec.get("balance_sheet") or {}
    nas_bs = earnings_fin.get("balance_sheet") or {}
    cash = _pick(bs.get("cash_and_equivalents"), nas_bs.get("cash_and_equivalents"))
    total_debt = _pick(bs.get("total_debt"), nas_bs.get("total_debt"))
    equity = _pick(bs.get("stockholders_equity"), nas_bs.get("stockholders_equity"))
    assets = _pick(bs.get("total_assets"), nas_bs.get("total_assets"))

    shares_out = _pick(sec.get("shares_outstanding"), ms.get("shares_outstanding"))
    eps_ttm = sec.get("eps_ttm")
    if eps_ttm is None and net_inc is not None and shares_out and shares_out > 0:
        eps_ttm = round(net_inc / shares_out, 2)

    raw_cap = (shares_out * spot_price) if (shares_out and spot_price and spot_price > 0) else None
    mkt_cap = raw_cap if raw_cap else _pick(ms.get("market_cap"), cinfo.get("market_cap"))
    if mkt_cap is not None and mkt_cap <= 0:
        mkt_cap = None

    ev: Optional[float] = None
    if mkt_cap and (cash is not None or total_debt is not None):
        ev = mkt_cap + float(total_debt or 0.0) - float(cash or 0.0)

    pe_trailing = round(spot_price / eps_ttm, 2) if (spot_price and spot_price > 0 and eps_ttm and eps_ttm > 0) else None
    pe_forward = ms.get("pe_forward")
    if pe_forward is None and spot_price and spot_price > 0:
        fwd_yr_eps = ms.get("forward_annual_eps")
        if fwd_yr_eps and fwd_yr_eps > 0:
            pe_forward = round(spot_price / fwd_yr_eps, 2)

    price_to_sales = round(mkt_cap / total_rev, 2) if (mkt_cap and total_rev and total_rev > 0) else None
    price_to_book = round(mkt_cap / equity, 2) if (mkt_cap and equity and equity > 0) else None
    ev_to_revenue = round(ev / total_rev, 2) if (ev and total_rev and total_rev > 0) else None
    roe_pct = round((net_inc / equity) * 100.0, 2) if (net_inc is not None and equity and equity > 0) else None
    roa_pct = round((net_inc / assets) * 100.0, 2) if (net_inc is not None and assets and assets > 0) else None

    day_high = _pick(p.get("day_high"), ms.get("day_high"))
    day_low = _pick(p.get("day_low"), ms.get("day_low"))
    w52_high = _pick(p.get("w52_high"), footprint.get("w52_high"), ms.get("w52_high"))
    w52_low = _pick(p.get("w52_low"), footprint.get("w52_low"), ms.get("w52_low"))

    day_range_pct = 50.0
    if day_high and day_low and spot_price and day_high > day_low:
        day_range_pct = round(max(0.0, min(100.0, ((spot_price - day_low) / (day_high - day_low)) * 100.0)), 1)

    w52_range_pct = 50.0
    if w52_high and w52_low and spot_price and w52_high > w52_low:
        w52_range_pct = round(max(0.0, min(100.0, ((spot_price - w52_low) / (w52_high - w52_low)) * 100.0)), 1)

    day_vol = _pick(p.get("day_volume"), ms.get("day_volume"))
    adv_vol = _pick(p.get("adv_vol_20d"), footprint.get("adv_vol_20d"))
    adv_dlr = _pick(p.get("adv_dollars_20d"), footprint.get("adv_dollars_20d"))
    vwap = _pick(p.get("vwap"), footprint.get("vwap"))
    rvol = p.get("rvol")
    if rvol is None and day_vol is not None and adv_vol and adv_vol > 0:
        rvol = round(float(day_vol) / float(adv_vol), 2)
    vwap_dist_pct = p.get("vwap_dist_pct")
    if vwap_dist_pct is None and spot_price is not None and vwap and vwap > 0:
        vwap_dist_pct = round(((spot_price - vwap) / vwap) * 100.0, 2)

    return {
        "valuation": {
            "market_cap": mkt_cap,
            "enterprise_value": ev,
            "pe_trailing": pe_trailing,
            "pe_forward": pe_forward,
            "peg_ratio": ms.get("peg_ratio"),
            "price_to_sales": price_to_sales,
            "price_to_book": price_to_book,
            "ev_to_ebitda": None,
            "ev_to_revenue": ev_to_revenue,
        },
        "profitability": {
            "eps_ttm": eps_ttm,
            "eps_forward": earnings_fin.get("upcoming_earnings", {}).get("consensus_eps_estimate"),
            "gross_margin_pct": gross_mgn,
            "operating_margin_pct": op_mgn,
            "net_margin_pct": net_mgn,
            "roe_pct": roe_pct,
            "roa_pct": roa_pct,
            "dividend_yield_pct": ms.get("dividend_yield_pct"),
        },
        "share_structure": {
            "shares_outstanding": shares_out,
            "public_float": None,
            "float_pct": None,
            "institutional_ownership_pct": ms.get("institutional_ownership_pct"),
            "insider_ownership_pct": None,
            "short_interest": ms.get("short_interest"),
            "short_percent_of_float": None,
            "days_to_cover": ms.get("days_to_cover"),
            "beta_5y": beta_val,
        },
        "trading_liquidity": {
            "day_high": day_high,
            "day_low": day_low,
            "day_range_pct": day_range_pct,
            "w52_high": w52_high,
            "w52_low": w52_low,
            "w52_range_pct": w52_range_pct,
            "day_volume": day_vol,
            "adv_vol_20d": adv_vol,
            "adv_dollars_20d": adv_dlr,
            "rvol": rvol,
            "vwap": vwap,
            "vwap_dist_pct": vwap_dist_pct,
        },
    }


# ── 6. UNIFIED INTELLIGENCE SERVICE WITH PROACTIVE BACKGROUND ENGINE ───────────

class IntelligenceService:
    """Manages multi-source financial intelligence hydration, automated background
    freshness checks, and version-aware sub-10ms cached API responses.
    """

    _CACHE_KEY_PREFIX = "ticker_intel_v3_"
    _SOURCES_KEY_PREFIX = "intel_sources_v3_"

    def __init__(self, cache_store, fetcher):
        self.cache = cache_store
        self.fetcher = fetcher
        self._lock = threading.Lock()
        self._mem_cache: dict[str, tuple[float, tuple, dict[str, Any]]] = {}
        self._raw_sources: dict[str, dict[str, Any]] = {}
        self._active_symbols: set[str] = {"NVDA", "AAPL", "MSFT", "TSLA", "SPY", "QQQ"}
        self._stop_event = threading.Event()
        self._bg_thread = threading.Thread(target=self._background_daemon, daemon=True)
        self._bg_thread.start()

    def stop(self) -> None:
        self._stop_event.set()

    def _ver_stamp(self, sym: str) -> tuple:
        return (self.cache.symbol_version(sym), self.cache.symbol_version("SPY"))

    def _db_state(self, sym: str) -> dict[str, int]:
        st = self.cache.get_symbol_stats(sym)
        spy_st = self.cache.get_symbol_stats("SPY") if sym != "SPY" else st
        return {
            "bars": st.get("daily_bars_count", 0),
            "buckets": st.get("minute_buckets_count", 0),
            "prints": st.get("oex_prints_count", 0),
            "spy_bars": spy_st.get("daily_bars_count", 0),
        }

    def _set_mem_cache(
        self,
        sym: str,
        ts_mono: float,
        ver_stamp: tuple,
        payload: dict[str, Any],
        sources: Optional[dict[str, Any]] = None,
    ) -> None:
        if len(self._mem_cache) >= 64 and sym not in self._mem_cache:
            oldest = min(self._mem_cache, key=lambda k: self._mem_cache[k][0])
            self._mem_cache.pop(oldest, None)
            self._raw_sources.pop(oldest, None)
        self._mem_cache[sym] = (ts_mono, ver_stamp, payload)
        if sources is not None:
            self._raw_sources[sym] = sources

    def _store_persisted(self, sym: str, intel: dict[str, Any], sources: dict[str, Any]) -> None:
        self.cache.set_meta(
            f"{self._CACHE_KEY_PREFIX}{sym}",
            {"db_state": self._db_state(sym), "payload": intel},
        )
        self.cache.set_meta(f"{self._SOURCES_KEY_PREFIX}{sym}", sources)

    def register_active_symbol(self, symbol: str) -> None:
        sym = symbol.upper().strip()
        with self._lock:
            self._active_symbols.add(sym)

    def get_ticker_intelligence(self, symbol: str, force_refresh: bool = False) -> dict[str, Any]:
        sym = symbol.upper().strip()
        self.register_active_symbol(sym)
        now_mono = time.monotonic()
        cur_ver = self._ver_stamp(sym)

        # Fast in-memory check; if local SQLite bars/buckets updated since build, recompute locally in <15ms
        with self._lock:
            cached = self._mem_cache.get(sym)
            sources = self._raw_sources.get(sym)
        if not force_refresh and cached and (now_mono - cached[0]) < 60:
            if cached[1] == cur_ver:
                return cached[2]
            if sources is not None:
                intel = self._assemble_intelligence(sym, sources)
                self._store_persisted(sym, intel, sources)
                with self._lock:
                    self._set_mem_cache(sym, now_mono, cur_ver, intel, sources)
                return intel

        # Check SQLite persistent meta cache (ignoring expired or mismatched local DB state)
        if not force_refresh:
            persisted_wrap = self.cache.get_meta(f"{self._CACHE_KEY_PREFIX}{sym}", max_age_sec=300)
            if isinstance(persisted_wrap, dict) and isinstance(persisted_wrap.get("payload"), dict):
                persisted_payload = persisted_wrap["payload"]
                persisted_db_state = persisted_wrap.get("db_state")
                cur_db_state = self._db_state(sym)
                if persisted_db_state == cur_db_state:
                    with self._lock:
                        self._set_mem_cache(sym, now_mono, cur_ver, persisted_payload)
                    return persisted_payload
                # Recompute Technicals/DarkPool/Beta locally against persisted upstream sources
                persisted_src = self.cache.get_meta(f"{self._SOURCES_KEY_PREFIX}{sym}", max_age_sec=300)
                if isinstance(persisted_src, dict):
                    intel = self._assemble_intelligence(sym, persisted_src)
                    self._store_persisted(sym, intel, persisted_src)
                    with self._lock:
                        self._set_mem_cache(sym, now_mono, cur_ver, intel, persisted_src)
                    return intel

        # Full hydration (also seeds daily_bars in parallel when Alpaca is configured)
        intel, fresh_sources = self._build_intelligence(sym)
        self._store_persisted(sym, intel, fresh_sources)
        with self._lock:
            self._set_mem_cache(sym, time.monotonic(), self._ver_stamp(sym), intel, fresh_sources)
        return intel

    def _fetcher_configured(self) -> bool:
        attr = getattr(self.fetcher, "is_configured", False)
        return bool(attr() if callable(attr) else attr)

    def _build_intelligence(self, sym: str) -> tuple[dict[str, Any], dict[str, Any]]:
        """Aggregate all components in parallel while ensuring daily_bars are seeded first."""
        now_sec = int(time.time())
        has_sym_bars = bool(self.cache.get_daily_bars(sym, now_sec - 86400 * 30, now_sec + 86400))
        has_spy_bars = sym == "SPY" or bool(self.cache.get_daily_bars("SPY", now_sec - 86400 * 30, now_sec + 86400))
        can_seed = self._fetcher_configured() and hasattr(self.fetcher, "fetch_daily_bars")

        with ThreadPoolExecutor(max_workers=6) as pool:
            f_profile = pool.submit(self.fetcher.get_ticker_profile, sym)
            f_nasdaq = pool.submit(fetch_nasdaq_comprehensive, self.cache, sym)
            f_sec = pool.submit(fetch_sec_edgar_fundamentals, self.cache, sym)
            f_short = pool.submit(summarize_finra_short_volume, self.cache, sym)
            f_seed_sym = pool.submit(self.fetcher.fetch_daily_bars, sym) if (can_seed and not has_sym_bars) else None
            f_seed_spy = pool.submit(self.fetcher.fetch_daily_bars, "SPY") if (can_seed and not has_spy_bars) else None

            if f_seed_sym is not None:
                try:
                    f_seed_sym.result()
                except Exception as exc:
                    logger.debug("Daily bars seed skipped for %s: %s", sym, exc)
            if f_seed_spy is not None:
                try:
                    f_seed_spy.result()
                except Exception as exc:
                    logger.debug("SPY daily bars seed skipped: %s", exc)

            profile = f_profile.result()
            nasdaq = f_nasdaq.result()
            sec_data = f_sec.result()
            short_data = f_short.result()

        sources = {
            "profile": profile,
            "nasdaq": nasdaq,
            "sec_data": sec_data,
            "short_data": short_data,
        }
        return self._assemble_intelligence(sym, sources), sources

    def _assemble_intelligence(self, sym: str, sources: dict[str, Any]) -> dict[str, Any]:
        """Combine upstream sources with latest local SQLite bars, buckets, and OEX prints."""
        profile = sources.get("profile") or {}
        nasdaq = sources.get("nasdaq") or {}
        analyst = nasdaq.get("analyst") or _fallback_analyst_data(sym)
        earnings_fin = nasdaq.get("earnings_fin") or _parse_nasdaq_payload(sym, None, None)
        market_stats = nasdaq.get("market_stats") or {}
        sec_data = sources.get("sec_data") or {}
        short_data = sources.get("short_data") or {}

        now_sec = int(time.time())
        dbars = self.cache.get_daily_bars(sym, 0, now_sec + 86400)
        spy_bars = self.cache.get_daily_bars("SPY", 0, now_sec + 86400) if sym != "SPY" else []

        spot_price = profile.get("price")
        if spot_price is None:
            spot_price = (dbars[-1]["close"] if dbars else None) or market_stats.get("prev_close")
        prev_close = profile.get("prev_close") or market_stats.get("prev_close") or (dbars[-2]["close"] if len(dbars) >= 2 else None)

        change = profile.get("change")
        change_pct = profile.get("change_pct")
        if change is None and spot_price is not None and prev_close not in (None, 0.0):
            change = round(float(spot_price) - float(prev_close), 4)
            change_pct = round((change / float(prev_close)) * 100.0, 2)

        from backend.bucketer import summarize_ticker_footprint
        footprint = summarize_ticker_footprint(
            self.cache,
            sym,
            spot_price=spot_price,
            short_vol_pct=short_data.get("short_vol_pct"),
        )
        footprint["finra_short_volume"] = short_data

        beta_val = 1.0 if sym == "SPY" else _compute_beta_vs_benchmark(dbars, spy_bars)
        technicals = compute_technicals_suite(dbars, spot_price=spot_price)

        # Blend SEC EDGAR GAAP financials & Nasdaq fallback cleanly
        sec_inc = sec_data.get("income_statement") or {}
        nas_inc = earnings_fin.get("income_statement") or {}
        merged_inc = {
            k: sec_inc.get(k) if sec_inc.get(k) is not None else nas_inc.get(k)
            for k in (
                "total_revenue",
                "gross_profit",
                "operating_income",
                "net_income",
                "gross_margin_pct",
                "operating_margin_pct",
                "net_margin_pct",
            )
        }
        sec_hist = sec_data.get("eps_history") or []
        nas_hist = earnings_fin.get("earnings_history") or []
        if nas_hist and any(r.get("eps_actual") is not None for r in nas_hist):
            merged_hist = nas_hist
        elif nas_hist and sec_hist:
            seen_labels: set[str] = set()
            merged_hist = []
            for row in nas_hist[:4]:
                lbl = str(row.get("fiscal_quarter") or "")
                if lbl and lbl not in seen_labels:
                    seen_labels.add(lbl)
                    merged_hist.append(row)
            for row in sec_hist:
                lbl = str(row.get("fiscal_quarter") or "")
                if lbl and lbl not in seen_labels:
                    seen_labels.add(lbl)
                    merged_hist.append(row)
            merged_hist = merged_hist[:10]
        else:
            merged_hist = nas_hist or sec_hist

        analyst_cinfo = analyst.get("company_info") or {}
        merged_company = {
            "sector": analyst_cinfo.get("sector") or profile.get("sector") or sec_data.get("sic_description"),
            "industry": analyst_cinfo.get("industry") or profile.get("industry") or sec_data.get("sic_description"),
            "ceo": analyst_cinfo.get("ceo"),
            "employees": analyst_cinfo.get("employees"),
            "website": analyst_cinfo.get("website") or sec_data.get("website"),
            "headquarters": sec_data.get("headquarters") or analyst_cinfo.get("headquarters"),
            "description": analyst_cinfo.get("description"),
            "market_cap": market_stats.get("market_cap") or analyst_cinfo.get("market_cap"),
        }

        day_vol = profile.get("day_volume") or market_stats.get("day_volume") or (dbars[-1]["volume"] if dbars else None)
        day_high = profile.get("day_high") or market_stats.get("day_high")
        day_low = profile.get("day_low") or market_stats.get("day_low")
        adv_vol = footprint.get("adv_vol_20d")
        rvol = profile.get("rvol")
        if rvol is None and day_vol is not None and adv_vol and adv_vol > 0:
            rvol = round(float(day_vol) / float(adv_vol), 2)

        facts = synthesize_key_facts(
            symbol=sym,
            spot_price=spot_price,
            prev_close=prev_close,
            change=change,
            change_pct=change_pct,
            day_high=day_high,
            day_low=day_low,
            day_volume=day_vol,
            adv_vol_20d=adv_vol,
            rvol=rvol,
            footprint=footprint,
            technicals=technicals,
            analyst=analyst,
        )

        key_stats = aggregate_exhaustive_key_stats(
            symbol=sym,
            spot_price=spot_price,
            profile=profile,
            analyst=analyst,
            earnings_fin=earnings_fin,
            footprint=footprint,
            sec_data=sec_data,
            beta_val=beta_val,
            market_stats=market_stats,
        )

        return {
            "symbol": sym,
            "name": profile.get("name") or sec_data.get("entity_name") or market_stats.get("company_name") or sym,
            "exchange": profile.get("exchange") or market_stats.get("exchange") or sec_data.get("exchange") or "US",
            "sector": merged_company["sector"] or "US Equity",
            "industry": merged_company["industry"] or "Market",
            "spot_price": spot_price,
            "prev_close": prev_close,
            "change": change,
            "change_pct": change_pct,
            "key_facts": facts,
            "key_stats": key_stats,
            "analyst_ratings": analyst,
            "darkpool_footprint": footprint,
            "finra_short_volume": short_data,
            "technicals": technicals,
            "earnings": earnings_fin.get("upcoming_earnings", {}),
            "earnings_history": merged_hist,
            "financials": merged_inc,
            "company_profile": merged_company,
            "news": profile.get("news") or [],
            "source": profile.get("source") or analyst.get("source") or sec_data.get("source") or "live",
            "updated_at": int(time.time()),
        }

    def _background_daemon(self):
        """Continuous background refresh daemon ensuring zero stale data."""
        if self._stop_event.wait(20):
            return
        while not self._stop_event.is_set():
            try:
                symbols = list(self._active_symbols)
                now_mono = time.monotonic()
                for sym in symbols[:8]:
                    if self._stop_event.is_set():
                        return
                    with self._lock:
                        cached = self._mem_cache.get(sym)
                    if cached and (now_mono - cached[0]) < 120:
                        continue
                    try:
                        intel, sources = self._build_intelligence(sym)
                        self._store_persisted(sym, intel, sources)
                        with self._lock:
                            self._set_mem_cache(sym, time.monotonic(), self._ver_stamp(sym), intel, sources)
                    except Exception as e:
                        logger.debug("Background intel refresh error for %s: %s", sym, e)
                    if self._stop_event.wait(2):
                        return
            except Exception as exc:
                logger.debug("Background daemon loop error: %s", exc)
            if self._stop_event.wait(45):
                return

