import {
  fetchBucketDetail,
  fetchCandles,
  fetchDefaults,
  fetchStatus,
  searchTickers,
  triggerBackfill,
} from './api.js';
import { DualChartManager } from './chart.js';
import { DarkPoolProfileView } from './darkpool_view.js';
import { DetailPane } from './detail.js';
import { FlowTableManager } from './flow.js';
import { MacroStrip } from './macro.js';
import { MultiChartsView } from './multicharts.js';
import { SettingsPanel } from './settings.js';
import { StatusBar } from './statusbar.js';
import { TickerIntelligenceHub } from './ticker_hub.js';

const DEFAULT_TICKERS = ['NBIS', 'AAOI', 'AEHR', 'CRDO', 'APLD', 'COHR', 'VST', 'AVGO', 'NVDA'];

const DP_POLL_MS = 1500;
const DP_OPTIMAL_TIMEOUT_MS = 12000;
const DP_RECOVERY_TIMEOUT_MS = 28000;
const DP_MAX_POLL_ERRORS = 4;

const VIEW_SUBTITLES = {
  overview: 'Every FINRA Facility D off-exchange print & institutional block anomaly, classified with Lee-Ready + EMO + BVC and NBBO staleness gating.',
  flow: 'Live institutional dark pool bucket stream. Click any row to inspect NBBO-classified FINRA Facility D prints and 90s algorithmic clusters.',
  charts: 'Multi-panel market watch with real-time candlesticks and dark pool anomaly counts across key benchmarks and watchlist tickers.',
  darkpool: 'Dark pool volume-by-price execution nodes (Point-of-Control), directional accumulation distribution, and institutional support/resistance bands.',
  intel: 'Executive quantitative intelligence: key facts, valuation multiples, TipRanks analyst targets, oscillators/MAs, earnings, financials & news.',
};

const state = {
  symbol: 'NVDA',
  resolution: '1h',
  activeView: 'overview',
  tickers: [...DEFAULT_TICKERS],
  candles: [],
  intel: null,
  selectedTime: null,
  requestSeq: 0,
  searchSeq: 0,
  searchTimer: null,
  searchResults: [],
  activeDropdownIdx: -1,
  pollTimer: null,
  pollTicks: 0,
  pollStartedAt: 0,
  pollErrors: 0,
  recoveryAttempted: false,
  forceRecoveryAttempted: false,
  showExtendedHours: true,
};

const statusbar = new StatusBar();
const macroStrip = new MacroStrip((proxySym) => selectTicker(proxySym));
const darkPoolView = new DarkPoolProfileView();
const multiChartsView = new MultiChartsView({
  onSelectSymbol: (sym) => {
    setActiveView('overview');
    selectTicker(sym);
  },
});

const loadingBanner = document.getElementById('loading-banner');
const emptyMsg = document.getElementById('empty-chart-msg');
const xhairEl = document.getElementById('xhair-readout');
const titleEl = document.getElementById('candle-chart-title');
const baselineHintEl = document.getElementById('oex-baseline-hint');
const prepostBtn = document.getElementById('prepost-btn');
const modeCandlesBtn = document.getElementById('mode-candles-btn');
const modeLineBtn = document.getElementById('mode-line-btn');
const tickerInput = document.getElementById('ticker-input');
const dropdownEl = document.getElementById('ticker-dropdown');
const fetchPastBtn = document.getElementById('fetch-past-btn');
const watchlistEl = document.getElementById('watchlist-strip');
const subtitleEl = document.getElementById('ws-subtitle-text');
const chartPaneEl = document.getElementById('chart-pane');
const viewTerminalEl = document.getElementById('view-terminal');
const viewChartsEl = document.getElementById('view-charts');
const viewDarkPoolEl = document.getElementById('view-darkpool');
const viewIntelEl = document.getElementById('view-intel');

const detailPane = new DetailPane(() => {
  state.selectedTime = null;
  charts.clearSelection();
  flowTable.setSelectedTime(null);
});

const flowTable = new FlowTableManager({
  onSelectBucket: (bucket) => {
    charts.setSelectedTime(bucket.time);
    openBucketDetail(bucket);
  },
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

const tickerHub = new TickerIntelligenceHub({
  onIntelLoaded: (intel) => {
    if (!intel || intel.symbol !== state.symbol) return;
    state.intel = intel;
    syncSpotHeaders(intel);
    syncDarkPoolSurfaces();
  },
});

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

function syncSpotHeaders(intel) {
  const sym = (intel && intel.symbol) || state.symbol;
  let spot = intel?.spot_price;
  let chg = intel?.change;
  let pct = intel?.change_pct;

  if (spot == null && state.candles.length) {
    const first = state.candles[0];
    const last = state.candles[state.candles.length - 1];
    spot = last.close;
    chg = last.close - first.open;
    pct = first.open > 0 ? (chg / first.open) * 100 : 0;
  }

  const pxTxt = spot != null ? `$${Number(spot).toFixed(2)}` : '—';
  let chgTxt = '—';
  let chgCls = 'flat';
  if (chg != null && pct != null) {
    const arrow = chg > 0 ? '▲' : chg < 0 ? '▼' : '';
    const sign = chg >= 0 ? '+' : '';
    chgTxt = `${arrow ? arrow + ' ' : ''}${sign}${Number(pct).toFixed(2)}%`;
    chgCls = chg > 0 ? 'up' : chg < 0 ? 'dn' : 'flat';
  }

  const pairs = [
    ['ws-spot-sym', 'ws-spot-px', 'ws-spot-chg'],
    ['chart-pill-sym', 'chart-pill-px', 'chart-pill-chg'],
  ];
  for (const [sId, pId, cId] of pairs) {
    const sEl = document.getElementById(sId);
    const pEl = document.getElementById(pId);
    const cEl = document.getElementById(cId);
    if (sEl) sEl.textContent = sym;
    if (pEl) pEl.textContent = pxTxt;
    if (cEl) {
      cEl.textContent = chgTxt;
      cEl.className = `${sId.startsWith('ws-') ? 'ws-spot-chg' : 'chg'} ${chgCls}`;
    }
  }
}

function syncDarkPoolSurfaces() {
  const footprint = state.intel?.darkpool_footprint || {};
  const levels = darkPoolView.render({
    symbol: state.symbol,
    profile: footprint,
    candles: state.candles,
  });

  charts.setDarkPoolLevels(levels);

  const dpBadge = document.getElementById('dp-overlay-badge');
  if (dpBadge) {
    dpBadge.textContent = levels && levels.length
      ? `POC $${Number(levels[0].price).toFixed(2)} · ${fmtCompactVol(levels[0].oex_volume)} sh`
      : 'DP Levels Overlay · FINRA D';
  }

  const oexSummary = document.getElementById('ws-oex-summary');
  if (oexSummary) {
    const flaggedCount = state.candles.filter((c) => c.flagged).length;
    const oexPct = footprint.oex_pct_session;
    oexSummary.textContent = oexPct != null
      ? `OEX ${oexPct.toFixed(1)}% · ${flaggedCount} FLAGGED`
      : `${flaggedCount} FLAGGED`;
  }
}

function renderWatchlist() {
  if (!watchlistEl) return;
  const items = state.tickers.slice(0, 7);
  watchlistEl.innerHTML = items.map((sym) => `
    <button type="button" class="wl-chip ${sym === state.symbol ? 'active' : ''}" data-sym="${sym}">${sym}</button>
  `).join('');

  watchlistEl.querySelectorAll('.wl-chip').forEach((btn) => {
    btn.addEventListener('click', () => selectTicker(btn.dataset.sym));
  });
}

function setActiveView(view) {
  state.activeView = view;
  document.querySelectorAll('.ws-tab').forEach((btn) => {
    const isAct = btn.dataset.view === view;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
  });

  if (subtitleEl) {
    subtitleEl.textContent = VIEW_SUBTITLES[view] || VIEW_SUBTITLES.overview;
  }

  const isSplitView = view === 'overview' || view === 'flow';
  viewTerminalEl.classList.toggle('active', isSplitView);
  viewChartsEl.classList.toggle('active', view === 'charts');
  viewDarkPoolEl.classList.toggle('active', view === 'darkpool');
  viewIntelEl.classList.toggle('active', view === 'intel');

  if (chartPaneEl) {
    chartPaneEl.style.display = view === 'overview' ? 'flex' : 'none';
  }
  flowTable.setFullHeight(view === 'flow');

  if (view === 'overview') {
    setTimeout(() => charts.resetView(), 20);
  } else if (view === 'charts') {
    multiChartsView.load(state.symbol, state.tickers, state.resolution, settingsPanel.state);
  } else if (view === 'darkpool') {
    syncDarkPoolSurfaces();
  }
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

  let baselineDelta = '';
  const basePrice = typeof charts.getBasePrice === 'function' ? charts.getBasePrice() : null;
  if (charts.chartStyle === 'baseline' && Number.isFinite(basePrice) && basePrice > 0) {
    const delta = b.close - basePrice;
    const pct = (delta / basePrice) * 100;
    const sign = delta >= 0 ? '+' : '';
    const color = delta >= 0 ? 'var(--green)' : 'var(--red)';
    baselineDelta = `&nbsp; <span style="color:${color};font-weight:700;">${sign}$${delta.toFixed(2)} (${sign}${pct.toFixed(2)}%)</span> <span style="color:var(--tt);font-size:10px;">vs BASE $${basePrice.toFixed(2)}</span>`;
  }

  xhairEl.innerHTML = `
    <div>${formatTsShort(b.time)} &nbsp; O <span>$${b.open.toFixed(2)}</span>
      &nbsp; H <span>$${b.high.toFixed(2)}</span>
      &nbsp; L <span>$${b.low.toFixed(2)}</span>
      &nbsp; C <span>$${b.close.toFixed(2)}</span>${baselineDelta}
      &nbsp; Vol <span>${fmtCompactVol(b.volume)}</span></div>
    ${dpLine}
  `;
}

function stopPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function hasRenderedTickData(candles = state.candles) {
  return Array.isArray(candles) && candles.some((c) => c.has_tick_data);
}

function scheduleBackgroundPoll(symbol) {
  stopPolling();
  state.pollTicks = 0;
  state.pollStartedAt = Date.now();
  state.pollErrors = 0;
  state.recoveryAttempted = false;
  state.forceRecoveryAttempted = false;

  const tick = async () => {
    if (state.symbol !== symbol) return;
    try {
      const st = await fetchStatus(symbol);
      if (state.symbol !== symbol) return;
      state.pollErrors = 0;
      statusbar.updateStatus(st);
      state.pollTicks += 1;

      const elapsedMs = Date.now() - state.pollStartedAt;
      const elapsedSec = Math.round(elapsedMs / 1000);
      const hasTicks = hasRenderedTickData();

      if (st.fetch_in_progress) {
        if (elapsedMs >= DP_OPTIMAL_TIMEOUT_MS && !hasTicks) {
          await loadTickerData({ quiet: true, autoFetch: false });
          if (state.symbol !== symbol) return;
          if (!hasRenderedTickData() && elapsedMs >= DP_RECOVERY_TIMEOUT_MS && !state.forceRecoveryAttempted) {
            state.forceRecoveryAttempted = true;
            loadingBanner.classList.add('visible');
            loadingBanner.textContent = `Auto-checker (${elapsedSec}s): dark pool trades delayed — forcing recovery retry for ${symbol}…`;
            try { await triggerBackfill(symbol, 1, true); } catch (_) {}
          } else {
            loadingBanner.classList.add('visible');
            loadingBanner.textContent = `${st.fetch_message || `Streaming ${symbol} SIP trades…`} (${elapsedSec}s)`;
          }
        } else {
          loadingBanner.classList.add('visible');
          loadingBanner.textContent = st.fetch_message || `Streaming ${symbol} SIP trades…`;
          if (state.pollTicks % 2 === 0) {
            await loadTickerData({ quiet: true, autoFetch: false });
          }
        }
        if (state.symbol === symbol) state.pollTimer = setTimeout(tick, DP_POLL_MS);
        return;
      }

      await loadTickerData({ quiet: true, autoFetch: false });
      if (state.symbol !== symbol) return;

      const hasError = st.fetch_message && st.fetch_message.startsWith('Fetch error');
      if (hasError) {
        loadingBanner.classList.remove('visible');
        statusbar.setError(st.fetch_message);
        stopPolling();
        return;
      }

      if (st.mode === 'live_delayed_sip' && !hasRenderedTickData()) {
        if (!state.recoveryAttempted && elapsedMs >= 2000) {
          state.recoveryAttempted = true;
          loadingBanner.classList.add('visible');
          loadingBanner.textContent = `Auto-checker (${elapsedSec}s): dark pool trades missing for ${symbol} — triggering recovery fetch…`;
          try {
            await triggerBackfill(symbol, 1, elapsedMs >= DP_OPTIMAL_TIMEOUT_MS);
            if (state.symbol === symbol) state.pollTimer = setTimeout(tick, DP_POLL_MS);
            return;
          } catch (recErr) {
            statusbar.setError(`Auto-checker recovery failed for ${symbol}: ${recErr.message}`);
          }
        }
      }

      loadingBanner.classList.remove('visible');
      stopPolling();
    } catch (err) {
      if (state.symbol !== symbol) return;
      state.pollErrors += 1;
      if (state.pollErrors <= DP_MAX_POLL_ERRORS) {
        const delayMs = DP_POLL_MS * state.pollErrors;
        loadingBanner.classList.add('visible');
        loadingBanner.textContent = `Reconnecting to ${symbol} stream (${state.pollErrors}/${DP_MAX_POLL_ERRORS})…`;
        state.pollTimer = setTimeout(tick, delayMs);
      } else {
        loadingBanner.classList.remove('visible');
        statusbar.setError(`Stream check paused for ${symbol}: ${err.message}`);
        stopPolling();
      }
    }
  };

  state.pollTimer = setTimeout(tick, DP_POLL_MS);
}

function applyVisibleCandles({ preserveView = true } = {}) {
  const isIntraday = state.resolution === '1m' || state.resolution === '1h';
  if (prepostBtn) {
    prepostBtn.classList.toggle('disabled', !isIntraday);
    prepostBtn.classList.toggle('active', state.showExtendedHours && isIntraday);
  }
  const visible = (state.showExtendedHours || !isIntraday)
    ? state.candles
    : state.candles.filter((c) => c.session === 'REG');

  emptyMsg.classList.toggle('visible', visible.length === 0);
  flowTable.setData(state.symbol, state.resolution, visible, state.selectedTime);

  return charts.setData(
    visible,
    state.resolution,
    state.selectedTime,
    { preserveView: preserveView && visible.length > 0 }
  );
}

async function autoSelectPrimaryBucket() {
  const flagged = state.candles.filter((c) => c.flagged);
  const tickBars = state.candles.filter((c) => c.has_tick_data);
  const target = flagged.length
    ? flagged[flagged.length - 1]
    : tickBars.length
      ? tickBars[tickBars.length - 1]
      : null;

  if (target && state.selectedTime !== target.time) {
    state.selectedTime = target.time;
    charts.setSelectedTime(target.time);
    flowTable.setSelectedTime(target.time);
    await openBucketDetail(target);
  }
}

async function loadTickerData({ quiet = false, autoFetch = true } = {}) {
  const reqId = ++state.requestSeq;
  if (!quiet) {
    stopPolling();
    titleEl.textContent = `${state.symbol} · ${state.resolution} · LOADING`;
    loadingBanner.classList.add('visible');
    loadingBanner.textContent = `Loading ${state.symbol} (${state.resolution})…`;
    tickerHub.load(state.symbol);
  }

  try {
    const data = await fetchCandles({
      symbol: state.symbol,
      resolution: state.resolution,
      auto_fetch: autoFetch,
      ...settingsPanel.state,
    });
    if (reqId !== state.requestSeq) return;

    state.candles = data.candles || [];

    const meanBaseline = applyVisibleCandles({ preserveView: quiet && state.candles.length > 0 });
    const effNot = data.effective_min_notional != null
      ? (data.effective_min_notional >= 1e6 ? `$${(data.effective_min_notional / 1e6).toFixed(2)}M` : `$${Math.round(data.effective_min_notional / 1e3)}K`)
      : '$200K';
    const effStale = data.effective_stale_ms != null ? `${Math.round(data.effective_stale_ms)}ms` : '500ms';
    const baseTag = (data.baseline_mode || 'rolling_20').toUpperCase();
    baselineHintEl.textContent = meanBaseline != null
      ? `AVG OEX: ${meanBaseline.toFixed(1)}% · BLK ≥${effNot} · STALE ${effStale} · ${baseTag}`
      : `BLK ≥${effNot} · STALE ${effStale} · ${baseTag}`;

    const modeLabel = data.mode === 'demo_sample' ? 'DEMO SAMPLE' : data.feed.toUpperCase();
    const flaggedCount = state.candles.filter((c) => c.flagged).length;
    titleEl.textContent = `${data.symbol} · ${state.resolution.toUpperCase()} · ${modeLabel} · ${flaggedCount} FLAGGED`;

    syncSpotHeaders(state.intel);
    syncDarkPoolSurfaces();

    if (!quiet) {
      state.selectedTime = null;
      await autoSelectPrimaryBucket();
    } else if (state.selectedTime == null) {
      await autoSelectPrimaryBucket();
    }

    if (state.activeView === 'charts') {
      multiChartsView.load(state.symbol, state.tickers, state.resolution, settingsPanel.state);
    }

    statusbar.setMode(data.mode, data.warning);
    renderXhair(null);

    const st = await fetchStatus(state.symbol);
    if (reqId !== state.requestSeq) return;
    statusbar.updateStatus(st);

    const needsWatchdog = (
      st.fetch_in_progress
      || Boolean(data.warning && data.warning.includes('Refreshing'))
      || (data.mode === 'live_delayed_sip' && !hasRenderedTickData(state.candles))
    );

    if (st.fetch_in_progress) {
      loadingBanner.classList.add('visible');
      loadingBanner.textContent = st.fetch_message || `Streaming ${state.symbol} SIP trades…`;
      if (!quiet) scheduleBackgroundPoll(state.symbol);
    } else if (!quiet && needsWatchdog) {
      loadingBanner.classList.add('visible');
      loadingBanner.textContent = `Verifying ${state.symbol} dark pool trades…`;
      scheduleBackgroundPoll(state.symbol);
    } else if (!quiet) {
      loadingBanner.classList.remove('visible');
    }
  } catch (err) {
    if (reqId !== state.requestSeq) return;
    statusbar.setError(`Failed to load ${state.symbol}: ${err.message}`);
    loadingBanner.classList.remove('visible');
  }
}

async function openBucketDetail(bucket) {
  state.selectedTime = bucket.time;
  flowTable.setSelectedTime(bucket.time);
  charts.setSelectedTime(bucket.time);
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
  loadingBanner.textContent = `Starting ${days}d SIP stream for ${state.symbol}…`;
  try {
    const res = await triggerBackfill(state.symbol, days, false);
    statusbar.setMode(res.mode, res.message);
    scheduleBackgroundPoll(state.symbol);
  } catch (err) {
    statusbar.setError(`Backfill error: ${err.message}`);
    loadingBanner.classList.remove('visible');
  } finally {
    fetchPastBtn.disabled = false;
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderDropdownItems(results) {
  state.searchResults = results || [];
  state.activeDropdownIdx = results.length ? 0 : -1;

  if (!state.searchResults.length) {
    dropdownEl.classList.remove('open');
    return;
  }

  dropdownEl.innerHTML = state.searchResults.map((item, idx) => `
    <button type="button" class="ticker-option ${idx === state.activeDropdownIdx ? 'selected' : ''}" data-sym="${escapeHtml(item.symbol)}" data-idx="${idx}">
      <span class="sym">${escapeHtml(item.symbol)}</span>
      <span class="name" title="${escapeHtml(item.name)}">${escapeHtml(item.name || 'US Equity')}</span>
      <span class="exch">${escapeHtml(item.exchange || 'US')}</span>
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

async function queryDropdown(filter = '') {
  const seq = ++state.searchSeq;
  try {
    const res = await searchTickers(filter, 15);
    if (seq !== state.searchSeq) return;
    renderDropdownItems(res.results || []);
  } catch (_) {
    if (seq !== state.searchSeq) return;
    const f = filter.trim().toUpperCase();
    const fallback = (f ? state.tickers.filter((t) => t.includes(f)) : state.tickers)
      .map((s) => ({ symbol: s, name: '', exchange: 'US' }));
    renderDropdownItems(fallback);
  }
}

function moveDropdownSelection(delta) {
  if (!dropdownEl.classList.contains('open') || !state.searchResults.length) return;
  const n = state.searchResults.length;
  state.activeDropdownIdx = (state.activeDropdownIdx + delta + n) % n;
  dropdownEl.querySelectorAll('.ticker-option').forEach((btn, idx) => {
    btn.classList.toggle('selected', idx === state.activeDropdownIdx);
  });
  const activeEl = dropdownEl.querySelector('.ticker-option.selected');
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
}

function selectTicker(sym) {
  const clean = sym.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
  if (!clean) return;
  state.symbol = clean;
  state.intel = null;
  tickerInput.value = clean;
  if (!state.tickers.includes(clean)) {
    state.tickers = [clean, ...state.tickers.slice(0, 8)];
  }
  renderWatchlist();
  macroStrip.setActiveSymbol(clean);
  loadTickerData();
}

function wireControls() {
  document.querySelectorAll('.ws-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.view;
      if (v) setActiveView(v);
    });
  });

  const brandBtn = document.getElementById('brand-home-btn');
  if (brandBtn) {
    brandBtn.addEventListener('click', () => setActiveView('overview'));
  }

  const inspectorBtn = document.getElementById('inspector-toggle-btn');
  if (inspectorBtn) {
    inspectorBtn.addEventListener('click', () => {
      if (state.activeView !== 'overview' && state.activeView !== 'flow') {
        setActiveView('overview');
        detailPane.expand();
      } else {
        detailPane.toggle();
      }
    });
  }

  tickerInput.addEventListener('focus', () => {
    tickerInput.select();
    queryDropdown('');
  });

  tickerInput.addEventListener('input', () => {
    if (state.searchTimer) clearTimeout(state.searchTimer);
    const val = tickerInput.value;
    state.searchTimer = setTimeout(() => queryDropdown(val), 110);
  });

  tickerInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveDropdownSelection(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveDropdownSelection(-1);
    } else if (e.key === 'Enter') {
      const picked = dropdownEl.classList.contains('open') && state.activeDropdownIdx >= 0
        ? state.searchResults[state.activeDropdownIdx]
        : null;
      dropdownEl.classList.remove('open');
      if (picked && tickerInput.value.trim().toUpperCase() !== picked.symbol) {
        selectTicker(picked.symbol);
      } else {
        selectTicker(tickerInput.value);
      }
    } else if (e.key === 'Escape') {
      dropdownEl.classList.remove('open');
      tickerInput.value = state.symbol;
    }
  });

  document.getElementById('ticker-dropdown-btn').addEventListener('click', () => {
    if (dropdownEl.classList.contains('open')) {
      dropdownEl.classList.remove('open');
    } else {
      queryDropdown('');
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.ticker-wrap')) {
      dropdownEl.classList.remove('open');
    }
  });

  document.addEventListener('keydown', (e) => {
    const tag = e.target && e.target.tagName;
    if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      tickerInput.focus();
    } else if (e.key === 'Escape') {
      settingsPanel.close();
    } else if ((e.key === 'r' || e.key === 'R') && tag !== 'INPUT' && tag !== 'SELECT' && !e.metaKey && !e.ctrlKey) {
      charts.resetView();
    } else if ((e.key === 'c' || e.key === 'C') && tag !== 'INPUT' && tag !== 'SELECT' && !e.metaKey && !e.ctrlKey) {
      if (modeCandlesBtn) modeCandlesBtn.click();
    } else if ((e.key === 'l' || e.key === 'L') && tag !== 'INPUT' && tag !== 'SELECT' && !e.metaKey && !e.ctrlKey) {
      if (modeLineBtn) modeLineBtn.click();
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

  document.getElementById('reset-zoom-btn').addEventListener('click', () => charts.resetView());
  fetchPastBtn.addEventListener('click', () => runBackfill(5));

  if (prepostBtn) {
    prepostBtn.addEventListener('click', () => {
      if (state.resolution !== '1m' && state.resolution !== '1h') return;
      state.showExtendedHours = !state.showExtendedHours;
      applyVisibleCandles({ preserveView: false });
    });
  }

  if (modeCandlesBtn && modeLineBtn) {
    modeCandlesBtn.addEventListener('click', () => {
      modeCandlesBtn.classList.add('active');
      modeLineBtn.classList.remove('active');
      charts.setChartStyle('candles');
      renderXhair();
    });

    modeLineBtn.addEventListener('click', () => {
      modeLineBtn.classList.add('active');
      modeCandlesBtn.classList.remove('active');
      charts.setChartStyle('baseline');
      renderXhair();
    });
  }
}

async function init() {
  wireControls();
  renderWatchlist();
  macroStrip.setActiveSymbol(state.symbol);
  macroStrip.start();
  try {
    const defs = await fetchDefaults();
    if (Array.isArray(defs.tickers) && defs.tickers.length) {
      state.tickers = defs.tickers;
      state.symbol = defs.tickers.includes('NVDA') ? 'NVDA' : defs.tickers[0];
      tickerInput.value = state.symbol;
      renderWatchlist();
      macroStrip.setActiveSymbol(state.symbol);
    }
  } catch (_) {}

  await loadTickerData();

  setInterval(() => {
    if (state.symbol && !document.hidden) {
      tickerHub.load(state.symbol);
    }
  }, 30000);
}

init();
