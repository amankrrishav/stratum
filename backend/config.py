"""Application configuration, verified Alpaca constants, and accuracy tier defaults."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Optional
from dotenv import load_dotenv

load_dotenv()

# Verified against alpaca.data.enums.Exchange (alpaca-py 0.45.0)
OFF_EXCHANGE_CODE = "D"

VERIFIED_EXCHANGES: dict[str, str] = {
    "A": "NYSE American (AMEX)",
    "B": "NASDAQ OMX BX",
    "C": "National Stock Exchange",
    "D": "FINRA ADF",
    "E": "Market Independent",
    "H": "MIAX",
    "I": "International Securities Exchange",
    "J": "Cboe EDGA",
    "K": "Cboe EDGX",
    "L": "Long Term Stock Exchange",
    "M": "Chicago Stock Exchange",
    "N": "New York Stock Exchange",
    "P": "NYSE Arca",
    "Q": "NASDAQ OMX",
    "S": "NASDAQ Small Cap",
    "T": "NASDAQ Int",
    "U": "Members Exchange",
    "V": "IEX",
    "W": "CBOE",
    "X": "NASDAQ OMX PSX",
    "Y": "Cboe BYX",
    "Z": "Cboe BZX",
}

# Verified CTA/UTP SIP condition codes excluded from regular-session price discovery:
# I = Odd Lot, T = Extended Hours (Form T), U = Extended Hours Out of Sequence,
# 4 = Derivatively Priced, M = Market Center Official Close, Q = Market Center Official Open,
# 9 = Corrected Consolidated Close.
BASE_EXCLUDED_CONDITIONS: frozenset[str] = frozenset({"I", "T", "U", "4", "M", "Q", "9"})

# Verified against live /v2/stocks/meta/conditions/trade?tape={A,B,C}:
# Late / out-of-sequence / prior-reference prints still count toward off-exchange volume,
# but must NOT be matched against reporting-time NBBO quotes for side classification.
LATE_REPORT_CONDITIONS_BY_TAPE: dict[str, frozenset[str]] = {
    "A": frozenset({"L", "Z", "P"}),
    "B": frozenset({"L", "Z", "P"}),
    "C": frozenset({"L", "Z", "P", "G"}),
    "": frozenset({"L", "Z", "P", "G"}),
}

# Average-price / VWAP prints (B on Tapes A/B, W on Tape C) also count toward OEX volume
# without NBBO-side attribution.
AVG_PRICE_CONDITIONS_BY_TAPE: dict[str, frozenset[str]] = {
    "A": frozenset({"B"}),
    "B": frozenset({"B"}),
    "C": frozenset({"W"}),
    "": frozenset({"W"}),
}


def non_timely_reason(tape: str, conditions: Iterable[str]) -> Optional[str]:
    """Return 'LATE_REPORT' or 'AVG_PRICE' if conditions mark a delayed/non-timely SIP print."""
    if isinstance(conditions, tuple):
        if not conditions or (len(conditions) == 1 and conditions[0] in ("@", " ")):
            return None
        conds = conditions
    else:
        conds = tuple(conditions)
        if not conds:
            return None

    tape_key = tape if tape in LATE_REPORT_CONDITIONS_BY_TAPE else ""
    late_codes = LATE_REPORT_CONDITIONS_BY_TAPE[tape_key]
    avg_codes = AVG_PRICE_CONDITIONS_BY_TAPE[tape_key]
    if len(conds) == 1:
        c0 = conds[0]
        if c0 in late_codes:
            return "LATE_REPORT"
        if c0 in avg_codes:
            return "AVG_PRICE"
        return None
    for c in conds:
        if c in late_codes:
            return "LATE_REPORT"
    for c in conds:
        if c in avg_codes:
            return "AVG_PRICE"
    return None

# Condition F (Intermarket Sweep Order) indicates an aggressive taker sweep (Tier 2B).
ISO_CONDITION_CODE = "F"

DEFAULT_TICKERS: list[str] = [
    "NBIS",
    "AAOI",
    "AEHR",
    "CRDO",
    "APLD",
    "COHR",
    "VST",
    "AVGO",
    "NVDA",
]


@dataclass(frozen=True)
class Settings:
    alpaca_api_key: str = field(default_factory=lambda: os.getenv("ALPACA_API_KEY", "").strip())
    alpaca_secret_key: str = field(default_factory=lambda: os.getenv("ALPACA_SECRET_KEY", "").strip())
    alpaca_feed: str = field(default_factory=lambda: os.getenv("ALPACA_FEED", "delayed_sip").strip() or "delayed_sip")
    cache_dir: Path = field(default_factory=lambda: Path(os.getenv("CACHE_DIR", "./cache")))
    cache_ttl_days: int = field(default_factory=lambda: int(os.getenv("CACHE_TTL_DAYS", "1")))
    cors_origins: list[str] = field(
        default_factory=lambda: [
            o.strip()
            for o in os.getenv(
                "CORS_ORIGINS",
                "http://localhost:8000,http://127.0.0.1:8000,http://localhost:5500,https://amankrrishav.github.io",
            ).split(",")
            if o.strip()
        ]
    )

    # Rate limit guard (free Alpaca tier = 200 req/min; leave 20 req/min safety buffer)
    rate_limit_rpm: int = 180
    delayed_sip_buffer_minutes: int = 16

    # Storage pre-filter for individual FINRA 'D' prints (minute_buckets always aggregates 100% of volume)
    store_min_shares: int = 1_000
    store_min_notional: float = 50_000.0

    # Detection & classifier defaults (all 3 tiers)
    default_z_threshold: float = 2.0
    default_fallback_mult: float = 1.5
    default_min_size: int = 10_000
    default_min_notional: float = 200_000.0
    default_size_mode: str = "or"  # "or" = FINRA block standard (shares >= min OR notional >= min)
    default_lookback_days: int = 30
    default_stale_ms: float = 500.0
    default_auto_stale: bool = True
    default_auto_adv: bool = True
    default_exclude_retail_subpenny: bool = True
    default_cluster_window_sec: float = 90.0
    default_suppress_auction: bool = True

    @property
    def has_alpaca_keys(self) -> bool:
        return bool(
            self.alpaca_api_key
            and self.alpaca_secret_key
            and self.alpaca_api_key != "your_key_here"
            and self.alpaca_secret_key != "your_secret_here"
        )

    @property
    def db_path(self) -> Path:
        return self.cache_dir / "darkpool.db"


settings = Settings()

