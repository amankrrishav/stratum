export class StatusBar {
  constructor() {
    this.dotEl = document.getElementById('status-dot');
    this.pillTextEl = document.getElementById('status-pill-text');
    this.cacheEl = document.getElementById('sb-cache');
    this.apiEl = document.getElementById('sb-api');
    this.noteEl = document.getElementById('sb-note');
  }

  setMode(mode, warning = null) {
    if (mode === 'live_delayed_sip') {
      this.dotEl.className = 'status-dot live';
      this.pillTextEl.textContent = 'SIP DELAYED';
    } else if (mode === 'demo_sample') {
      this.dotEl.className = 'status-dot';
      this.pillTextEl.textContent = 'DEMO SAMPLE';
    } else if (mode === 'error') {
      this.dotEl.className = 'status-dot err';
      this.pillTextEl.textContent = 'ERROR';
    } else {
      this.dotEl.className = 'status-dot';
      this.pillTextEl.textContent = 'CACHED';
    }

    if (warning) {
      this.noteEl.className = 'warn';
      this.noteEl.textContent = warning;
    } else {
      this.noteEl.className = '';
      this.noteEl.textContent = 'Lee-Ready + EMO + BVC active (zero ML / zero prediction)';
    }
  }

  updateStatus(status) {
    const ageText = status.last_fetched_at
      ? `${Math.max(1, Math.floor((Date.now() / 1000 - status.last_fetched_at) / 60))}m ago`
      : 'none';
    const daysCount = (status.cached_dates || []).length;
    this.cacheEl.innerHTML = `Cache: ${status.symbol} · ${daysCount}d ticks (${ageText}) · ${status.oex_prints_count.toLocaleString()} OEX prints · ${status.quotes_count.toLocaleString()} quotes`;
    this.apiEl.textContent = `API: ${status.api_calls_used_last_min} / ${status.api_calls_limit_rpm} req/min`;
    if (status.fetch_in_progress && status.fetch_message) {
      this.noteEl.className = 'ok';
      this.noteEl.textContent = status.fetch_message;
    } else if (!status.fetch_in_progress && status.fetch_message && status.fetch_message.startsWith('Fetch error')) {
      this.noteEl.className = 'err';
      this.noteEl.textContent = status.fetch_message;
    }
  }

  setError(msg) {
    this.setMode('error');
    this.noteEl.className = 'err';
    this.noteEl.textContent = msg;
  }
}

