import {
  fetchBucketDetail,
  fetchCandles,
  fetchDefaults,
  fetchStatus,
  triggerBackfill,
} from './api.js';
import { DualChartManager } from './chart.js';
import { DetailPane } from './detail.js';
import { SettingsPanel } from './settings.js';
import { StatusBar } from './statusbar.js';

const DEFAULT_TICKERS = ['NBIS', 'AAOI', 'AEHR', 'CRDO', 'APLD', 'COHR', 'VST', 'AVGO', 'NVDA'];

const state = {
  symbol: 'NVDA',
  resolution: '1h',
  tickers: [...DEFAULT_TICKERS],
  candles: [],
  selectedTime: null,
};

const statusbar = new StatusBar();
const loadingBanner = document.getElementById('loading-banner');
const emptyMsg = document.getElementById('empty-chart-msg');
const xhairEl = document.getElementById('xhair-readout');
const titleEl = document.getElementById('candle-chart-title');
const baselineHintEl = document.getElementById('oex-baseline-hint');
const tickerInput = document.getElementById('ticker-input');
const dropdownEl = document.getElementById('ticker-dropdown');
const fetchPastBtn = document.getElementById('fetch-past-btn');

const detailPane = new DetailPane(() => {
  state.selectedTime = null;
  charts.clearSelection();
});

const settingsPanel = new SettingsPanel({
  onApply: () => loadTickerData(),
  onBackfill: (days) => runBackfill(days),
});

const charts = new DualChartManager(
  document.getElementById('candle-chart-wrap'),
  document.getElementById('oex-chart-wrap'),
  {
    onHover: (bucket) => renderXhair(bucket),
    onSelect: (bucket) => openBucketDetail(bucket),
  }
);

function formatTsShort(sec) {
  const d = new Date(sec * 1000);
  if (state.resolution === '1d' || state.resolution === '1w' || state.resolution === '1M' || state.resolution === '1Y') {
    return d.toISOString().slice(0, 10);
  }
  return d.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function fmtCompactVol(v) {
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function renderXhair(b) {
  if (!b) {
    const latest = state.candles[state.candles.length - 1];
    if (!latest) {
      xhairEl.innerHTML = '<div>Hover chart to inspect OHLCV and off-exchange prints</div>';
      return;
    }
    b = latest;
  }

  let dpLine = '';
  if (b.has_tick_data) {
    const zTxt = b.z_score != null ? ` · Z ${b.z_score.toFixed(2)}σ` : '';
    const sideTxt = b.flagged
      ? ` → ${b.side || 'UNKNOWN'} (B ${Math.round(b.buy_pct)}% | S ${Math.round(b.sell_pct)}% | U ${Math.round(b.unk_pct)}%)`
      : '';
    dpLine = `<div class="dp-line">OEX: ${b.oex_pct.toFixed(1)}% · DP Vol: ${fmtCompactVol(b.oex_volume)} · Prints≥blk: ${b.large_prints}${zTxt}${sideTxt}</div>`;
  } else {
    dpLine = '<div style="color:var(--tt)">Price bar only — click "+5d Ticks" to backfill FINRA D prints</div>';
  }

  xhairEl.innerHTML = `
    <div>${formatTsShort(b.time)} &nbsp; O <span>$${b.open.toFixed(2)}</span>
      &nbsp; H <span>$${b.high.toFixed(2)}</span>
      &nbsp; L <span>$${b.low.toFixed(2)}</span>
      &nbsp; C <span>$${b.close.toFixed(2)}</span>
      &nbsp; Vol <span>${fmtCompactVol(b.volume)}</span></div>
    ${dpLine}
  `;
}

async function loadTickerData() {
  loadingBanner.classList.add('visible');
  loadingBanner.textContent = `Loading ${state.symbol} (${state.resolution})…`;

  try {
    const data = await fetchCandles({
      symbol: state.symbol,
      resolution: state.resolution,
      ...settingsPanel.state,
    });
    state.candles = data.candles || [];
    state.selectedTime = null;
    detailPane.close();

    emptyMsg.classList.toggle('visible', state.candles.length === 0);
    const meanBaseline = charts.setData(state.candles, state.resolution, null);
    baselineHintEl.textContent = meanBaseline != null ? `AVG OEX: ${meanBaseline.toFixed(1)}%` : 'AVG OEX: —';

    const modeLabel = data.mode === 'demo_sample' ? 'DEMO SAMPLE' : data.feed.toUpperCase();
    const flaggedCount = state.candles.filter((c) => c.flagged).length;
    titleEl.textContent = `${data.symbol} · ${state.resolution} · ${modeLabel} · ${flaggedCount} FLAGGED`;

    statusbar.setMode(data.mode, data.warning);
    renderXhair(null);

    const st = await fetchStatus(state.symbol);
    statusbar.updateStatus(st);
  } catch (err) {
    statusbar.setError(`Failed to load ${state.symbol}: ${err.message}`);
  } finally {
    loadingBanner.classList.remove('visible');
  }
}

async function openBucketDetail(bucket) {
  state.selectedTime = bucket.time;
  detailPane.openLoading(bucket, state.symbol, state.resolution);
  try {
    const detail = await fetchBucketDetail({
      symbol: state.symbol,
      resolution: state.resolution,
      bucket_time: bucket.time,
      bvc_buy_fraction: bucket.bvc_buy_fraction,
      z_score: bucket.z_score,
      baseline_oex_pct: bucket.baseline_oex_pct,
      oex_pct: bucket.oex_pct,
      oex_volume: bucket.oex_volume,
      volume: bucket.volume,
      close: bucket.close,
      ...settingsPanel.state,
    });
    detailPane.render(detail, bucket);
    const st = await fetchStatus(state.symbol);
    statusbar.updateStatus(st);
  } catch (err) {
    statusbar.setError(`Bucket detail error: ${err.message}`);
  }
}

async function runBackfill(days) {
  fetchPastBtn.disabled = true;
  loadingBanner.classList.add('visible');
  loadingBanner.textContent = `Streaming ${days}d SIP trades for ${state.symbol}…`;
  try {
    const res = await triggerBackfill(state.symbol, days, false);
    statusbar.setMode(res.mode, res.message);
    await loadTickerData();
  } catch (err) {
    statusbar.setError(`Backfill error: ${err.message}`);
  } finally {
    fetchPastBtn.disabled = false;
    loadingBanner.classList.remove('visible');
  }
}

function renderDropdown(filter = '') {
  const f = filter.trim().toUpperCase();
  const list = f ? state.tickers.filter((t) => t.includes(f)) : state.tickers;
  if (!list.length) {
    dropdownEl.classList.remove('open');
    return;
  }
  dropdownEl.innerHTML = list.map((sym) => `
    <button type="button" class="ticker-option ${sym === state.symbol ? 'selected' : ''}" data-sym="${sym}">
      <span>${sym}</span>
      <span style="color:var(--tt)">US</span>
    </button>
  `).join('');
  dropdownEl.classList.add('open');
  dropdownEl.querySelectorAll('.ticker-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectTicker(btn.dataset.sym);
      dropdownEl.classList.remove('open');
    });
  });
}

function selectTicker(sym) {
  const clean = sym.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
  if (!clean) return;
  state.symbol = clean;
  tickerInput.value = clean;
  loadTickerData();
}

function wireControls() {
  tickerInput.addEventListener('focus', () => {
    tickerInput.select();
    renderDropdown('');
  });

  tickerInput.addEventListener('input', () => {
    renderDropdown(tickerInput.value);
  });

  tickerInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      dropdownEl.classList.remove('open');
      selectTicker(tickerInput.value);
    } else if (e.key === 'Escape') {
      dropdownEl.classList.remove('open');
      tickerInput.value = state.symbol;
    }
  });

  document.getElementById('ticker-dropdown-btn').addEventListener('click', () => {
    if (dropdownEl.classList.contains('open')) {
      dropdownEl.classList.remove('open');
    } else {
      renderDropdown('');
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.ticker-wrap')) {
      dropdownEl.classList.remove('open');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      detailPane.close();
      settingsPanel.close();
      charts.clearSelection();
    }
  });

  document.querySelectorAll('.tf-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tf-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.resolution = btn.dataset.tf;
      loadTickerData();
    });
  });

  fetchPastBtn.addEventListener('click', () => runBackfill(5));
}

async function init() {
  wireControls();
  try {
    const defs = await fetchDefaults();
    if (Array.isArray(defs.tickers) && defs.tickers.length) {
      state.tickers = defs.tickers;
      state.symbol = defs.tickers.includes('NVDA') ? 'NVDA' : defs.tickers[0];
      tickerInput.value = state.symbol;
    }
  } catch (_) {
    // Fallback to hardcoded defaults if defaults endpoint temporarily unreachable
  }
  await loadTickerData();
}

init();
