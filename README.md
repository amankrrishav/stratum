# STRATUM — Institutional Dark Pool & RegSHO Flow Terminal

> **Product:** Stratum  
> **Parent Company:** Askrovane Pvt Ltd  
> **Repository:** `stratum` / `askrovane-stratum`

**Stratum** is a US equities off-exchange (`FINRA ADF`, exchange code `D`) order flow, dark pool anomaly detection, and institutional intelligence terminal developed under parent company **Askrovane Pvt Ltd**. It combines multi-tier rule-based trade side classification (Lee-Ready + EMO + Parkinson-EWMA BVC), official FINRA RegSHO short-volume ingestion, SEC EDGAR XBRL GAAP fundamentals, multi-ticker anomaly scanning, and live Server-Sent Events (SSE) telemetry over a persistent WAL-mode SQLite engine.

## Corporate Hierarchy & Ownership

**Stratum** is an official proprietary product and technology asset of **Askrovane Pvt Ltd** (Parent Organization). All quantitative classification pipelines, anomaly algorithms, and underlying architectures are owned and operated under Askrovane Pvt Ltd.

## Core Engine & Accuracy Upgrades

- **Microstructure Trade Classification ([classifier.py](backend/classifier.py), [fetcher.py](backend/fetcher.py)):**
  - Lee-Ready quote + tick test and Ellis-Michaely-O'Hara (EMO) two-sided midpoint classification with adaptive NBBO staleness calibration (`resolve_effective_stale_ms`).
  - Strictly timely **lit-exchange-only** `prev_price` / `next_price` tick anchors (excluding dark prints and sub-penny retail fills).
  - NBBO order-book imbalance confirmation/damping (`+IMBAL`, `+OPP_BOOK`), 50ms quote-flicker stability guard (`+FLICKER`), quote-age confidence decay, ISO (`F`) boost, 90-second program clustering, and sub-penny retail filtering.
  - Volatility-normalized Bulk Volume Classification (`compute_bvc_series`) blending closing deltas with Parkinson range variance and EWMA smoothing.
  - Off-exchange (`D`) subtype tracking separating odd-lot (`I`, while capturing `$50k+` institutional odd-lot clips) and extended-hours (`T`/`U`) volume without skewing consolidated regular-session volume.

- **FINRA RegSHO Short Flow & Absorption Analytics ([finra_short.py](backend/finra_short.py), [bucketer.py](backend/bucketer.py)):**
  - Automated ingestion and SQLite indexing of official daily consolidated FINRA RegSHO Short Sale Volume files (`CNMSshvolYYYYMMDD.txt`), classifying `HIGH_SHORT_FLOW`, `RISING_SHORT`, `ELEVATED_EXEMPT`, `COVERING_DROP`, and `BALANCED`.
  - Absorption vs. distribution regime classifier (`classify_absorption_regime`: `BULLISH_ABSORPTION`, `BEARISH_DISTRIBUTION`, `SHORT_HEDGING_DOMINANCE`, `MOMENTUM_ACCUMULATION`, `MOMENTUM_DISTRIBUTION`, `BALANCED_FLOW`), net dollar delta, and 5-day time-decayed dark pool POC clusters.

- **Official SEC EDGAR XBRL Fundamentals & Unified Nasdaq Intelligence ([sec_edgar.py](backend/sec_edgar.py), [intelligence.py](backend/intelligence.py)):**
  - Direct SEC EDGAR `CompanyFacts` XBRL (`us-gaap`, `dei`, and `ifrs-full` fallback for foreign private issuers) & `Submissions` parser computing TTM GAAP income statements (including Q4 derivation from FY YTD), margins, balance sheet metrics, diluted EPS history, shares outstanding, and realized rolling Beta vs. `SPY` — with zero fabricated fallback constants and timeout-safe caching.
  - Pooled HTTP/1.1 Nasdaq API aggregation across analyst targets/ratings (`consensusOverview`, covering brokerage coverage), chronological newest-first `earnings-forecast` + `earnings-surprise`, PEG/forward P/E, institutional holdings, FINRA/Nasdaq short interest, and financial statements with per-endpoint 7-day SQLite stale-while-error retention.
  - Combines Yahoo `query1`/`query2` quote failover, Alpaca `/v1beta1/news` wire headlines, version-stamped local recalculation (`cache.symbol_version`) eliminating stale partial renders across technicals/dark-pool footprint, and macro benchmarks (`SPX`, `NDX`, `RUT`, `VIX`, `US10Y`).

- **Multi-Ticker Scanner, SSE Streaming & Persistent SQLite WAL ([scanner.py](backend/scanner.py), [cache.py](backend/cache.py), [main.py](backend/main.py)):**
  - **Watchlist Anomaly Scanner (`GET /api/scanner?mode=watchlist`):** Ranks watchlist & cached symbols on a deterministic 0–100 anomaly score combining TOD Z-scores, absorption regimes, ISO sweeps, OEX%, RVOL, and FINRA short ratios.
  - **Market-Wide RegSHO Movers (`GET /api/scanner?mode=finra_movers`):** Screens thousands of cached US NMS equities from SQLite `finra_short_volume` for sharp 5-day short-ratio spikes and covering drops with zero extra Alpaca API quota.
  - **Live SSE Telemetry (`GET /api/stream/status`, `GET /api/stream/scanner`):** Real-time background hydration progress with automatic client HTTP fallback and background priority preemption (`POST /api/scanner/warm`).
  - **SQLite WAL Durability (`GET /api/cache/stats`, `POST /api/cache/prune`):** Thread-local connection pooling, raw tuple hot-path deserialization, version-keyed in-memory caches, and retention pruning with WAL checkpointing.

## API Reference (Key Routes)

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Service status, configured feed (`delayed_sip`), and organization metadata |
| `GET` | `/api/candles` | Time-bucketed OHLCV, TOD Z-scores, EMO/BVC flow classification (`1m`/`1h`/`1d`/`1w`/`1M`/`1Y`) |
| `GET` | `/api/trades` | Bucket print inspector with NBBO quote matching, late/retail tags, and 90s clusters |
| `GET` | `/api/ticker-intel` | 8-section telemetry payload (SEC EDGAR US-GAAP/IFRS, Nasdaq targets/earnings/holdings/short interest, FINRA RegSHO, Technicals, Alpaca/Yahoo News) |
| `GET` | `/api/scanner` | Watchlist dark pool scanner & market-wide FINRA RegSHO movers |
| `POST` | `/api/scanner/warm` | Priority-aware background watchlist hydration queue |
| `GET` | `/api/stream/status` | Server-Sent Events stream for single-ticker SIP hydration |
| `GET` | `/api/stream/scanner` | Server-Sent Events stream for live watchlist scanner progress |
| `GET` / `POST` | `/api/cache/stats` · `/api/cache/prune` | SQLite WAL storage telemetry and retention cleanup |

## Known Limitations

- Many off-exchange prints execute at the NBBO midpoint; a high `UNKNOWN` share is expected and never forced into a guess.
- Rule-based trade direction heuristics are inherently probabilistic (~75–85% on lit flow; lower on dark/internalized flow).
- Off-exchange trades are often reported late (`L`/`Z`/`P`/`G`), so 1-minute bucket placement and non-timely classifications intentionally remain `UNKNOWN`.
- Historical dark pool volume anomalies and RegSHO short-volume spikes describe past execution structure — not guaranteed future price direction.
- On Render `free` tier (`render.yaml`), containers sleep after inactivity (frontend wakes & retries automatically) and `./cache` is ephemeral across deploys unless `CACHE_DIR` points to a mounted persistent disk.

## Local Setup

```bash
cp .env.example .env
# Add your Alpaca API key & secret in .env (runs in deterministic offline demo mode without keys)
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn backend.main:app --reload --port 8000
```

Frontend development & production build (`web/` builds directly into `frontend/`):

```bash
cd web
npm install
npm run dev      # Vite dev server on :5173 proxying /api -> :8000
npm run build    # TypeScript check + production bundle into ../frontend
```

Open `http://localhost:8000` in your browser.

## Tests

```bash
.venv/bin/pytest -v
```

## License & Attribution

© 2026 **Askrovane Pvt Ltd**. All rights reserved.  
Institutional trade flow detection and quantitative dark pool analysis engine.
