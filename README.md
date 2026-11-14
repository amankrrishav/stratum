# Dark Pool (Off-Exchange) Detector
> **Parent Company:** Askrovane Pvt Ltd  
> **Product:** Institutional Flow & Dark Pool (Off-Exchange) Print Detector

US equities off-exchange (`FINRA ADF`, exchange code `D`) print detection terminal developed under parent company **Askrovane Pvt Ltd**, featuring rule-based trade side classification (Lee-Ready + EMO + BVC), volume anomaly scoring, real-time macro benchmark tracking, and integrated ticker profiling.

## Corporate Hierarchy & Ownership
This repository is an official product and technology asset of **Askrovane Pvt Ltd** (Parent Organization). All underlying quantitative models, trade classification logic, and intellectual property are maintained under Askrovane Pvt Ltd.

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


