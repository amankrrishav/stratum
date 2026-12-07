"""Multi-ticker Dark Pool & RegSHO Institutional Anomaly Scanner."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import logging
import re
import time
from typing import Any, Optional

from backend.bucketer import build_candles_with_meta, summarize_ticker_footprint
from backend.cache import CacheStore
from backend.config import DEFAULT_TICKERS, settings
from backend.demo_data import generate_demo_candles
from backend.fetcher import AlpacaFetcher
from backend.finra_short import (
    classify_short_trend,
    summarize_finra_short_volume,
    sync_recent_finra_short_volume,
)

logger = logging.getLogger(__name__)


def compute_anomaly_score(
    *,
    max_z_score: Optional[float],
    flagged_buckets: int,
    oex_pct: Optional[float],
    absorption_signal: str,
    buy_pct: float,
    sell_pct: float,
    iso_count: int,
    iso_notional: float,
    short_vol_pct: Optional[float],
    short_trend: str,
    rvol: Optional[float],
) -> tuple[float, list[str]]:
    """Compute a deterministic 0-100 rule-based institutional anomaly score and signal tags."""
    score = 0.0
    tags: list[str] = []

    if max_z_score is not None and max_z_score > 0:
        score += min(35.0, max_z_score * 9.0)
        if max_z_score >= 2.0:
            tags.append(f"Z +{max_z_score:.1f}σ")

    if flagged_buckets > 0:
        score += min(15.0, flagged_buckets * 3.5)

    if oex_pct is not None and oex_pct >= 38.0:
        score += min(12.0, max(0.0, (oex_pct - 35.0) * 0.45))
        if oex_pct >= 50.0:
            tags.append(f"OEX {oex_pct:.0f}%")

    if absorption_signal == "BULLISH_ABSORPTION":
        score += 16.0
        tags.append("BULLISH ABSORPTION")
    elif absorption_signal == "BEARISH_DISTRIBUTION":
        score += 16.0
        tags.append("BEARISH DISTRIBUTION")
    elif absorption_signal == "SHORT_HEDGING_DOMINANCE":
        score += 14.0
        tags.append("SHORT HEDGING")
    elif absorption_signal in ("MOMENTUM_ACCUMULATION", "MOMENTUM_DISTRIBUTION"):
        score += 12.0
        tags.append("ACCUMULATION" if "ACCUM" in absorption_signal else "DISTRIBUTION")
    elif (buy_pct + sell_pct) >= 25.0:
        skew = abs(buy_pct - sell_pct)
        score += min(8.0, skew * 0.15)
        if skew >= 25.0:
            tags.append("BUY SKEW" if buy_pct > sell_pct else "SELL SKEW")

    if iso_count > 0:
        score += min(10.0, iso_count * 1.5 + (3.0 if iso_notional >= 1_000_000 else 0.0))
        tags.append(f"{iso_count} ISO")

    if short_vol_pct is not None:
        if short_trend == "ELEVATED_EXEMPT":
            score += 12.0
            tags.append("ELEVATED EXEMPT")
        elif short_trend == "HIGH_SHORT_FLOW" or short_vol_pct >= 55.0:
            score += 10.0
            tags.append(f"SHORT {short_vol_pct:.0f}%")
        elif short_trend == "RISING_SHORT":
            score += 9.0
            tags.append("RISING SHORT")
        elif short_trend == "COVERING_DROP":
            score += 8.0
            tags.append("COVERING DROP")

    if rvol is not None and rvol >= 1.5:
        score += min(8.0, (rvol - 1.0) * 4.0)
        tags.append(f"RVOL {rvol:.1f}x")

    return round(min(100.0, score), 1), tags[:5]


def scan_symbol_snapshot(
    cache: CacheStore,
    fetcher: AlpacaFetcher,
    symbol: str,
    *,
    resolution: str = "1h",
    lookback_days: int = 20,
    z_threshold: float = 2.0,
    min_size: float = 10_000,
    min_notional: float = 200_000.0,
    size_mode: str = "or",
    stale_ms: float = 500.0,
    auto_stale: bool = True,
    auto_adv: bool = True,
    exclude_retail_subpenny: bool = True,
    suppress_auction: bool = True,
    allow_demo_fallback: bool = True,
) -> dict[str, Any]:
    """Build a single symbol's dark-pool + RegSHO anomaly summary from local storage."""
    sym = symbol.upper().strip()
    now_sec = int(time.time())

    assets = cache.get_assets_by_symbols([sym])
    asset = assets[0] if assets else {}
    name = str(asset.get("name") or "")
    exchange = str(asset.get("exchange") or "US")

    cached_dates = cache.get_cached_dates(sym)
    dbars = cache.get_daily_bars(sym, now_sec - 45 * 86400, now_sec + 86400)
    short_data = summarize_finra_short_volume(cache, sym, days=7, sync_remote=False)

    price: Optional[float] = None
    prev_close: Optional[float] = None
    change_pct: Optional[float] = None
    day_vol: Optional[float] = None
    if dbars:
        last_b = dbars[-1]
        price = round(float(last_b["close"]), 4)
        day_vol = float(last_b["volume"])
        if len(dbars) >= 2:
            prev_close = float(dbars[-2]["close"])
            if prev_close > 0:
                change_pct = round(((price - prev_close) / prev_close) * 100.0, 2)

    is_demo = allow_demo_fallback and (not fetcher.is_configured) and (not cached_dates) and (not dbars)
    if is_demo:
        candles = generate_demo_candles(
            sym,
            resolution,
            lookback_days=lookback_days,
            z_threshold=z_threshold,
            min_size=min_size,
            min_notional=min_notional,
            suppress_auction=suppress_auction,
        )
        tick_candles = [c for c in candles if c.has_tick_data]
        flagged = [c for c in tick_candles if c.flagged]
        max_z = max((c.z_score for c in tick_candles if c.z_score is not None), default=None)
        latest_c = tick_candles[-1] if tick_candles else (candles[-1] if candles else None)
        price = round(candles[-1].close, 2) if candles else None
        if len(candles) >= 2 and candles[0].open > 0:
            change_pct = round(((candles[-1].close - candles[0].open) / candles[0].open) * 100.0, 2)
        tot_v = sum(c.volume for c in tick_candles)
        oex_v = sum(c.oex_volume for c in tick_candles)
        oex_pct = round((oex_v / tot_v) * 100.0, 2) if tot_v > 0 else (latest_c.oex_pct if latest_c else None)
        buy_pct = latest_c.buy_pct if latest_c else 0.0
        sell_pct = latest_c.sell_pct if latest_c else 0.0
        net_side = latest_c.side or "UNKNOWN" if latest_c else "UNKNOWN"
        large_prints = sum(c.large_prints for c in tick_candles)
        total_notional = round(sum(c.notional for c in tick_candles), 2)
        iso_count = max(0, len(flagged))
        iso_notional = round(total_notional * 0.12, 2) if iso_count else 0.0
        net_delta_dollars = round(total_notional * ((buy_pct - sell_pct) / 100.0), 2)
        absorption_signal = (
            "BULLISH_ABSORPTION"
            if buy_pct >= 58.0 and (change_pct or 0.0) <= 0.25
            else "BEARISH_DISTRIBUTION"
            if sell_pct >= 58.0 and (change_pct or 0.0) >= -0.25
            else "BALANCED_FLOW"
        )
        rvol = 1.4 if flagged else 1.0
        mode = "demo_sample"
    else:
        candles, _meta = build_candles_with_meta(
            cache=cache,
            symbol=sym,
            resolution=resolution,
            lookback_days=lookback_days,
            z_threshold=z_threshold,
            fallback_mult=settings.default_fallback_mult,
            min_size=min_size,
            min_notional=min_notional,
            size_mode=size_mode,
            stale_ms=stale_ms,
            auto_stale=auto_stale,
            auto_adv=auto_adv,
            exclude_retail_subpenny=exclude_retail_subpenny,
            suppress_auction=suppress_auction,
            cluster_window_sec=settings.default_cluster_window_sec,
        )
        tick_candles = [c for c in candles if c.has_tick_data]
        flagged = [c for c in tick_candles if c.flagged]
        max_z = max((c.z_score for c in tick_candles if c.z_score is not None), default=None)

        if price is None and candles:
            price = round(candles[-1].close, 4)

        footprint = summarize_ticker_footprint(
            cache,
            sym,
            spot_price=price,
            short_vol_pct=short_data.get("short_vol_pct"),
        )
        adv_vol = footprint.get("adv_vol_20d")
        rvol = (
            round(float(day_vol) / float(adv_vol), 2)
            if (day_vol is not None and adv_vol and adv_vol > 0)
            else None
        )
        oex_pct = footprint.get("oex_pct_session")
        oex_v = float(footprint.get("oex_volume_session") or 0.0)
        tot_v = float(footprint.get("total_volume_session") or 0.0)
        buy_pct = float(footprint.get("buy_pct") or 0.0)
        sell_pct = float(footprint.get("sell_pct") or 0.0)
        net_side = str(footprint.get("net_side") or "UNKNOWN")
        net_delta_dollars = float(footprint.get("net_delta_dollars") or 0.0)
        absorption_signal = str(footprint.get("absorption_signal") or "BALANCED_FLOW")
        fb = footprint.get("flow_breakdown") or {}
        iso_count = int(fb.get("iso_count") or 0)
        iso_notional = float(fb.get("iso_notional") or 0.0)
        large_prints = sum(c.large_prints for c in tick_candles) or int(fb.get("inst_prints_count") or 0)
        total_notional = round(sum(c.notional for c in tick_candles), 2)
        mode = "live_delayed_sip" if fetcher.is_configured else "cached_only"

    short_vol_pct = short_data.get("short_vol_pct")
    short_trend = str(short_data.get("trend") or "UNAVAILABLE")
    score, tags = compute_anomaly_score(
        max_z_score=max_z,
        flagged_buckets=len(flagged),
        oex_pct=oex_pct,
        absorption_signal=absorption_signal,
        buy_pct=buy_pct,
        sell_pct=sell_pct,
        iso_count=iso_count,
        iso_notional=iso_notional,
        short_vol_pct=short_vol_pct,
        short_trend=short_trend,
        rvol=rvol,
    )

    fetch_busy, _fetch_msg = fetcher.get_fetch_status(sym)
    return {
        "symbol": sym,
        "name": name,
        "exchange": exchange,
        "mode": mode,
        "has_tick_data": bool(tick_candles),
        "tick_days_count": len(cached_dates),
        "tick_days_cached": cached_dates,
        "fetch_in_progress": fetch_busy,
        "price": price,
        "change_pct": change_pct,
        "rvol": rvol,
        "oex_pct": oex_pct,
        "oex_volume": round(oex_v, 2),
        "total_volume": round(tot_v, 2),
        "flagged_buckets": len(flagged),
        "max_z_score": round(max_z, 2) if max_z is not None else None,
        "large_prints": int(large_prints),
        "total_notional": total_notional,
        "net_side": net_side,
        "buy_pct": round(buy_pct, 1),
        "sell_pct": round(sell_pct, 1),
        "net_delta_dollars": net_delta_dollars,
        "absorption_signal": absorption_signal,
        "iso_count": iso_count,
        "iso_notional": iso_notional,
        "finra_short_pct": short_vol_pct,
        "finra_avg_5d_short_pct": short_data.get("avg_5d_short_pct"),
        "finra_short_trend": short_trend,
        "finra_latest_date": short_data.get("latest_date"),
        "anomaly_score": score,
        "signals": tags,
    }


def resolve_scanner_symbols(cache: CacheStore, requested_symbols: Optional[list[str]] = None, limit: int = 25) -> list[str]:
    """Merge explicit symbols, DEFAULT_TICKERS, and recently cached SQLite symbols cleanly."""
    pool: list[str] = []
    if requested_symbols:
        pool.extend(requested_symbols)
    else:
        pool.extend(DEFAULT_TICKERS)
        pool.extend(cache.get_cached_symbols(limit=limit))

    out: list[str] = []
    seen: set[str] = set()
    for raw in pool:
        clean = re.sub(r"[^A-Z0-9.\-]", "", raw.upper().strip())[:12]
        if clean and clean not in seen:
            seen.add(clean)
            out.append(clean)
        if len(out) >= limit:
            break
    return out


def scan_watchlist(
    cache: CacheStore,
    fetcher: AlpacaFetcher,
    *,
    symbols: Optional[list[str]] = None,
    resolution: str = "1h",
    lookback_days: int = 20,
    z_threshold: float = 2.0,
    min_size: float = 10_000,
    min_notional: float = 200_000.0,
    size_mode: str = "or",
    stale_ms: float = 500.0,
    auto_stale: bool = True,
    auto_adv: bool = True,
    exclude_retail_subpenny: bool = True,
    suppress_auction: bool = True,
    sort_by: str = "score",
    limit: int = 25,
    sync_finra: bool = True,
) -> dict[str, Any]:
    """Scan all resolved watchlist symbols and return ranked institutional anomaly rows."""
    target_syms = resolve_scanner_symbols(cache, symbols, limit=limit)
    if sync_finra and not cache.get_finra_short_dates(limit=2):
        sync_recent_finra_short_volume(cache, max_days=5)

    def _scan_one(sym: str) -> dict[str, Any]:
        return scan_symbol_snapshot(
            cache,
            fetcher,
            sym,
            resolution=resolution,
            lookback_days=lookback_days,
            z_threshold=z_threshold,
            min_size=min_size,
            min_notional=min_notional,
            size_mode=size_mode,
            stale_ms=stale_ms,
            auto_stale=auto_stale,
            auto_adv=auto_adv,
            exclude_retail_subpenny=exclude_retail_subpenny,
            suppress_auction=suppress_auction,
        )

    if len(target_syms) >= 4:
        with ThreadPoolExecutor(max_workers=min(4, len(target_syms))) as pool:
            rows = list(pool.map(_scan_one, target_syms))
    else:
        rows = [_scan_one(sym) for sym in target_syms]

    sort_key_map = {
        "score": lambda r: (r["anomaly_score"], r["max_z_score"] or -99.0, r["total_notional"]),
        "z_score": lambda r: (r["max_z_score"] if r["max_z_score"] is not None else -99.0, r["anomaly_score"]),
        "oex_pct": lambda r: (r["oex_pct"] if r["oex_pct"] is not None else -1.0, r["anomaly_score"]),
        "notional": lambda r: (r["total_notional"], r["anomaly_score"]),
        "short_pct": lambda r: (r["finra_short_pct"] if r["finra_short_pct"] is not None else -1.0, r["anomaly_score"]),
        "net_delta": lambda r: (abs(r["net_delta_dollars"]), r["anomaly_score"]),
    }
    key_fn = sort_key_map.get(sort_by, sort_key_map["score"])
    rows.sort(key=key_fn, reverse=True)

    tick_ready = sum(1 for r in rows if r["has_tick_data"])
    flagged_total = sum(1 for r in rows if r["flagged_buckets"] > 0)
    return {
        "mode": "watchlist",
        "resolution": resolution,
        "count": len(rows),
        "tick_ready_count": tick_ready,
        "flagged_symbols_count": flagged_total,
        "warm_status": fetcher.get_scanner_warm_status(),
        "items": rows,
        "updated_at": int(time.time()),
    }


def scan_finra_short_movers(
    cache: CacheStore,
    *,
    min_total_vol: float = 500_000.0,
    limit: int = 30,
    sync_finra: bool = True,
) -> dict[str, Any]:
    """Scan all US NMS stocks cached in SQLite finra_short_volume for unusual RegSHO short spikes or covering."""
    if sync_finra and len(cache.get_finra_short_dates(limit=5)) < 2:
        sync_recent_finra_short_volume(cache, max_days=5)

    raw_rows = cache.get_finra_short_movers(min_total_vol=min_total_vol, limit=limit)
    items: list[dict[str, Any]] = []
    for row in raw_rows:
        sv_pct = float(row["short_vol_pct"])
        ex_pct = float(row["short_exempt_pct"])
        avg_5d = float(row["avg_5d_short_pct"])
        delta = float(row["delta_short_pct"])
        trend = classify_short_trend(sv_pct, ex_pct, avg_5d)

        tags: list[str] = []
        if abs(delta) >= 5.0:
            tags.append(f"DELTA {'+' if delta >= 0 else ''}{delta:.1f}%")
        if sv_pct >= 55.0:
            tags.append(f"SHORT {sv_pct:.1f}%")
        if ex_pct >= 0.50:
            tags.append(f"EXEMPT {ex_pct:.2f}%")
        if not tags:
            tags.append(trend.replace("_", " "))

        score = round(min(100.0, abs(delta) * 2.8 + max(0.0, sv_pct - 40.0) * 1.2 + (12.0 if ex_pct >= 0.5 else 0.0)), 1)
        items.append(
            {
                "symbol": row["symbol"],
                "name": row["name"] or "US Equity",
                "exchange": row["exchange"] or "US",
                "trade_date": row["trade_date"],
                "short_volume": round(float(row["short_volume"]), 2),
                "short_exempt_volume": round(float(row["short_exempt_volume"]), 2),
                "total_volume": round(float(row["total_volume"]), 2),
                "short_vol_pct": sv_pct,
                "short_exempt_pct": ex_pct,
                "avg_5d_short_pct": avg_5d,
                "delta_short_pct": delta,
                "days_sampled": int(row["days_sampled"]),
                "trend": trend,
                "anomaly_score": score,
                "signals": tags,
            }
        )

    dates = cache.get_finra_short_dates(limit=7)
    return {
        "mode": "finra_movers",
        "latest_date": dates[0] if dates else None,
        "dates_cached": dates,
        "count": len(items),
        "items": items,
        "updated_at": int(time.time()),
    }
