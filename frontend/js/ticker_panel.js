import { fetchTickerProfile } from './api.js';

function fmtCompact(v) {
  if (v == null || Number.isNaN(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtMoney(v) {
  if (v == null || Number.isNaN(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function fmtPrice(v) {
  if (v == null || Number.isNaN(v)) return '—';
  return v >= 10 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`;
}

function fmtAge(epochSec) {
  if (!epochSec) return '';
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - epochSec));
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class TickerPanel {
  constructor() {
    this.reqSeq = 0;
    this.activeSymbol = '';
    this.lastProfile = null;

    this.symbolEl = document.getElementById('tp-symbol');
    this.exchEl = document.getElementById('tp-exchange');
    this.nameEl = document.getElementById('tp-name');
    this.sectorEl = document.getElementById('tp-sector');
    this.priceEl = document.getElementById('tp-price');
    this.chgEl = document.getElementById('tp-chg');
    this.sourceEl = document.getElementById('tp-source');
    this.dayHlEl = document.getElementById('tp-day-hl');
    this.volRvolEl = document.getElementById('tp-vol-rvol');
    this.advEl = document.getElementById('tp-adv');
    this.vwapEl = document.getElementById('tp-vwap');
    this.low52El = document.getElementById('tp-52w-low');
    this.high52El = document.getElementById('tp-52w-high');
    this.fill52El = document.getElementById('tp-52w-fill');
    this.dot52El = document.getElementById('tp-52w-dot');
    this.flaggedEl = document.getElementById('tp-dp-flagged');
    this.oexPctEl = document.getElementById('tp-dp-oex-pct');
    this.oexVolEl = document.getElementById('tp-dp-oex-vol');
    this.buyBarEl = document.getElementById('tp-dp-buy-bar');
    this.sellBarEl = document.getElementById('tp-dp-sell-bar');
    this.unkBarEl = document.getElementById('tp-dp-unk-bar');
    this.buyTxtEl = document.getElementById('tp-dp-buy-txt');
    this.sellTxtEl = document.getElementById('tp-dp-sell-txt');
    this.unkTxtEl = document.getElementById('tp-dp-unk-txt');
    this.clustersEl = document.getElementById('tp-clusters-list');
    this.newsEl = document.getElementById('tp-news-list');
  }

  setLoading(symbol) {
    const sym = (symbol || '').toUpperCase().trim();
    this.activeSymbol = sym;
    this.symbolEl.textContent = sym;
    this.exchEl.textContent = 'US';
    this.nameEl.textContent = `Loading ${sym} profile…`;
    this.sectorEl.textContent = '—';
    this.sourceEl.textContent = 'SYNCING';
  }

  async load(symbol) {
    const sym = (symbol || '').toUpperCase().trim();
    const seq = ++this.reqSeq;
    if (this.activeSymbol !== sym) {
      this.setLoading(sym);
    }
    try {
      const profile = await fetchTickerProfile(sym);
      if (seq !== this.reqSeq) return;
      this.lastProfile = profile;
      this.renderProfile(profile);
    } catch (_) {
      if (seq !== this.reqSeq) return;
      this.sourceEl.textContent = 'OFFLINE';
    }
  }

  renderProfile(p) {
    if (!p) return;
    this.symbolEl.textContent = p.symbol;
    this.exchEl.textContent = p.exchange || 'US';
    this.nameEl.textContent = p.name || p.symbol;
    const secParts = [p.sector, p.industry].filter(Boolean);
    this.sectorEl.textContent = secParts.length ? secParts.join(' · ') : (p.quote_type || 'US Equity');
    this.sourceEl.textContent = (p.source || 'LIVE').toUpperCase();

    this.priceEl.textContent = fmtPrice(p.price);
    if (p.change != null && p.change_pct != null) {
      const sign = p.change >= 0 ? '+' : '';
      const cls = p.change > 0 ? 'up' : p.change < 0 ? 'dn' : 'flat';
      this.chgEl.className = `tp-chg ${cls}`;
      this.chgEl.textContent = `${sign}${p.change.toFixed(2)} (${sign}${p.change_pct.toFixed(2)}%)`;
    } else {
      this.chgEl.className = 'tp-chg flat';
      this.chgEl.textContent = '—';
    }

    if (p.day_high != null && p.day_low != null) {
      this.dayHlEl.textContent = `${fmtPrice(p.day_low)} – ${fmtPrice(p.day_high)}`;
    } else {
      this.dayHlEl.textContent = '—';
    }

    const volTxt = fmtCompact(p.day_volume);
    const rvolTxt = p.rvol != null ? `${p.rvol.toFixed(2)}x` : '—';
    this.volRvolEl.textContent = p.day_volume != null ? `${volTxt} · ${rvolTxt}` : '—';
    this.advEl.textContent = p.adv_vol_20d != null
      ? `${fmtCompact(p.adv_vol_20d)} (${fmtMoney(p.adv_dollars_20d)})`
      : '—';

    if (p.vwap != null && p.vwap_dist_pct != null) {
      const sign = p.vwap_dist_pct >= 0 ? '+' : '';
      this.vwapEl.className = `tp-kv-v ${p.vwap_dist_pct >= 0 ? 'up' : 'dn'}`;
      this.vwapEl.textContent = `${fmtPrice(p.vwap)} (${sign}${p.vwap_dist_pct.toFixed(2)}%)`;
    } else if (p.vwap != null) {
      this.vwapEl.className = 'tp-kv-v';
      this.vwapEl.textContent = fmtPrice(p.vwap);
    } else {
      this.vwapEl.className = 'tp-kv-v';
      this.vwapEl.textContent = '—';
    }

    // 52W Range Bar
    this.low52El.textContent = `52W L: ${fmtPrice(p.w52_low)}`;
    this.high52El.textContent = `52W H: ${fmtPrice(p.w52_high)}`;
    if (p.w52_low != null && p.w52_high != null && p.price != null && p.w52_high > p.w52_low) {
      const pct = Math.max(0, Math.min(100, ((p.price - p.w52_low) / (p.w52_high - p.w52_low)) * 100));
      this.fill52El.style.width = `${pct.toFixed(1)}%`;
      this.dot52El.style.left = `${pct.toFixed(1)}%`;
      this.dot52El.style.display = 'block';
    } else {
      this.fill52El.style.width = '0%';
      this.dot52El.style.display = 'none';
    }

    // Dark Pool Footprint
    if (p.oex_pct_session != null) {
      this.oexPctEl.textContent = `${p.oex_pct_session.toFixed(1)}%`;
      this.oexVolEl.textContent = `${fmtCompact(p.oex_volume_session)} sh`;
    } else {
      this.oexPctEl.textContent = '—';
      this.oexVolEl.textContent = '—';
    }

    const buyPct = Number(p.buy_pct || 0);
    const sellPct = Number(p.sell_pct || 0);
    const unkPct = (buyPct + sellPct) > 0 ? Math.max(0, 100 - buyPct - sellPct) : 100;
    this.buyBarEl.style.width = `${buyPct.toFixed(1)}%`;
    this.sellBarEl.style.width = `${sellPct.toFixed(1)}%`;
    this.unkBarEl.style.width = `${unkPct.toFixed(1)}%`;
    this.buyTxtEl.textContent = `Buy ${Math.round(buyPct)}%`;
    this.sellTxtEl.textContent = `Sell ${Math.round(sellPct)}%`;
    this.unkTxtEl.textContent = `Unk ${Math.round(p.unknown_pct || 0)}%`;

    this.renderClusters(p.top_levels || []);
    this.renderNews(p.news || []);
  }

  renderClusters(levels) {
    if (!levels || levels.length === 0) {
      this.clustersEl.innerHTML = '<div class="tp-empty">Waiting for off-exchange tick prints…</div>';
      return;
    }
    this.clustersEl.innerHTML = levels.map((lvl) => `
      <div class="tp-cluster-row">
        <span>$${Number(lvl.price).toFixed(2)}</span>
        <span>${fmtCompact(lvl.oex_volume)} (${lvl.share_pct}%)</span>
        <span>${fmtMoney(lvl.notional)}</span>
        <span class="tp-side-pill ${escapeHtml(lvl.side)}">${escapeHtml(lvl.side)}</span>
      </div>
    `).join('');
  }

  renderNews(items) {
    if (!items || items.length === 0) {
      this.newsEl.innerHTML = '<div class="tp-empty">No recent headlines available.</div>';
      return;
    }
    this.newsEl.innerHTML = items.map((n) => `
      <a class="tp-news-item" href="${escapeHtml(n.link || '#')}" target="_blank" rel="noopener noreferrer">
        <div class="tp-news-title">${escapeHtml(n.title)}</div>
        <div class="tp-news-meta">
          <span>${escapeHtml(n.publisher || 'News')}</span>
          <span>${fmtAge(n.published_at)}</span>
        </div>
      </a>
    `).join('');
  }

  updateFromCandles(symbol, candles) {
    if ((symbol || '').toUpperCase().trim() !== this.activeSymbol) return;
    const list = candles || [];
    const flagged = list.filter((c) => c.flagged).length;
    this.flaggedEl.textContent = `${flagged} FLAGGED`;

    const tickBars = list.filter((c) => c.has_tick_data);
    if (tickBars.length > 0 && (!this.lastProfile || this.lastProfile.oex_pct_session == null)) {
      const oexVol = tickBars.reduce((acc, c) => acc + (c.oex_volume || 0), 0);
      const totVol = tickBars.reduce((acc, c) => acc + (c.volume || 0), 0);
      if (totVol > 0) {
        this.oexPctEl.textContent = `${((oexVol / totVol) * 100).toFixed(1)}%`;
        this.oexVolEl.textContent = `${fmtCompact(oexVol)} sh`;
      }
    }
  }
}

