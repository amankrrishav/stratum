"""Rule-based off-exchange print classifier: Lee-Ready + EMO + BVC + Tier 2/3 accuracy enhancements."""

from __future__ import annotations

from bisect import bisect_right
import math
from typing import Iterable, Optional

from backend.config import ISO_CONDITION_CODE, non_timely_reason
from backend.models import ClassifiedPrint, RawQuote, RawTrade


_EPS = 1e-6


def is_retail_subpenny(price: float) -> bool:
    """True when stock >= $1.00 prints at non-midpoint sub-penny (likely retail wholesaler)."""
    if price < 1.0:
        return False
    rem = abs((price * 200.0) - round(price * 200.0))
    return rem > 1e-3


def estimate_adaptive_stale_ms(
    quotes: list[RawQuote],
    min_stale_ms: float = 500.0,
    max_stale_ms: float = 3000.0,
    fallback_lags_ms: Optional[list[float]] = None,
    quotes_sorted: bool = False,
) -> float:
    """Adapt quote staleness cutoff to each ticker's intra-cluster median NBBO update cadence."""
    ordered = quotes if quotes_sorted else sorted(quotes, key=lambda q: q.ts_ns)
    gaps_ms: list[float] = []
    for i in range(1, len(ordered)):
        gap = (ordered[i].ts_ns - ordered[i - 1].ts_ns) / 1_000_000.0
        if 0.0 < gap <= 15_000.0:
            gaps_ms.append(gap)
    if len(gaps_ms) >= 8:
        gaps_ms.sort()
        median_gap = gaps_ms[len(gaps_ms) // 2]
        return round(min(max_stale_ms, max(min_stale_ms, 2.5 * median_gap)), 1)

    if fallback_lags_ms:
        valid_lags = sorted(x for x in fallback_lags_ms if 0.0 < x <= 15_000.0)
        if valid_lags:
            median_lag = valid_lags[len(valid_lags) // 2]
            return round(min(max_stale_ms, max(min_stale_ms, 1.5 * median_lag)), 1)

    return min_stale_ms


def _sign(delta: float, eps: float = _EPS) -> int:
    if delta > eps:
        return 1
    if delta < -eps:
        return -1
    return 0


def norm_cdf(x: float) -> float:
    """Standard normal CDF using stdlib math.erf (no scipy required)."""
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def compute_quote_imbalance(quote: RawQuote) -> float:
    """Order-book size skew in [-1, 1]: positive when bid size exceeds ask size."""
    tot = quote.bid_sz + quote.ask_sz
    if tot <= 0.0:
        return 0.0
    return (quote.bid_sz - quote.ask_sz) / tot


def compute_microprice(quote: RawQuote) -> float:
    """Size-weighted microprice between bid and ask."""
    tot = quote.bid_sz + quote.ask_sz
    if tot <= 0.0:
        return (quote.bid + quote.ask) * 0.5
    return (quote.bid * quote.ask_sz + quote.ask * quote.bid_sz) / tot


def match_quote_with_prev(
    quotes: list[RawQuote],
    quote_timestamps: list[int],
    ts_ns: int,
) -> tuple[Optional[RawQuote], Optional[RawQuote]]:
    """Binary-search the last NBBO quote <= ts_ns and its immediate predecessor."""
    if not quotes:
        return None, None
    idx = bisect_right(quote_timestamps, ts_ns) - 1
    if idx < 0:
        return None, None
    prev_q = quotes[idx - 1] if idx > 0 else None
    return quotes[idx], prev_q


def match_quote_before(
    quotes: list[RawQuote],
    quote_timestamps: list[int],
    ts_ns: int,
) -> Optional[RawQuote]:
    """Binary-search the last NBBO quote with quote.ts_ns <= ts_ns."""
    q, _ = match_quote_with_prev(quotes, quote_timestamps, ts_ns)
    return q


def _unknown_print(
    trade: RawTrade,
    reason: str,
    *,
    is_iso: bool,
    is_late: bool,
    is_retail: bool,
    bid: Optional[float] = None,
    ask: Optional[float] = None,
    age_ms: Optional[float] = None,
    stale: bool = False,
) -> ClassifiedPrint:
    return ClassifiedPrint(
        ts_ns=trade.ts_ns,
        price=trade.price,
        size=trade.size,
        exchange=trade.exchange,
        tape=trade.tape,
        conditions=trade.conditions,
        lr_side="UNKNOWN",
        emo_side="UNKNOWN",
        final_side="UNKNOWN",
        conf=0.0,
        bid=bid,
        ask=ask,
        quote_age_ms=round(age_ms, 2) if age_ms is not None else None,
        spread_bps=None,
        stale=stale,
        iso=is_iso,
        reason=reason,
        late_report=is_late,
        retail_subpenny=is_retail,
    )


def classify_print(
    trade: RawTrade,
    quote: Optional[RawQuote],
    stale_ms: float = 500.0,
    prev_quote: Optional[RawQuote] = None,
) -> ClassifiedPrint:
    """Classify a single print using Lee-Ready, EMO, microprice imbalance, stability, and ISO boost."""
    is_iso = ISO_CONDITION_CODE in trade.conditions
    is_retail = is_retail_subpenny(trade.price)
    nt_reason = non_timely_reason(trade.tape, trade.conditions)
    if nt_reason is not None:
        return _unknown_print(
            trade, nt_reason, is_iso=is_iso, is_late=True, is_retail=is_retail
        )

    if quote is None:
        return _unknown_print(
            trade, "NO_QUOTE", is_iso=is_iso, is_late=False, is_retail=is_retail
        )

    age_ms = (trade.ts_ns - quote.ts_ns) / 1_000_000.0
    is_stale = age_ms > stale_ms or age_ms < 0.0

    bid = quote.bid
    ask = quote.ask
    if bid <= 0.0 or ask <= 0.0 or ask <= bid + _EPS:
        return _unknown_print(
            trade,
            "BAD_SPREAD",
            is_iso=is_iso,
            is_late=False,
            is_retail=is_retail,
            bid=bid,
            ask=ask,
            age_ms=age_ms,
            stale=is_stale,
        )

    mid = (bid + ask) * 0.5
    half_spread = (ask - bid) * 0.5
    spread_bps = ((ask - bid) / mid) * 10_000.0
    price = trade.price

    # Outside or inside spread away from midpoint -> Quote Rule
    if price >= ask - _EPS:
        lr_side = "BUY"
        emo_side = "BUY"
        conf = 1.0
        reason = "AT_OR_ABOVE_ASK"
    elif price <= bid + _EPS:
        lr_side = "SELL"
        emo_side = "SELL"
        conf = 1.0
        reason = "AT_OR_BELOW_BID"
    elif abs(price - mid) <= _EPS:
        # Strictly at midpoint -> Tick Rule (Lee-Ready) & Two-Sided Tick (EMO)
        prev_dir = _sign(price - trade.prev_price) if trade.prev_price is not None else 0
        next_dir = _sign(trade.next_price - price) if trade.next_price is not None else 0

        if prev_dir > 0:
            lr_side = "BUY"
        elif prev_dir < 0:
            lr_side = "SELL"
        else:
            lr_side = "UNKNOWN"

        if prev_dir != 0 and prev_dir == next_dir:
            emo_side = "BUY" if prev_dir > 0 else "SELL"
            conf = 0.6
            reason = "MID_EMO_AGREE"
        elif prev_dir != 0 and next_dir == 0:
            emo_side = "BUY" if prev_dir > 0 else "SELL"
            conf = 0.5
            reason = "MID_LR_TICK"
        elif prev_dir == 0 and next_dir != 0:
            emo_side = "BUY" if next_dir > 0 else "SELL"
            conf = 0.4
            reason = "MID_NEXT_TICK"
        else:
            emo_side = "UNKNOWN"
            conf = 0.0
            reason = "MID_CONFLICT" if (prev_dir != 0 and next_dir != 0) else "MID_FLAT"
    elif price > mid:
        lr_side = "BUY"
        emo_side = "BUY"
        conf = min(1.0, (price - mid) / half_spread)
        reason = "ABOVE_MID"
    else:
        lr_side = "SELL"
        emo_side = "SELL"
        conf = min(1.0, (mid - price) / half_spread)
        reason = "BELOW_MID"

    # Tier 1C: damp confidence gently when spread is unusually wide (> 40 bps) inside spread
    if reason in ("ABOVE_MID", "BELOW_MID") and spread_bps > 40.0:
        conf *= max(0.5, 40.0 / spread_bps)

    # Quote-age decay for aging non-stale quotes (> max(100ms, 25% of stale threshold))
    grace_ms = max(100.0, stale_ms * 0.25)
    if (
        not is_stale
        and emo_side in ("BUY", "SELL")
        and reason not in ("AT_OR_ABOVE_ASK", "AT_OR_BELOW_BID")
        and stale_ms > grace_ms
        and age_ms > grace_ms
        and conf > 0.0
    ):
        decay_frac = min(1.0, (age_ms - grace_ms) / max(1.0, stale_ms - grace_ms))
        conf *= 1.0 - 0.20 * decay_frac

    # NBBO size-imbalance confirmation / opposing-book damping on sub-certain fills
    if emo_side in ("BUY", "SELL") and 0.0 < conf < 1.0:
        imbal = compute_quote_imbalance(quote)
        same_skew = imbal if emo_side == "BUY" else -imbal
        if same_skew >= 0.35:
            conf = min(1.0, conf + 0.08)
            reason = f"{reason}+IMBAL"
        elif same_skew <= -0.45:
            conf *= 0.85
            reason = f"{reason}+OPP_BOOK"

    # Pre-trade quote stability: damp if NBBO flickered against trade side within 50ms
    if (
        prev_quote is not None
        and emo_side in ("BUY", "SELL")
        and 0.0 < conf < 1.0
        and 0 <= (quote.ts_ns - prev_quote.ts_ns) <= 50_000_000
        and prev_quote.bid > 0.0
        and prev_quote.ask > prev_quote.bid + _EPS
    ):
        prev_mid = (prev_quote.bid + prev_quote.ask) * 0.5
        if (emo_side == "BUY" and mid < prev_mid - _EPS) or (emo_side == "SELL" and mid > prev_mid + _EPS):
            conf *= 0.85
            reason = f"{reason}+FLICKER"

    # Tier 2B: ISO (condition 'F') boost when direction is established
    if is_iso and emo_side in ("BUY", "SELL"):
        conf = min(1.0, conf + 0.15)
        reason = f"{reason}+ISO"

    return ClassifiedPrint(
        ts_ns=trade.ts_ns,
        price=price,
        size=trade.size,
        exchange=trade.exchange,
        tape=trade.tape,
        conditions=trade.conditions,
        lr_side=lr_side,
        emo_side=emo_side,
        final_side=emo_side,
        conf=round(conf, 4),
        bid=bid,
        ask=ask,
        quote_age_ms=round(age_ms, 2),
        spread_bps=round(spread_bps, 2),
        stale=is_stale,
        iso=is_iso,
        reason=reason,
        late_report=False,
        retail_subpenny=is_retail,
    )


def classify_prints(
    trades: Iterable[RawTrade],
    quotes: list[RawQuote],
    stale_ms: float = 500.0,
    cluster_window_sec: float = 90.0,
    exclude_retail_subpenny: bool = True,
    *,
    quotes_sorted: bool = False,
    quote_ts: Optional[list[int]] = None,
    trades_sorted: bool = False,
) -> tuple[list[ClassifiedPrint], list[dict]]:
    """Classify a sequence of prints and group consecutive same-side prints into program clusters."""
    sorted_quotes = quotes if quotes_sorted else sorted(quotes, key=lambda q: q.ts_ns)
    q_ts = quote_ts if quote_ts is not None else [q.ts_ns for q in sorted_quotes]
    ordered_trades = trades if trades_sorted else sorted(trades, key=lambda x: x.ts_ns)

    classified: list[ClassifiedPrint] = []
    for t in ordered_trades:
        q, prev_q = match_quote_with_prev(sorted_quotes, q_ts, t.ts_ns)
        classified.append(classify_print(t, q, stale_ms=stale_ms, prev_quote=prev_q))

    clusters = cluster_prints(
        classified,
        window_sec=cluster_window_sec,
        exclude_retail_subpenny=exclude_retail_subpenny,
    )
    return classified, clusters


def cluster_prints(
    prints: list[ClassifiedPrint],
    window_sec: float = 90.0,
    exclude_retail_subpenny: bool = True,
) -> list[dict]:
    """Tier 2D: Group consecutive non-stale same-side prints within `window_sec` into program events."""
    window_ns = int(window_sec * 1_000_000_000)
    clusters: list[dict] = []
    cur_group: list[ClassifiedPrint] = []

    def _flush() -> None:
        if len(cur_group) >= 2:
            cid = len(clusters) + 1
            for item in cur_group:
                item.cluster_id = cid
            clusters.append(
                {
                    "cluster_id": cid,
                    "side": cur_group[0].final_side,
                    "print_count": len(cur_group),
                    "total_shares": sum(x.size for x in cur_group),
                    "total_notional": sum(x.price * x.size for x in cur_group),
                    "start_ts_ns": cur_group[0].ts_ns,
                    "end_ts_ns": cur_group[-1].ts_ns,
                }
            )

    for p in prints:
        if (
            p.stale
            or p.late_report
            or (exclude_retail_subpenny and p.retail_subpenny)
            or p.final_side not in ("BUY", "SELL")
        ):
            continue
        if (
            cur_group
            and cur_group[-1].final_side == p.final_side
            and (p.ts_ns - cur_group[-1].ts_ns) <= window_ns
        ):
            cur_group.append(p)
        else:
            _flush()
            cur_group = [p]
    _flush()
    return clusters


def compute_bvc_series(
    closes: list[float],
    opens: list[float],
    window: int = 20,
    times: Optional[list[int]] = None,
    max_gap_sec: Optional[int] = None,
    highs: Optional[list[float]] = None,
    lows: Optional[list[float]] = None,
) -> list[Optional[float]]:
    """Tier 1/2C: Bulk Volume Classification Φ(ΔP / σ) with Parkinson range-vol blending."""
    n = len(closes)
    if n == 0:
        return []
    dps: list[float] = []
    parkinson_vars: list[Optional[float]] = []
    has_hl = highs is not None and lows is not None and len(highs) == n and len(lows) == n
    four_ln2 = 4.0 * math.log(2.0)

    for i in range(n):
        if i == 0 or (
            times is not None
            and max_gap_sec is not None
            and (times[i] - times[i - 1]) > max_gap_sec
        ):
            dps.append(closes[i] - opens[i])
        else:
            dps.append(closes[i] - closes[i - 1])

        if has_hl and highs is not None and lows is not None and highs[i] > lows[i]:
            parkinson_vars.append(((highs[i] - lows[i]) ** 2) / four_ln2)
        else:
            parkinson_vars.append(None)

    alpha = 2.0 / (max(2, window) + 1.0)
    ewma_var: Optional[float] = None
    out: list[Optional[float]] = []
    for i in range(n):
        start = max(0, i - window + 1)
        hist = dps[start : i + 1]
        if len(hist) < 2:
            out.append(None)
            continue
        mean = sum(hist) / len(hist)
        sample_var = sum((x - mean) ** 2 for x in hist) / max(1, len(hist) - 1)
        cur_p_var = parkinson_vars[i]
        inst_var = 0.65 * sample_var + 0.35 * cur_p_var if cur_p_var is not None else sample_var
        if ewma_var is None or (
            times is not None
            and max_gap_sec is not None
            and i > 0
            and (times[i] - times[i - 1]) > max_gap_sec
        ):
            ewma_var = inst_var
        else:
            ewma_var = alpha * inst_var + (1.0 - alpha) * ewma_var
        std = math.sqrt(max(0.0, ewma_var))
        if std < 1e-8:
            out.append(0.5)
            continue
        tau = dps[i] / std
        out.append(round(norm_cdf(tau), 4))
    return out


def aggregate_bucket_classification(
    prints: list[ClassifiedPrint],
    bvc_buy_fraction: Optional[float] = None,
    exclude_retail_subpenny: bool = True,
) -> dict:
    """Aggregate classified prints into BUY/SELL/UNKNOWN shares and BVC-validated confidence."""
    if not prints:
        return {
            "side": None,
            "buy_pct": 0.0,
            "sell_pct": 0.0,
            "unk_pct": 0.0,
            "stale_count": 0,
            "late_count": 0,
            "retail_count": 0,
            "confidence": None,
            "bvc_agrees": None,
        }

    stale_count = sum(1 for p in prints if p.stale)
    late_count = sum(1 for p in prints if p.late_report)
    retail_count = sum(1 for p in prints if p.retail_subpenny)

    active = [
        p
        for p in prints
        if not p.stale and not (exclude_retail_subpenny and p.retail_subpenny)
    ]

    if not active:
        return {
            "side": "UNKNOWN",
            "buy_pct": 0.0,
            "sell_pct": 0.0,
            "unk_pct": 100.0,
            "stale_count": stale_count,
            "late_count": late_count,
            "retail_count": retail_count,
            "confidence": "LOW",
            "bvc_agrees": None,
        }

    buy_vol = sum(p.size for p in active if p.final_side == "BUY")
    sell_vol = sum(p.size for p in active if p.final_side == "SELL")
    unk_vol = sum(p.size for p in active if p.final_side == "UNKNOWN")
    total_vol = buy_vol + sell_vol + unk_vol

    if total_vol <= 0:
        return {
            "side": "UNKNOWN",
            "buy_pct": 0.0,
            "sell_pct": 0.0,
            "unk_pct": 100.0,
            "stale_count": stale_count,
            "late_count": late_count,
            "retail_count": retail_count,
            "confidence": "LOW",
            "bvc_agrees": None,
        }

    buy_pct = round((buy_vol / total_vol) * 100.0, 1)
    sell_pct = round((sell_vol / total_vol) * 100.0, 1)
    unk_pct = round(max(0.0, 100.0 - buy_pct - sell_pct), 1)

    known_vol = buy_vol + sell_vol
    known_ratio = known_vol / total_vol

    if known_vol <= 0 or known_ratio < 0.25:
        side = "UNKNOWN"
    else:
        buy_of_known = buy_vol / known_vol
        sell_of_known = sell_vol / known_vol
        if buy_of_known >= 0.60:
            side = "BUY"
        elif sell_of_known >= 0.60:
            side = "SELL"
        else:
            side = "MIXED"

    # Weighted mean confidence across known prints
    if known_vol > 0:
        mean_conf = sum(p.conf * p.size for p in active if p.final_side in ("BUY", "SELL")) / known_vol
    else:
        mean_conf = 0.0

    bvc_agrees: Optional[bool] = None
    if bvc_buy_fraction is not None and known_vol > 0 and known_ratio >= 0.25:
        lr_buy_ratio = buy_vol / known_vol
        diff = abs(bvc_buy_fraction - lr_buy_ratio)
        bvc_agrees = diff <= 0.15
        if diff <= 0.15 and mean_conf >= 0.55 and known_ratio >= 0.45:
            confidence = "HIGH"
        elif diff <= 0.30 and known_ratio >= 0.30:
            confidence = "MEDIUM"
        else:
            confidence = "LOW"
    else:
        if known_ratio >= 0.50 and mean_conf >= 0.60:
            confidence = "HIGH"
        elif known_ratio >= 0.30 and mean_conf >= 0.40:
            confidence = "MEDIUM"
        else:
            confidence = "LOW"

    return {
        "side": side,
        "buy_pct": buy_pct,
        "sell_pct": sell_pct,
        "unk_pct": unk_pct,
        "stale_count": stale_count,
        "late_count": late_count,
        "retail_count": retail_count,
        "confidence": confidence,
        "bvc_agrees": bvc_agrees,
    }

