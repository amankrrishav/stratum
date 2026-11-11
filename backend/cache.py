"""SQLite local cache for daily bars, 1m buckets, FINRA 'D' prints, quotes, and metadata."""

from __future__ import annotations

import json
import sqlite3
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
    symbol      TEXT NOT NULL,
    ts_min      INTEGER NOT NULL,
    open        REAL NOT NULL,
    high        REAL NOT NULL,
    low         REAL NOT NULL,
    close       REAL NOT NULL,
    total_vol   REAL NOT NULL,
    oex_vol     REAL NOT NULL,
    oex_count   INTEGER NOT NULL,
    total_count INTEGER NOT NULL,
    vwap_num    REAL NOT NULL,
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
"""


class CacheStore:
    """Thread-safe SQLite store backed by WAL mode."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.executescript(SCHEMA_SQL)
            self._migrate_oex_prints_if_needed(conn)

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

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA synchronous=NORMAL;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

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
        return len(rows)

    def get_daily_bars(self, symbol: str, start_ts: int, end_ts: int) -> list[dict]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT ts, open, high, low, close, volume, trade_count, vwap
                FROM daily_bars
                WHERE symbol = ? AND ts >= ? AND ts <= ?
                ORDER BY ts ASC
                """,
                (symbol, start_ts, end_ts),
            ).fetchall()
        return [dict(r) for r in rows]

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
        return len(rows)

    def get_intraday_bars(self, symbol: str, start_ts: int, end_ts: int) -> list[dict]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT ts_min, open, high, low, close, volume
                FROM intraday_bars
                WHERE symbol = ? AND ts_min >= ? AND ts_min < ?
                ORDER BY ts_min ASC
                """,
                (symbol, start_ts, end_ts),
            ).fetchall()
        return [dict(r) for r in rows]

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
                    total_vol, oex_vol, oex_count, total_count, vwap_num
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(symbol, ts_min) DO UPDATE SET
                    open = excluded.open,
                    high = excluded.high,
                    low = excluded.low,
                    close = excluded.close,
                    total_vol = excluded.total_vol,
                    oex_vol = excluded.oex_vol,
                    oex_count = excluded.oex_count,
                    total_count = excluded.total_count,
                    vwap_num = excluded.vwap_num
                """,
                rows,
            )
        return len(rows)

    def get_minute_buckets(self, symbol: str, start_ts: int, end_ts: int) -> list[dict]:
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT ts_min, open, high, low, close, total_vol, oex_vol, oex_count, total_count, vwap_num
                FROM minute_buckets
                WHERE symbol = ? AND ts_min >= ? AND ts_min < ?
                ORDER BY ts_min ASC
                """,
                (symbol, start_ts, end_ts),
            ).fetchall()
        return [dict(r) for r in rows]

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
            rows = conn.execute(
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
                ts_ns=int(r["ts_ns"]),
                price=float(r["price"]),
                size=float(r["size"]),
                exchange=r["exchange"],
                conditions=tuple(c for c in r["conditions"].split(",") if c),
                tape=r["tape"],
                prev_price=r["prev_price"],
                next_price=r["next_price"],
                trade_id=int(r["trade_id"] or 0),
            )
            for r in rows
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
        return len(rows)

    def get_quotes_range(self, symbol: str, start_ns: int, end_ns: int) -> list[RawQuote]:
        with self._conn() as conn:
            rows = conn.execute(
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
                ts_ns=int(r["ts_ns"]),
                bid=float(r["bid"]),
                ask=float(r["ask"]),
                bid_sz=float(r["bid_sz"]),
                ask_sz=float(r["ask_sz"]),
                bid_exch=r["bid_exch"] or "",
                ask_exch=r["ask_exch"] or "",
            )
            for r in rows
        ]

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

