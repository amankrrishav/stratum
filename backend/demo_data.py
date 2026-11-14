"""Deterministic offline sample generator used ONLY when Alpaca API keys are not configured."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import random
from zoneinfo import ZoneInfo

from backend.bucketer import bucket_end_seconds, classify_market_session
from backend.classifier import aggregate_bucket_classification, classify_prints, compute_bvc_series
from backend.models import (
    BucketDetailOut,
    CandleBucketOut,
    ClassifiedPrintOut,
    ClusterProgramOut,
    RawQuote,
    RawTrade,
)
from backend.fetcher import ns_to_iso

NY_TZ = ZoneInfo("America/New_York")

_BASE_PRICES: dict[str, float] = {
    "NBIS": 38.40,
    "AAOI": 29.10,
    "AEHR": 14.80,
    "CRDO": 64.50,
    "APLD": 8.95,
    "COHR": 98.20,
    "VST": 142.30,
    "AVGO": 182.60,
    "NVDA": 145.20,
}


def _rng(symbol: str, salt: str = "") -> random.Random:
    digest = hashlib.sha256(f"{symbol.upper()}:{salt}".encode()).hexdigest()
    return random.Random(int(digest[:12], 16))


def _last_weekday_et() -> datetime:
    now_et = datetime.now(timezone.utc).astimezone(NY_TZ)
    d = now_et.date()
    if now_et.weekday() >= 5 or now_et.hour < 10:
        d -= timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return datetime(d.year, d.month, d.day, 9, 30, tzinfo=NY_TZ)


def generate_demo_candles(
    symbol: str,
    resolution: str,
    lookback_days: int = 30,
    z_threshold: float = 2.0,
    min_size: float = 10_000,
    min_notional: float = 200_000.0,
    suppress_auction: bool = True,
) -> list[CandleBucketOut]:
    symbol = symbol.upper().strip()
    r = _rng(symbol, resolution)
    base_price = _BASE_PRICES.get(symbol, 50.0 + (sum(ord(c) for c in symbol) % 150))

    session_open = _last_weekday_et()
    if resolution == "1m":
        count = 120
        step_sec = 60
        start_dt = session_open + timedelta(minutes=120)
    elif resolution == "1h":
        count = 28
        step_sec = 3600
        start_dt = session_open - timedelta(days=4)
    elif resolution == "1w":
        count = 52
        step_sec = 7 * 86400
        start_dt = session_open - timedelta(weeks=51)
    elif resolution == "1M":
        count = 36
        step_sec = 30 * 86400
        start_dt = session_open - timedelta(days=35 * 30)
    elif resolution == "1Y":
        count = 252
        step_sec = 86400
        start_dt = session_open - timedelta(days=364)
    else:  # 1d
        count = max(5, min(lookback_days, 90))
        step_sec = 86400
        start_dt = session_open - timedelta(days=int(count * 1.45))

    raw: list[dict] = []
    price = base_price

    if resolution == "1h":
        # Build strictly ascending hourly timestamps across the last 4 trading weekdays
        days: list[datetime] = []
        d_cur = session_open
        while len(days) < 4:
            if d_cur.weekday() < 5:
                days.append(d_cur)
            d_cur -= timedelta(days=1)
        days.reverse()
        timestamps = [
            int(day.replace(hour=hr, minute=0, second=0, microsecond=0).timestamp())
            for day in days
            for hr in range(9, 16)
        ]
    else:
        timestamps = []
        t_cur = start_dt
        while len(timestamps) < count:
            if step_sec >= 86400 and t_cur.weekday() >= 5:
                t_cur += timedelta(days=1)
                continue
            ts = int(t_cur.timestamp())
            if not timestamps or ts > timestamps[-1]:
                timestamps.append(ts)
            t_cur += timedelta(seconds=step_sec)

    for ts in timestamps:
        o = price
        chg = r.uniform(-0.018, 0.019) * price
        c = max(1.0, round(o + chg, 2))
        h = round(max(o, c) + r.uniform(0.001, 0.012) * price, 2)
        l = round(min(o, c) - r.uniform(0.001, 0.012) * price, 2)
        vol = round(r.uniform(350_000, 2_200_000), 0)
        has_tick = resolution in ("1m", "1h") or (resolution == "1d" and len(raw) >= len(timestamps) - 5)
        oex_pct = round(r.uniform(31.0, 44.0), 2) if has_tick else 0.0
        # Inject realistic spikes
        if has_tick and len(raw) in (
            max(6, len(timestamps) // 3),
            max(8, (len(timestamps) * 2) // 3),
            max(10, len(timestamps) - 3),
        ):
            oex_pct = round(r.uniform(56.0, 68.0), 2)

        raw.append(
            {
                "time": ts,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": vol,
                "oex_pct": oex_pct,
                "has_tick": has_tick,
            }
        )
        price = c

    bvc_vals = compute_bvc_series([b["close"] for b in raw], [b["open"] for b in raw], window=20)
    out: list[CandleBucketOut] = []
    hist: list[float] = []

    for i, b in enumerate(raw):
        oex_pct = b["oex_pct"]
        z = None
        baseline = None
        flagged = False
        if b["has_tick"]:
            if len(hist) >= 5:
                win = hist[-20:]
                mean = sum(win) / len(win)
                std = max((sum((x - mean) ** 2 for x in win) / len(win)) ** 0.5, 2.0)
                z = round((oex_pct - mean) / std, 2)
                baseline = round(mean, 2)
                flagged = z >= z_threshold
            else:
                baseline = 38.0
                z = round((oex_pct - 38.0) / 5.0, 2)
                flagged = oex_pct >= 54.0
            hist.append(oex_pct)

        if suppress_auction and resolution == "1m" and (i < 5):
            flagged = False

        side = None
        buy_pct = 0.0
        sell_pct = 0.0
        unk_pct = 0.0
        conf = None
        large = 0
        programs = 0
        if flagged:
            detail = generate_demo_bucket_detail(
                symbol,
                resolution,
                b["time"],
                ref_price=b["close"],
                min_size=min_size,
                min_notional=min_notional,
                bvc_buy_fraction=bvc_vals[i],
                z_score=z,
                baseline_oex=baseline,
                oex_pct=oex_pct,
                volume=b["volume"],
            )
            side = detail.side
            buy_pct = detail.buy_pct
            sell_pct = detail.sell_pct
            unk_pct = detail.unk_pct
            conf = detail.confidence
            large = detail.large_prints
            programs = len(detail.programs)

        oex_vol = round(b["volume"] * (oex_pct / 100.0), 0)
        out.append(
            CandleBucketOut(
                time=b["time"],
                open=b["open"],
                high=b["high"],
                low=b["low"],
                close=b["close"],
                volume=b["volume"],
                oex_volume=oex_vol,
                oex_pct=oex_pct,
                large_prints=large,
                notional=round(oex_vol * b["close"], 2),
                z_score=z,
                baseline_oex_pct=baseline,
                flagged=flagged,
                auction_window=False,
                side=side,  # type: ignore[arg-type]
                buy_pct=buy_pct,
                sell_pct=sell_pct,
                unk_pct=unk_pct,
                stale_count=1 if flagged else 0,
                bvc_buy_fraction=bvc_vals[i],
                confidence=conf,  # type: ignore[arg-type]
                programs=programs,
                has_tick_data=b["has_tick"],
                session=classify_market_session(b["time"], resolution),  # type: ignore[arg-type]
            )
        )
    return out


def generate_demo_bucket_detail(
    symbol: str,
    resolution: str,
    bucket_time: int,
    ref_price: float = 100.0,
    min_size: float = 10_000,
    min_notional: float = 200_000.0,
    bvc_buy_fraction: float | None = 0.65,
    z_score: float | None = 2.45,
    baseline_oex: float | None = 38.4,
    oex_pct: float = 59.2,
    volume: float = 1_400_000.0,
) -> BucketDetailOut:
    """Build synthetic trades & quotes and pass them through the REAL classifier so UI displays real rules."""
    r = _rng(symbol, f"{resolution}:{bucket_time}")
    bias_buy = r.random() > 0.45
    prints: list[RawTrade] = []
    quotes: list[RawQuote] = []

    base_ns = bucket_time * 1_000_000_000
    n_prints = r.randint(8, 14)
    p_cur = ref_price

    for idx in range(n_prints):
        t_ns = base_ns + (idx * 25 + r.randint(1, 15)) * 1_000_000_000
        bid = round(p_cur - 0.03, 2)
        ask = round(p_cur + 0.03, 2)
        mid = round((bid + ask) / 2.0, 3)

        # Create quote 35ms before print (or 800ms stale on one print)
        q_lag_ns = 820_000_000 if idx == n_prints - 1 else r.randint(15, 180) * 1_000_000
        quotes.append(
            RawQuote(
                ts_ns=t_ns - q_lag_ns,
                bid=bid,
                ask=ask,
                bid_sz=500,
                ask_sz=400,
                bid_exch="Q",
                ask_exch="N",
            )
        )

        roll = r.random()
        if roll < 0.22:
            # Midpoint print
            px = mid
            prev_px = round(mid - (0.02 if bias_buy else -0.02), 2)
            next_px = round(mid + (0.02 if bias_buy else -0.02), 2)
        elif (roll < 0.72 and bias_buy) or (roll >= 0.72 and not bias_buy):
            px = ask if r.random() > 0.35 else round(mid + 0.02, 2)
            prev_px = round(px - 0.01, 2)
            next_px = round(px + 0.01, 2)
        else:
            px = bid if r.random() > 0.35 else round(mid - 0.02, 2)
            prev_px = round(px + 0.01, 2)
            next_px = round(px - 0.01, 2)

        sz = float(r.choice([8_500, 10_000, 12_500, 15_000, 22_000, 35_000]))
        conds = ("@", "F") if idx % 4 == 0 else ("@",)
        prints.append(
            RawTrade(
                ts_ns=t_ns,
                price=px,
                size=sz,
                exchange="D",
                conditions=conds,
                tape="C",
                prev_price=prev_px,
                next_price=next_px,
            )
        )
        p_cur = px

    classified, clusters = classify_prints(prints, quotes, stale_ms=500.0, cluster_window_sec=90.0)
    agg = aggregate_bucket_classification(classified, bvc_buy_fraction=bvc_buy_fraction)

    return BucketDetailOut(
        symbol=symbol.upper(),
        resolution=resolution,
        bucket_time=bucket_time,
        bucket_end_time=bucket_end_seconds(bucket_time, resolution),
        side=agg["side"],
        buy_pct=agg["buy_pct"],
        sell_pct=agg["sell_pct"],
        unk_pct=agg["unk_pct"],
        stale_count=agg["stale_count"],
        bvc_buy_fraction=bvc_buy_fraction,
        confidence=agg["confidence"],
        bvc_agrees=agg["bvc_agrees"],
        oex_volume=round(volume * (oex_pct / 100.0), 2),
        total_volume=volume,
        oex_pct=oex_pct,
        baseline_oex_pct=baseline_oex,
        z_score=z_score,
        large_prints=len(classified),
        total_notional=round(sum(p.price * p.size for p in classified), 2),
        auction_window=False,
        programs=[
            ClusterProgramOut(
                cluster_id=c["cluster_id"],
                side=c["side"],
                print_count=c["print_count"],
                total_shares=c["total_shares"],
                total_notional=round(c["total_notional"], 2),
                start_ts=ns_to_iso(c["start_ts_ns"]),
                end_ts=ns_to_iso(c["end_ts_ns"]),
            )
            for c in clusters
        ],
        trades=[
            ClassifiedPrintOut(
                ts=ns_to_iso(p.ts_ns),
                ts_ms=p.ts_ns // 1_000_000,
                price=p.price,
                size=p.size,
                notional=round(p.price * p.size, 2),
                exchange=p.exchange,
                tape=p.tape,
                conditions=list(p.conditions),
                lr_side=p.lr_side,
                emo_side=p.emo_side,
                final_side=p.final_side,
                conf=p.conf,
                bid=p.bid,
                ask=p.ask,
                quote_age_ms=p.quote_age_ms,
                stale=p.stale,
                iso=p.iso,
                reason=p.reason,
                cluster_id=p.cluster_id,
            )
            for p in classified
        ],
        quotes_enriched=0,
        api_calls_used=0,
    )
