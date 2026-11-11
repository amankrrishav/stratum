import { fetchMacro } from './api.js';

const DEFAULT_SKELETON = [
  { id: 'SPX', label: 'S&P 500', symbol: '^GSPC', proxy_symbol: 'SPY', unit: '' },
  { id: 'NDX', label: 'NASDAQ 100', symbol: '^NDX', proxy_symbol: 'QQQ', unit: '' },
  { id: 'RUT', label: 'RUSSELL 2000', symbol: '^RUT', proxy_symbol: 'IWM', unit: '' },
  { id: 'VIX', label: 'VIX', symbol: '^VIX', proxy_symbol: 'VIXY', unit: '' },
  { id: 'US10Y', label: 'US 10Y', symbol: '^TNX', proxy_symbol: 'IEF', unit: '%' },
];

function formatPrice(item) {
  if (item.price == null) return '—';
  if (item.id === 'US10Y' || item.unit === '%') {
    return `${Number(item.price).toFixed(3)}%`;
  }
  return Number(item.price).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatChange(item) {
  if (item.change == null || item.change_pct == null) {
    return { text: '—', cls: 'flat' };
  }
  const chg = Number(item.change);
  const pct = Number(item.change_pct);
  const arrow = chg > 0 ? '▲' : chg < 0 ? '▼' : '';

  let text;
  if (item.id === 'US10Y') {
    const bps = chg * 100;
    const sign = bps >= 0 ? '+' : '';
    text = `${arrow ? arrow + ' ' : ''}${sign}${bps.toFixed(1)}bp`;
  } else {
    const sign = pct >= 0 ? '+' : '';
    text = `${arrow ? arrow + ' ' : ''}${sign}${pct.toFixed(2)}%`;
  }

  // Rising VIX signals equity risk-off (red); falling VIX signals easing vol (green)
  let cls = 'flat';
  if (item.id === 'VIX') {
    cls = chg > 0 ? 'dn' : chg < 0 ? 'up' : 'flat';
  } else {
    cls = chg > 0 ? 'up' : chg < 0 ? 'dn' : 'flat';
  }
  return { text, cls };
}

function formatTooltip(item) {
  if (item.price == null) {
    return `${item.label} (${item.symbol}) · Click to inspect ${item.proxy_symbol} dark pool flow`;
  }
  const prev = item.prev_close != null
    ? (item.id === 'US10Y' ? `${Number(item.prev_close).toFixed(3)}%` : Number(item.prev_close).toLocaleString(undefined, { maximumFractionDigits: 2 }))
    : '—';
  const chg = item.change != null ? Number(item.change) : 0;
  const pct = item.change_pct != null ? Number(item.change_pct) : 0;
  const deltaTxt = item.id === 'US10Y'
    ? `${chg >= 0 ? '+' : ''}${(chg * 100).toFixed(1)}bp (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`
    : `${chg >= 0 ? '+' : ''}${chg.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
  return `${item.label} (${item.symbol}) · Prev ${prev} · ${deltaTxt} · Click for ${item.proxy_symbol} dark pool flow`;
}

export class MacroStrip {
  constructor(onSelectProxy) {
    this.itemsEl = document.getElementById('macro-items');
    this.metaEl = document.getElementById('macro-meta');
    this.onSelectProxy = onSelectProxy;
    this.activeSymbol = 'NVDA';
    this.items = DEFAULT_SKELETON;
    this.timer = null;

    this._render(this.items, 'unavailable');
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.refresh();
      }
    });
  }

  start() {
    this.refresh();
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        this.refresh();
      }
    }, 60_000);
  }

  setActiveSymbol(sym) {
    this.activeSymbol = (sym || '').toUpperCase();
    if (!this.itemsEl) return;
    this.itemsEl.querySelectorAll('.macro-chip').forEach((btn) => {
      btn.classList.toggle('active-proxy', btn.dataset.proxy === this.activeSymbol);
    });
  }

  async refresh() {
    try {
      const data = await fetchMacro();
      if (Array.isArray(data.items) && data.items.length) {
        this.items = data.items;
        this._render(data.items, data.source, data.updated_at);
      }
    } catch (_) {
      this._render(this.items, 'unavailable');
    }
  }

  _render(items, source) {
    if (!this.itemsEl) return;
    this.itemsEl.replaceChildren();

    let vixVal = null;
    for (const item of items) {
      if (item.id === 'VIX' && item.price != null) {
        vixVal = Number(item.price);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'macro-chip';
      btn.dataset.proxy = item.proxy_symbol || '';
      if (btn.dataset.proxy && btn.dataset.proxy === this.activeSymbol) {
        btn.classList.add('active-proxy');
      }
      btn.title = formatTooltip(item);
      btn.addEventListener('click', () => {
        if (item.proxy_symbol && this.onSelectProxy) {
          this.onSelectProxy(item.proxy_symbol);
        }
      });

      const lbl = document.createElement('span');
      lbl.className = 'm-lbl';
      lbl.textContent = item.id === 'US10Y' ? 'US10Y' : item.id;

      const val = document.createElement('span');
      val.className = 'm-val';
      val.textContent = formatPrice(item);

      const { text, cls } = formatChange(item);
      const chg = document.createElement('span');
      chg.className = `m-chg ${cls}`;
      chg.textContent = text;

      btn.append(lbl, val, chg);
      this.itemsEl.appendChild(btn);
    }

    if (this.metaEl) {
      this.metaEl.classList.remove('elevated');
      if (source === 'unavailable') {
        this.metaEl.textContent = 'FEED OFFLINE';
      } else if (vixVal != null) {
        const regime = vixVal >= 22 ? 'ELEVATED VOL' : vixVal < 15 ? 'LOW VOL' : 'NORMAL VOL';
        if (vixVal >= 22) this.metaEl.classList.add('elevated');
        this.metaEl.textContent = `${regime} · ${source.toUpperCase()}`;
      } else {
        this.metaEl.textContent = source.toUpperCase();
      }
    }
  }
}
