"""Official FINRA RegSHO Daily Short Sale Volume ingestion & analytics."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import logging
import threading
import time
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

logger = logging.getLogger(__name__)
NY_TZ = ZoneInfo("America/New_York")

_FINRA_LOCK = threading.Lock()
_LAST_NETWORK_FAIL_AT: float = 0.0


def parse_finra_short_volume_text(text: str) -> list[tuple[str, float, float, float, str]]:
    """Parse pipe-delimited FINRA CNMSshvol file into (symbol, short_vol, exempt_vol, total_vol, market)."""
    out: list[tuple[str, float, float, float, str]] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("Date|"):
            continue
        parts = line.split("|")
        if len(parts) < 5:
            continue
        dt_str = parts[0].strip()
        if len(dt_str) != 8 or not dt_str.isdigit():
            continue
        sym = parts[1].strip().upper()
        if not sym:
            continue
        try:
            sv = float(parts[2])
            sev = float(parts[3])
            tv = float(parts[4])
        except ValueError:
            continue
        mkt = parts[5].strip() if len(parts) >= 6 else ""
        if tv > 0.0:
            out.append((sym, sv, sev, tv, mkt))
    return out


def _recent_trade_dates(max_weekdays: int = 8) -> list[date]:
    now_et = datetime.now(timezone.utc).astimezone(NY_TZ)
    cur = now_et.date()
    # FINRA daily short files are published evening ET (~18:30 ET)
    if now_et.weekday() < 5 and now_et.hour < 19:
        cur -= timedelta(days=1)
    dates: list[date] = []
    while len(dates) < max_weekdays:
        if cur.weekday() < 5:
            dates.append(cur)
        cur -= timedelta(days=1)
    return dates


def sync_recent_finra_short_volume(cache_store, max_days: int = 5) -> int:
    """Download and cache missing recent FINRA CNMSshvol daily files (at most once per date)."""
    global _LAST_NETWORK_FAIL_AT
    if cache_store is None:
        return 0
    if (time.monotonic() - _LAST_NETWORK_FAIL_AT) < 120.0:
        return 0

    candidates = _recent_trade_dates(max_weekdays=max_days + 3)
    with _FINRA_LOCK:
        needed: list[date] = []
        cached_count = 0
        for d in candidates:
            d_iso = d.isoformat()
            if cache_store.has_finra_short_date(d_iso):
                cached_count += 1
                if cached_count >= max_days:
                    break
                continue
            miss_key = f"finra_shvol_miss_{d_iso}"
            if cache_store.get_meta(miss_key, max_age_sec=3600):
                continue
            needed.append(d)
            if cached_count + len(needed) >= max_days:
                break

        if not needed:
            return 0

        synced = 0
        try:
            with httpx.Client(timeout=httpx.Timeout(4.0, connect=2.0), follow_redirects=True) as client:
                for d in needed:
                    d_compact = d.strftime("%Y%m%d")
                    d_iso = d.isoformat()
                    url = f"https://cdn.finra.org/equity/regsho/daily/CNMSshvol{d_compact}.txt"
                    res = client.get(url)
                    if res.status_code == 200 and res.text:
                        rows = parse_finra_short_volume_text(res.text)
                        if rows:
                            cache_store.upsert_finra_short_volume(d_iso, rows)
                            synced += 1
                            continue
                    if res.status_code in (403, 404):
                        cache_store.set_meta(f"finra_shvol_miss_{d_iso}", {"status": res.status_code})
        except Exception as exc:
            _LAST_NETWORK_FAIL_AT = time.monotonic()
            logger.debug("FINRA short volume sync skipped: %s", exc)
        return synced


def summarize_finra_short_volume(
    cache_store,
    symbol: str,
    days: int = 7,
    sync_remote: bool = True,
) -> dict[str, Any]:
    """Return latest FINRA TRF daily short volume ratio, exempt share, and multi-day trend."""
    sym = symbol.upper().strip()
    if cache_store is None:
        return {
            "latest_date": None,
            "short_volume": None,
            "short_exempt_volume": None,
            "total_volume": None,
            "short_vol_pct": None,
            "short_exempt_pct": None,
            "avg_5d_short_pct": None,
            "trend": "UNAVAILABLE",
            "history": [],
            "source": "unavailable",
        }

    existing = cache_store.get_finra_short_volume(sym, limit=max(days, 7))
    if sync_remote:
        latest_expected = _recent_trade_dates(max_weekdays=1)[0].isoformat()
        if len(existing) < 2 or not cache_store.has_finra_short_date(latest_expected):
            sync_recent_finra_short_volume(cache_store, max_days=min(days, 5))
            existing = cache_store.get_finra_short_volume(sym, limit=max(days, 7))

    if not existing:
        return {
            "latest_date": None,
            "short_volume": None,
            "short_exempt_volume": None,
            "total_volume": None,
            "short_vol_pct": None,
            "short_exempt_pct": None,
            "avg_5d_short_pct": None,
            "trend": "UNAVAILABLE",
            "history": [],
            "source": "unavailable",
        }

    # existing is ordered DESC by trade_date
    latest = existing[0]
    tv = float(latest["total_volume"] or 0.0)
    sv = float(latest["short_volume"] or 0.0)
    sev = float(latest["short_exempt_volume"] or 0.0)
    latest_pct = round((sv / tv) * 100.0, 2) if tv > 0 else None
    exempt_pct = round((sev / tv) * 100.0, 3) if tv > 0 else None

    history_asc = []
    pcts: list[float] = []
    for row in reversed(existing):
        r_tv = float(row["total_volume"] or 0.0)
        r_sv = float(row["short_volume"] or 0.0)
        r_sev = float(row["short_exempt_volume"] or 0.0)
        r_pct = round((r_sv / r_tv) * 100.0, 2) if r_tv > 0 else 0.0
        pcts.append(r_pct)
        history_asc.append(
            {
                "trade_date": row["trade_date"],
                "short_volume": round(r_sv, 2),
                "short_exempt_volume": round(r_sev, 2),
                "total_volume": round(r_tv, 2),
                "short_vol_pct": r_pct,
            }
        )

    tail5 = pcts[-5:]
    avg_5d = round(sum(tail5) / len(tail5), 2) if tail5 else None

    trend = classify_short_trend(latest_pct, exempt_pct, avg_5d)

    return {
        "latest_date": latest["trade_date"],
        "short_volume": round(sv, 2),
        "short_exempt_volume": round(sev, 2),
        "total_volume": round(tv, 2),
        "short_vol_pct": latest_pct,
        "short_exempt_pct": exempt_pct,
        "avg_5d_short_pct": avg_5d,
        "trend": trend,
        "history": history_asc,
        "source": "finra_regsho",
    }


def classify_short_trend(
    latest_pct: Optional[float],
    exempt_pct: Optional[float],
    avg_5d: Optional[float],
) -> str:
    """Classify RegSHO short volume ratio & short-exempt pressure vs 5-day baseline."""
    if latest_pct is None:
        return "UNAVAILABLE"
    if exempt_pct is not None and exempt_pct >= 0.50:
        return "ELEVATED_EXEMPT"
    if latest_pct >= 55.0:
        return "HIGH_SHORT_FLOW"
    if avg_5d is not None and latest_pct >= avg_5d + 5.0:
        return "RISING_SHORT"
    if avg_5d is not None and latest_pct <= avg_5d - 5.0:
        return "COVERING_DROP"
    return "BALANCED"
