"""Time-series bucketing (1m/1h/1d/1w/1M/1Y), z-score flagging, BVC, and auction tagging."""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections import OrderedDict, defaultdict
from datetime import datetime, timezone
import math
import threading
from typing import Optional
from zoneinfo import ZoneInfo

from backend.cache import CacheStore
from backend.classifier import (
    aggregate_bucket_classification,
    classify_prints,
    compute_bvc_series,
    estimate_adaptive_stale_ms,
    is_retail_subpenny,
    match_quote_before,
)
from backend.config import Settings, non_timely_reason
from backend.models import CandleBucketOut, RawQuote, RawTrade

NY_TZ = ZoneInfo("America/New_York")

VALID_RESOLUTIONS = ("1m", "1h", "1d", "1w", "1M", "1Y")


def _bucket_key(ts_sec: int, resolution: str) -> int:
    if resolution == "1m":
        return ts_sec - (ts_sec % 60)
    if resolution == "1h":
        return ts_sec - (ts_sec % 3600)
    dt = datetime.fromtimestamp(ts_sec, tz=NY_TZ)
    if resolution in ("1d", "1Y"):
        day_start = dt.replace(hour=0, minute=0, second=0, microsecond=0)
        return int(day_start.timestamp())
    if resolution == "1w":
        # Monday 00:00 ET
        monday = dt.date().toordinal() - dt.weekday()
        mon_dt = datetime.fromordinal(monday).replace(tzinfo=NY_TZ)
        return int(mon_dt.timestamp())
    if resolution == "1M":
        m_dt = dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        return int(m_dt.timestamp())
    return ts_sec


def bucket_end_seconds(bucket_start_sec: int, resolution: str) -> int:
    if resolution == "1m":
        return bucket_start_sec + 60
    if resolution == "1h":
        return bucket_start_sec + 3600
    if resolution in ("1d", "1Y"):
        return bucket_start_sec + 86400
    if resolution == "1w":
        return bucket_start_sec + 7 * 86400
    # 1M
    dt = datetime.fromtimestamp(bucket_start_sec, tz=NY_TZ)
    if dt.month == 12:
        nxt = dt.replace(year=dt.year + 1, month=1, day=1)
    else:
        nxt = dt.replace(month=dt.month + 1, day=1)
    return int(nxt.timestamp())


def is_auction_window(ts_sec: int, resolution: str) -> bool:
    """Tier 3A: Flag regular-session opening (09:30-09:45 ET) and closing (15:45-16:00 ET) windows on 1m."""
    if resolution != "1m":
        return False
    dt = datetime.fromtimestamp(ts_sec, tz=NY_TZ)
    mins = dt.hour * 60 + dt.minute
    return (9 * 60 + 30 <= mins < 9 * 60 + 45) or (15 * 60 + 45 <= mins < 16 * 60)


def classify_market_session(ts_sec: int, resolution: str) -> str:
    """Classify intraday candle as PRE (04:00-09:30 ET), REG (09:30-16:00 ET), or POST (16:00-20:00 ET)."""
    if resolution not in ("1m", "1h"):
        return "REG"
    dt = datetime.fromtimestamp(ts_sec, tz=NY_TZ)
    mins = dt.hour * 60 + dt.minute
    if 4 * 60 <= mins < 9 * 60 + 30:
        return "PRE"
    if 9 * 60 + 30 <= mins < 16 * 60:
        return "REG"
    if 16 * 60 <= mins < 20 * 60:
        return "POST"
    return "REG"


def filter_institutional_prints(
    prints: list[RawTrade],
    min_size: float,
    min_notional: float,
    size_mode: str = "or",
) -> list[RawTrade]:
    if min_size <= 0 and min_notional <= 0:
        return prints
    if size_mode == "and":
        return [p for p in prints if p.size >= min_size and (p.price * p.size) >= min_notional]
    return [p for p in prints if p.size >= min_size or (p.price * p.size) >= min_notional]


def select_priority_prints(
    prints: list[RawTrade],
    limit: int,
    exclude_retail_subpenny: bool = True,
) -> list[RawTrade]:
    """Select top-notional timely institutional prints for quote enrichment."""
    eligible = [
        p
        for p in prints
        if non_timely_reason(p.tape, p.conditions) is None
        and not (exclude_retail_subpenny and is_retail_subpenny(p.price))
    ]
    eligible.sort(key=lambda p: p.price * p.size, reverse=True)
    return eligible[:limit]


def _lookback_cal_days(resolution: str, lookback_days: int) -> int:
    if resolution == "1m":
        return max(5, min(lookback_days, 15))
    if resolution == "1h":
        return max(10, lookback_days)
    return {
        "1d": max(45, int(lookback_days * 1.55)),
        "1w": 380,
        "1M": 380 * 3,
        "1Y": 370,
    }.get(resolution, 60)


def cadence_window_bounds_ns(
    resolution: str,
    lookback_days: int,
    anchor_start_ns: int,
    anchor_end_ns: int,
) -> tuple[int, int]:
    """Align /api/trades adaptive staleness window with build_candles_with_meta lookback."""
    now_sec = int(datetime.now(timezone.utc).timestamp())
    cal_days = _lookback_cal_days(resolution, lookback_days)
    win_start_ns = min(anchor_start_ns, (now_sec - cal_days * 86400) * 1_000_000_000)
    win_end_ns = max(anchor_end_ns, (now_sec + 86400) * 1_000_000_000)
    return win_start_ns, win_end_ns


def _aggregate_minute_rows(rows: list[dict], resolution: str) -> list[dict]:
    """Roll 1m SQLite rows into 1m / 1h / 1d buckets."""
    if resolution == "1m":
        return [
            {
                "time": int(r["ts_min"]),
                "open": float(r["open"]),
                "high": float(r["high"]),
                "low": float(r["low"]),
                "close": float(r["close"]),
                "volume": float(r["total_vol"]),
                "oex_volume": float(r["oex_vol"]),
                "notional": float(r["vwap_num"]),
                "has_tick_data": True,
            }
            for r in rows
        ]

    grouped: dict[int, dict] = {}
    for r in rows:
        k = _bucket_key(int(r["ts_min"]), resolution)
        g = grouped.get(k)
        if g is None:
            grouped[k] = {
                "time": k,
                "open": float(r["open"]),
                "high": float(r["high"]),
                "low": float(r["low"]),
                "close": float(r["close"]),
                "volume": float(r["total_vol"]),
                "oex_volume": float(r["oex_vol"]),
                "notional": float(r["vwap_num"]),
                "has_tick_data": True,
            }
        else:
            g["high"] = max(g["high"], float(r["high"]))
            g["low"] = min(g["low"], float(r["low"]))
            g["close"] = float(r["close"])
            g["volume"] += float(r["total_vol"])
            g["oex_volume"] += float(r["oex_vol"])
            g["notional"] += float(r["vwap_num"])
    return [grouped[k] for k in sorted(grouped)]


def _merge_daily_and_tick_bars(
    daily_bars: list[dict],
    tick_buckets: list[dict],
    resolution: str,
) -> list[dict]:
    """Merge long-range daily bars with tick-level aggregated buckets for 1d/1w/1M/1Y."""
    merged: dict[int, dict] = {}
    for b in daily_bars:
        k = _bucket_key(int(b["ts"]), resolution)
        g = merged.get(k)
        notional = float(b["volume"]) * float(b.get("vwap") or b["close"])
        if g is None:
            merged[k] = {
                "time": k,
                "open": float(b["open"]),
                "high": float(b["high"]),
                "low": float(b["low"]),
                "close": float(b["close"]),
                "volume": float(b["volume"]),
                "oex_volume": 0.0,
                "notional": notional,
                "has_tick_data": False,
            }
        else:
            g["high"] = max(g["high"], float(b["high"]))
            g["low"] = min(g["low"], float(b["low"]))
            g["close"] = float(b["close"])
            g["volume"] += float(b["volume"])
            g["notional"] += notional

    # Overlay tick-backed buckets where available (rolling 1d tick stats into 1w/1M/1Y cleanly)
    if resolution in ("1d", "1Y"):
        for tb in tick_buckets:
            k = _bucket_key(int(tb["time"]), resolution)
            existing = merged.get(k)
            if existing is not None and existing["close"] > 0:
                rel_diff = abs(tb["close"] - existing["close"]) / existing["close"]
                if rel_diff >= 0.25:
                    # Split-adjusted daily bar vs unadjusted raw trades: preserve clean OHLCV
                    existing["oex_volume"] = tb["oex_volume"]
                    existing["oex_pct_override"] = (
                        round((tb["oex_volume"] / tb["volume"]) * 100.0, 2)
                        if tb["volume"] > 0
                        else 0.0
                    )
                    existing["has_tick_data"] = True
                    continue
            merged[k] = tb
    else:
        tick_by_key: dict[int, dict] = defaultdict(lambda: {"vol": 0.0, "oex": 0.0})
        for tb in tick_buckets:
            k = _bucket_key(int(tb["time"]), resolution)
            tick_by_key[k]["vol"] += tb["volume"]
            tick_by_key[k]["oex"] += tb["oex_volume"]
        for k, tv in tick_by_key.items():
            if k in merged and tv["oex"] > 0 and tv["vol"] > 0:
                merged[k]["oex_volume"] = tv["oex"]
                # Normalize partial-week / partial-month OEX% by tick-covered volume so 1w/1M isn't deflated
                merged[k]["oex_pct_override"] = round((tv["oex"] / tv["vol"]) * 100.0, 2)
                merged[k]["has_tick_data"] = True

    return [merged[k] for k in sorted(merged)]


def _merge_intraday_bars_and_ticks(
    intraday_rows: list[dict],
    tick_rows: list[dict],
    resolution: str,
) -> list[dict]:
    """Merge fast intraday price bars (has_tick_data=False) with streamed minute_buckets (has_tick_data=True)."""
    base_map: dict[int, dict] = {}
    bar_counts: dict[int, int] = defaultdict(int)
    for r in intraday_rows:
        ts_min = int(r["ts_min"])
        k = ts_min if resolution == "1m" else (ts_min - (ts_min % 3600) if resolution == "1h" else _bucket_key(ts_min, resolution))
        bar_counts[k] += 1
        g = base_map.get(k)
        if g is None:
            base_map[k] = {
                "time": k,
                "open": float(r["open"]),
                "high": float(r["high"]),
                "low": float(r["low"]),
                "close": float(r["close"]),
                "volume": float(r["volume"]),
                "oex_volume": 0.0,
                "notional": float(r["volume"]) * float(r["close"]),
                "has_tick_data": False,
            }
        else:
            g["high"] = max(g["high"], float(r["high"]))
            g["low"] = min(g["low"], float(r["low"]))
            g["close"] = float(r["close"])
            g["volume"] += float(r["volume"])
            g["notional"] += float(r["volume"]) * float(r["close"])

    tick_counts: dict[int, int] = defaultdict(int)
    for r in tick_rows:
        ts_min = int(r["ts_min"])
        k = ts_min if resolution == "1m" else (ts_min - (ts_min % 3600) if resolution == "1h" else _bucket_key(ts_min, resolution))
        tick_counts[k] += 1

    tick_buckets = _aggregate_minute_rows(tick_rows, resolution)
    for tb in tick_buckets:
        k = int(tb["time"])
        if resolution == "1h" and k in base_map and tick_counts[k] < bar_counts[k]:
            # Streaming mid-hour: keep full-hour intraday OHLCV while surfacing live partial OEX stats
            base_map[k]["oex_volume"] = tb["oex_volume"]
            base_map[k]["oex_pct_override"] = (
                round((tb["oex_volume"] / tb["volume"]) * 100.0, 2) if tb["volume"] > 0 else 0.0
            )
            base_map[k]["has_tick_data"] = True
        else:
            base_map[k] = tb

    return [base_map[k] for k in sorted(base_map)]


def compute_adv_dollars_20d(cache: CacheStore, symbol: str) -> float:
    """Compute trailing 20-day Average Daily Dollar Volume from cached daily bars."""
    now_sec = int(datetime.now(timezone.utc).timestamp())
    bars = cache.get_daily_bars(symbol, now_sec - 45 * 86400, now_sec + 86400)
    if len(bars) < 3:
        return 0.0
    tail = bars[-20:]
    return sum(float(b["close"]) * float(b["volume"]) for b in tail) / len(tail)


def resolve_effective_notional(
    min_notional: float,
    adv_dollars_20d: float,
    auto_adv: bool = True,
) -> float:
    """Scale block notional threshold to 0.01% of 20d ADV (capped at $2M, floored at user min)."""
    if not auto_adv or adv_dollars_20d <= 0.0:
        return float(min_notional)
    scaled = min(2_000_000.0, adv_dollars_20d * 0.0001)
    return round(max(float(min_notional), scaled), 2)


def _robust_stats(values: list[float], min_scale: float = 3.0) -> tuple[float, float]:
    """Outlier-resistant location & scale (Median + 1.4826*MAD) so prior spikes don't blind flags."""
    ordered = sorted(values)
    n = len(ordered)
    median = ordered[n // 2]
    abs_devs = sorted(abs(x - median) for x in ordered)
    mad_sigma = 1.4826 * abs_devs[n // 2]
    return median, max(mad_sigma, min_scale)


def _compute_combined_z(
    oex_pct: float,
    oex_vol: float,
    pct_samples: list[float],
    vol_samples: list[float],
) -> tuple[float, float]:
    med_p, scale_p = _robust_stats(pct_samples, min_scale=3.0)
    med_v, scale_v = _robust_stats(vol_samples, min_scale=500.0)
    scale_v = max(scale_v, med_v * 0.15)
    z_pct = (oex_pct - med_p) / scale_p
    z_vol = (oex_vol - med_v) / scale_v
    effective_z = max(z_pct, z_vol) if oex_pct >= med_p * 1.15 else z_pct
    return round(effective_z, 2), round(med_p, 2)


def resolve_effective_stale_ms(
    quotes: list[RawQuote],
    prints: Optional[list[RawTrade]] = None,
    stale_ms: float = 500.0,
    auto_stale: bool = True,
    *,
    quotes_sorted: bool = False,
) -> float:
    """Shared adaptive staleness computation consistent across chart badges and bucket detail."""
    if not auto_stale:
        return stale_ms
    ordered_q = quotes if quotes_sorted else sorted(quotes, key=lambda q: q.ts_ns)
    # Fast-path check: only compute print-to-quote fallback lags when quote cadence samples are sparse (< 8 gaps)
    valid_gaps = 0
    for i in range(1, len(ordered_q)):
        gap = (ordered_q[i].ts_ns - ordered_q[i - 1].ts_ns) / 1_000_000.0
        if 0.0 < gap <= 15_000.0:
            valid_gaps += 1
            if valid_gaps >= 8:
                return estimate_adaptive_stale_ms(ordered_q, min_stale_ms=stale_ms, quotes_sorted=True)

    lags: list[float] = []
    if prints and ordered_q:
        q_ts = [q.ts_ns for q in ordered_q]
        for p in prints:
            q = match_quote_before(ordered_q, q_ts, p.ts_ns)
            if q is not None:
                lags.append((p.ts_ns - q.ts_ns) / 1_000_000.0)
    return estimate_adaptive_stale_ms(
        ordered_q, min_stale_ms=stale_ms, fallback_lags_ms=lags, quotes_sorted=True
    )


def _tod_prior_samples(
    tod_by_min: dict[int, list[tuple]],
    cur_date,
    cur_mins: int,
    resolution: str,
) -> tuple[list[float], list[float]]:
    """O(1)-slot lookup of prior-day same-time-of-day OEX% and OEX-volume samples."""
    tol = 5 if resolution == "1m" else 30
    pcts: list[float] = []
    vols: list[float] = []
    for m in range(max(0, cur_mins - tol), min(1439, cur_mins + tol) + 1):
        for rec_date, rec_pct, rec_vol in tod_by_min.get(m, ()):
            if rec_date < cur_date:
                pcts.append(rec_pct)
                vols.append(rec_vol)
    return pcts, vols


_CANDLES_LOCK = threading.Lock()
_CANDLES_CACHE: OrderedDict[tuple, tuple[list[CandleBucketOut], dict]] = OrderedDict()


def build_candles_with_meta(
    cache: CacheStore,
    symbol: str,
    resolution: str,
    lookback_days: int = 30,
    z_threshold: float = 2.0,
    fallback_mult: float = 1.5,
    min_size: float = 10_000,
    min_notional: float = 200_000.0,
    size_mode: str = "or",
    stale_ms: float = 500.0,
    auto_stale: bool = True,
    auto_adv: bool = True,
    exclude_retail_subpenny: bool = True,
    suppress_auction: bool = True,
    cluster_window_sec: float = 90.0,
) -> tuple[list[CandleBucketOut], dict]:
    """Assemble candles with adaptive ADV, adaptive staleness, retail filter, and TOD baseline."""
    symbol = symbol.upper().strip()
    now_sec = int(datetime.now(timezone.utc).timestamp())
    c_key = (
        cache.instance_id,
        symbol,
        cache.symbol_version(symbol),
        resolution,
        lookback_days,
        round(z_threshold, 3),
        round(fallback_mult, 3),
        round(min_size, 1),
        round(min_notional, 1),
        size_mode,
        round(stale_ms, 1),
        auto_stale,
        auto_adv,
        exclude_retail_subpenny,
        suppress_auction,
        round(cluster_window_sec, 1),
        now_sec // 300,
    )
    with _CANDLES_LOCK:
        hit = _CANDLES_CACHE.get(c_key)
        if hit is not None:
            _CANDLES_CACHE.move_to_end(c_key)
            return list(hit[0]), dict(hit[1])

    adv_dollars = compute_adv_dollars_20d(cache, symbol)
    effective_notional = resolve_effective_notional(min_notional, adv_dollars, auto_adv=auto_adv)

    cal_days = _lookback_cal_days(resolution, lookback_days)
    start_sec = now_sec - cal_days * 86400
    if resolution in ("1m", "1h"):
        m_rows = cache.get_minute_buckets(symbol, start_sec, now_sec + 86400)
        i_rows = cache.get_intraday_bars(symbol, start_sec, now_sec + 86400)
        raw_buckets = _merge_intraday_bars_and_ticks(i_rows, m_rows, resolution)
    else:
        daily = cache.get_daily_bars(symbol, start_sec, now_sec + 86400)
        m_rows = cache.get_minute_buckets(symbol, start_sec, now_sec + 86400)
        tick_daily = _aggregate_minute_rows(m_rows, "1d")
        raw_buckets = _merge_daily_and_tick_bars(daily, tick_daily, resolution)
        if resolution == "1d" and len(raw_buckets) > lookback_days:
            raw_buckets = raw_buckets[-lookback_days:]

    meta = {
        "effective_min_notional": effective_notional,
        "adv_dollars_20d": round(adv_dollars, 2),
        "effective_stale_ms": stale_ms,
        "baseline_mode": "rolling_20",
    }
    if not raw_buckets:
        return [], meta

    range_start_ns = raw_buckets[0]["time"] * 1_000_000_000
    range_end_ns = bucket_end_seconds(raw_buckets[-1]["time"], resolution) * 1_000_000_000
    all_prints = cache.get_oex_prints(
        symbol,
        range_start_ns,
        range_end_ns,
        min_size=min_size,
        min_notional=effective_notional,
        size_mode=size_mode,
    )

    prints_by_bucket: dict[int, list[RawTrade]] = defaultdict(list)
    for p in all_prints:
        b_key = _bucket_key(p.ts_ns // 1_000_000_000, resolution)
        prints_by_bucket[b_key].append(p)

    all_quotes = cache.get_quotes_range(symbol, range_start_ns - 60_000_000_000, range_end_ns)
    all_quote_ts = [q.ts_ns for q in all_quotes]

    effective_stale_ms = resolve_effective_stale_ms(
        all_quotes, prints=all_prints, stale_ms=stale_ms, auto_stale=auto_stale, quotes_sorted=True
    )
    meta["effective_stale_ms"] = effective_stale_ms

    closes = [b["close"] for b in raw_buckets]
    opens = [b["open"] for b in raw_buckets]
    highs = [b["high"] for b in raw_buckets]
    lows = [b["low"] for b in raw_buckets]
    times = [int(b["time"]) for b in raw_buckets]
    bvc_gap = 3600 if resolution == "1m" else (7200 if resolution == "1h" else None)
    bvc_series = compute_bvc_series(
        closes, opens, window=20, times=times, max_gap_sec=bvc_gap, highs=highs, lows=lows
    )

    oex_pcts: list[Optional[float]] = []
    for b in raw_buckets:
        if b.get("oex_pct_override") is not None:
            oex_pcts.append(float(b["oex_pct_override"]))
        elif b["has_tick_data"] and b["volume"] > 0:
            oex_pcts.append(round((b["oex_volume"] / b["volume"]) * 100.0, 2))
        else:
            oex_pcts.append(None)

    valid_pcts = [p for p in oex_pcts if p is not None]
    global_mean = (sum(valid_pcts) / len(valid_pcts)) if valid_pcts else 0.0

    # Index tick observations by minute-of-day for O(N) Time-of-Day baseline (1m / 1h)
    tod_by_min: dict[int, list[tuple]] = defaultdict(list)
    distinct_tick_dates = set()
    if resolution in ("1m", "1h"):
        for idx, b in enumerate(raw_buckets):
            if b["has_tick_data"] and oex_pcts[idx] is not None:
                dt_et = datetime.fromtimestamp(int(b["time"]), tz=NY_TZ)
                distinct_tick_dates.add(dt_et.date())
                tod_by_min[dt_et.hour * 60 + dt_et.minute].append(
                    (dt_et.date(), oex_pcts[idx], float(b["oex_volume"]))
                )
    use_tod = len(distinct_tick_dates) >= 3 and resolution in ("1m", "1h")
    tod_hits = 0

    pct_history: list[float] = []
    vol_history: list[float] = []
    out: list[CandleBucketOut] = []

    for i, b in enumerate(raw_buckets):
        t_sec = int(b["time"])
        oex_pct = oex_pcts[i] or 0.0
        oex_vol = float(b["oex_volume"])
        raw_bucket_prints = prints_by_bucket.get(t_sec, [])
        inst_prints = (
            [p for p in raw_bucket_prints if not is_retail_subpenny(p.price)]
            if exclude_retail_subpenny
            else raw_bucket_prints
        )
        large_count = len(inst_prints)
        oex_notional = sum(p.price * p.size for p in inst_prints)
        auction = is_auction_window(t_sec, resolution)

        z_score: Optional[float] = None
        baseline: Optional[float] = None
        flagged = False

        if b["has_tick_data"] and oex_pcts[i] is not None:
            tod_pcts: list[float] = []
            tod_vols: list[float] = []
            if use_tod:
                dt_et = datetime.fromtimestamp(t_sec, tz=NY_TZ)
                tod_pcts, tod_vols = _tod_prior_samples(
                    tod_by_min, dt_et.date(), dt_et.hour * 60 + dt_et.minute, resolution
                )

            if len(tod_pcts) >= 5:
                z_score, baseline = _compute_combined_z(oex_pct, oex_vol, tod_pcts, tod_vols)
                flagged = (z_score >= z_threshold) and (large_count >= 1)
                tod_hits += 1
            elif len(pct_history) >= 5:
                z_score, baseline = _compute_combined_z(
                    oex_pct, oex_vol, pct_history[-20:], vol_history[-20:]
                )
                flagged = (z_score >= z_threshold) and (large_count >= 1)
            elif valid_pcts:
                baseline = round(global_mean, 2)
                z_score = round((oex_pct - global_mean) / max(1.0, global_mean * 0.25), 2)
                flagged = (oex_pct >= global_mean * fallback_mult) and (large_count >= 1)

            pct_history.append(oex_pct)
            vol_history.append(oex_vol)

        if suppress_auction and auction:
            flagged = False

        side: Optional[str] = None
        buy_pct = 0.0
        sell_pct = 0.0
        unk_pct = 0.0
        stale_count = 0
        confidence: Optional[str] = None
        programs = 0

        if raw_bucket_prints and (flagged or all_quotes):
            b_start_ns = t_sec * 1_000_000_000
            b_end_ns = bucket_end_seconds(t_sec, resolution) * 1_000_000_000
            lo_q = bisect_left(all_quote_ts, b_start_ns - 60_000_000_000)
            hi_q = bisect_right(all_quote_ts, b_end_ns)
            local_quotes = all_quotes[lo_q:hi_q]
            if local_quotes:
                classified, clusters = classify_prints(
                    raw_bucket_prints,
                    local_quotes,
                    stale_ms=effective_stale_ms,
                    cluster_window_sec=cluster_window_sec,
                    exclude_retail_subpenny=exclude_retail_subpenny,
                    quotes_sorted=True,
                    quote_ts=all_quote_ts[lo_q:hi_q],
                    trades_sorted=True,
                )
                agg = aggregate_bucket_classification(
                    classified,
                    bvc_buy_fraction=bvc_series[i],
                    exclude_retail_subpenny=exclude_retail_subpenny,
                )
                side = agg["side"]
                buy_pct = agg["buy_pct"]
                sell_pct = agg["sell_pct"]
                unk_pct = agg["unk_pct"]
                stale_count = agg["stale_count"]
                confidence = agg["confidence"]
                programs = len(clusters)
            elif flagged:
                side = "UNKNOWN"
                unk_pct = 100.0
                confidence = "LOW"

        out.append(
            CandleBucketOut(
                time=t_sec,
                open=round(b["open"], 4),
                high=round(b["high"], 4),
                low=round(b["low"], 4),
                close=round(b["close"], 4),
                volume=round(b["volume"], 2),
                oex_volume=round(b["oex_volume"], 2),
                oex_pct=oex_pct,
                large_prints=large_count,
                notional=round(oex_notional, 2),
                z_score=z_score,
                baseline_oex_pct=baseline,
                flagged=flagged,
                auction_window=auction,
                side=side,  # type: ignore[arg-type]
                buy_pct=buy_pct,
                sell_pct=sell_pct,
                unk_pct=unk_pct,
                stale_count=stale_count,
                bvc_buy_fraction=bvc_series[i],
                confidence=confidence,  # type: ignore[arg-type]
                programs=programs,
                has_tick_data=bool(b["has_tick_data"]),
                session=classify_market_session(t_sec, resolution),  # type: ignore[arg-type]
            )
        )

    if tod_hits > 0:
        meta["baseline_mode"] = f"tod_{len(distinct_tick_dates)}d"
    with _CANDLES_LOCK:
        if len(_CANDLES_CACHE) >= 96:
            _CANDLES_CACHE.popitem(last=False)
        _CANDLES_CACHE[c_key] = (list(out), dict(meta))
    return out, meta


def build_candles(
    cache: CacheStore,
    symbol: str,
    resolution: str,
    lookback_days: int = 30,
    z_threshold: float = 2.0,
    fallback_mult: float = 1.5,
    min_size: float = 10_000,
    min_notional: float = 200_000.0,
    size_mode: str = "or",
    stale_ms: float = 500.0,
    auto_stale: bool = True,
    auto_adv: bool = True,
    exclude_retail_subpenny: bool = True,
    suppress_auction: bool = True,
    cluster_window_sec: float = 90.0,
) -> list[CandleBucketOut]:
    candles, _ = build_candles_with_meta(
        cache=cache,
        symbol=symbol,
        resolution=resolution,
        lookback_days=lookback_days,
        z_threshold=z_threshold,
        fallback_mult=fallback_mult,
        min_size=min_size,
        min_notional=min_notional,
        size_mode=size_mode,
        stale_ms=stale_ms,
        auto_stale=auto_stale,
        auto_adv=auto_adv,
        exclude_retail_subpenny=exclude_retail_subpenny,
        suppress_auction=suppress_auction,
        cluster_window_sec=cluster_window_sec,
    )
    return candles


def _price_cluster_step(ref_price: float) -> float:
    if ref_price <= 0:
        return 0.10
    if ref_price < 15.0:
        return 0.05
    if ref_price < 60.0:
        return 0.25
    if ref_price < 250.0:
        return 0.50
    return 1.00


def classify_absorption_regime(
    session_return_pct: Optional[float],
    buy_pct: float,
    sell_pct: float,
    net_delta_shares: float,
    oex_pct_session: Optional[float],
    short_vol_pct: Optional[float] = None,
) -> str:
    """Detect institutional absorption/distribution divergence vs short-hedging flow."""
    has_flow = (buy_pct + sell_pct) >= 25.0 and net_delta_shares != 0.0
    if not has_flow:
        if short_vol_pct is not None and short_vol_pct >= 55.0 and (oex_pct_session or 0.0) >= 45.0:
            return "SHORT_HEDGING_DOMINANCE"
        return "BALANCED_FLOW"

    if net_delta_shares > 0 and buy_pct >= 58.0:
        if session_return_pct is not None and session_return_pct <= 0.25:
            return "BULLISH_ABSORPTION"
        return "MOMENTUM_ACCUMULATION"

    if net_delta_shares < 0 and sell_pct >= 58.0:
        if session_return_pct is not None and session_return_pct >= -0.25:
            return "BEARISH_DISTRIBUTION"
        return "MOMENTUM_DISTRIBUTION"

    if short_vol_pct is not None and short_vol_pct >= 55.0 and (oex_pct_session or 0.0) >= 45.0:
        return "SHORT_HEDGING_DOMINANCE"
    return "BALANCED_FLOW"


_FOOTPRINT_LOCK = threading.Lock()
_FOOTPRINT_CACHE: OrderedDict[tuple, dict] = OrderedDict()


def summarize_ticker_footprint(
    cache: CacheStore,
    symbol: str,
    spot_price: Optional[float] = None,
    short_vol_pct: Optional[float] = None,
) -> dict:
    """Compute local 20d ADV, 52W range, VWAP, OEX% footprint, subtypes, absorption, and multi-day clusters."""
    sym = symbol.upper().strip()
    cache_key = (cache.instance_id, sym, cache.symbol_version(sym), spot_price, short_vol_pct)
    with _FOOTPRINT_LOCK:
        hit = _FOOTPRINT_CACHE.get(cache_key)
        if hit is not None:
            _FOOTPRINT_CACHE.move_to_end(cache_key)
            return {
                **hit,
                "flow_breakdown": dict(hit["flow_breakdown"]),
                "top_levels": [dict(lvl) for lvl in hit["top_levels"]],
            }

    now_sec = int(datetime.now(timezone.utc).timestamp())
    daily_bars = cache.get_daily_bars(sym, now_sec - 375 * 86400, now_sec + 86400)

    w52_high = max((float(b["high"]) for b in daily_bars), default=None)
    w52_low = min((float(b["low"]) for b in daily_bars), default=None)
    tail_20 = daily_bars[-20:]
    adv_vol_20d = (sum(float(b["volume"]) for b in tail_20) / len(tail_20)) if tail_20 else None
    adv_dollars_20d = (
        sum(float(b["close"]) * float(b["volume"]) for b in tail_20) / len(tail_20)
        if tail_20
        else None
    )

    latest_daily = daily_bars[-1] if daily_bars else None
    vwap = float(latest_daily["vwap"]) if (latest_daily and (latest_daily.get("vwap") or 0) > 0) else None
    ref_price = spot_price or (float(latest_daily["close"]) if latest_daily else None)

    # Multi-day cached tick footprint (up to 10 calendar / 5 trading days) + latest session summary
    tick_rows = cache.get_minute_buckets(sym, now_sec - 10 * 86400, now_sec + 86400)
    distinct_days: list = []
    day_ranges_ns: list[tuple[int, int, float]] = []
    session_return_pct: Optional[float] = None
    oddlot_oex_vol = 0.0
    ext_oex_vol = 0.0
    if tick_rows:
        from datetime import time as dt_time, timedelta

        seen_dates = set()
        # Use cached integer bounds per ET day instead of calling datetime.fromtimestamp on every row
        cur_day_start_sec = -1
        cur_day_end_sec = -1
        for r in reversed(tick_rows):
            t_sec = int(r["ts_min"])
            if not (cur_day_start_sec <= t_sec < cur_day_end_sec):
                d_et = datetime.fromtimestamp(t_sec, tz=NY_TZ).date()
                d_start_dt = datetime.combine(d_et, dt_time(0, 0), tzinfo=NY_TZ)
                d_end_dt = datetime.combine(d_et + timedelta(days=1), dt_time(0, 0), tzinfo=NY_TZ)
                cur_day_start_sec = int(d_start_dt.timestamp())
                cur_day_end_sec = int(d_end_dt.timestamp())
                if d_et not in seen_dates:
                    seen_dates.add(d_et)
                    age_idx = len(distinct_days)
                    distinct_days.append(d_et)
                    day_ranges_ns.append(
                        (
                            cur_day_start_sec * 1_000_000_000,
                            cur_day_end_sec * 1_000_000_000,
                            0.72 ** age_idx,
                        )
                    )
                    if len(distinct_days) >= 5:
                        break
        latest_day_et = distinct_days[0]
        oldest_day_et = distinct_days[-1]
        latest_start_sec = day_ranges_ns[0][0] // 1_000_000_000
        latest_end_sec = day_ranges_ns[0][1] // 1_000_000_000
        session_ticks = [
            r for r in tick_rows
            if latest_start_sec <= int(r["ts_min"]) < latest_end_sec
        ]
        latest_daily_date = (
            datetime.fromtimestamp(int(latest_daily["ts"]), tz=NY_TZ).date()
            if latest_daily
            else None
        )
        if session_ticks and (vwap is None or (latest_daily_date is not None and latest_day_et >= latest_daily_date)):
            tot_v = sum(float(r["total_vol"]) for r in session_ticks)
            tot_vw = sum(float(r["vwap_num"]) for r in session_ticks)
            if tot_v > 0 and tot_vw > 0:
                vwap = round(tot_vw / tot_v, 4)
        oex_vol_session = sum(float(r["oex_vol"]) for r in session_ticks)
        total_vol_session = sum(float(r["total_vol"]) for r in session_ticks)
        oddlot_oex_vol = round(sum(float(r.get("oddlot_oex_vol") or 0.0) for r in session_ticks), 2)
        ext_oex_vol = round(sum(float(r.get("ext_oex_vol") or 0.0) for r in session_ticks), 2)
        s_open = float(session_ticks[0]["open"]) if session_ticks else 0.0
        s_close = float(session_ticks[-1]["close"]) if session_ticks else 0.0
        if s_open > 0:
            session_return_pct = round(((s_close - s_open) / s_open) * 100.0, 2)
        sess_start_ns = int(session_ticks[0]["ts_min"]) * 1_000_000_000
        sess_end_ns = (int(session_ticks[-1]["ts_min"]) + 60) * 1_000_000_000
        multi_start_ns = int(datetime.combine(oldest_day_et, datetime.min.time(), tzinfo=NY_TZ).timestamp()) * 1_000_000_000
        multi_end_ns = sess_end_ns
    else:
        latest_day_et = None
        oex_vol_session = 0.0
        total_vol_session = 0.0
        sess_start_ns = (now_sec - 3 * 86400) * 1_000_000_000
        sess_end_ns = (now_sec + 86400) * 1_000_000_000
        multi_start_ns = sess_start_ns
        multi_end_ns = sess_end_ns

    oex_pct_session = (
        round((oex_vol_session / total_vol_session) * 100.0, 2)
        if total_vol_session > 0
        else None
    )

    prints = cache.get_oex_prints(sym, multi_start_ns, multi_end_ns)
    quotes = cache.get_quotes_range(sym, multi_start_ns - 5_000_000_000, multi_end_ns) if prints else []
    stale_eff = estimate_adaptive_stale_ms(quotes, 500.0, quotes_sorted=True) if quotes else 500.0
    classified_all, _ = (
        classify_prints(prints, quotes, stale_ms=stale_eff, quotes_sorted=True, trades_sorted=True)
        if prints
        else ([], [])
    )

    session_classified = [
        p for p in classified_all if sess_start_ns <= p.ts_ns <= sess_end_ns
    ] if latest_day_et else classified_all

    if session_classified:
        summary = aggregate_bucket_classification(session_classified)
        buy_pct = float(summary["buy_pct"])
        sell_pct = float(summary["sell_pct"])
        unknown_pct = float(summary["unk_pct"])
        net_side = summary.get("side") or "UNKNOWN"
        inst_sess = [p for p in session_classified if not p.retail_subpenny]
        net_delta_shares = round(
            sum(p.size for p in inst_sess if p.final_side == "BUY")
            - sum(p.size for p in inst_sess if p.final_side == "SELL"),
            2,
        )
        net_delta_dollars = round(
            sum(p.price * p.size for p in inst_sess if p.final_side == "BUY")
            - sum(p.price * p.size for p in inst_sess if p.final_side == "SELL"),
            2,
        )
        iso_prints = [p for p in inst_sess if p.iso]
        retail_prints = [p for p in session_classified if p.retail_subpenny]
        late_prints = [p for p in session_classified if p.late_report]
        flow_breakdown = {
            "inst_prints_count": len(inst_sess),
            "iso_count": len(iso_prints),
            "iso_notional": round(sum(p.price * p.size for p in iso_prints), 2),
            "retail_subpenny_count": len(retail_prints),
            "retail_subpenny_shares": round(sum(p.size for p in retail_prints), 2),
            "late_report_count": len(late_prints),
            "oddlot_oex_vol": oddlot_oex_vol,
            "ext_oex_vol": ext_oex_vol,
        }
    else:
        buy_pct = 0.0
        sell_pct = 0.0
        unknown_pct = 0.0
        net_side = "UNKNOWN"
        net_delta_shares = 0.0
        net_delta_dollars = 0.0
        flow_breakdown = {
            "inst_prints_count": 0,
            "iso_count": 0,
            "iso_notional": 0.0,
            "retail_subpenny_count": 0,
            "retail_subpenny_shares": 0.0,
            "late_report_count": 0,
            "oddlot_oex_vol": oddlot_oex_vol,
            "ext_oex_vol": ext_oex_vol,
        }

    absorption_signal = classify_absorption_regime(
        session_return_pct=session_return_pct,
        buy_pct=buy_pct,
        sell_pct=sell_pct,
        net_delta_shares=net_delta_shares,
        oex_pct_session=oex_pct_session,
        short_vol_pct=short_vol_pct,
    )

    # Time-decayed multi-day dark-pool execution clusters (half-life ~ 2 trading days)
    top_levels: list[dict] = []
    if classified_all:
        ref = ref_price or classified_all[-1].price
        step = _price_cluster_step(ref)
        buckets: dict[float, dict] = {}
        total_clustered_vol = 0.0
        for p in classified_all:
            if p.retail_subpenny:
                continue
            decay = 1.0
            for d_start_ns, d_end_ns, d_decay in day_ranges_ns:
                if d_start_ns <= p.ts_ns < d_end_ns:
                    decay = d_decay
                    break
            lvl = round(round(p.price / step) * step, 2)
            entry = buckets.get(lvl)
            if entry is None:
                entry = {
                    "price": lvl,
                    "oex_volume": 0.0,
                    "weighted_vol": 0.0,
                    "notional": 0.0,
                    "prints_count": 0,
                    "buy_vol": 0.0,
                    "sell_vol": 0.0,
                }
                buckets[lvl] = entry
            entry["oex_volume"] += p.size
            entry["weighted_vol"] += p.size * decay
            entry["notional"] += p.price * p.size
            entry["prints_count"] += 1
            total_clustered_vol += p.size
            if p.final_side == "BUY":
                entry["buy_vol"] += p.size * decay
            elif p.final_side == "SELL":
                entry["sell_vol"] += p.size * decay

        ranked = sorted(buckets.values(), key=lambda x: x["weighted_vol"], reverse=True)[:8]
        for entry in ranked:
            known = entry["buy_vol"] + entry["sell_vol"]
            if known <= 0:
                lvl_side = "UNKNOWN"
            elif (entry["buy_vol"] / known) >= 0.60:
                lvl_side = "BUY"
            elif (entry["sell_vol"] / known) >= 0.60:
                lvl_side = "SELL"
            else:
                lvl_side = "MIXED"
            top_levels.append(
                {
                    "price": entry["price"],
                    "oex_volume": round(entry["oex_volume"], 2),
                    "notional": round(entry["notional"], 2),
                    "prints_count": entry["prints_count"],
                    "share_pct": round((entry["oex_volume"] / total_clustered_vol) * 100.0, 1)
                    if total_clustered_vol > 0
                    else 0.0,
                    "side": lvl_side,
                }
            )

    result = {
        "w52_high": round(w52_high, 4) if w52_high is not None else None,
        "w52_low": round(w52_low, 4) if w52_low is not None else None,
        "adv_vol_20d": round(adv_vol_20d, 1) if adv_vol_20d is not None else None,
        "adv_dollars_20d": round(adv_dollars_20d, 2) if adv_dollars_20d is not None else None,
        "vwap": round(vwap, 4) if vwap is not None else None,
        "oex_pct_session": oex_pct_session,
        "oex_volume_session": round(oex_vol_session, 2),
        "total_volume_session": round(total_vol_session, 2),
        "buy_pct": buy_pct,
        "sell_pct": sell_pct,
        "unknown_pct": unknown_pct,
        "net_side": net_side,
        "net_delta_shares": net_delta_shares,
        "net_delta_dollars": net_delta_dollars,
        "absorption_signal": absorption_signal,
        "flow_breakdown": flow_breakdown,
        "days_sampled": len(distinct_days),
        "top_levels": top_levels,
    }
    with _FOOTPRINT_LOCK:
        if len(_FOOTPRINT_CACHE) >= 128:
            _FOOTPRINT_CACHE.popitem(last=False)
        _FOOTPRINT_CACHE[cache_key] = result
    return {
        **result,
        "flow_breakdown": dict(flow_breakdown),
        "top_levels": [dict(lvl) for lvl in top_levels],
    }
