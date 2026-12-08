"""FastAPI application for the Dark Pool (Off-Exchange) Detector."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
import json
from pathlib import Path
import re
import threading
import time
from typing import Any, Literal, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.bucketer import (
    VALID_RESOLUTIONS,
    bucket_end_seconds,
    build_candles_with_meta,
    cadence_window_bounds_ns,
    compute_adv_dollars_20d,
    is_auction_window,
    resolve_effective_notional,
    resolve_effective_stale_ms,
    select_priority_prints,
    summarize_ticker_footprint,
)
from backend.cache import CacheStore
from backend.classifier import (
    aggregate_bucket_classification,
    classify_prints,
)
from backend.config import DEFAULT_TICKERS, OFF_EXCHANGE_CODE, Settings, settings
from backend.demo_data import generate_demo_bucket_detail, generate_demo_candles
from backend.fetcher import AlpacaFetcher, ns_to_iso
from backend.intelligence import IntelligenceService
from backend.scanner import scan_finra_short_movers, scan_watchlist, resolve_scanner_symbols
from backend.models import (
    BucketDetailOut,
    CandlesResponseOut,
    ClassifiedPrintOut,
    ClusterProgramOut,
    FetchRequestIn,
    FetchResponseOut,
    MacroResponseOut,
    StatusOut,
    TickerProfileOut,
)


class ScannerWarmIn(BaseModel):
    symbols: Optional[list[str]] = None
    days: int = Field(default=1, ge=1, le=5)
    force: bool = False


class CachePruneIn(BaseModel):
    keep_days: int = Field(default=45, ge=7, le=365)
    prune_quotes_days: int = Field(default=14, ge=3, le=180)


def create_app(cfg: Optional[Settings] = None) -> FastAPI:
    active_cfg = cfg or settings
    cache = CacheStore(active_cfg.db_path)
    fetcher = AlpacaFetcher(active_cfg, cache)
    intel_service = IntelligenceService(cache, fetcher)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        intel_service.stop()
        try:
            cache.wal_checkpoint("TRUNCATE")
        except Exception:
            pass
        cache.close()

    stale_cadence_cache: OrderedDict[tuple, float] = OrderedDict()
    stale_cadence_lock = threading.Lock()

    app = FastAPI(
        title="Stratum API",
        description="Stratum: Institutional dark pool flow & print detection engine by Askrovane Pvt Ltd.",
        version="1.0.0",
        lifespan=lifespan,
    )
    app.state.settings = active_cfg
    app.state.cache = cache
    app.state.fetcher = fetcher
    app.state.intel_service = intel_service

    app.add_middleware(
        CORSMiddleware,
        allow_origins=active_cfg.cors_origins if active_cfg.cors_origins else ["*"],
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )

    def _build(
        symbol: str,
        resolution: str,
        *,
        lookback_days: int,
        z_threshold: float,
        min_size: float,
        min_notional: float,
        size_mode: str,
        stale_ms: float,
        auto_stale: bool,
        auto_adv: bool,
        exclude_retail_subpenny: bool,
        suppress_auction: bool,
    ) -> tuple[list, dict]:
        return build_candles_with_meta(
            cache=cache,
            symbol=symbol,
            resolution=resolution,
            lookback_days=lookback_days,
            z_threshold=z_threshold,
            fallback_mult=active_cfg.default_fallback_mult,
            min_size=min_size,
            min_notional=min_notional,
            size_mode=size_mode,
            stale_ms=stale_ms,
            auto_stale=auto_stale,
            auto_adv=auto_adv,
            exclude_retail_subpenny=exclude_retail_subpenny,
            suppress_auction=suppress_auction,
            cluster_window_sec=active_cfg.default_cluster_window_sec,
        )

    def _enrich_flagged_buckets(
        symbol: str,
        resolution: str,
        candles: list,
        *,
        min_size: float,
        eff_notional: float,
        size_mode: str,
        exclude_retail_subpenny: bool = True,
        max_buckets: int = 12,
    ) -> int:
        """Enrich NBBO quotes for newest unresolved flagged buckets matching active block filters."""
        if not fetcher.is_configured:
            return 0
        flagged = [c for c in candles if c.flagged and c.large_prints > 0][-max_buckets:]
        unresolved = [c for c in flagged if c.side in (None, "UNKNOWN")]
        if not unresolved:
            return 0
        calls = 0
        for bucket in reversed(unresolved):
            b_start_ns = bucket.time * 1_000_000_000
            b_end_ns = bucket_end_seconds(bucket.time, resolution) * 1_000_000_000
            prints = cache.get_oex_prints(
                symbol,
                b_start_ns,
                b_end_ns,
                min_size=min_size,
                min_notional=eff_notional,
                size_mode=size_mode,
            )
            priority = select_priority_prints(
                prints, limit=60, exclude_retail_subpenny=exclude_retail_subpenny
            )
            calls += fetcher.ensure_quotes_for_prints(symbol, priority, max_api_calls=15)
        return calls

    def _on_bg_complete(sym: str) -> None:
        for res in ("1m", "1h"):
            c_list, meta = _build(
                sym,
                res,
                lookback_days=active_cfg.default_lookback_days,
                z_threshold=active_cfg.default_z_threshold,
                min_size=active_cfg.default_min_size,
                min_notional=active_cfg.default_min_notional,
                size_mode=active_cfg.default_size_mode,
                stale_ms=active_cfg.default_stale_ms,
                auto_stale=active_cfg.default_auto_stale,
                auto_adv=active_cfg.default_auto_adv,
                exclude_retail_subpenny=active_cfg.default_exclude_retail_subpenny,
                suppress_auction=active_cfg.default_suppress_auction,
            )
            _enrich_flagged_buckets(
                sym,
                res,
                c_list,
                min_size=active_cfg.default_min_size,
                eff_notional=meta["effective_min_notional"],
                size_mode=active_cfg.default_size_mode,
                exclude_retail_subpenny=active_cfg.default_exclude_retail_subpenny,
            )

    @app.get("/api/health")
    def health() -> dict:
        return {
            "status": "ok",
            "product": "Stratum",
            "parent_company": "Askrovane Pvt Ltd",
            "organization": "Askrovane Pvt Ltd",
            "alpaca_configured": fetcher.is_configured,
            "feed": active_cfg.alpaca_feed,
            "off_exchange_code": OFF_EXCHANGE_CODE,
        }

    @app.get("/api/defaults")
    def get_defaults() -> dict:
        if fetcher.is_configured and not cache.assets_fresh():
            threading.Thread(target=fetcher.sync_us_listed_assets, daemon=True, name="sync-assets").start()
        return {
            "tickers": DEFAULT_TICKERS,
            "off_exchange_code": OFF_EXCHANGE_CODE,
            "thresholds": {
                "z_threshold": active_cfg.default_z_threshold,
                "min_size": active_cfg.default_min_size,
                "min_notional": active_cfg.default_min_notional,
                "size_mode": active_cfg.default_size_mode,
                "lookback_days": active_cfg.default_lookback_days,
                "stale_ms": active_cfg.default_stale_ms,
                "auto_stale": active_cfg.default_auto_stale,
                "auto_adv": active_cfg.default_auto_adv,
                "exclude_retail_subpenny": active_cfg.default_exclude_retail_subpenny,
                "suppress_auction": active_cfg.default_suppress_auction,
            },
        }

    @app.get("/api/search")
    def search_tickers(
        q: str = Query(default="", max_length=40),
        limit: int = Query(default=15, ge=1, le=30),
    ) -> dict:
        results = fetcher.search_us_tickers(q, limit=limit)
        return {"query": q, "results": results}

    @app.get("/api/exchanges")
    def get_exchanges() -> dict:
        table = fetcher.get_exchange_table()
        return {
            "off_exchange_code": OFF_EXCHANGE_CODE,
            "finra_label": table.get(OFF_EXCHANGE_CODE, "UNKNOWN"),
            "exchanges": table,
        }

    @app.get("/api/macro", response_model=MacroResponseOut)
    def get_macro() -> dict:
        return fetcher.get_macro_benchmarks()

    @app.get("/api/ticker-profile", response_model=TickerProfileOut)
    def get_ticker_profile(symbol: str = Query(..., min_length=1, max_length=12)) -> TickerProfileOut:
        sym = symbol.upper().strip()
        if not sym:
            raise HTTPException(status_code=400, detail="Invalid symbol")

        ext = fetcher.get_ticker_profile(sym)
        assets = cache.get_assets_by_symbols([sym])
        asset = assets[0] if assets else {}

        footprint = summarize_ticker_footprint(cache, sym, spot_price=ext.get("price"))
        price = ext.get("price")
        prev_close = ext.get("prev_close")
        change = ext.get("change")
        change_pct = ext.get("change_pct")
        day_high = ext.get("day_high")
        day_low = ext.get("day_low")
        day_volume = ext.get("day_volume")

        # Fallback OHLCV from SQLite daily_bars when Yahoo spot is unavailable
        if price is None or day_volume is None:
            now_sec = int(time.time())
            dbars = cache.get_daily_bars(sym, now_sec - 40 * 86400, now_sec + 86400)
            if dbars:
                last_b = dbars[-1]
                price = price if price is not None else round(float(last_b["close"]), 4)
                day_high = day_high if day_high is not None else round(float(last_b["high"]), 4)
                day_low = day_low if day_low is not None else round(float(last_b["low"]), 4)
                day_volume = day_volume if day_volume is not None else float(last_b["volume"])
                if prev_close is None and len(dbars) >= 2:
                    prev_close = round(float(dbars[-2]["close"]), 4)
                if change is None and price is not None and prev_close not in (None, 0.0):
                    change = round(price - prev_close, 4)
                    change_pct = round(((price - prev_close) / prev_close) * 100.0, 2)

        adv_vol_20d = footprint["adv_vol_20d"]
        rvol = (
            round(float(day_volume) / float(adv_vol_20d), 2)
            if (day_volume is not None and adv_vol_20d and adv_vol_20d > 0)
            else None
        )
        vwap = footprint["vwap"]
        vwap_dist_pct = (
            round(((price - vwap) / vwap) * 100.0, 2)
            if (price is not None and vwap and vwap > 0)
            else None
        )

        return TickerProfileOut(
            symbol=sym,
            name=ext.get("name") or str(asset.get("name") or sym),
            exchange=ext.get("exchange") or str(asset.get("exchange") or ""),
            sector=ext.get("sector") or "",
            industry=ext.get("industry") or "",
            quote_type=ext.get("quote_type") or "",
            price=price,
            prev_close=prev_close,
            change=change,
            change_pct=change_pct,
            day_high=day_high,
            day_low=day_low,
            day_volume=day_volume,
            adv_vol_20d=adv_vol_20d,
            adv_dollars_20d=footprint["adv_dollars_20d"],
            rvol=rvol,
            vwap=vwap,
            vwap_dist_pct=vwap_dist_pct,
            w52_high=ext.get("w52_high") if ext.get("w52_high") is not None else footprint["w52_high"],
            w52_low=ext.get("w52_low") if ext.get("w52_low") is not None else footprint["w52_low"],
            oex_pct_session=footprint["oex_pct_session"],
            oex_volume_session=footprint["oex_volume_session"],
            total_volume_session=footprint["total_volume_session"],
            buy_pct=footprint["buy_pct"],
            sell_pct=footprint["sell_pct"],
            unknown_pct=footprint["unknown_pct"],
            net_side=footprint["net_side"],
            top_levels=footprint["top_levels"],
            news=ext.get("news") or [],
            source=ext.get("source") or "unavailable",
            updated_at=int(ext.get("updated_at") or time.time()),
        )

    @app.get("/api/ticker-intel")
    def get_ticker_intel(
        symbol: str = Query(..., min_length=1, max_length=12),
        force: bool = False,
    ) -> dict[str, Any]:
        sym = symbol.upper().strip()
        if not sym:
            raise HTTPException(status_code=400, detail="Invalid symbol")
        return intel_service.get_ticker_intelligence(sym, force_refresh=force)

    @app.get("/api/candles", response_model=CandlesResponseOut)
    def get_candles(
        symbol: str = Query(..., min_length=1, max_length=12),
        resolution: Literal["1m", "1h", "1d", "1w", "1M", "1Y"] = "1h",
        lookback_days: int = Query(default=30, ge=1, le=90),
        z_threshold: float = Query(default=2.0, ge=0.5, le=5.0),
        min_size: float = Query(default=10_000, ge=0, le=500_000),
        min_notional: float = Query(default=200_000.0, ge=0, le=50_000_000),
        size_mode: Literal["or", "and"] = "or",
        stale_ms: float = Query(default=500.0, ge=50.0, le=10_000.0),
        auto_stale: bool = True,
        auto_adv: bool = True,
        exclude_retail_subpenny: bool = True,
        suppress_auction: bool = True,
        auto_fetch: bool = True,
    ) -> CandlesResponseOut:
        if resolution not in VALID_RESOLUTIONS:
            raise HTTPException(status_code=400, detail="Unsupported resolution")

        sym = symbol.upper().strip()
        cached_dates = cache.get_cached_dates(sym)
        warning: Optional[str] = None

        if fetcher.is_configured and auto_fetch:
            stats = cache.get_symbol_stats(sym)
            need_daily = stats["daily_bars_count"] == 0
            recent_intraday_cutoff = int(time.time()) - 7 * 86400
            need_intraday = resolution in ("1m", "1h") and not cache.get_intraday_bars(
                sym, recent_intraday_cutoff, 2**50
            )
            if need_daily or need_intraday:
                seed_errors: list[str] = []
                with ThreadPoolExecutor(max_workers=2) as pool:
                    futures = []
                    if need_daily:
                        futures.append(pool.submit(fetcher.fetch_daily_bars, sym, 1100))
                    if need_intraday:
                        futures.append(pool.submit(fetcher.fetch_intraday_bars, sym, 7))
                    for fut in futures:
                        try:
                            fut.result()
                        except Exception as exc:
                            seed_errors.append(str(exc))
                if seed_errors:
                    warning = f"Alpaca bar seed failed: {'; '.join(seed_errors)}"

            if fetcher.needs_latest_day_refresh(sym):
                fetcher.start_background_fetch(sym, days=1, force=False, on_complete=_on_bg_complete)
                if not warning:
                    warning = f"Refreshing latest {sym} delayed SIP session in background..."

        if not cached_dates and not fetcher.is_configured:
            demo = generate_demo_candles(
                sym,
                resolution,
                lookback_days=lookback_days,
                z_threshold=z_threshold,
                min_size=min_size,
                min_notional=min_notional,
                suppress_auction=suppress_auction,
            )
            return CandlesResponseOut(
                symbol=sym,
                resolution=resolution,
                mode="demo_sample",
                feed="demo_offline",
                tick_days_cached=[],
                candles=demo,
                api_calls_remaining_rpm=fetcher.limiter.remaining_rpm(),
                warning="Alpaca keys missing in .env — displaying deterministic offline sample data.",
            )

        candles, meta = _build(
            sym,
            resolution,
            lookback_days=lookback_days,
            z_threshold=z_threshold,
            min_size=min_size,
            min_notional=min_notional,
            size_mode=size_mode,
            stale_ms=stale_ms,
            auto_stale=auto_stale,
            auto_adv=auto_adv,
            exclude_retail_subpenny=exclude_retail_subpenny,
            suppress_auction=suppress_auction,
        )

        # Auto-enrich unresolved newest flagged buckets only on interactive chart loads (skip on auto_fetch=false mini-charts/flags)
        flagged_tail = [c for c in candles if c.flagged and c.large_prints > 0][-3:]
        if auto_fetch and fetcher.is_configured and any(c.side in (None, "UNKNOWN") for c in flagged_tail):
            used = _enrich_flagged_buckets(
                sym,
                resolution,
                candles,
                min_size=min_size,
                eff_notional=meta["effective_min_notional"],
                size_mode=size_mode,
                exclude_retail_subpenny=exclude_retail_subpenny,
                max_buckets=3,
            )
            if used > 0:
                candles, meta = _build(
                    sym,
                    resolution,
                    lookback_days=lookback_days,
                    z_threshold=z_threshold,
                    min_size=min_size,
                    min_notional=min_notional,
                    size_mode=size_mode,
                    stale_ms=stale_ms,
                    auto_stale=auto_stale,
                    auto_adv=auto_adv,
                    exclude_retail_subpenny=exclude_retail_subpenny,
                    suppress_auction=suppress_auction,
                )

        mode = "live_delayed_sip" if fetcher.is_configured else "cached_only"
        return CandlesResponseOut(
            symbol=sym,
            resolution=resolution,
            mode=mode,
            feed=active_cfg.alpaca_feed,
            tick_days_cached=cached_dates,
            candles=candles,
            api_calls_remaining_rpm=fetcher.limiter.remaining_rpm(),
            effective_min_notional=meta["effective_min_notional"],
            adv_dollars_20d=meta["adv_dollars_20d"],
            effective_stale_ms=meta["effective_stale_ms"],
            baseline_mode=meta["baseline_mode"],
            warning=warning,
        )

    @app.get("/api/flags")
    def get_flags(
        symbol: str = Query(..., min_length=1, max_length=12),
        resolution: Literal["1m", "1h", "1d", "1w", "1M", "1Y"] = "1h",
        lookback_days: int = Query(default=30, ge=1, le=90),
        z_threshold: float = Query(default=2.0, ge=0.5, le=5.0),
        min_size: float = Query(default=10_000, ge=0, le=500_000),
        min_notional: float = Query(default=200_000.0, ge=0, le=50_000_000),
        size_mode: Literal["or", "and"] = "or",
        stale_ms: float = Query(default=500.0, ge=50.0, le=10_000.0),
        auto_stale: bool = True,
        auto_adv: bool = True,
        exclude_retail_subpenny: bool = True,
        suppress_auction: bool = True,
    ) -> dict:
        resp = get_candles(
            symbol=symbol,
            resolution=resolution,
            lookback_days=lookback_days,
            z_threshold=z_threshold,
            min_size=min_size,
            min_notional=min_notional,
            size_mode=size_mode,
            stale_ms=stale_ms,
            auto_stale=auto_stale,
            auto_adv=auto_adv,
            exclude_retail_subpenny=exclude_retail_subpenny,
            suppress_auction=suppress_auction,
            auto_fetch=False,
        )
        return {
            "symbol": resp.symbol,
            "resolution": resp.resolution,
            "mode": resp.mode,
            "flags": [c for c in resp.candles if c.flagged],
        }

    @app.get("/api/trades", response_model=BucketDetailOut)
    def get_bucket_trades(
        symbol: str = Query(..., min_length=1, max_length=12),
        resolution: Literal["1m", "1h", "1d", "1w", "1M", "1Y"] = "1h",
        bucket_time: int = Query(...),
        lookback_days: int = Query(default=30, ge=1, le=90),
        min_size: float = Query(default=10_000, ge=0, le=500_000),
        min_notional: float = Query(default=200_000.0, ge=0, le=50_000_000),
        size_mode: Literal["or", "and"] = "or",
        stale_ms: float = Query(default=500.0, ge=50.0, le=10_000.0),
        auto_stale: bool = True,
        auto_adv: bool = True,
        exclude_retail_subpenny: bool = True,
        bvc_buy_fraction: Optional[float] = Query(default=None),
        z_score: Optional[float] = Query(default=None),
        baseline_oex_pct: Optional[float] = Query(default=None),
        oex_pct: float = Query(default=0.0),
        oex_volume: float = Query(default=0.0),
        total_volume: float = Query(default=0.0),
        ref_price: float = Query(default=100.0),
    ) -> BucketDetailOut:
        sym = symbol.upper().strip()
        cached_dates = cache.get_cached_dates(sym)

        if not cached_dates and not fetcher.is_configured:
            return generate_demo_bucket_detail(
                sym,
                resolution,
                bucket_time,
                ref_price=ref_price,
                min_size=min_size,
                min_notional=min_notional,
                bvc_buy_fraction=bvc_buy_fraction,
                z_score=z_score,
                baseline_oex=baseline_oex_pct,
                oex_pct=oex_pct or 58.0,
                volume=total_volume or 1_200_000.0,
            )

        effective_notional = resolve_effective_notional(
            min_notional, compute_adv_dollars_20d(cache, sym), auto_adv=auto_adv
        )

        end_sec = bucket_end_seconds(bucket_time, resolution)
        start_ns = bucket_time * 1_000_000_000
        end_ns = end_sec * 1_000_000_000

        prints = cache.get_oex_prints(
            sym,
            start_ns,
            end_ns,
            min_size=min_size,
            min_notional=effective_notional,
            size_mode=size_mode,
        )

        api_calls_used = 0
        if prints and fetcher.is_configured:
            # Cap single click quote enrichment to top-notional institutional prints
            priority_prints = select_priority_prints(
                prints, limit=250, exclude_retail_subpenny=exclude_retail_subpenny
            )
            api_calls_used = fetcher.ensure_quotes_for_prints(sym, priority_prints, max_api_calls=35)

        quotes = cache.get_quotes_range(sym, start_ns - 300_000_000_000, end_ns)
        effective_stale_ms = stale_ms
        if auto_stale:
            cadence_start_ns, cadence_end_ns = cadence_window_bounds_ns(
                resolution, lookback_days, start_ns, end_ns
            )
            q_cnt, q_max_ts = cache.get_quotes_watermark(sym, cadence_start_ns, cadence_end_ns)
            cadence_key = (
                sym,
                resolution,
                lookback_days,
                round(stale_ms, 1),
                round(min_size, 1),
                round(effective_notional, 1),
                size_mode,
                q_cnt,
                q_max_ts,
            )
            cached_stale = None
            if q_cnt >= 9:
                with stale_cadence_lock:
                    cached_stale = stale_cadence_cache.get(cadence_key)
                    if cached_stale is not None:
                        stale_cadence_cache.move_to_end(cadence_key)

            if cached_stale is not None:
                effective_stale_ms = cached_stale
            else:
                range_quotes = cache.get_quotes_range(sym, cadence_start_ns, cadence_end_ns)
                range_prints = (
                    []
                    if q_cnt >= 9
                    else cache.get_oex_prints(
                        sym,
                        cadence_start_ns,
                        cadence_end_ns,
                        min_size=min_size,
                        min_notional=effective_notional,
                        size_mode=size_mode,
                    )
                )
                effective_stale_ms = resolve_effective_stale_ms(
                    range_quotes or quotes,
                    prints=range_prints or prints,
                    stale_ms=stale_ms,
                    auto_stale=True,
                    quotes_sorted=True,
                )
                if q_cnt >= 9:
                    with stale_cadence_lock:
                        if len(stale_cadence_cache) >= 256:
                            stale_cadence_cache.popitem(last=False)
                        stale_cadence_cache[cadence_key] = effective_stale_ms

        classified, clusters = classify_prints(
            prints,
            quotes,
            stale_ms=effective_stale_ms,
            cluster_window_sec=active_cfg.default_cluster_window_sec,
            exclude_retail_subpenny=exclude_retail_subpenny,
            quotes_sorted=True,
            trades_sorted=True,
        )
        agg = aggregate_bucket_classification(
            classified,
            bvc_buy_fraction=bvc_buy_fraction,
            exclude_retail_subpenny=exclude_retail_subpenny,
        )

        # Compute bucket volume metrics directly from minute_buckets if caller didn't supply
        if total_volume <= 0:
            m_rows = cache.get_minute_buckets(sym, bucket_time, end_sec)
            if m_rows:
                total_volume = sum(float(r["total_vol"]) for r in m_rows)
                oex_volume = sum(float(r["oex_vol"]) for r in m_rows)
                oex_pct = round((oex_volume / total_volume) * 100.0, 2) if total_volume > 0 else 0.0

        # Cap serialized rows at 500 largest/latest for crisp frontend rendering
        display_prints = sorted(classified, key=lambda p: p.ts_ns, reverse=True)[:500]
        inst_prints = (
            [p for p in classified if not p.retail_subpenny]
            if exclude_retail_subpenny
            else classified
        )

        return BucketDetailOut(
            symbol=sym,
            resolution=resolution,
            bucket_time=bucket_time,
            bucket_end_time=end_sec,
            side=agg["side"],
            buy_pct=agg["buy_pct"],
            sell_pct=agg["sell_pct"],
            unk_pct=agg["unk_pct"],
            stale_count=agg["stale_count"],
            late_count=agg["late_count"],
            retail_count=agg["retail_count"],
            effective_stale_ms=effective_stale_ms,
            bvc_buy_fraction=bvc_buy_fraction,
            confidence=agg["confidence"],
            bvc_agrees=agg["bvc_agrees"],
            oex_volume=round(oex_volume, 2),
            total_volume=round(total_volume, 2),
            oex_pct=oex_pct,
            baseline_oex_pct=baseline_oex_pct,
            z_score=z_score,
            large_prints=len(inst_prints),
            total_notional=round(sum(p.price * p.size for p in inst_prints), 2),
            auction_window=is_auction_window(bucket_time, resolution),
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
                    late_report=p.late_report,
                    retail_subpenny=p.retail_subpenny,
                    reason=p.reason,
                    cluster_id=p.cluster_id,
                )
                for p in display_prints
            ],
            quotes_enriched=len(quotes),
            api_calls_used=api_calls_used,
        )

    @app.post("/api/fetch", response_model=FetchResponseOut)
    def trigger_fetch(payload: FetchRequestIn) -> FetchResponseOut:
        sym = payload.symbol.upper().strip()
        if not sym:
            raise HTTPException(status_code=400, detail="Invalid symbol")
        if not fetcher.is_configured:
            return FetchResponseOut(
                symbol=sym,
                dates_fetched=[],
                trades_processed=0,
                oex_prints_stored=0,
                api_calls_used=0,
                mode="demo_sample",
                message="Alpaca keys not configured in .env; running in offline demo mode.",
            )
        started = fetcher.start_background_fetch(
            sym, days=payload.days, force=payload.force, on_complete=_on_bg_complete
        )
        msg = (
            f"Streaming {payload.days} trading day(s) of {sym} in background..."
            if started
            else f"Fetch already running for {sym}."
        )
        return FetchResponseOut(
            symbol=sym,
            dates_fetched=cache.get_cached_dates(sym),
            trades_processed=0,
            oex_prints_stored=0,
            api_calls_used=fetcher.limiter.used_last_minute(),
            mode="live_delayed_sip",
            message=msg,
        )

    def _build_status_payload(sym: str) -> StatusOut:
        stats = cache.get_symbol_stats(sym)
        fetch_in_progress, fetch_message = fetcher.get_fetch_status(sym)
        return StatusOut(
            symbol=sym,
            alpaca_configured=fetcher.is_configured,
            mode="live_delayed_sip" if fetcher.is_configured else "demo_sample",
            feed=active_cfg.alpaca_feed,
            cached_dates=cache.get_cached_dates(sym),
            minute_buckets_count=stats["minute_buckets_count"],
            oex_prints_count=stats["oex_prints_count"],
            quotes_count=stats["quotes_count"],
            daily_bars_count=stats["daily_bars_count"],
            last_fetched_at=stats["last_fetched_at"],
            api_calls_used_last_min=fetcher.limiter.used_last_minute(),
            api_calls_limit_rpm=active_cfg.rate_limit_rpm,
            fetch_in_progress=fetch_in_progress,
            fetch_message=fetch_message,
        )

    @app.get("/api/status", response_model=StatusOut)
    def get_status(symbol: str = Query(default="NVDA", min_length=1, max_length=12)) -> StatusOut:
        return _build_status_payload(symbol.upper().strip())

    @app.get("/api/stream/status")
    async def stream_status(
        request: Request,
        symbol: str = Query(default="NVDA", min_length=1, max_length=12),
        once: bool = False,
        max_events: int = Query(default=120, ge=1, le=600),
    ) -> StreamingResponse:
        """Server-Sent Events (SSE) live telemetry stream for symbol SIP hydration."""
        sym = re.sub(r"[^A-Z0-9.\-]", "", symbol.upper().strip()) or "NVDA"

        async def _event_gen():
            yield "retry: 2500\n\n"
            last_sig: Optional[tuple] = None
            was_running = False
            idle_polls = 0
            sent = 0
            loop = asyncio.get_running_loop()

            while sent < max_events:
                if await request.is_disconnected():
                    break
                st = await loop.run_in_executor(None, _build_status_payload, sym)
                sig = (
                    st.fetch_in_progress,
                    st.fetch_message,
                    st.oex_prints_count,
                    st.quotes_count,
                    st.minute_buckets_count,
                    st.daily_bars_count,
                )
                if st.fetch_in_progress:
                    was_running = True
                    idle_polls = 0
                else:
                    idle_polls += 1

                if sig != last_sig:
                    last_sig = sig
                    sent += 1
                    is_err = bool(st.fetch_message and "error" in st.fetch_message.lower())
                    ev_name = "error" if is_err else "status"
                    yield f"event: {ev_name}\ndata: {st.model_dump_json()}\n\n"
                    if is_err or once:
                        break
                else:
                    yield ": keepalive\n\n"

                if was_running and not st.fetch_in_progress:
                    sent += 1
                    yield f"event: complete\ndata: {st.model_dump_json()}\n\n"
                    break

                if not st.fetch_in_progress and idle_polls >= 2:
                    sent += 1
                    yield f"event: complete\ndata: {st.model_dump_json()}\n\n"
                    break

                await asyncio.sleep(0.85 if st.fetch_in_progress else 1.25)

        return StreamingResponse(
            _event_gen(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/scanner")
    def get_scanner(
        mode: Literal["watchlist", "finra_movers"] = "watchlist",
        symbols: Optional[str] = Query(default=None, max_length=240),
        resolution: Literal["1m", "1h", "1d"] = "1h",
        lookback_days: int = Query(default=20, ge=1, le=90),
        z_threshold: float = Query(default=2.0, ge=0.5, le=5.0),
        min_size: float = Query(default=10_000, ge=0, le=500_000),
        min_notional: float = Query(default=200_000.0, ge=0, le=50_000_000),
        size_mode: Literal["or", "and"] = "or",
        stale_ms: float = Query(default=500.0, ge=50.0, le=10_000.0),
        auto_stale: bool = True,
        auto_adv: bool = True,
        exclude_retail_subpenny: bool = True,
        suppress_auction: bool = True,
        sort_by: Literal["score", "z_score", "oex_pct", "notional", "short_pct", "net_delta"] = "score",
        min_total_vol: float = Query(default=500_000.0, ge=0),
        limit: int = Query(default=25, ge=1, le=60),
        sync_finra: bool = True,
    ) -> dict[str, Any]:
        if mode == "finra_movers":
            return scan_finra_short_movers(
                cache,
                min_total_vol=min_total_vol,
                limit=limit,
                sync_finra=sync_finra,
            )
        sym_list = [s.strip() for s in symbols.split(",") if s.strip()] if symbols else None
        return scan_watchlist(
            cache,
            fetcher,
            symbols=sym_list,
            resolution=resolution,
            lookback_days=lookback_days,
            z_threshold=z_threshold,
            min_size=min_size,
            min_notional=min_notional,
            size_mode=size_mode,
            stale_ms=stale_ms,
            auto_stale=auto_stale,
            auto_adv=auto_adv,
            exclude_retail_subpenny=exclude_retail_subpenny,
            suppress_auction=suppress_auction,
            sort_by=sort_by,
            limit=limit,
            sync_finra=sync_finra,
        )

    @app.post("/api/scanner/warm")
    def warm_scanner(payload: ScannerWarmIn) -> dict[str, Any]:
        target_syms = resolve_scanner_symbols(cache, payload.symbols, limit=25)
        return fetcher.warm_symbols(
            target_syms,
            days=payload.days,
            force=payload.force,
            on_symbol_complete=_on_bg_complete,
        )

    @app.get("/api/stream/scanner")
    async def stream_scanner(
        request: Request,
        symbols: Optional[str] = Query(default=None, max_length=240),
        resolution: Literal["1m", "1h", "1d"] = "1h",
        once: bool = False,
        max_events: int = Query(default=60, ge=1, le=300),
    ) -> StreamingResponse:
        """SSE live progress stream while multi-ticker scanner hydrates background symbols."""
        sym_list = [s.strip() for s in symbols.split(",") if s.strip()] if symbols else None

        async def _scanner_gen():
            yield "retry: 3000\n\n"
            last_sig: Optional[tuple] = None
            was_running = False
            sent = 0
            loop = asyncio.get_running_loop()

            while sent < max_events:
                if await request.is_disconnected():
                    break
                ws = fetcher.get_scanner_warm_status()
                sig = (
                    ws["running"],
                    ws["current_symbol"],
                    len(ws["completed_symbols"]),
                    ws["remaining_count"],
                )
                if ws["running"]:
                    was_running = True

                if sig != last_sig:
                    last_sig = sig
                    snap = await loop.run_in_executor(
                        None,
                        lambda: scan_watchlist(
                            cache,
                            fetcher,
                            symbols=sym_list,
                            resolution=resolution,
                            sync_finra=False,
                        ),
                    )
                    sent += 1
                    yield f"event: scanner\ndata: {json.dumps(snap)}\n\n"
                    if once:
                        break
                else:
                    yield ": keepalive\n\n"

                if was_running and not ws["running"]:
                    sent += 1
                    yield f"event: complete\ndata: {json.dumps(ws)}\n\n"
                    break
                if not ws["running"] and sent >= 1:
                    break

                await asyncio.sleep(1.5)

        return StreamingResponse(
            _scanner_gen(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/cache/stats")
    def get_cache_stats() -> dict[str, Any]:
        return cache.get_cache_health()

    @app.post("/api/cache/prune")
    def prune_cache(payload: CachePruneIn) -> dict[str, Any]:
        return cache.prune_old_data(
            keep_days=payload.keep_days,
            prune_quotes_days=payload.prune_quotes_days,
        )

    frontend_dir = Path(__file__).resolve().parent.parent / "frontend"
    if frontend_dir.exists():
        app.mount("/", StaticFiles(directory=str(frontend_dir), html=True), name="frontend")

    return app


app = create_app()

