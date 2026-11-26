/* ==========================================================
   STRATUM — Multi-Charts Matrix View (Screenshot 5 2-over-3)
   ========================================================== */

import { fetchCandles } from './api.js';

export class MultiChartsView {
  constructor({ onSelectSymbol }) {
    this.gridEl = document.getElementById('multicharts-grid');
    this.tfBadgeEl = document.getElementById('mc-tf-badge');
    this.onSelectSymbol = onSelectSymbol;
    this.cards = [];
    this.loadedKey = '';
  }

  destroyCharts() {
    for (const item of this.cards) {
      try {
        if (item.ro) item.ro.disconnect();
        if (item.chart) item.chart.remove();
      } catch (_) {}
    }
    this.cards = [];
  }

  async load(activeSymbol, tickers, resolution, settings) {
    if (!this.gridEl) return;
    const pool = [activeSymbol, 'SPY', 'QQQ', ...(tickers || [])];
    const unique = [];
    for (const s of pool) {
      const sym = String(s || '').toUpperCase().trim();
      if (sym && !unique.includes(sym)) unique.push(sym);
      if (unique.length >= 5) break;
    }

    const key = `${unique.join(',')}:${resolution}`;
    if (this.tfBadgeEl) this.tfBadgeEl.textContent = `${resolution.toUpperCase()}`;
    if (this.loadedKey === key && this.cards.length) {
      this.cards.forEach((c) => c.resize && c.resize());
      return;
    }
    this.loadedKey = key;

    this.destroyCharts();
    this.gridEl.innerHTML = '';

    await Promise.all(unique.map((sym, idx) => this._createCard(sym, idx < 2, resolution, settings)));
  }

  async _createCard(symbol, isWide, resolution, settings) {
    const card = document.createElement('div');
    card.className = isWide ? 'mc-card wide' : 'mc-card';

    const top = document.createElement('div');
    top.className = 'mc-card-top';
    top.title = `Switch terminal to ${symbol}`;
    top.innerHTML = `
      <div class="chart-symbol-pill">
        <span class="sym">${symbol}</span>
        <span class="px" id="mc-px-${symbol}">—</span>
        <span class="chg flat" id="mc-chg-${symbol}">—</span>
      </div>
      <span class="mc-meta" id="mc-meta-${symbol}">${resolution.toUpperCase()} · LOADING</span>
    `;
    top.addEventListener('click', () => {
      if (this.onSelectSymbol) this.onSelectSymbol(symbol);
    });

    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'mc-canvas';
    card.append(top, canvasWrap);
    this.gridEl.appendChild(card);

    const chart = window.LightweightCharts.createChart(canvasWrap, {
      layout: {
        background: { color: '#090d13' },
        textColor: '#7f8ea3',
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.035)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.035)' },
      },
      rightPriceScale: { borderColor: 'rgba(255, 255, 255, 0.08)', minimumWidth: 60 },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        timeVisible: resolution === '1m' || resolution === '1h',
        secondsVisible: false,
      },
    });

    const series = chart.addCandlestickSeries({
      upColor: '#2ea063',
      downColor: '#d14b52',
      borderVisible: false,
      wickUpColor: '#2ea063',
      wickDownColor: '#d14b52',
    });

    const resize = () => {
      if (canvasWrap.clientWidth > 0 && canvasWrap.clientHeight > 0) {
        chart.applyOptions({ width: canvasWrap.clientWidth, height: canvasWrap.clientHeight });
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvasWrap);
    this.cards.push({ chart, ro, resize });

    try {
      const data = await fetchCandles({
        symbol,
        resolution,
        auto_fetch: false,
        ...settings,
      });
      const candles = data.candles || [];
      if (candles.length) {
        series.setData(candles.map((c) => ({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        })));
        chart.timeScale().fitContent();

        const first = candles[0];
        const last = candles[candles.length - 1];
        const diff = last.close - first.open;
        const pct = first.open > 0 ? (diff / first.open) * 100 : 0;
        const flagged = candles.filter((c) => c.flagged).length;

        const pxEl = document.getElementById(`mc-px-${symbol}`);
        const chgEl = document.getElementById(`mc-chg-${symbol}`);
        const metaEl = document.getElementById(`mc-meta-${symbol}`);
        if (pxEl) pxEl.textContent = `$${last.close.toFixed(2)}`;
        if (chgEl) {
          const arrow = diff >= 0 ? '▲' : '▼';
          chgEl.className = `chg ${diff >= 0 ? 'up' : 'dn'}`;
          chgEl.textContent = `${arrow} ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
        }
        if (metaEl) metaEl.textContent = `${resolution.toUpperCase()} · ${flagged} FLAGGED`;
      }
    } catch (_) {
      const metaEl = document.getElementById(`mc-meta-${symbol}`);
      if (metaEl) metaEl.textContent = `${resolution.toUpperCase()} · NO DATA`;
    }
  }
}
