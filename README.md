# STRATUM — Dark Pool (Off-Exchange) Terminal
> **Product:** Stratum  
> **Parent Company:** Askrovane Pvt Ltd  
> **Repository:** `stratum` / `askrovane-stratum`

**Stratum** is a high-performance US equities off-exchange (`FINRA ADF`, exchange code `D`) print detection and order flow terminal developed under parent company **Askrovane Pvt Ltd**. It features multi-tier trade side classification (Lee-Ready + EMO + BVC), volume anomaly scoring, real-time macro benchmark tracking (SPX, NDX, RUT, VIX, US10Y), and institutional ticker profile analytics.

## Corporate Hierarchy & Ownership
**Stratum** is an official proprietary product and technology asset of **Askrovane Pvt Ltd** (Parent Organization). All quantitative classification pipelines, anomaly algorithms, and underlying architectures are owned and operated under Askrovane Pvt Ltd.

## Data Source & Constraints
- **Feed:** Alpaca Market Data v2 (`feed=delayed_sip`, 15-minute delayed consolidated SIP, 200 req/min free tier).
- **Off-exchange identification:** FINRA ADF (`exchange="D"`), verified against `/v2/stocks/meta/exchanges`.
- **Classification:** Rule-based only — Lee-Ready, Ellis-Michaely-O'Hara (EMO), Bulk Volume Classification (BVC), quote staleness filter, ISO (`F`) boost, 90s print clustering, auction window flagging, and tape-aware condition exclusions.

## Known Limitations
- Many off-exchange prints execute at the NBBO midpoint; a high `UNKNOWN` share is expected and never forced into a guess.
- Lee-Ready is ~75–85% accurate on lit trades and lower (~65–80% even with EMO+BVC) on dark/internalized flow.
- Off-exchange trades are often reported late, so 1-minute chart placement is approximate.
- Flagged areas show historical off-exchange volume anomalies — not future price direction.

## Local Setup
```bash
cp .env.example .env
# Add your Alpaca free-tier API key & secret in .env
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn backend.main:app --reload --port 8000
```
Open `http://localhost:8000` in your browser.

## Tests
```bash
.venv/bin/pytest -v
```

## License & Attribution
© 2026 **Askrovane Pvt Ltd**. All rights reserved.  
Institutional trade flow detection and quantitative dark pool analysis engine.


