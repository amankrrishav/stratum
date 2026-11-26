/* ==========================================================
   STRATUM — Dark Pool Volume-by-Price & Chart Dock Profile
   (Screenshots 3 & 5)
   ========================================================== */

function fmtVol(v) {
  if (v == null || Number.isNaN(v)) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(Math.round(v));
}

function fmtMoney(v) {
  if (v == null || Number.isNaN(v)) return '—';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export class DarkPoolProfileView {
  constructor() {
    this.vbpChartEl = document.getElementById('dp-vbp-chart');
    this.vbpSubEl = document.getElementById('dp-vbp-sub');
    this.pocTagEl = document.getElementById('dp-vbp-poc-tag');
    this.biasTagEl = document.getElementById('dp-view-bias-tag');
    this.donutSvgEl = document.getElementById('dp-donut-svg');
    this.donutTotalEl = document.getElementById('dp-donut-total');
    this.legBuyEl = document.getElementById('dp-leg-buy');
    this.legSellEl = document.getElementById('dp-leg-sell');
    this.legUnkEl = document.getElementById('dp-leg-unk');
    this.oexVolEl = document.getElementById('dp-view-oex-vol');
    this.advDlrEl = document.getElementById('dp-view-adv-dlr');
    this.totVolEl = document.getElementById('dp-view-tot-vol');
    this.flaggedEl = document.getElementById('dp-view-flagged');
    this.clustersBodyEl = document.getElementById('dp-view-clusters-body');

    this.chartDockBarsEl = document.getElementById('chart-dp-bars');
    this.chartDockPocEl = document.getElementById('chart-dp-poc-lbl');
  }

  deriveLevelsFromCandles(candles) {
    const tickBars = (candles || []).filter((c) => c.has_tick_data && c.oex_volume > 0);
    if (!tickBars.length) return [];
    const ref = tickBars[tickBars.length - 1].close || 100;
    const step = ref >= 500 ? 2.0 : ref >= 150 ? 1.0 : ref >= 40 ? 0.5 : 0.25;
    const map = new Map();
    let totalVol = 0;

    for (const c of tickBars) {
      const lvl = Number((Math.round(c.close / step) * step).toFixed(2));
      const cur = map.get(lvl) || { price: lvl, oex_volume: 0, notional: 0, buy: 0, sell: 0 };
      cur.oex_volume += c.oex_volume;
      cur.notional += c.notional || c.oex_volume * c.close;
      if (c.side === 'BUY') cur.buy += c.oex_volume;
      else if (c.side === 'SELL') cur.sell += c.oex_volume;
      totalVol += c.oex_volume;
      map.set(lvl, cur);
    }

    return [...map.values()]
      .sort((a, b) => b.oex_volume - a.oex_volume)
      .slice(0, 10)
      .map((item) => {
        const known = item.buy + item.sell;
        const side = known <= 0 ? 'UNKNOWN' : (item.buy / known >= 0.6 ? 'BUY' : item.sell / known >= 0.6 ? 'SELL' : 'MIXED');
        return {
          price: item.price,
          oex_volume: item.oex_volume,
          notional: item.notional,
          share_pct: totalVol > 0 ? Number(((item.oex_volume / totalVol) * 100).toFixed(1)) : 0,
          side,
        };
      });
  }

  render({ symbol, profile, candles }) {
    const p = profile || {};
    const levels = (p.top_levels && p.top_levels.length)
      ? p.top_levels
      : this.deriveLevelsFromCandles(candles);

    if (this.vbpSubEl) {
      this.vbpSubEl.textContent = `${symbol} dark pool volume by price · FINRA Facility D`;
    }

    // 1. Render Chart Right-Docked Darkpool Sub-Panel (Screenshot 5 TSLA exact style)
    if (this.chartDockBarsEl) {
      if (!levels.length) {
        this.chartDockBarsEl.innerHTML = '<div class="detail-empty" style="padding:12px 4px">No dark pool clusters yet.</div>';
        if (this.chartDockPocEl) this.chartDockPocEl.textContent = 'POC —';
      } else {
        const maxVol = Math.max(...levels.map((l) => Number(l.oex_volume) || 0), 1);
        const pocPrice = levels[0].price;
        const sortedByPrice = [...levels].sort((a, b) => b.price - a.price);
        if (this.chartDockPocEl) {
          this.chartDockPocEl.textContent = `$${Number(pocPrice).toFixed(2)}`;
        }
        this.chartDockBarsEl.innerHTML = sortedByPrice.map((lvl) => {
          const isPoc = lvl.price === pocPrice;
          const pct = Math.max(12, Math.round((lvl.oex_volume / maxVol) * 100));
          return `
            <div class="chart-dp-row ${isPoc ? 'poc' : ''}" title="$${Number(lvl.price).toFixed(2)} · ${fmtVol(lvl.oex_volume)} sh · ${fmtMoney(lvl.notional)}">
              <span class="chart-dp-vol">${fmtVol(lvl.oex_volume)}</span>
              <div class="chart-dp-track">
                <div class="chart-dp-fill" style="width:${pct}%"></div>
                <span class="chart-dp-price-tag">$${Number(lvl.price).toFixed(2)}</span>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // 2. Render Dark Pool Profile Tab Horizontal Bars (Screenshot 3 exact style)
    if (this.vbpChartEl) {
      if (!levels.length) {
        this.vbpChartEl.innerHTML = '<div class="tp-empty">No off-exchange price levels cached for this ticker yet.</div>';
        if (this.pocTagEl) this.pocTagEl.textContent = 'POC —';
      } else {
        const maxVol = Math.max(...levels.map((l) => Number(l.oex_volume) || 0), 1);
        const pocPrice = levels[0].price;
        const sortedByPrice = [...levels].sort((a, b) => b.price - a.price);

        if (this.pocTagEl) {
          this.pocTagEl.textContent = `POC $${Number(pocPrice).toFixed(2)} · ${fmtVol(levels[0].oex_volume)} sh`;
        }

        this.vbpChartEl.innerHTML = sortedByPrice.map((lvl) => {
          const isPoc = lvl.price === pocPrice;
          const pct = Math.max(8, Math.round((lvl.oex_volume / maxVol) * 100));
          return `
            <div class="dp-vbp-row ${isPoc ? 'poc' : ''}">
              <span class="dp-vbp-price">$${Number(lvl.price).toFixed(2)}</span>
              <div class="dp-vbp-track">
                <div class="dp-vbp-bar" style="width:${pct}%"></div>
              </div>
              <span class="dp-vbp-val">${fmtVol(lvl.oex_volume)} sh</span>
            </div>
          `;
        }).join('');
      }
    }

    // 3. Donut Ring & Metrics (Screenshot 4)
    const tickBars = (candles || []).filter((c) => c.has_tick_data);
    const oexVol = p.oex_volume_session || tickBars.reduce((acc, c) => acc + (c.oex_volume || 0), 0);
    const totVol = p.total_volume_session || tickBars.reduce((acc, c) => acc + (c.volume || 0), 0);
    const oexPct = p.oex_pct_session != null
      ? p.oex_pct_session
      : (totVol > 0 ? (oexVol / totVol) * 100 : null);

    const buyPct = Number(p.buy_pct || 0);
    const sellPct = Number(p.sell_pct || 0);
    const unkPct = (buyPct + sellPct > 0 || p.unknown_pct)
      ? Number(p.unknown_pct ?? Math.max(0, 100 - buyPct - sellPct))
      : 100;

    if (this.donutTotalEl) this.donutTotalEl.textContent = oexPct != null ? `${oexPct.toFixed(1)}%` : '—';
    if (this.legBuyEl) this.legBuyEl.textContent = `${buyPct.toFixed(1)}%`;
    if (this.legSellEl) this.legSellEl.textContent = `${sellPct.toFixed(1)}%`;
    if (this.legUnkEl) this.legUnkEl.textContent = `${unkPct.toFixed(1)}%`;

    this._drawDonut(buyPct, sellPct, unkPct);

    const netSide = p.net_side || 'UNKNOWN';
    if (this.biasTagEl) {
      this.biasTagEl.textContent = netSide === 'BUY' ? 'Accumulation' : netSide === 'SELL' ? 'Distribution' : 'Balanced cross';
      this.biasTagEl.className = `uw-tag ${netSide === 'BUY' ? 'bullish' : netSide === 'SELL' ? 'bearish' : 'slate'}`;
    }

    if (this.oexVolEl) this.oexVolEl.textContent = `${fmtVol(oexVol)} sh`;
    if (this.advDlrEl) this.advDlrEl.textContent = fmtMoney(p.adv_dollars_20d);
    if (this.totVolEl) this.totVolEl.textContent = `${fmtVol(totVol)} sh`;
    if (this.flaggedEl) this.flaggedEl.textContent = `${(candles || []).filter((c) => c.flagged).length} buckets`;

    if (this.clustersBodyEl) {
      if (!levels.length) {
        this.clustersBodyEl.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tt);padding:16px">No dark pool clusters available yet.</td></tr>';
      } else {
        this.clustersBodyEl.innerHTML = levels.map((lvl) => {
          const badgeCls = lvl.side === 'BUY' ? 'buy' : lvl.side === 'SELL' ? 'sell' : 'neutral';
          const role = lvl.side === 'BUY' ? 'Support cluster' : lvl.side === 'SELL' ? 'Resistance cluster' : 'Liquidity node';
          return `
            <tr>
              <td class="mono"><strong>$${Number(lvl.price).toFixed(2)}</strong></td>
              <td class="mono">${fmtVol(lvl.oex_volume)} sh</td>
              <td class="mono">${fmtMoney(lvl.notional)}</td>
              <td class="mono">${lvl.share_pct}%</td>
              <td><span class="tech-signal-badge ${badgeCls}">${escapeHtml(lvl.side)}</span></td>
              <td style="color:var(--ts)">${role}</td>
            </tr>
          `;
        }).join('');
      }
    }

    return levels;
  }

  _drawDonut(buyPct, sellPct, unkPct) {
    if (!this.donutSvgEl) return;
    const r = 38;
    const cx = 50;
    const cy = 50;
    const C = 2 * Math.PI * r;
    const tot = Math.max(buyPct + sellPct + unkPct, 1);

    const bLen = (buyPct / tot) * C;
    const sLen = (sellPct / tot) * C;
    const uLen = (unkPct / tot) * C;

    this.donutSvgEl.innerHTML = `
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="10"/>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#64748b" stroke-width="10"
        stroke-dasharray="${uLen.toFixed(1)} ${C.toFixed(1)}"
        stroke-dashoffset="0" transform="rotate(-90 ${cx} ${cy})"/>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#d14b52" stroke-width="10"
        stroke-dasharray="${sLen.toFixed(1)} ${C.toFixed(1)}"
        stroke-dashoffset="${(-uLen).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#2ea063" stroke-width="10"
        stroke-dasharray="${bLen.toFixed(1)} ${C.toFixed(1)}"
        stroke-dashoffset="${(-(uLen + sLen)).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>
    `;
  }
}
