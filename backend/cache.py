"""SQLite local cache for daily bars, 1m buckets, FINRA 'D' prints, quotes, and metadata."""

from __future__ import annotations

import itertools
import json
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterable, Iterator, Optional

from backend.models import RawQuote, RawTrade


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS daily_bars (
    symbol      TEXT NOT NULL,
    ts          INTEGER NOT NULL,
    open        REAL NOT NULL,
    high        REAL NOT NULL,
    low         REAL NOT NULL,
    close       REAL NOT NULL,
    volume      REAL NOT NULL,
    trade_count INTEGER DEFAULT 0,
    vwap        REAL DEFAULT 0.0,
    PRIMARY KEY (symbol, ts)
);

CREATE TABLE IF NOT EXISTS intraday_bars (
    symbol      TEXT NOT NULL,
    ts_min      INTEGER NOT NULL,
    open        REAL NOT NULL,
    high        REAL NOT NULL,
    low         REAL NOT NULL,
    close       REAL NOT NULL,
    volume      REAL NOT NULL,
    PRIMARY KEY (symbol, ts_min)
);

CREATE TABLE IF NOT EXISTS minute_buckets (
    symbol         TEXT NOT NULL,
    ts_min         INTEGER NOT NULL,
    open           REAL NOT NULL,
    high           REAL NOT NULL,
    low            REAL NOT NULL,
    close          REAL NOT NULL,
    total_vol      REAL NOT NULL,
    oex_vol        REAL NOT NULL,
    oex_count      INTEGER NOT NULL,
    total_count    INTEGER NOT NULL,
    vwap_num       REAL NOT NULL,
    oddlot_oex_vol REAL DEFAULT 0.0,
    ext_oex_vol    REAL DEFAULT 0.0,
    PRIMARY KEY (symbol, ts_min)
);

CREATE TABLE IF NOT EXISTS oex_prints (
    symbol      TEXT NOT NULL,
    ts_ns       INTEGER NOT NULL,
    trade_id    INTEGER NOT NULL DEFAULT 0,
    price       REAL NOT NULL,
    size        REAL NOT NULL,
    exchange    TEXT NOT NULL,
    conditions  TEXT NOT NULL,
    tape        TEXT NOT NULL,
    prev_price  REAL,
    next_price  REAL,
    PRIMARY KEY (symbol, ts_ns, trade_id, price, size)
);
CREATE INDEX IF NOT EXISTS idx_oex_prints_sym_ts ON oex_prints(symbol, ts_ns);

CREATE TABLE IF NOT EXISTS quotes (
    symbol      TEXT NOT NULL,
    ts_ns       INTEGER NOT NULL,
    bid         REAL NOT NULL,
    ask         REAL NOT NULL,
    bid_sz      REAL NOT NULL,
    ask_sz      REAL NOT NULL,
    bid_exch    TEXT DEFAULT '',
    ask_exch    TEXT DEFAULT '',
    PRIMARY KEY (symbol, ts_ns)
);
CREATE INDEX IF NOT EXISTS idx_quotes_sym_ts ON quotes(symbol, ts_ns);

CREATE TABLE IF NOT EXISTS fetch_log (
    symbol            TEXT NOT NULL,
    trade_date        TEXT NOT NULL,
    fetched_at        INTEGER NOT NULL,
    trade_pages       INTEGER DEFAULT 0,
    total_trades      INTEGER DEFAULT 0,
    oex_prints_stored INTEGER DEFAULT 0,
    quote_calls       INTEGER DEFAULT 0,
    status            TEXT DEFAULT 'ok',
    error             TEXT DEFAULT '',
    PRIMARY KEY (symbol, trade_date)
);

CREATE TABLE IF NOT EXISTS meta_cache (
    key        TEXT PRIMARY KEY,
    payload    TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
    symbol     TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    exchange   TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_name ON assets(name);

CREATE INDEX IF NOT EXISTS idx_fetch_log_date ON fetch_log(trade_date, symbol);

CREATE TABLE IF NOT EXISTS finra_short_volume (
    symbol              TEXT NOT NULL,
    trade_date          TEXT NOT NULL,
    short_volume        REAL NOT NULL,
    short_exempt_volume REAL NOT NULL,
    total_volume        REAL NOT NULL,
    market              TEXT DEFAULT '',
    fetched_at          INTEGER NOT NULL,
    PRIMARY KEY (symbol, trade_date)
);
CREATE INDEX IF NOT EXISTS idx_finra_short_date ON finra_short_volume(trade_date);
CREATE INDEX IF NOT EXISTS idx_finra_short_date_vol ON finra_short_volume(trade_date, total_volume);
"""


class CacheStore:
    """Thread-safe SQLite store backed by WAL mode and thread-local connection pooling."""

    _instance_counter = itertools.count(1)

    def __init__(self, db_path: Path) -> None:
        self.instance_id = next(self._instance_counter)
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._local = threading.local()
        self._pool_lock = threading.Lock()
        self._all_conns: list[sqlite3.Connection] = []
        self._sym_version: dict[str, int] = {}
        self._global_version: int = 0
        with self._conn() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.executescript(SCHEMA_SQL)
            self._migrate_oex_prints_if_needed(conn)
            self._migrate_minute_buckets_if_needed(conn)

    def close(self) -> None:
        with self._pool_lock:
            conns = list(self._all_conns)
            self._all_conns.clear()
        for c in conns:
            try:
                c.close()
            except Exception:
                pass
        self._local = threading.local()

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass

    @staticmethod
    def _migrate_minute_buckets_if_needed(conn: sqlite3.Connection) -> None:
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(minute_buckets)").fetchall()}
        if "oddlot_oex_vol" not in cols:
            conn.execute("ALTER TABLE minute_buckets ADD COLUMN oddlot_oex_vol REAL DEFAULT 0.0")
        if "ext_oex_vol" not in cols:
            conn.execute("ALTER TABLE minute_buckets ADD COLUMN ext_oex_vol REAL DEFAULT 0.0")

    @staticmethod
    def _migrate_oex_prints_if_needed(conn: sqlite3.Connection) -> None:
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(oex_prints)").fetchall()}
        if "trade_id" in cols:
            return
        conn.executescript(
            """
            ALTER TABLE oex_prints RENAME TO oex_prints_old;
            CREATE TABLE oex_prints (
                symbol      TEXT NOT NULL,
                ts_ns       INTEGER NOT NULL,
                trade_id    INTEGER NOT NULL DEFAULT 0,
                price       REAL NOT NULL,
                size        REAL NOT NULL,
                exchange    TEXT NOT NULL,
                conditions  TEXT NOT NULL,
                tape        TEXT NOT NULL,
                prev_price  REAL,
                next_price  REAL,
                PRIMARY KEY (symbol, ts_ns, trade_id, price, size)
            );
            INSERT OR IGNORE INTO oex_prints (
                symbol, ts_ns, trade_id, price, size, exchange, conditions, tape, prev_price, next_price
            )
            SELECT symbol, ts_ns, 0, price, size, exchange, conditions, tape, prev_price, next_price
            FROM oex_prints_old;
            DROP TABLE oex_prints_old;
            CREATE INDEX IF NOT EXISTS idx_oex_prints_sym_ts ON oex_prints(symbol, ts_ns);
            """
        )

    def _bump_symbol_version(self, symbol: str) -> None:
        sym = symbol.upper().strip()
        with self._pool_lock:
            self._sym_version[sym] = self._sym_version.get(sym, 0) + 1

    def symbol_version(self, symbol: str) -> tuple[int, int]:
        sym = symbol.upper().strip()
        with self._pool_lock:
            return (self._global_version, self._sym_version.get(sym, 0))

    def _get_thread_conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            return conn
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA temp_store=MEMORY;")
        conn.execute("PRAGMA busy_timeout=5000;")
        self._local.conn = conn
        with self._pool_lock:
            self._all_conns.append(conn)
        return conn

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        conn = self._get_thread_conn()
        try:
            yield conn
            conn.commit()
        except Exception:
            try:
                conn.rollback()
            except Exception:
                pass
            raise

    # ── Metadata ───────────────────────────────────────────────────────────────

    def get_meta(self, key: str, max_age_sec: int = 86400 * 7) -> Optional[dict]:
        now = int(time.time())
        with self._conn() as conn:
            row = conn.execute(
                "SELECT payload, fetched_at FROM meta_cache WHERE key = ?",
                (key,),
            ).fetchone()
        if not row or (now - int(row["fetched_at"])) > max_age_sec:
            return None
        return json.loads(row["payload"])

    def set_meta(self, key: str, payload: dict) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO meta_cache (key, payload, fetched_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at
                """,
                (key, json.dumps(payload), int(time.time())),
            )

    # ── Daily bars ─────────────────────────────────────────────────────────────

    def upsert_daily_bars(self, symbol: str, bars: Iterable[dict]) -> int:
        rows = [
            (
                symbol,
                int(b["ts"]),
                float(b["open"]),
                float(b["high"]),
                float(b["low"]),
                float(b["close"]),
                float(b["volume"]),
                int(b.get("trade_count", 0)),
                float(b.get("vwap", 0.0)),
            )
            for b in bars
        ]
        if not rows:
            return 0
        with self._conn() as conn:
            conn.executemany(
                """
                INSERT INTO daily_bars (symbol, ts, open, high, low, close, volume, trade_count, vwap)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, ts) DO UPDATE SET
                    open = excluded.open,
                    high = excluded.high,
                    low = excluded.low,
                    close = excluded.close,
                    volume = excluded.volume,
                    trade_count = excluded.trade_count,
                    vwap = excluded.vwap
                """,
                rows,
            )
        self._bump_symbol_version(symbol)
        return len(rows)

    def get_daily_bars(self, symbol: str, start_ts: int, end_ts: int) -> list[dict]:
        with self._conn() as conn:
            cur = conn.cursor()
            cur.row_factory = None
            rows = cur.execute(
                """
                SELECT ts, open, high, low, close, volume, trade_count, vwap
                FROM daily_bars
                WHERE symbol = ? AND ts >= ? AND ts <= ?
                ORDER BY ts ASC
                """,
                (symbol, start_ts, end_ts),
            ).fetchall()
        return [
            {
                "ts": ts,
                "open": op,
                "high": hi,
                "low": lo,
                "close": cl,
                "volume": vol,
                "trade_count": tc,
                "vwap": vwap,
            }
            for ts, op, hi, lo, cl, vol, tc, vwap in rows
        ]

    # ── Intraday price bars (fast fallback before tick stream completes) ───────

    def upsert_intraday_bars(self, symbol: str, bars: Iterable[dict]) -> int:
        rows = [
            (
                symbol,
                int(b["ts_min"]),
                float(b["open"]),
                float(b["high"]),
                float(b["low"]),
                float(b["close"]),
                float(b["volume"]),
            )
            for b in bars
        ]
        if not rows:
            return 0
        with self._conn() as conn:
            conn.executemany(
                """
                INSERT INTO intraday_bars (symbol, ts_min, open, high, low, close, volume)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, ts_min) DO UPDATE SET
                    open = excluded.open,
                    high = excluded.high,
                    low = excluded.low,
                    close = excluded.close,
                    volume = excluded.volume
                """,
                rows,
            )
        self._bump_symbol_version(symbol)
        return len(rows)

    def get_intraday_bars(self, symbol: str, start_ts: int, end_ts: int) -> list[dict]:
        with self._conn() as conn:
            cur = conn.cursor()
            cur.row_factory = None
            rows = cur.execute(
                """
                SELECT ts_min, open, high, low, close, volume
                FROM intraday_bars
                WHERE symbol = ? AND ts_min >= ? AND ts_min < ?
                ORDER BY ts_min ASC
                """,
                (symbol, start_ts, end_ts),
            ).fetchall()
        return [
            {"ts_min": ts_min, "open": op, "high": hi, "low": lo, "close": cl, "volume": vol}
            for ts_min, op, hi, lo, cl, vol in rows
        ]

    # ── 1-minute buckets & OEX prints ──────────────────────────────────────────

    def upsert_minute_buckets(self, symbol: str, buckets: Iterable[dict]) -> int:
        rows = [
            (
                symbol,
                int(b["ts_min"]),
                float(b["open"]),
                float(b["high"]),
                float(b["low"]),
                float(b["close"]),
                float(b["total_vol"]),
                float(b["oex_vol"]),
                int(b["oex_count"]),
                int(b["total_count"]),
                float(b["vwap_num"]),
                float(b.get("oddlot_oex_vol", 0.0)),
                float(b.get("ext_oex_vol", 0.0)),
            )
            for b in buckets
        ]
        if not rows:
            return 0
        with self._conn() as conn:
            conn.executemany(
                """
                INSERT INTO minute_buckets (
                    symbol, ts_min, open, high, low, close,
                    total_vol, oex_vol, oex_count, total_count, vwap_num,
                    oddlot_oex_vol, ext_oex_vol
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, ts_min) DO UPDATE SET
                    open = excluded.open,
                    high = excluded.high,
                    low = excluded.low,
                    close = excluded.close,
                    total_vol = excluded.total_vol,
                    oex_vol = excluded.oex_vol,
                    oex_count = excluded.oex_count,
                    total_count = excluded.total_count,
                    vwap_num = excluded.vwap_num,
                    oddlot_oex_vol = excluded.oddlot_oex_vol,
                    ext_oex_vol = excluded.ext_oex_vol
                """,
                rows,
            )
        self._bump_symbol_version(symbol)
        return len(rows)

    def get_minute_buckets(self, symbol: str, start_ts: int, end_ts: int) -> list[dict]:
        with self._conn() as conn:
            cur = conn.cursor()
            cur.row_factory = None
            rows = cur.execute(
                """
                SELECT ts_min, open, high, low, close, total_vol, oex_vol, oex_count, total_count, vwap_num,
                       COALESCE(oddlot_oex_vol, 0.0),
                       COALESCE(ext_oex_vol, 0.0)
                FROM minute_buckets
                WHERE symbol = ? AND ts_min >= ? AND ts_min < ?
                ORDER BY ts_min ASC
                """,
                (symbol, start_ts, end_ts),
            ).fetchall()
        return [
            {
                "ts_min": ts_min,
                "open": op,
                "high": hi,
                "low": lo,
                "close": cl,
                "total_vol": tv,
                "oex_vol": ov,
                "oex_count": oc,
                "total_count": tc,
                "vwap_num": vn,
                "oddlot_oex_vol": oddv,
                "ext_oex_vol": extv,
            }
            for ts_min, op, hi, lo, cl, tv, ov, oc, tc, vn, oddv, extv in rows
        ]

    def insert_oex_prints(self, symbol: str, prints: Iterable[RawTrade]) -> int:
        rows = [
            (
                symbol,
                t.ts_ns,
                t.trade_id,
                t.price,
                t.size,
                t.exchange,
                ",".join(t.conditions),
                t.tape,
                t.prev_price,
                t.next_price,
            )
            for t in prints
        ]
        if not rows:
            return 0
        with self._conn() as conn:
            conn.executemany(
                """
                INSERT INTO oex_prints (
                    symbol, ts_ns, trade_id, price, size, exchange, conditions, tape, prev_price, next_price
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, ts_ns, trade_id, price, size) DO UPDATE SET
                    prev_price = COALESCE(excluded.prev_price, oex_prints.prev_price),
                    next_price = COALESCE(excluded.next_price, oex_prints.next_price)
                """,
                rows,
            )
        self._bump_symbol_version(symbol)
        return len(rows)

    def get_oex_prints(
        self,
        symbol: str,
        start_ns: int,
        end_ns: int,
        min_size: float = 0.0,
        min_notional: float = 0.0,
        size_mode: str = "or",
    ) -> list[RawTrade]:
        if min_size <= 0 and min_notional <= 0:
            filter_sql = ""
            params: tuple = (symbol, start_ns, end_ns)
        elif size_mode == "and":
            filter_sql = "AND size >= ? AND (price * size) >= ?"
            params = (symbol, start_ns, end_ns, min_size, min_notional)
        else:
            filter_sql = "AND (size >= ? OR (price * size) >= ?)"
            params = (symbol, start_ns, end_ns, min_size, min_notional)

        with self._conn() as conn:
            cur = conn.cursor()
            cur.row_factory = None
            rows = cur.execute(
                f"""
                SELECT ts_ns, trade_id, price, size, exchange, conditions, tape, prev_price, next_price
                FROM oex_prints
                WHERE symbol = ? AND ts_ns >= ? AND ts_ns < ? {filter_sql}
                ORDER BY ts_ns ASC
                """,
                params,
            ).fetchall()

        return [
            RawTrade(
                ts_ns=int(ts_ns),
                price=float(price),
                size=float(size),
                exchange=exchange,
                conditions=(
                    ("@",)
                    if conds == "@"
                    else (() if not conds else tuple(c for c in conds.split(",") if c))
                ),
                tape=tape,
                prev_price=prev_p,
                next_price=next_p,
                trade_id=int(trade_id or 0),
            )
            for ts_ns, trade_id, price, size, exchange, conds, tape, prev_p, next_p in rows
        ]

    # ── Quotes ─────────────────────────────────────────────────────────────────

    def upsert_quotes(self, symbol: str, quotes: Iterable[RawQuote]) -> int:
        rows = [
            (symbol, q.ts_ns, q.bid, q.ask, q.bid_sz, q.ask_sz, q.bid_exch, q.ask_exch)
            for q in quotes
        ]
        if not rows:
            return 0
        with self._conn() as conn:
            conn.executemany(
                """
                INSERT OR REPLACE INTO quotes (
                    symbol, ts_ns, bid, ask, bid_sz, ask_sz, bid_exch, ask_exch
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
        self._bump_symbol_version(symbol)
        return len(rows)

    def get_quotes_range(self, symbol: str, start_ns: int, end_ns: int) -> list[RawQuote]:
        with self._conn() as conn:
            cur = conn.cursor()
            cur.row_factory = None
            rows = cur.execute(
                """
                SELECT ts_ns, bid, ask, bid_sz, ask_sz, bid_exch, ask_exch
                FROM quotes
                WHERE symbol = ? AND ts_ns >= ? AND ts_ns <= ?
                ORDER BY ts_ns ASC
                """,
                (symbol, start_ns, end_ns),
            ).fetchall()
        return [
            RawQuote(
                ts_ns=int(ts_ns),
                bid=float(bid),
                ask=float(ask),
                bid_sz=float(bid_sz),
                ask_sz=float(ask_sz),
                bid_exch=bid_exch or "",
                ask_exch=ask_exch or "",
            )
            for ts_ns, bid, ask, bid_sz, ask_sz, bid_exch, ask_exch in rows
        ]

    def get_quotes_watermark(self, symbol: str, start_ns: int, end_ns: int) -> tuple[int, int]:
        """Fast index-covered quote count & latest timestamp for staleness cache keys."""
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT COUNT(*) AS cnt, COALESCE(MAX(ts_ns), 0) AS max_ts
                FROM quotes
                WHERE symbol = ? AND ts_ns >= ? AND ts_ns <= ?
                """,
                (symbol, start_ns, end_ns),
            ).fetchone()
        if not row:
            return (0, 0)
        return (int(row["cnt"]), int(row["max_ts"]))

    def get_latest_quote_before(self, symbol: str, ts_ns: int, max_lookback_ns: int) -> Optional[RawQuote]:
        with self._conn() as conn:
            r = conn.execute(
                """
                SELECT ts_ns, bid, ask, bid_sz, ask_sz, bid_exch, ask_exch
                FROM quotes
                WHERE symbol = ? AND ts_ns >= ? AND ts_ns <= ?
                ORDER BY ts_ns DESC
                LIMIT 1
                """,
                (symbol, ts_ns - max_lookback_ns, ts_ns),
            ).fetchone()
        if not r:
            return None
        return RawQuote(
            ts_ns=int(r["ts_ns"]),
            bid=float(r["bid"]),
            ask=float(r["ask"]),
            bid_sz=float(r["bid_sz"]),
            ask_sz=float(r["ask_sz"]),
            bid_exch=r["bid_exch"] or "",
            ask_exch=r["ask_exch"] or "",
        )

    # ── Fetch log & stats ──────────────────────────────────────────────────────

    def log_fetch(
        self,
        symbol: str,
        trade_date: str,
        trade_pages: int,
        total_trades: int,
        oex_prints_stored: int,
        quote_calls: int = 0,
        status: str = "ok",
        error: str = "",
    ) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO fetch_log (
                    symbol, trade_date, fetched_at, trade_pages,
                    total_trades, oex_prints_stored, quote_calls, status, error
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, trade_date) DO UPDATE SET
                    fetched_at = excluded.fetched_at,
                    trade_pages = excluded.trade_pages,
                    total_trades = excluded.total_trades,
                    oex_prints_stored = excluded.oex_prints_stored,
                    quote_calls = fetch_log.quote_calls + excluded.quote_calls,
                    status = excluded.status,
                    error = excluded.error
                """,
                (
                    symbol,
                    trade_date,
                    int(time.time()),
                    trade_pages,
                    total_trades,
                    oex_prints_stored,
                    quote_calls,
                    status,
                    error,
                ),
            )

    def get_cached_dates(self, symbol: str) -> list[str]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT trade_date FROM fetch_log
                WHERE symbol = ? AND status = 'ok'
                ORDER BY trade_date ASC
                """,
                (symbol,),
            ).fetchall()
        return [str(r["trade_date"]) for r in rows]

    def is_date_fresh(
        self,
        symbol: str,
        trade_date: str,
        ttl_seconds: int,
        include_holidays: bool = False,
        sealed_after_ts: Optional[int] = None,
    ) -> bool:
        now = int(time.time())
        with self._conn() as conn:
            row = conn.execute(
                """
                SELECT fetched_at, status FROM fetch_log
                WHERE symbol = ? AND trade_date = ?
                """,
                (symbol, trade_date),
            ).fetchone()
        if not row:
            return False
        valid_statuses = ("ok", "holiday_or_empty") if include_holidays else ("ok",)
        if row["status"] not in valid_statuses:
            return False
        fetched_at = int(row["fetched_at"])
        if sealed_after_ts is not None and fetched_at >= sealed_after_ts:
            return True
        return (now - fetched_at) <= ttl_seconds

    def get_symbol_stats(self, symbol: str) -> dict:
        with self._conn() as conn:
            mb = conn.execute(
                "SELECT COUNT(*) AS cnt FROM minute_buckets WHERE symbol = ?", (symbol,)
            ).fetchone()["cnt"]
            op = conn.execute(
                "SELECT COUNT(*) AS cnt FROM oex_prints WHERE symbol = ?", (symbol,)
            ).fetchone()["cnt"]
            qt = conn.execute(
                "SELECT COUNT(*) AS cnt FROM quotes WHERE symbol = ?", (symbol,)
            ).fetchone()["cnt"]
            db = conn.execute(
                "SELECT COUNT(*) AS cnt FROM daily_bars WHERE symbol = ?", (symbol,)
            ).fetchone()["cnt"]
            lf = conn.execute(
                "SELECT MAX(fetched_at) AS ts FROM fetch_log WHERE symbol = ?", (symbol,)
            ).fetchone()["ts"]
        return {
            "minute_buckets_count": int(mb),
            "oex_prints_count": int(op),
            "quotes_count": int(qt),
            "daily_bars_count": int(db),
            "last_fetched_at": int(lf) if lf else None,
        }

    def clear_symbol_day(self, symbol: str, start_ts_s: int, end_ts_s: int) -> None:
        with self._conn() as conn:
            conn.execute(
                "DELETE FROM minute_buckets WHERE symbol = ? AND ts_min >= ? AND ts_min < ?",
                (symbol, start_ts_s, end_ts_s),
            )
            conn.execute(
                "DELETE FROM oex_prints WHERE symbol = ? AND ts_ns >= ? AND ts_ns < ?",
                (symbol, start_ts_s * 1_000_000_000, end_ts_s * 1_000_000_000),
            )
        self._bump_symbol_version(symbol)

    # ── US-listed Equity Directory ─────────────────────────────────────────────

    def replace_assets(self, items: Iterable[tuple[str, str, str]]) -> int:
        now = int(time.time())
        rows = [(sym.upper(), name.strip(), exch.upper(), now) for sym, name, exch in items if sym]
        if not rows:
            return 0
        with self._conn() as conn:
            conn.execute("DELETE FROM assets")
            conn.executemany(
                "INSERT OR REPLACE INTO assets (symbol, name, exchange, updated_at) VALUES (?, ?, ?, ?)",
                rows,
            )
        return len(rows)

    def assets_fresh(self, max_age_sec: int = 86400 * 7) -> bool:
        now = int(time.time())
        with self._conn() as conn:
            row = conn.execute("SELECT COUNT(*) AS cnt, MAX(updated_at) AS ts FROM assets").fetchone()
        if not row or int(row["cnt"]) == 0 or row["ts"] is None:
            return False
        return (now - int(row["ts"])) <= max_age_sec

    def search_assets(self, query: str, limit: int = 15) -> list[dict]:
        q = query.strip().upper()
        if not q:
            return []
        like_sub = f"%{q}%"
        like_pre = f"{q}%"
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT symbol, name, exchange
                FROM assets
                WHERE symbol LIKE ? OR UPPER(name) LIKE ?
                ORDER BY
                    CASE
                        WHEN symbol = ? THEN 0
                        WHEN symbol LIKE ? THEN 1
                        WHEN symbol LIKE ? THEN 2
                        ELSE 3
                    END,
                    LENGTH(symbol) ASC,
                    symbol ASC
                LIMIT ?
                """,
                (like_sub, like_sub, q, like_pre, like_sub, limit),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_assets_by_symbols(self, symbols: list[str]) -> list[dict]:
        if not symbols:
            return []
        placeholders = ",".join("?" for _ in symbols)
        upper = [s.upper() for s in symbols]
        with self._conn() as conn:
            rows = conn.execute(
                f"SELECT symbol, name, exchange FROM assets WHERE symbol IN ({placeholders})",
                upper,
            ).fetchall()
        by_sym = {r["symbol"]: dict(r) for r in rows}
        return [by_sym[s] if s in by_sym else {"symbol": s, "name": "", "exchange": "US"} for s in upper]

    # ── FINRA RegSHO Daily Short Volume ────────────────────────────────────────

    def has_finra_short_date(self, trade_date: str) -> bool:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT 1 FROM finra_short_volume WHERE trade_date = ? LIMIT 1",
                (trade_date,),
            ).fetchone()
        return row is not None

    def upsert_finra_short_volume(
        self,
        trade_date: str,
        rows: Iterable[tuple[str, float, float, float, str]],
    ) -> int:
        now = int(time.time())
        payload = [
            (sym.upper().strip(), trade_date, float(sv), float(sev), float(tv), mkt, now)
            for sym, sv, sev, tv, mkt in rows
            if sym
        ]
        if not payload:
            return 0
        with self._conn() as conn:
            conn.executemany(
                """
                INSERT INTO finra_short_volume (
                    symbol, trade_date, short_volume, short_exempt_volume, total_volume, market, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, trade_date) DO UPDATE SET
                    short_volume = excluded.short_volume,
                    short_exempt_volume = excluded.short_exempt_volume,
                    total_volume = excluded.total_volume,
                    market = excluded.market,
                    fetched_at = excluded.fetched_at
                """,
                payload,
            )
        return len(payload)

    def get_finra_short_volume(self, symbol: str, limit: int = 10) -> list[dict]:
        sym = symbol.upper().strip()
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT trade_date, short_volume, short_exempt_volume, total_volume, market
                FROM finra_short_volume
                WHERE symbol = ?
                ORDER BY trade_date DESC
                LIMIT ?
                """,
                (sym, limit),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_finra_short_dates(self, limit: int = 15) -> list[str]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT DISTINCT trade_date FROM finra_short_volume ORDER BY trade_date DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [str(r["trade_date"]) for r in rows]

    def get_finra_short_movers(
        self,
        *,
        min_total_vol: float = 500_000.0,
        limit: int = 30,
    ) -> list[dict]:
        """Rank liquid US symbols by latest FINRA RegSHO short-volume ratio spike or covering shift."""
        dates = self.get_finra_short_dates(limit=7)
        if not dates:
            return []
        latest_date = dates[0]
        placeholders = ",".join("?" for _ in dates)
        with self._conn() as conn:
            rows = conn.execute(
                f"""
                WITH recent AS (
                    SELECT
                        symbol,
                        trade_date,
                        short_volume,
                        short_exempt_volume,
                        total_volume,
                        CASE WHEN total_volume > 0 THEN (short_volume * 100.0 / total_volume) ELSE 0.0 END AS short_pct,
                        CASE WHEN total_volume > 0 THEN (short_exempt_volume * 100.0 / total_volume) ELSE 0.0 END AS exempt_pct
                    FROM finra_short_volume
                    WHERE trade_date IN ({placeholders})
                ),
                latest AS (
                    SELECT * FROM recent
                    WHERE trade_date = ? AND total_volume >= ?
                ),
                hist AS (
                    SELECT
                        symbol,
                        AVG(short_pct) AS avg_short_pct,
                        COUNT(*) AS days_count
                    FROM recent
                    WHERE trade_date != ?
                    GROUP BY symbol
                )
                SELECT
                    l.symbol,
                    l.trade_date,
                    l.short_volume,
                    l.short_exempt_volume,
                    l.total_volume,
                    ROUND(l.short_pct, 2) AS short_vol_pct,
                    ROUND(l.exempt_pct, 3) AS short_exempt_pct,
                    ROUND(COALESCE(h.avg_short_pct, l.short_pct), 2) AS avg_5d_short_pct,
                    ROUND(l.short_pct - COALESCE(h.avg_short_pct, l.short_pct), 2) AS delta_short_pct,
                    COALESCE(h.days_count, 0) + 1 AS days_sampled,
                    COALESCE(a.name, '') AS name,
                    COALESCE(a.exchange, '') AS exchange
                FROM latest l
                LEFT JOIN hist h ON h.symbol = l.symbol
                LEFT JOIN assets a ON a.symbol = l.symbol
                WHERE l.symbol NOT GLOB '*[+^/=]*' AND LENGTH(l.symbol) <= 6
                ORDER BY (
                    ABS(l.short_pct - COALESCE(h.avg_short_pct, l.short_pct))
                    * CASE WHEN COALESCE(h.days_count, 0) >= 2 THEN 1.4 ELSE 0.7 END
                    + l.short_pct * 0.25
                ) DESC,
                         l.total_volume DESC
                LIMIT ?
                """,
                (*dates, latest_date, float(min_total_vol), latest_date, int(limit)),
            ).fetchall()
        return [dict(r) for r in rows]

    # ── Scanner Universe & Persistence Health ──────────────────────────────────

    def get_cached_symbols(self, limit: int = 100) -> list[str]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT symbol, MAX(ts) AS last_ts
                FROM (
                    SELECT symbol, fetched_at AS ts FROM fetch_log
                    UNION ALL
                    SELECT symbol, MAX(ts_min) AS ts FROM minute_buckets GROUP BY symbol
                    UNION ALL
                    SELECT symbol, MAX(ts) AS ts FROM daily_bars GROUP BY symbol
                )
                GROUP BY symbol
                ORDER BY last_ts DESC
                LIMIT ?
                """,
                (int(limit),),
            ).fetchall()
        return [str(r["symbol"]).upper() for r in rows if r["symbol"]]

    def wal_checkpoint(self, mode: str = "PASSIVE") -> tuple[int, int, int]:
        safe_mode = mode.upper().strip()
        if safe_mode not in ("PASSIVE", "FULL", "RESTART", "TRUNCATE"):
            safe_mode = "PASSIVE"
        with self._conn() as conn:
            row = conn.execute(f"PRAGMA wal_checkpoint({safe_mode});").fetchone()
        if row is None:
            return (0, 0, 0)
        return (int(row[0]), int(row[1]), int(row[2]))

    def get_cache_health(self) -> dict:
        tables = (
            "daily_bars",
            "intraday_bars",
            "minute_buckets",
            "oex_prints",
            "quotes",
            "finra_short_volume",
            "assets",
            "meta_cache",
        )
        counts: dict[str, int] = {}
        with self._conn() as conn:
            journal_row = conn.execute("PRAGMA journal_mode;").fetchone()
            journal_mode = str(journal_row[0]) if journal_row else "unknown"
            for tbl in tables:
                counts[tbl] = int(conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0])
            sym_rows = conn.execute("SELECT DISTINCT symbol FROM minute_buckets ORDER BY symbol ASC").fetchall()
            finra_rows = conn.execute(
                "SELECT DISTINCT trade_date FROM finra_short_volume ORDER BY trade_date DESC LIMIT 10"
            ).fetchall()

        db_bytes = self.db_path.stat().st_size if self.db_path.exists() else 0
        wal_path = self.db_path.with_name(f"{self.db_path.name}-wal")
        wal_bytes = wal_path.stat().st_size if wal_path.exists() else 0

        return {
            "db_path": str(self.db_path),
            "db_size_bytes": db_bytes,
            "wal_size_bytes": wal_bytes,
            "journal_mode": journal_mode,
            "table_counts": counts,
            "tick_symbols": [str(r[0]) for r in sym_rows],
            "tick_symbols_count": len(sym_rows),
            "finra_dates": [str(r[0]) for r in finra_rows],
        }

    def prune_old_data(
        self,
        *,
        keep_days: int = 45,
        prune_quotes_days: int = 14,
        finra_keep_days: int = 30,
        daily_keep_days: int = 420,
    ) -> dict:
        """Delete expired high-granularity cache rows while retaining multi-day baselines, then checkpoint WAL."""
        from datetime import datetime, timedelta, timezone

        now_sec = int(time.time())
        tick_cutoff_sec = now_sec - max(1, int(keep_days)) * 86400
        tick_cutoff_ns = tick_cutoff_sec * 1_000_000_000
        tick_cutoff_date = (datetime.now(timezone.utc) - timedelta(days=max(1, int(keep_days)))).date().isoformat()
        quote_cutoff_ns = (now_sec - max(1, int(prune_quotes_days)) * 86400) * 1_000_000_000
        daily_cutoff_sec = now_sec - max(30, int(daily_keep_days)) * 86400
        finra_cutoff_date = (datetime.now(timezone.utc) - timedelta(days=max(7, int(finra_keep_days)))).date().isoformat()
        meta_cutoff_sec = now_sec - 7 * 86400

        deleted: dict[str, int] = {}
        with self._conn() as conn:
            deleted["minute_buckets"] = conn.execute(
                "DELETE FROM minute_buckets WHERE ts_min < ?", (tick_cutoff_sec,)
            ).rowcount
            deleted["oex_prints"] = conn.execute(
                "DELETE FROM oex_prints WHERE ts_ns < ?", (tick_cutoff_ns,)
            ).rowcount
            deleted["intraday_bars"] = conn.execute(
                "DELETE FROM intraday_bars WHERE ts_min < ?", (tick_cutoff_sec,)
            ).rowcount
            deleted["fetch_log"] = conn.execute(
                "DELETE FROM fetch_log WHERE trade_date < ?", (tick_cutoff_date,)
            ).rowcount
            deleted["quotes"] = conn.execute(
                "DELETE FROM quotes WHERE ts_ns < ?", (quote_cutoff_ns,)
            ).rowcount
            deleted["finra_short_volume"] = conn.execute(
                "DELETE FROM finra_short_volume WHERE trade_date < ?", (finra_cutoff_date,)
            ).rowcount
            deleted["daily_bars"] = conn.execute(
                "DELETE FROM daily_bars WHERE ts < ?", (daily_cutoff_sec,)
            ).rowcount
            deleted["meta_cache"] = conn.execute(
                "DELETE FROM meta_cache WHERE fetched_at < ?", (meta_cutoff_sec,)
            ).rowcount

        self.wal_checkpoint("TRUNCATE")
        with self._pool_lock:
            self._global_version += 1
        health = self.get_cache_health()
        return {
            "deleted": deleted,
            "total_deleted": sum(max(0, v) for v in deleted.values()),
            "db_size_bytes": health["db_size_bytes"],
            "wal_size_bytes": health["wal_size_bytes"],
        }

