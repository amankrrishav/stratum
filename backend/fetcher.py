"""Streaming Alpaca Delayed SIP fetcher with rate-limit protection and SQLite caching."""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time as dt_time, timedelta, timezone
from typing import Callable, Iterable, Optional
from zoneinfo import ZoneInfo

import httpx

from alpaca.data.enums import Adjustment, DataFeed
from alpaca.data.historical import StockHistoricalDataClient
from alpaca.data.requests import StockBarsRequest
from alpaca.data.timeframe import TimeFrame
from alpaca.trading.client import TradingClient
from alpaca.trading.enums import AssetClass, AssetStatus
from alpaca.trading.requests import GetAssetsRequest

from backend.cache import CacheStore
from backend.classifier import is_retail_subpenny
from backend.config import (
    BASE_EXCLUDED_CONDITIONS,
    DEFAULT_TICKERS,
    ISO_CONDITION_CODE,
    OFF_EXCHANGE_CODE,
    Settings,
    VERIFIED_EXCHANGES,
    non_timely_reason,
)
from backend.models import RawQuote, RawTrade

logger = logging.getLogger(__name__)
NY_TZ = ZoneInfo("America/New_York")
US_LISTED_EXCHANGES: frozenset[str] = frozenset({"NASDAQ", "NYSE", "ARCA", "AMEX", "BATS", "TXSE"})

MACRO_BENCHMARKS: tuple[dict[str, str], ...] = (
    {"id": "SPX", "label": "S&P 500", "symbol": "^GSPC", "proxy_symbol": "SPY", "unit": ""},
    {"id": "NDX", "label": "NASDAQ 100", "symbol": "^NDX", "proxy_symbol": "QQQ", "unit": ""},
    {"id": "RUT", "label": "RUSSELL 2000", "symbol": "^RUT", "proxy_symbol": "IWM", "unit": ""},
    {"id": "VIX", "label": "VIX", "symbol": "^VIX", "proxy_symbol": "VIXY", "unit": ""},
    {"id": "US10Y", "label": "US 10Y", "symbol": "^TNX", "proxy_symbol": "IEF", "unit": "%"},
)


def _extract_yahoo_prev_close(res: dict, meta: dict) -> Optional[float]:
    """Resolve true prior-session close using date-aligned Yahoo daily bars before fallback."""
    tz_name = meta.get("exchangeTimezoneName") or "America/New_York"
    try:
        exch_tz = ZoneInfo(tz_name)
    except Exception:
        exch_tz = NY_TZ

    timestamps = res.get("timestamp") or []
    closes_raw = ((res.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    pairs = [
        (int(ts), float(c))
        for ts, c in zip(timestamps, closes_raw)
        if ts is not None and c is not None
    ]

    prev_close: Optional[float] = None
    mkt_ts = meta.get("regularMarketTime")
    if pairs:
        if mkt_ts is not None:
            mkt_date = datetime.fromtimestamp(int(mkt_ts), tz=exch_tz).date()
            last_bar_date = datetime.fromtimestamp(pairs[-1][0], tz=exch_tz).date()
            if last_bar_date == mkt_date:
                prev_close = pairs[-2][1] if len(pairs) >= 2 else None
            elif last_bar_date < mkt_date:
                prev_close = pairs[-1][1]
        elif len(pairs) >= 2:
            prev_close = pairs[-2][1]

    if prev_close is None:
        fallback_prev = meta.get("previousClose") if meta.get("previousClose") is not None else meta.get("chartPreviousClose")
        prev_close = float(fallback_prev) if fallback_prev is not None else None
    return prev_close


def parse_yahoo_macro_quote(spec: dict[str, str], payload: dict) -> Optional[dict]:
    """Extract latest price and true 1-session prior close from Yahoo v8 5d chart JSON."""
    results = (payload.get("chart") or {}).get("result") or []
    if not results:
        return None
    res = results[0]
    meta = res.get("meta") or {}
    raw_price = meta.get("regularMarketPrice")
    if raw_price is None:
        return None
    price = float(raw_price)
    mkt_ts = meta.get("regularMarketTime")
    prev_close = _extract_yahoo_prev_close(res, meta)

    change = round(price - prev_close, 4) if prev_close is not None else None
    change_pct = (
        round(((price - prev_close) / prev_close) * 100.0, 2)
        if prev_close is not None and abs(prev_close) > 1e-9
        else None
    )
    return {
        "id": spec["id"],
        "label": spec["label"],
        "symbol": spec["symbol"],
        "proxy_symbol": spec["proxy_symbol"],
        "price": round(price, 4 if spec["unit"] == "%" else 2),
        "prev_close": round(prev_close, 4) if prev_close is not None else None,
        "change": change,
        "change_pct": change_pct,
        "unit": spec["unit"],
        "as_of": int(mkt_ts) if mkt_ts is not None else int(time.time()),
    }


def parse_ts_ns(value: str | datetime) -> int:
    """Convert an RFC3339 timestamp string (with up to 9 fractional digits) or datetime to UTC ns."""
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        sec = int(dt.timestamp())
        return sec * 1_000_000_000 + dt.microsecond * 1_000

    s = value.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    # Extract sub-microsecond nanosecond tail if present (e.g. .482910321+00:00)
    extra_ns = 0
    dot_idx = s.find(".")
    if dot_idx != -1:
        tz_idx = max(s.find("+", dot_idx), s.find("-", dot_idx))
        frac = s[dot_idx + 1 : tz_idx] if tz_idx != -1 else s[dot_idx + 1 :]
        if len(frac) > 6:
            extra_ns = int(frac[6:9].ljust(3, "0"))
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    # Use integer calendar seconds + microsecond + sub-microsecond ns to avoid float precision drift
    epoch_sec = int((dt - datetime(1970, 1, 1, tzinfo=timezone.utc)).total_seconds())
    return epoch_sec * 1_000_000_000 + dt.microsecond * 1_000 + extra_ns


def ns_to_iso(ts_ns: int) -> str:
    sec, rem_ns = divmod(ts_ns, 1_000_000_000)
    ms = rem_ns // 1_000_000
    dt = datetime.fromtimestamp(sec, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S") + f".{ms:03d}Z"


def ns_to_rfc3339(ts_ns: int) -> str:
    sec, rem_ns = divmod(ts_ns, 1_000_000_000)
    dt = datetime.fromtimestamp(sec, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S") + f".{rem_ns:09d}Z"


class RateLimiter:
    """Thread-safe sliding-window rate limiter (default 180 calls / 60s)."""

    def __init__(self, max_rpm: int = 180) -> None:
        self.max_rpm = max_rpm
        self._calls: deque[float] = deque()
        self._lock = threading.Lock()

    def _prune(self, now: float) -> None:
        cutoff = now - 60.0
        while self._calls and self._calls[0] < cutoff:
            self._calls.popleft()

    def used_last_minute(self) -> int:
        with self._lock:
            self._prune(time.monotonic())
            return len(self._calls)

    def remaining_rpm(self) -> int:
        return max(0, self.max_rpm - self.used_last_minute())

    def acquire(self) -> None:
        while True:
            with self._lock:
                now = time.monotonic()
                self._prune(now)
                if len(self._calls) < self.max_rpm:
                    self._calls.append(now)
                    return
                sleep_for = 60.0 - (now - self._calls[0]) + 0.05
            time.sleep(max(0.05, sleep_for))


def recent_weekdays(count: int, ref_utc: Optional[datetime] = None) -> list[date]:
    """Return up to `count` recent weekday dates (America/New_York), newest first."""
    now_et = (ref_utc or datetime.now(timezone.utc)).astimezone(NY_TZ)
    # Before 09:46 ET on a weekday, today has no delayed_sip regular-session data yet
    cur = now_et.date()
    if now_et.weekday() < 5 and now_et.time() < dt_time(9, 46):
        cur -= timedelta(days=1)
    dates: list[date] = []
    while len(dates) < count:
        if cur.weekday() < 5:
            dates.append(cur)
        cur -= timedelta(days=1)
    return dates


def session_bounds_utc(trading_day: date, feed: str, buffer_minutes: int = 16) -> tuple[datetime, datetime] | None:
    """Return UTC [start, end] for regular session (09:30-16:00 ET), clamped for delayed_sip."""
    start_et = datetime.combine(trading_day, dt_time(9, 30), tzinfo=NY_TZ)
    end_et = datetime.combine(trading_day, dt_time(16, 0), tzinfo=NY_TZ)
    start_utc = start_et.astimezone(timezone.utc)
    end_utc = end_et.astimezone(timezone.utc)

    if feed == DataFeed.DELAYED_SIP.value:
        safe_end = datetime.now(timezone.utc) - timedelta(minutes=buffer_minutes)
        if safe_end <= start_utc:
            return None
        end_utc = min(end_utc, safe_end)
    return start_utc, end_utc


class AlpacaFetcher:
    """Streams Alpaca trades, targeted NBBO quotes, and daily bars into CacheStore."""

    def __init__(self, settings: Settings, cache: CacheStore) -> None:
        self.settings = settings
        self.cache = cache
        self.limiter = RateLimiter(max_rpm=settings.rate_limit_rpm)
        self._client: Optional[StockHistoricalDataClient] = None
        if settings.has_alpaca_keys:
            self._client = StockHistoricalDataClient(
                api_key=settings.alpaca_api_key,
                secret_key=settings.alpaca_secret_key,
            )
            session = getattr(self._client, "_session", None)
            if session is not None and hasattr(session, "request"):
                _orig_req = session.request

                def _timed_request(method, url, **kwargs):
                    kwargs.setdefault("timeout", (6, 18))
                    return _orig_req(method, url, **kwargs)

                session.request = _timed_request
        self._fetch_lock = threading.Lock()
        self._assets_lock = threading.Lock()
        self._active_bg: set[str] = set()
        self._bg_lock = threading.Lock()
        self._scanner_lock = threading.Lock()
        self._scanner_running = False
        self._scanner_current = ""
        self._scanner_remaining: list[str] = []
        self._scanner_completed: list[str] = []
        self._priority_symbol = ""
        self._symbol_messages: dict[str, str] = {}
        self._last_error: dict[str, tuple[float, str]] = {}
        self._daily_seeded_at: dict[str, float] = {}
        self._intraday_seeded_at: dict[str, float] = {}
        self.fetch_in_progress = False
        self.fetch_symbol = ""
        self.fetch_message = ""
        self._probed_prints: OrderedDict[tuple[str, int], None] = OrderedDict()
        self._probed_lock = threading.Lock()
        self._macro_lock = threading.Lock()
        self._macro_cache: Optional[tuple[float, dict]] = None
        self._profile_lock = threading.Lock()
        self._profile_cache: dict[str, tuple[float, dict]] = {}

    def get_fetch_status(self, symbol: str) -> tuple[bool, str]:
        """Return (fetch_in_progress, status_message) accurately even while queued or after error."""
        sym = symbol.upper().strip()
        if self.fetch_in_progress and (self.fetch_symbol == sym or not self.fetch_symbol):
            return True, self.fetch_message or f"Streaming {sym}…"
        with self._bg_lock:
            is_queued = sym in self._active_bg
            queued_msg = self._symbol_messages.get(sym, "")
        if is_queued:
            if self.fetch_in_progress and self.fetch_symbol:
                return True, f"Queued {sym} behind {self.fetch_symbol}…"
            return True, queued_msg or f"Starting {sym} background stream…"
        err = self._last_error.get(sym)
        if err and (time.monotonic() - err[0]) < 120.0:
            return False, err[1]
        return False, ""

    def _is_probed(self, symbol: str, ts_ns: int) -> bool:
        key = (symbol, ts_ns)
        with self._probed_lock:
            if key not in self._probed_prints:
                return False
            self._probed_prints.move_to_end(key)
            return True

    def _mark_probed(self, symbol: str, ts_ns: int) -> None:
        key = (symbol, ts_ns)
        with self._probed_lock:
            if key in self._probed_prints:
                self._probed_prints.move_to_end(key)
                return
            if len(self._probed_prints) >= 50_000:
                self._probed_prints.popitem(last=False)
            self._probed_prints[key] = None

    def _is_trading_day_fresh(self, symbol: str, trading_day: date) -> bool:
        now_et_date = datetime.now(timezone.utc).astimezone(NY_TZ).date()
        age_days = (now_et_date - trading_day).days
        ttl_sec = self.settings.cache_ttl_days * 86400
        effective_ttl = 300 if age_days <= 0 else (ttl_sec if age_days == 1 else 86400 * 365)
        close_utc = datetime.combine(trading_day, dt_time(16, 0), tzinfo=NY_TZ).astimezone(timezone.utc)
        sealed_after_ts = int(close_utc.timestamp()) + (self.settings.delayed_sip_buffer_minutes + 1) * 60
        return self.cache.is_date_fresh(
            symbol,
            trading_day.isoformat(),
            effective_ttl,
            include_holidays=True,
            sealed_after_ts=sealed_after_ts,
        )

    def needs_latest_day_refresh(self, symbol: str) -> bool:
        """True when the most recent expected trading session hasn't been fetched or isn't sealed yet."""
        if not self.is_configured:
            return False
        latest_day = recent_weekdays(1)[0]
        return not self._is_trading_day_fresh(symbol, latest_day)

    @property
    def is_configured(self) -> bool:
        return self._client is not None

    @property
    def rest_feed(self) -> str:
        """Historical REST v2 /stocks/{bars,trades,quotes} expects 'sip' (with 16m delay clamp for free tier)."""
        if self.settings.alpaca_feed == DataFeed.DELAYED_SIP.value:
            return DataFeed.SIP.value
        return self.settings.alpaca_feed

    def _api_get(self, path: str, params: dict) -> dict:
        if self._client is None:
            raise RuntimeError("Alpaca API credentials are not configured.")
        self.limiter.acquire()
        return self._client.get(path=path, data=params)

    # ── Verification: Exchanges & Tape-Aware Conditions (Tier 3B) ──────────────

    def get_exchange_table(self) -> dict[str, str]:
        cached = self.cache.get_meta("exchanges")
        if cached:
            return cached
        if not self.is_configured:
            return dict(VERIFIED_EXCHANGES)
        try:
            raw = self._api_get("/stocks/meta/exchanges", {})
            if isinstance(raw, dict) and raw.get(OFF_EXCHANGE_CODE):
                self.cache.set_meta("exchanges", raw)
                return raw
        except Exception as exc:
            logger.warning("Failed to fetch Alpaca exchanges meta, using verified fallback: %s", exc)
        return dict(VERIFIED_EXCHANGES)

    def get_excluded_conditions_by_tape(self) -> dict[str, set[str]]:
        """Return tape-specific excluded condition code sets (Tier 3B)."""
        result: dict[str, set[str]] = {t: set(BASE_EXCLUDED_CONDITIONS) for t in ("A", "B", "C", "")}
        if not self.is_configured:
            return result

        keywords = ("odd lot", "extended", "derivatively", "official close", "official open", "contingent")
        for tape in ("A", "B", "C"):
            meta_key = f"conditions_trade_{tape}"
            mapping = self.cache.get_meta(meta_key)
            if mapping is None:
                try:
                    mapping = self._api_get("/stocks/meta/conditions/trade", {"tape": tape})
                    if isinstance(mapping, dict):
                        self.cache.set_meta(meta_key, mapping)
                except Exception as exc:
                    logger.warning("Condition metadata fetch failed for tape %s: %s", tape, exc)
                    mapping = {}
            if isinstance(mapping, dict):
                for code, desc in mapping.items():
                    if code == ISO_CONDITION_CODE:
                        continue
                    desc_l = str(desc).lower()
                    if any(k in desc_l for k in keywords):
                        result[tape].add(code)
        return result

    # ── Daily Bars (fast long-range OHLCV for 1d/1w/1M/1Y) ─────────────────────

    def fetch_daily_bars(self, symbol: str, calendar_days: int = 1100) -> int:
        if not self.is_configured or self._client is None:
            return 0
        now_utc = datetime.now(timezone.utc)
        end_utc = now_utc - timedelta(minutes=self.settings.delayed_sip_buffer_minutes)
        start_utc = end_utc - timedelta(days=calendar_days)

        self.limiter.acquire()
        req = StockBarsRequest(
            symbol_or_symbols=symbol,
            start=start_utc,
            end=end_utc,
            timeframe=TimeFrame.Day,
            adjustment=Adjustment.SPLIT,
            feed=DataFeed(self.rest_feed),
        )
        bar_set = self._client.get_stock_bars(req)
        raw_bars = bar_set.data.get(symbol, [])
        formatted = [
            {
                "ts": int(b.timestamp.timestamp()),
                "open": float(b.open),
                "high": float(b.high),
                "low": float(b.low),
                "close": float(b.close),
                "volume": float(b.volume),
                "trade_count": int(b.trade_count or 0),
                "vwap": float(b.vwap or 0.0),
            }
            for b in raw_bars
        ]
        inserted = self.cache.upsert_daily_bars(symbol, formatted)
        self._daily_seeded_at[symbol.upper().strip()] = time.monotonic()
        return inserted

    def fetch_intraday_bars(self, symbol: str, calendar_days: int = 7) -> int:
        """Fast 1-call intraday 1m price bar seed so charts render in <0.5s while ticks stream."""
        if not self.is_configured or self._client is None:
            return 0
        now_utc = datetime.now(timezone.utc)
        end_utc = now_utc - timedelta(minutes=self.settings.delayed_sip_buffer_minutes)
        start_utc = end_utc - timedelta(days=calendar_days)

        self.limiter.acquire()
        req = StockBarsRequest(
            symbol_or_symbols=symbol,
            start=start_utc,
            end=end_utc,
            timeframe=TimeFrame.Minute,
            adjustment=Adjustment.SPLIT,
            feed=DataFeed(self.rest_feed),
        )
        bar_set = self._client.get_stock_bars(req)
        raw_bars = bar_set.data.get(symbol, [])
        formatted = []
        for b in raw_bars:
            dt_et = b.timestamp.astimezone(NY_TZ)
            mins = dt_et.hour * 60 + dt_et.minute
            if 4 * 60 <= mins < 20 * 60:
                ts_sec = int(b.timestamp.timestamp())
                formatted.append(
                    {
                        "ts_min": ts_sec - (ts_sec % 60),
                        "open": float(b.open),
                        "high": float(b.high),
                        "low": float(b.low),
                        "close": float(b.close),
                        "volume": float(b.volume),
                    }
                )
        inserted = self.cache.upsert_intraday_bars(symbol, formatted)
        self._intraday_seeded_at[symbol.upper().strip()] = time.monotonic()
        return inserted

    # ── Streaming Day Trade Ingestion ──────────────────────────────────────────

    def fetch_trading_day_trades(
        self,
        symbol: str,
        trading_day: date,
        force: bool = False,
        progress_cb: Optional[Callable[[str], None]] = None,
        should_abort: Optional[Callable[[], bool]] = None,
    ) -> dict:
        """Stream 1 trading day of SIP trades page-by-page without loading all trades into RAM."""
        day_str = trading_day.isoformat()
        now_et_date = datetime.now(timezone.utc).astimezone(NY_TZ).date()
        age_days = (now_et_date - trading_day).days
        if not force and self._is_trading_day_fresh(symbol, trading_day):
            return {"date": day_str, "cached": True, "pages": 0, "total_trades": 0, "oex_stored": 0}

        bounds = session_bounds_utc(
            trading_day,
            self.settings.alpaca_feed,
            self.settings.delayed_sip_buffer_minutes,
        )
        if bounds is None:
            return {"date": day_str, "cached": False, "pages": 0, "total_trades": 0, "oex_stored": 0}

        start_utc, end_utc = bounds
        if force:
            self.cache.clear_symbol_day(symbol, int(start_utc.timestamp()), int(end_utc.timestamp()) + 1)

        excluded_by_tape = self.get_excluded_conditions_by_tape()

        minute_aggs: dict[int, dict] = {}
        sub_oex_aggs: dict[int, dict[str, float]] = {}
        prev_lit_price: Optional[float] = None
        pending_oex: list[RawTrade] = []

        page_token: Optional[str] = None
        pages = 0
        total_trades = 0
        oex_stored = 0

        base_params = {
            "symbols": symbol,
            "start": start_utc.isoformat(),
            "end": end_utc.isoformat(),
            "limit": 10_000,
            "sort": "asc",
            "feed": self.rest_feed,
        }

        while True:
            if should_abort and should_abort():
                return {
                    "date": day_str,
                    "cached": False,
                    "pages": pages,
                    "total_trades": 0,
                    "oex_stored": 0,
                    "aborted": True,
                }
            params = dict(base_params)
            if page_token:
                params["page_token"] = page_token

            resp = self._api_get("/stocks/trades", params)
            pages += 1
            raw_list = (resp.get("trades") or {}).get(symbol) or []
            if not raw_list and pages == 1:
                # Market holiday or no prints; seal once past close + buffer even if checked same day
                sealed_at = (
                    datetime.combine(trading_day, dt_time(16, 0), tzinfo=NY_TZ).astimezone(timezone.utc)
                    + timedelta(minutes=self.settings.delayed_sip_buffer_minutes)
                )
                if age_days >= 1 or datetime.now(timezone.utc) >= sealed_at:
                    self.cache.log_fetch(symbol, day_str, 1, 0, 0, status="holiday_or_empty")
                return {"date": day_str, "cached": False, "pages": 1, "total_trades": 0, "oex_stored": 0}

            page_oex_buffer: list[RawTrade] = []
            for item in raw_list:
                tape = item.get("z") or ""
                conds = tuple(item.get("c") or ())
                price = float(item["p"])
                size = float(item["s"])
                exch = item.get("x") or ""
                ts_ns = parse_ts_ns(item["t"])
                ts_sec = ts_ns // 1_000_000_000
                ts_min = ts_sec - (ts_sec % 60)
                is_oex = exch == OFF_EXCHANGE_CODE

                excluded_set = excluded_by_tape.get(tape, BASE_EXCLUDED_CONDITIONS)
                if any(c in excluded_set for c in conds):
                    if is_oex:
                        sub = sub_oex_aggs.setdefault(ts_min, {"oddlot_oex_vol": 0.0, "ext_oex_vol": 0.0})
                        if "I" in conds:
                            sub["oddlot_oex_vol"] += size
                            # Capture high-dollar institutional odd-lot algo clips ($50k+) without inflating share total
                            if (price * size) >= self.settings.store_min_notional:
                                page_oex_buffer.append(
                                    RawTrade(
                                        ts_ns=ts_ns,
                                        price=price,
                                        size=size,
                                        exchange=exch,
                                        conditions=conds,
                                        tape=tape,
                                        prev_price=prev_lit_price,
                                        next_price=None,
                                        trade_id=int(item.get("i") or 0),
                                    )
                                )
                        if "T" in conds or "U" in conds:
                            sub["ext_oex_vol"] += size
                    continue

                total_trades += 1
                timely = non_timely_reason(tape, conds) is None
                is_timely_lit = timely and not is_oex and not is_retail_subpenny(price)

                # Strictly timely lit-exchange prints advance prev/next tick anchors (never dark/sub-penny prints)
                if is_timely_lit and pending_oex:
                    for po in pending_oex:
                        po.next_price = price
                        page_oex_buffer.append(po)
                    pending_oex.clear()

                # Update 1-minute bucket streaming aggregate
                agg = minute_aggs.get(ts_min)
                if agg is None:
                    sub = sub_oex_aggs.get(ts_min, {})
                    minute_aggs[ts_min] = {
                        "ts_min": ts_min,
                        "open": price,
                        "high": price,
                        "low": price,
                        "close": price,
                        "total_vol": size,
                        "oex_vol": size if is_oex else 0.0,
                        "oex_count": 1 if is_oex else 0,
                        "total_count": 1,
                        "vwap_num": price * size,
                        "oddlot_oex_vol": float(sub.get("oddlot_oex_vol", 0.0)),
                        "ext_oex_vol": float(sub.get("ext_oex_vol", 0.0)),
                    }
                else:
                    if price > agg["high"]:
                        agg["high"] = price
                    if price < agg["low"]:
                        agg["low"] = price
                    agg["close"] = price
                    agg["total_vol"] += size
                    agg["total_count"] += 1
                    agg["vwap_num"] += price * size
                    if is_oex:
                        agg["oex_vol"] += size
                        agg["oex_count"] += 1
                    if ts_min in sub_oex_aggs:
                        agg["oddlot_oex_vol"] = sub_oex_aggs[ts_min]["oddlot_oex_vol"]
                        agg["ext_oex_vol"] = sub_oex_aggs[ts_min]["ext_oex_vol"]

                # Retain qualifying FINRA 'D' prints for side classification & slider re-tuning
                if is_oex and (
                    size >= self.settings.store_min_shares
                    or (price * size) >= self.settings.store_min_notional
                ):
                    rt = RawTrade(
                        ts_ns=ts_ns,
                        price=price,
                        size=size,
                        exchange=exch,
                        conditions=conds,
                        tape=tape,
                        prev_price=prev_lit_price if timely else None,
                        next_price=None,
                        trade_id=int(item.get("i") or 0),
                    )
                    if timely:
                        pending_oex.append(rt)
                    else:
                        page_oex_buffer.append(rt)

                if is_timely_lit:
                    prev_lit_price = price

            if page_oex_buffer:
                oex_stored += self.cache.insert_oex_prints(symbol, page_oex_buffer)

            for m_key, sub in sub_oex_aggs.items():
                if m_key in minute_aggs:
                    minute_aggs[m_key]["oddlot_oex_vol"] = sub["oddlot_oex_vol"]
                    minute_aggs[m_key]["ext_oex_vol"] = sub["ext_oex_vol"]

            if pages == 1 or pages % 2 == 0:
                if minute_aggs:
                    self.cache.upsert_minute_buckets(symbol, minute_aggs.values())
                if progress_cb:
                    progress_cb(f"Streaming {symbol} {day_str}: {total_trades:,} trades ({pages}p)")

            page_token = resp.get("next_page_token")
            if not page_token:
                break

        if pending_oex:
            oex_stored += self.cache.insert_oex_prints(symbol, pending_oex)

        self.cache.upsert_minute_buckets(symbol, minute_aggs.values())
        self.cache.log_fetch(symbol, day_str, pages, total_trades, oex_stored, status="ok")
        return {
            "date": day_str,
            "cached": False,
            "pages": pages,
            "total_trades": total_trades,
            "oex_stored": oex_stored,
        }

    # ── Targeted NBBO Quote Enrichment ─────────────────────────────────────────

    def ensure_quotes_for_prints(
        self,
        symbol: str,
        prints: list[RawTrade],
        max_api_calls: int = 35,
    ) -> int:
        """Fetch preceding NBBO quotes for OEX prints using clustered small windows."""
        if not prints or not self.is_configured:
            return 0

        # Check which prints haven't been probed yet and need NBBO matching (skip late/avg-price prints)
        lookback_check_ns = 5_000_000_000
        missing: list[RawTrade] = []
        for t in prints:
            if non_timely_reason(t.tape, t.conditions) is not None:
                continue
            if self._is_probed(symbol, t.ts_ns):
                continue
            q = self.cache.get_latest_quote_before(symbol, t.ts_ns, lookback_check_ns)
            if q is None:
                missing.append(t)
            else:
                self._mark_probed(symbol, t.ts_ns)

        if not missing:
            return 0

        # Cluster close prints (<= 3s gap, <= 5s span), then enrich highest-notional clusters first
        missing.sort(key=lambda t: t.ts_ns)
        clusters: list[tuple[int, int, float]] = []
        c_start = missing[0].ts_ns
        c_end = missing[0].ts_ns
        c_max_notional = missing[0].price * missing[0].size
        for t in missing[1:]:
            t_notional = t.price * t.size
            if (t.ts_ns - c_end) <= 3_000_000_000 and (t.ts_ns - c_start) <= 5_000_000_000:
                c_end = t.ts_ns
                if t_notional > c_max_notional:
                    c_max_notional = t_notional
            else:
                clusters.append((c_start, c_end, c_max_notional))
                c_start = t.ts_ns
                c_end = t.ts_ns
                c_max_notional = t_notional
        clusters.append((c_start, c_end, c_max_notional))
        clusters.sort(key=lambda item: item[2], reverse=True)

        api_calls = 0
        for win_start_ns, win_end_ns, _ in clusters:
            if api_calls >= max_api_calls:
                break
            q_start_ns = win_start_ns - 2_000_000_000
            raw_quotes: list[dict] = []
            q_token: Optional[str] = None
            cluster_pages = 0

            while api_calls < max_api_calls and cluster_pages < 4:
                params = {
                    "symbols": symbol,
                    "start": ns_to_rfc3339(q_start_ns),
                    "end": ns_to_rfc3339(win_end_ns),
                    "limit": 10_000,
                    "sort": "asc",
                    "feed": self.rest_feed,
                }
                if q_token:
                    params["page_token"] = q_token
                resp = self._api_get("/stocks/quotes", params)
                api_calls += 1
                cluster_pages += 1
                page_quotes = (resp.get("quotes") or {}).get(symbol) or []
                raw_quotes.extend(page_quotes)
                q_token = resp.get("next_page_token")
                if not q_token:
                    break

            truncated = bool(q_token)
            fallback_ran = False
            if not raw_quotes and api_calls < max_api_calls:
                # Fallback: grab most recent quote up to 5 minutes prior (marks STALE accurately)
                fallback_ran = True
                fb_params = {
                    "symbols": symbol,
                    "start": ns_to_rfc3339(win_start_ns - 300_000_000_000),
                    "end": ns_to_rfc3339(win_end_ns),
                    "limit": 1,
                    "sort": "desc",
                    "feed": self.rest_feed,
                }
                fb_resp = self._api_get("/stocks/quotes", fb_params)
                api_calls += 1
                raw_quotes = (fb_resp.get("quotes") or {}).get(symbol) or []

            parsed = [
                RawQuote(
                    ts_ns=parse_ts_ns(q["t"]),
                    bid=float(q["bp"]),
                    ask=float(q["ap"]),
                    bid_sz=float(q["bs"]),
                    ask_sz=float(q["as"]),
                    bid_exch=q.get("bx") or "",
                    ask_exch=q.get("ax") or "",
                )
                for q in raw_quotes
            ]
            if parsed:
                self.cache.upsert_quotes(symbol, parsed)
            if not truncated:
                if raw_quotes or fallback_ran:
                    for t in missing:
                        if win_start_ns <= t.ts_ns <= win_end_ns:
                            self._mark_probed(symbol, t.ts_ns)
            elif parsed:
                # Pagination stopped early: only mark prints covered up to last fetched quote ts
                max_q_ts = max(q.ts_ns for q in parsed)
                for t in missing:
                    if win_start_ns <= t.ts_ns <= min(win_end_ns, max_q_ts):
                        self._mark_probed(symbol, t.ts_ns)

        return api_calls

    # ── Orchestrated Multi-Day Fetch ───────────────────────────────────────────

    def fetch_recent_days(
        self,
        symbol: str,
        days: int = 1,
        force: bool = False,
        skip_bars_if_recent: bool = False,
        is_bg_auto: bool = False,
    ) -> dict:
        """Fetch daily bars + tick-level trades for `days` recent active trading days."""
        symbol = symbol.upper().strip()
        with self._fetch_lock:
            self.fetch_in_progress = True
            self.fetch_symbol = symbol
            self.fetch_message = f"Fetching {symbol}..."
            self._last_error.pop(symbol, None)
            try:
                if is_bg_auto and self._priority_symbol and self._priority_symbol != symbol:
                    return {
                        "symbol": symbol,
                        "dates_fetched": [],
                        "trades_processed": 0,
                        "oex_prints_stored": 0,
                        "api_calls_used": self.limiter.used_last_minute(),
                        "preempted": True,
                    }

                self.verify_meta_once()
                now_mono = time.monotonic()
                if force or not (
                    skip_bars_if_recent and (now_mono - self._daily_seeded_at.get(symbol, -1e9)) < 120.0
                ):
                    self.fetch_daily_bars(symbol, calendar_days=1100)
                if force or not (
                    skip_bars_if_recent and (now_mono - self._intraday_seeded_at.get(symbol, -1e9)) < 60.0
                ):
                    self.fetch_intraday_bars(symbol, calendar_days=7)

                candidates = recent_weekdays(days + 6)
                fetched_dates: list[str] = []
                total_trades = 0
                oex_stored = 0

                def _should_abort() -> bool:
                    return bool(is_bg_auto and self._priority_symbol and self._priority_symbol != symbol)

                was_preempted = False
                for d in candidates:
                    if len(fetched_dates) >= days:
                        break
                    if _should_abort():
                        was_preempted = True
                        break
                    res = self.fetch_trading_day_trades(
                        symbol,
                        d,
                        force=force,
                        progress_cb=lambda msg: setattr(self, "fetch_message", msg),
                        should_abort=_should_abort if is_bg_auto else None,
                    )
                    if res.get("aborted"):
                        was_preempted = True
                        break
                    if res["cached"] or res["total_trades"] > 0:
                        fetched_dates.append(res["date"])
                        total_trades += res["total_trades"]
                        oex_stored += res["oex_stored"]

                return {
                    "symbol": symbol,
                    "dates_fetched": fetched_dates,
                    "trades_processed": total_trades,
                    "oex_prints_stored": oex_stored,
                    "api_calls_used": self.limiter.used_last_minute(),
                    "preempted": was_preempted,
                }
            finally:
                self.fetch_in_progress = False
                self.fetch_symbol = ""
                self.fetch_message = ""
                if self._priority_symbol == symbol:
                    self._priority_symbol = ""

    def get_scanner_warm_status(self) -> dict:
        with self._scanner_lock:
            return {
                "running": self._scanner_running,
                "current_symbol": self._scanner_current,
                "remaining_symbols": list(self._scanner_remaining),
                "completed_symbols": list(self._scanner_completed),
                "remaining_count": len(self._scanner_remaining),
            }

    def warm_symbols(
        self,
        symbols: list[str],
        *,
        days: int = 1,
        force: bool = False,
        on_symbol_complete: Optional[Callable[[str], None]] = None,
    ) -> dict:
        """Queue sequential rate-limited background hydration for uncached scanner tickers."""
        clean = []
        seen = set()
        for raw in symbols:
            s = raw.upper().strip()
            if s and s not in seen:
                seen.add(s)
                if force or self.needs_latest_day_refresh(s):
                    clean.append(s)

        if not self.is_configured:
            return {
                "started": False,
                "queued_symbols": [],
                "message": "Alpaca keys not configured; scanner uses local cache/demo.",
            }
        if not clean:
            return {
                "started": False,
                "queued_symbols": [],
                "message": "All requested symbols already have latest session cache.",
            }

        with self._scanner_lock:
            if self._scanner_running:
                existing_set = set(self._scanner_remaining)
                added = [s for s in clean if s not in existing_set and s != self._scanner_current]
                self._scanner_remaining.extend(added)
                return {
                    "started": False,
                    "queued_symbols": added,
                    "message": f"Appended {len(added)} symbol(s) to active scanner hydration queue.",
                }
            self._scanner_running = True
            self._scanner_remaining = list(clean)
            self._scanner_completed = []
            self._scanner_current = ""

        def _batch_worker() -> None:
            preempt_counts: dict[str, int] = {}
            try:
                while True:
                    with self._scanner_lock:
                        if not self._scanner_remaining:
                            break
                        sym = self._scanner_remaining.pop(0)
                        self._scanner_current = sym

                    # Pause briefly if a user-triggered interactive symbol holds priority
                    wait_loops = 0
                    while self._priority_symbol and self._priority_symbol != sym and wait_loops < 40:
                        time.sleep(0.5)
                        wait_loops += 1

                    try:
                        res = self.fetch_recent_days(
                            sym,
                            days=days,
                            force=force,
                            skip_bars_if_recent=(not force),
                            is_bg_auto=(not force),
                        )
                        if res.get("preempted") and preempt_counts.get(sym, 0) < 2:
                            preempt_counts[sym] = preempt_counts.get(sym, 0) + 1
                            with self._scanner_lock:
                                if sym not in self._scanner_remaining:
                                    self._scanner_remaining.append(sym)
                            time.sleep(0.5)
                            continue
                        if on_symbol_complete:
                            on_symbol_complete(sym)
                        with self._scanner_lock:
                            self._scanner_completed.append(sym)
                    except Exception as exc:
                        logger.warning("Scanner warm failed for %s: %s", sym, exc)
                        self._last_error[sym] = (time.monotonic(), f"Scanner error ({sym}): {exc}")
            finally:
                with self._scanner_lock:
                    self._scanner_running = False
                    self._scanner_current = ""

        threading.Thread(target=_batch_worker, daemon=True, name="scanner-warm").start()
        return {
            "started": True,
            "queued_symbols": clean,
            "message": f"Hydrating {len(clean)} scanner ticker(s) in background...",
        }

    def start_background_fetch(
        self,
        symbol: str,
        days: int = 1,
        force: bool = False,
        on_complete: Optional[Callable[[str], None]] = None,
    ) -> bool:
        """Launch non-blocking background fetch if not already queued for `symbol`."""
        sym = symbol.upper().strip()
        if not self.is_configured:
            return False
        self._priority_symbol = sym
        self._last_error.pop(sym, None)
        with self._bg_lock:
            if sym in self._active_bg:
                return False
            self._active_bg.add(sym)
            self._symbol_messages[sym] = f"Starting {sym} SIP stream..."

        def _worker() -> None:
            try:
                self.fetch_recent_days(
                    sym,
                    days=days,
                    force=force,
                    skip_bars_if_recent=(not force),
                    is_bg_auto=(days == 1 and not force),
                )
                if on_complete:
                    on_complete(sym)
            except Exception as exc:
                logger.exception("Background fetch failed for %s: %s", sym, exc)
                self._last_error[sym] = (time.monotonic(), f"Fetch error ({sym}): {exc}")
            finally:
                with self._bg_lock:
                    self._active_bg.discard(sym)
                    self._symbol_messages.pop(sym, None)

        threading.Thread(target=_worker, daemon=True, name=f"fetch-{sym}").start()
        return True

    def verify_meta_once(self) -> None:
        self.get_exchange_table()
        self.get_excluded_conditions_by_tape()

    # ── Universal US-Listed Ticker Directory ───────────────────────────────────

    def sync_us_listed_assets(self, force: bool = False) -> int:
        """Fetch active exchange-listed US equities (excludes OTC) and cache for 7 days."""
        if not self.is_configured:
            return 0
        if not force and self.cache.assets_fresh():
            return 0
        with self._assets_lock:
            if not force and self.cache.assets_fresh():
                return 0
            is_paper = self.settings.alpaca_api_key.startswith("PK")
            for paper_flag in (is_paper, not is_paper):
                try:
                    tc = TradingClient(
                        self.settings.alpaca_api_key,
                        self.settings.alpaca_secret_key,
                        paper=paper_flag,
                    )
                    self.limiter.acquire()
                    assets = tc.get_all_assets(
                        GetAssetsRequest(
                            status=AssetStatus.ACTIVE,
                            asset_class=AssetClass.US_EQUITY,
                        )
                    )
                    listed: list[tuple[str, str, str]] = []
                    for a in assets:
                        exch = str(a.exchange.value if hasattr(a.exchange, "value") else a.exchange).upper()
                        if exch not in US_LISTED_EXCHANGES:
                            continue
                        if not a.tradable:
                            continue
                        listed.append((a.symbol, a.name or a.symbol, exch))
                    return self.cache.replace_assets(listed)
                except Exception as exc:
                    logger.warning("Asset sync failed (paper=%s): %s", paper_flag, exc)
        return 0

    def search_us_tickers(self, query: str, limit: int = 15) -> list[dict]:
        """Search exchange-listed US tickers by symbol or company name."""
        if self.is_configured and not self.cache.assets_fresh():
            self.sync_us_listed_assets()

        q = query.strip()
        if not q:
            if self.cache.assets_fresh():
                return self.cache.get_assets_by_symbols(DEFAULT_TICKERS)
            return [{"symbol": s, "name": "", "exchange": "US"} for s in DEFAULT_TICKERS]

        if self.cache.assets_fresh():
            return self.cache.search_assets(q, limit=limit)

        q_up = q.upper()
        return [
            {"symbol": s, "name": "", "exchange": "US"}
            for s in DEFAULT_TICKERS
            if q_up in s
        ][:limit]

    # ── Macro Index Benchmarks (zero Alpaca quota) ─────────────────────────────

    def get_macro_benchmarks(self, ttl_seconds: int = 60) -> dict:
        """Fetch live S&P 500, NASDAQ 100, Russell 2000, VIX, and US 10Y benchmarks with cache fallback."""
        now_mono = time.monotonic()
        with self._macro_lock:
            if self._macro_cache and (now_mono - self._macro_cache[0]) < ttl_seconds:
                return self._macro_cache[1]

        fetched: dict[str, dict] = {}
        headers = {
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
            ),
            "Accept": "application/json, text/plain, */*",
        }

        def _fetch_one(client: httpx.Client, spec: dict[str, str]) -> Optional[dict]:
            for host in ("query1.finance.yahoo.com", "query2.finance.yahoo.com"):
                try:
                    resp = client.get(
                        f"https://{host}/v8/finance/chart/{spec['symbol']}",
                        params={"range": "5d", "interval": "1d"},
                    )
                    if resp.status_code == 200:
                        parsed = parse_yahoo_macro_quote(spec, resp.json())
                        if parsed is not None:
                            return parsed
                except Exception as exc:
                    logger.debug("Macro quote fetch failed (%s %s): %s", host, spec["symbol"], exc)
            return None

        try:
            with httpx.Client(timeout=httpx.Timeout(6.0, connect=2.5), headers=headers) as client:
                with ThreadPoolExecutor(max_workers=len(MACRO_BENCHMARKS)) as pool:
                    for item in pool.map(lambda s: _fetch_one(client, s), MACRO_BENCHMARKS):
                        if item is not None:
                            fetched[item["id"]] = item
        except Exception as exc:
            logger.warning("Macro benchmark batch fetch failed: %s", exc)

        persisted = self.cache.get_meta("macro_snapshot", max_age_sec=86400 * 30) or {}
        persisted_by_id = {x["id"]: x for x in (persisted.get("items") or []) if "id" in x}

        items: list[dict] = []
        for spec in MACRO_BENCHMARKS:
            mid = spec["id"]
            if mid in fetched:
                items.append(fetched[mid])
            elif mid in persisted_by_id:
                items.append(persisted_by_id[mid])
            else:
                items.append(
                    {
                        "id": spec["id"],
                        "label": spec["label"],
                        "symbol": spec["symbol"],
                        "proxy_symbol": spec["proxy_symbol"],
                        "price": None,
                        "prev_close": None,
                        "change": None,
                        "change_pct": None,
                        "unit": spec["unit"],
                        "as_of": None,
                    }
                )

        if fetched:
            source = "live"
            updated_at = int(time.time())
            payload = {"items": items, "source": source, "updated_at": updated_at}
            self.cache.set_meta("macro_snapshot", payload)
        elif persisted_by_id:
            source = "cached"
            updated_at = int(persisted.get("updated_at") or time.time())
            payload = {"items": items, "source": source, "updated_at": updated_at}
        else:
            source = "unavailable"
            updated_at = int(time.time())
            payload = {"items": items, "source": source, "updated_at": updated_at}

        with self._macro_lock:
            self._macro_cache = (time.monotonic(), payload)
        return payload

    def get_ticker_profile(self, symbol: str, ttl_seconds: int = 60) -> dict:
        """Fetch live price, 52W range, company profile, and news via public Yahoo endpoints with cache fallback."""
        sym = symbol.upper().strip()
        now_mono = time.monotonic()
        with self._profile_lock:
            cached_mem = self._profile_cache.get(sym)
            if cached_mem and (now_mono - cached_mem[0]) < ttl_seconds:
                return cached_mem[1]

        headers = {
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
            ),
            "Accept": "application/json, text/plain, */*",
        }
        chart_json: Optional[dict] = None
        search_json: Optional[dict] = None

        def _get_with_hosts(client: httpx.Client, path: str, params: dict) -> Optional[dict]:
            for host in ("query1.finance.yahoo.com", "query2.finance.yahoo.com"):
                try:
                    r = client.get(f"https://{host}{path}", params=params)
                    if r.status_code == 200:
                        data = r.json()
                        if isinstance(data, dict) and data:
                            return data
                except Exception as exc:
                    logger.debug("Yahoo fetch failed (%s%s): %s", host, path, exc)
            return None

        def _get_alpaca_news(client: httpx.Client) -> list[dict]:
            if not (self.is_configured and self.settings.alpaca_api_key and self.settings.alpaca_secret_key):
                return []
            try:
                r = client.get(
                    "https://data.alpaca.markets/v1beta1/news",
                    params={"symbols": sym, "limit": 6},
                    headers={
                        "APCA-API-KEY-ID": self.settings.alpaca_api_key,
                        "APCA-API-SECRET-KEY": self.settings.alpaca_secret_key,
                    },
                )
                if r.status_code != 200:
                    return []
                items: list[dict] = []
                for n in (r.json().get("news") or [])[:6]:
                    title = str(n.get("headline") or "").strip()
                    if not title:
                        continue
                    pub_ts: Optional[int] = None
                    if n.get("created_at"):
                        try:
                            pub_ts = int(parse_ts_ns(str(n["created_at"])) // 1_000_000_000)
                        except Exception:
                            pub_ts = None
                    items.append(
                        {
                            "title": title,
                            "publisher": str(n.get("source") or "Market Wire"),
                            "link": str(n.get("url") or ""),
                            "published_at": pub_ts,
                        }
                    )
                return items
            except Exception as exc:
                logger.debug("Alpaca news fetch failed for %s: %s", sym, exc)
                return []

        alpaca_news: list[dict] = []
        try:
            with httpx.Client(timeout=httpx.Timeout(6.0, connect=2.5), headers=headers) as client:
                with ThreadPoolExecutor(max_workers=3) as pool:
                    f_chart = pool.submit(
                        _get_with_hosts,
                        client,
                        f"/v8/finance/chart/{sym}",
                        {"range": "5d", "interval": "1d"},
                    )
                    f_search = pool.submit(
                        _get_with_hosts,
                        client,
                        "/v1/finance/search",
                        {"q": sym, "quotesCount": 4, "newsCount": 8},
                    )
                    f_news = pool.submit(_get_alpaca_news, client) if self.is_configured else None
                    chart_json = f_chart.result()
                    search_json = f_search.result()
                    if f_news is not None:
                        alpaca_news = f_news.result()
        except Exception as exc:
            logger.warning("Ticker profile batch fetch failed for %s: %s", sym, exc)

        parsed = parse_yahoo_ticker_profile(sym, chart_json, search_json)
        meta_key = f"ticker_profile_{sym}"
        persisted = self.cache.get_meta(meta_key, max_age_sec=86400 * 7) or {}

        if parsed is not None:
            if not parsed.get("news") and alpaca_news:
                parsed["news"] = alpaca_news
            # Preserve non-empty persisted metadata/news if Yahoo search was transiently rate-limited
            if isinstance(persisted, dict) and persisted:
                for k in ("name", "exchange", "sector", "industry", "quote_type", "w52_high", "w52_low"):
                    if not parsed.get(k) and persisted.get(k):
                        parsed[k] = persisted[k]
                if not parsed.get("news") and persisted.get("news"):
                    parsed["news"] = persisted["news"]
            parsed["source"] = "live"
            parsed["updated_at"] = int(time.time())
            self.cache.set_meta(meta_key, parsed)
            payload = parsed
        elif persisted:
            payload = dict(persisted)
            if alpaca_news:
                payload["news"] = alpaca_news
            payload["source"] = "cached"
        else:
            payload = {
                "symbol": sym,
                "name": "",
                "exchange": "",
                "sector": "",
                "industry": "",
                "quote_type": "",
                "price": None,
                "prev_close": None,
                "change": None,
                "change_pct": None,
                "day_high": None,
                "day_low": None,
                "day_volume": None,
                "w52_high": None,
                "w52_low": None,
                "news": alpaca_news,
                "source": "live" if alpaca_news else "unavailable",
                "updated_at": int(time.time()),
            }

        with self._profile_lock:
            if len(self._profile_cache) >= 120:
                self._profile_cache.clear()
            self._profile_cache[sym] = (time.monotonic(), payload)
        return payload


def parse_yahoo_ticker_profile(
    symbol: str,
    chart_payload: Optional[dict],
    search_payload: Optional[dict],
) -> Optional[dict]:
    """Extract live quote, 52W range, company sector/industry, and headlines from Yahoo payloads."""
    sym = symbol.upper().strip()
    price = prev_close = day_high = day_low = day_volume = w52_high = w52_low = None
    name = exchange = sector = industry = quote_type = ""

    if isinstance(chart_payload, dict):
        results = (chart_payload.get("chart") or {}).get("result") or []
        if results:
            res = results[0]
            meta = res.get("meta") or {}
            quote = ((res.get("indicators") or {}).get("quote") or [{}])[0]
            closes = [float(c) for c in (quote.get("close") or []) if c is not None]
            vols = [float(v) for v in (quote.get("volume") or []) if v is not None]
            highs = [float(h) for h in (quote.get("high") or []) if h is not None]
            lows = [float(l) for l in (quote.get("low") or []) if l is not None]

            raw_price = meta.get("regularMarketPrice")
            if raw_price is not None:
                price = round(float(raw_price), 4)
            elif closes:
                price = round(closes[-1], 4)

            resolved_prev = _extract_yahoo_prev_close(res, meta)
            if resolved_prev is not None:
                prev_close = round(resolved_prev, 4)

            day_high = (
                round(float(meta["regularMarketDayHigh"]), 4)
                if meta.get("regularMarketDayHigh") is not None
                else (round(highs[-1], 4) if highs else None)
            )
            day_low = (
                round(float(meta["regularMarketDayLow"]), 4)
                if meta.get("regularMarketDayLow") is not None
                else (round(lows[-1], 4) if lows else None)
            )
            day_volume = (
                float(meta["regularMarketVolume"])
                if meta.get("regularMarketVolume") is not None
                else (vols[-1] if vols else None)
            )
            w52_high = (
                round(float(meta["fiftyTwoWeekHigh"]), 4)
                if meta.get("fiftyTwoWeekHigh") is not None
                else None
            )
            w52_low = (
                round(float(meta["fiftyTwoWeekLow"]), 4)
                if meta.get("fiftyTwoWeekLow") is not None
                else None
            )
            name = str(meta.get("longName") or meta.get("shortName") or "")
            exchange = str(meta.get("fullExchangeName") or meta.get("exchangeName") or "")
            quote_type = str(meta.get("instrumentType") or "")

    news_items: list[dict] = []
    if isinstance(search_payload, dict):
        quotes = search_payload.get("quotes") or []
        exact = next(
            (q for q in quotes if str(q.get("symbol") or "").upper() == sym),
            quotes[0] if quotes else None,
        )
        if exact:
            name = name or str(exact.get("longname") or exact.get("shortname") or "")
            exchange = str(exact.get("exchDisp") or exchange or "")
            sector = str(exact.get("sectorDisp") or exact.get("sector") or "")
            industry = str(exact.get("industryDisp") or exact.get("industry") or "")
            quote_type = str(exact.get("typeDisp") or quote_type or "")

        raw_news = search_payload.get("news") or []
        # Prefer headlines explicitly tagged with this ticker, then backfill remaining returned headlines
        tagged = [n for n in raw_news if sym in (n.get("relatedTickers") or [])]
        others = [n for n in raw_news if n not in tagged]
        for n in (tagged + others)[:5]:
            title = str(n.get("title") or "").strip()
            if not title:
                continue
            news_items.append(
                {
                    "title": title,
                    "publisher": str(n.get("publisher") or ""),
                    "link": str(n.get("link") or ""),
                    "published_at": int(n["providerPublishTime"]) if n.get("providerPublishTime") else None,
                }
            )

    if price is None and not name and not news_items:
        return None

    change = round(price - prev_close, 4) if (price is not None and prev_close not in (None, 0.0)) else None
    change_pct = (
        round(((price - prev_close) / prev_close) * 100.0, 2)
        if (change is not None and prev_close)
        else None
    )

    return {
        "symbol": sym,
        "name": name,
        "exchange": exchange,
        "sector": sector,
        "industry": industry,
        "quote_type": quote_type,
        "price": price,
        "prev_close": prev_close,
        "change": change,
        "change_pct": change_pct,
        "day_high": day_high,
        "day_low": day_low,
        "day_volume": day_volume,
        "w52_high": w52_high,
        "w52_low": w52_low,
        "news": news_items,
    }
