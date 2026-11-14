"""Domain dataclasses and API Pydantic response models."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional
from pydantic import BaseModel, Field


@dataclass(slots=True)
class RawTrade:
    ts_ns: int
    price: float
    size: float
    exchange: str
    conditions: tuple[str, ...]
    tape: str
    prev_price: Optional[float] = None
    next_price: Optional[float] = None
    trade_id: int = 0


@dataclass(slots=True)
class RawQuote:
    ts_ns: int
    bid: float
    ask: float
    bid_sz: float
    ask_sz: float
    bid_exch: str = ""
    ask_exch: str = ""


@dataclass(slots=True)
class ClassifiedPrint:
    ts_ns: int
    price: float
    size: float
    exchange: str
    tape: str
    conditions: tuple[str, ...]
    lr_side: str          # BUY | SELL | UNKNOWN
    emo_side: str         # BUY | SELL | UNKNOWN
    final_side: str       # BUY | SELL | UNKNOWN
    conf: float           # 0.0 - 1.0
    bid: Optional[float]
    ask: Optional[float]
    quote_age_ms: Optional[float]
    spread_bps: Optional[float]
    stale: bool
    iso: bool
    reason: str
    late_report: bool = False
    retail_subpenny: bool = False
    cluster_id: Optional[int] = None


class CandleBucketOut(BaseModel):
    time: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    oex_volume: float
    oex_pct: float
    large_prints: int
    notional: float
    z_score: Optional[float] = None
    baseline_oex_pct: Optional[float] = None
    flagged: bool = False
    auction_window: bool = False
    side: Optional[Literal["BUY", "SELL", "MIXED", "UNKNOWN"]] = None
    buy_pct: float = 0.0
    sell_pct: float = 0.0
    unk_pct: float = 0.0
    stale_count: int = 0
    bvc_buy_fraction: Optional[float] = None
    confidence: Optional[Literal["HIGH", "MEDIUM", "LOW"]] = None
    programs: int = 0
    has_tick_data: bool = False
    session: Literal["PRE", "REG", "POST"] = "REG"


class ClassifiedPrintOut(BaseModel):
    ts: str
    ts_ms: int
    price: float
    size: float
    notional: float
    exchange: str
    tape: str
    conditions: list[str]
    lr_side: str
    emo_side: str
    final_side: str
    conf: float
    bid: Optional[float] = None
    ask: Optional[float] = None
    quote_age_ms: Optional[float] = None
    stale: bool = False
    iso: bool = False
    late_report: bool = False
    retail_subpenny: bool = False
    reason: str = ""
    cluster_id: Optional[int] = None


class ClusterProgramOut(BaseModel):
    cluster_id: int
    side: str
    print_count: int
    total_shares: float
    total_notional: float
    start_ts: str
    end_ts: str


class BucketDetailOut(BaseModel):
    symbol: str
    resolution: str
    bucket_time: int
    bucket_end_time: int
    side: Optional[str] = None
    buy_pct: float = 0.0
    sell_pct: float = 0.0
    unk_pct: float = 0.0
    stale_count: int = 0
    late_count: int = 0
    retail_count: int = 0
    effective_stale_ms: float = 500.0
    bvc_buy_fraction: Optional[float] = None
    confidence: Optional[str] = None
    bvc_agrees: Optional[bool] = None
    oex_volume: float = 0.0
    total_volume: float = 0.0
    oex_pct: float = 0.0
    baseline_oex_pct: Optional[float] = None
    z_score: Optional[float] = None
    large_prints: int = 0
    total_notional: float = 0.0
    auction_window: bool = False
    programs: list[ClusterProgramOut] = Field(default_factory=list)
    trades: list[ClassifiedPrintOut] = Field(default_factory=list)
    quotes_enriched: int = 0
    api_calls_used: int = 0


class CandlesResponseOut(BaseModel):
    symbol: str
    resolution: str
    mode: Literal["live_delayed_sip", "cached_only", "demo_sample"]
    feed: str
    tick_days_cached: list[str]
    candles: list[CandleBucketOut]
    api_calls_remaining_rpm: int
    effective_min_notional: float = 200_000.0
    adv_dollars_20d: float = 0.0
    effective_stale_ms: float = 500.0
    baseline_mode: str = "rolling_20"
    warning: Optional[str] = None


class StatusOut(BaseModel):
    symbol: str
    alpaca_configured: bool
    mode: Literal["live_delayed_sip", "demo_sample"]
    feed: str
    cached_dates: list[str]
    minute_buckets_count: int
    oex_prints_count: int
    quotes_count: int
    daily_bars_count: int
    last_fetched_at: Optional[int] = None
    api_calls_used_last_min: int
    api_calls_limit_rpm: int
    fetch_in_progress: bool = False
    fetch_message: str = ""


class FetchRequestIn(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=12)
    days: int = Field(default=1, ge=1, le=30)
    force: bool = False


class FetchResponseOut(BaseModel):
    symbol: str
    dates_fetched: list[str]
    trades_processed: int
    oex_prints_stored: int
    api_calls_used: int
    mode: str
    message: str


class MacroQuoteOut(BaseModel):
    id: str
    label: str
    symbol: str
    proxy_symbol: str
    price: Optional[float] = None
    prev_close: Optional[float] = None
    change: Optional[float] = None
    change_pct: Optional[float] = None
    unit: str = ""
    as_of: Optional[int] = None


class MacroResponseOut(BaseModel):
    items: list[MacroQuoteOut]
    source: Literal["live", "cached", "unavailable"] = "live"
    updated_at: int


class DarkPoolLevelOut(BaseModel):
    price: float
    oex_volume: float
    notional: float
    prints_count: int
    share_pct: float = 0.0
    side: Literal["BUY", "SELL", "MIXED", "UNKNOWN"] = "UNKNOWN"


class NewsItemOut(BaseModel):
    title: str
    publisher: str = ""
    link: str = ""
    published_at: Optional[int] = None


class TickerProfileOut(BaseModel):
    symbol: str
    name: str = ""
    exchange: str = ""
    sector: str = ""
    industry: str = ""
    quote_type: str = ""
    price: Optional[float] = None
    prev_close: Optional[float] = None
    change: Optional[float] = None
    change_pct: Optional[float] = None
    day_high: Optional[float] = None
    day_low: Optional[float] = None
    day_volume: Optional[float] = None
    adv_vol_20d: Optional[float] = None
    adv_dollars_20d: Optional[float] = None
    rvol: Optional[float] = None
    vwap: Optional[float] = None
    vwap_dist_pct: Optional[float] = None
    w52_high: Optional[float] = None
    w52_low: Optional[float] = None
    oex_pct_session: Optional[float] = None
    oex_volume_session: float = 0.0
    total_volume_session: float = 0.0
    buy_pct: float = 0.0
    sell_pct: float = 0.0
    unknown_pct: float = 0.0
    net_side: Literal["BUY", "SELL", "MIXED", "UNKNOWN"] = "UNKNOWN"
    top_levels: list[DarkPoolLevelOut] = []
    news: list[NewsItemOut] = []
    source: Literal["live", "cached", "unavailable"] = "live"
    updated_at: int


