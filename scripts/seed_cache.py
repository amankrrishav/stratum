"""One-shot cache seeder for default tickers using Alpaca Delayed SIP."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.cache import CacheStore
from backend.config import DEFAULT_TICKERS, settings
from backend.fetcher import AlpacaFetcher


def main() -> int:
    parser = argparse.ArgumentParser(description="Seed local SQLite dark pool cache.")
    parser.add_argument("--tickers", nargs="*", default=DEFAULT_TICKERS, help="Tickers to fetch")
    parser.add_argument("--days", type=int, default=1, help="Trading days per ticker (1-30)")
    parser.add_argument("--force", action="store_true", help="Re-fetch even if cached")
    args = parser.parse_args()

    if not settings.has_alpaca_keys:
        print("ERROR: Set ALPACA_API_KEY and ALPACA_SECRET_KEY in .env first.", file=sys.stderr)
        return 1

    cache = CacheStore(settings.db_path)
    try:
        fetcher = AlpacaFetcher(settings, cache)

        for sym in args.tickers:
            sym = sym.upper().strip()
            print(f"==> Seeding {sym} ({args.days} day(s))...")
            res = fetcher.fetch_recent_days(sym, days=args.days, force=args.force)
            print(
                f"    dates={res['dates_fetched']} trades={res['trades_processed']:,} "
                f"oex_stored={res['oex_prints_stored']:,}"
            )
        print("Done.")
        return 0
    finally:
        cache.close()


if __name__ == "__main__":
    raise SystemExit(main())

