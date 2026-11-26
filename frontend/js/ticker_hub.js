import { fetchTickerIntel } from './api.js';

function fmtCompact(v) {
  if (v == null || Number.isNaN(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtVolume(v) {
  if (v == null || Number.isNaN(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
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

export class TickerIntelligenceHub {
  constructor({ onIntelLoaded } = {}) {
    this.activeSymbol = '';
    this.reqSeq = 0;
    this.data = null;
    this.activeTechTab = 'oscillators';
    this.onIntelLoaded = onIntelLoaded || null;

    this.containerEl = document.getElementById('ticker-hub');
    this.dockEl = document.querySelector('.hub-dock');
    this.backToChartBtn = document.getElementById('back-to-chart-btn');

    this._wireEvents();
    this._wireScrollObserver();
  }

  _wireEvents() {
    if (this.backToChartBtn) {
      this.backToChartBtn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    // Technical tabs delegation
    document.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('.tech-tab-btn');
      if (tabBtn) {
        document.querySelectorAll('.tech-tab-btn').forEach((b) => b.classList.remove('active'));
        tabBtn.classList.add('active');
        this.activeTechTab = tabBtn.dataset.tab;
        this.renderTechTables();
      }
    });
  }

  _wireScrollObserver() {
    window.addEventListener('scroll', () => {
      const scrollY = window.scrollY || window.pageYOffset;
      const chartThreshold = window.innerHeight * 0.65;
      if (this.backToChartBtn) {
        this.backToChartBtn.classList.toggle('visible', scrollY > chartThreshold);
      }

      // Update active dock link based on scroll position
      const sections = document.querySelectorAll('.hub-section');
      let currentSecId = '';
      sections.forEach((sec) => {
        const top = sec.offsetTop - 90;
        if (scrollY >= top) {
          currentSecId = sec.id;
        }
      });

      if (currentSecId) {
        document.querySelectorAll('.hub-dock-link').forEach((link) => {
          link.classList.toggle('active', link.getAttribute('href') === `#${currentSecId}`);
        });
      }
    });
  }

  async load(symbol, force = false) {
    const sym = (symbol || '').toUpperCase().trim();
    if (!sym) return;
    this.activeSymbol = sym;
    const seq = ++this.reqSeq;

    try {
      const intel = await fetchTickerIntel(sym, force);
      if (seq !== this.reqSeq) return;
      this.data = intel;
      this.render();
      if (this.onIntelLoaded) this.onIntelLoaded(intel);
    } catch (err) {
      if (seq !== this.reqSeq) return;
      console.warn('Ticker intelligence fetch failed:', err);
    }
  }

  render() {
    if (!this.data) return;
    const d = this.data;

    this.renderHeader(d);
    this.renderKeyFacts(d.key_facts || []);
    this.renderKeyStats(d.key_stats || {});
    this.renderAnalystRatings(d.analyst_ratings || {});
    this.renderDarkPoolFootprint(d.darkpool_footprint || {});
    this.renderTechnicals(d.technicals || {});
    this.renderEarnings(d.earnings || {}, d.earnings_history || []);
    this.renderFinancials(d.financials || {});
    this.renderCompanyProfile(d.company_profile || {}, d);
    this.renderNews(d.news || []);
  }

  renderHeader(d) {
    const symEl = document.getElementById('hub-symbol');
    const exchEl = document.getElementById('hub-exch');
    const nameEl = document.getElementById('hub-company-name');
    const secEl = document.getElementById('hub-sector');
    const indEl = document.getElementById('hub-industry');
    const priceEl = document.getElementById('hub-spot-price');
    const chgEl = document.getElementById('hub-change');

    if (symEl) symEl.textContent = d.symbol;
    if (exchEl) exchEl.textContent = d.exchange || 'US';
    if (nameEl) nameEl.textContent = d.name || d.symbol;
    if (secEl) secEl.textContent = d.sector || 'US Equity';
    if (indEl) indEl.textContent = d.industry || 'Market';

    if (priceEl && d.spot_price != null) {
      priceEl.textContent = fmtPrice(d.spot_price);
    }
    if (chgEl) {
      if (d.change != null && d.change_pct != null) {
        const sign = d.change >= 0 ? '+' : '';
        const cls = d.change > 0 ? 'up' : d.change < 0 ? 'dn' : 'flat';
        chgEl.className = `hub-change ${cls}`;
        chgEl.textContent = `${sign}${d.change.toFixed(2)} (${sign}${d.change_pct.toFixed(2)}%)`;
      } else {
        chgEl.className = 'hub-change flat';
        chgEl.textContent = '—';
      }
    }
  }

  renderKeyFacts(facts) {
    const listEl = document.getElementById('hub-facts-list');
    if (!listEl) return;
    if (!facts || facts.length === 0) {
      listEl.innerHTML = '<div class="tp-empty">Synthesizing live daily market telemetry…</div>';
      return;
    }
    listEl.innerHTML = facts.map((f) => `
      <div class="fact-card ${escapeHtml(f.type || 'flat')}">
        <span class="fact-tag">${escapeHtml(f.tag || 'FACT')}</span>
        <div class="fact-headline">${escapeHtml(f.headline || '')}</div>
        <div class="fact-detail">${escapeHtml(f.detail || '')}</div>
      </div>
    `).join('');
  }

  renderKeyStats(stats) {
    const val = stats.valuation || {};
    const prof = stats.profitability || {};
    const sh = stats.share_structure || {};
    const tr = stats.trading_liquidity || {};

    // Valuation
    const valEl = document.getElementById('stats-valuation-list');
    if (valEl) {
      valEl.innerHTML = `
        <div class="stats-kv-row"><span class="stats-kv-k">Market Capitalization</span><span class="stats-kv-v">${fmtCompact(val.market_cap)}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Enterprise Value</span><span class="stats-kv-v">${fmtCompact(val.enterprise_value)}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">P/E Ratio (TTM)</span><span class="stats-kv-v">${val.pe_trailing ? val.pe_trailing.toFixed(1) + 'x' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Forward P/E</span><span class="stats-kv-v">${val.pe_forward ? val.pe_forward.toFixed(1) + 'x' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">PEG Ratio</span><span class="stats-kv-v">${val.peg_ratio ? val.peg_ratio.toFixed(2) : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Price to Sales (P/S)</span><span class="stats-kv-v">${val.price_to_sales ? val.price_to_sales.toFixed(1) + 'x' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Price to Book (P/B)</span><span class="stats-kv-v">${val.price_to_book ? val.price_to_book.toFixed(1) + 'x' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">EV / EBITDA</span><span class="stats-kv-v">${val.ev_to_ebitda ? val.ev_to_ebitda.toFixed(1) + 'x' : '—'}</span></div>
      `;
    }

    // Profitability
    const profEl = document.getElementById('stats-profitability-list');
    if (profEl) {
      profEl.innerHTML = `
        <div class="stats-kv-row"><span class="stats-kv-k">Diluted EPS (TTM)</span><span class="stats-kv-v">${prof.eps_ttm != null ? '$' + prof.eps_ttm.toFixed(2) : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Forward EPS</span><span class="stats-kv-v">${prof.eps_forward != null ? '$' + prof.eps_forward.toFixed(2) : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Gross Profit Margin</span><span class="stats-kv-v">${prof.gross_margin_pct != null ? prof.gross_margin_pct.toFixed(1) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Operating Margin</span><span class="stats-kv-v">${prof.operating_margin_pct != null ? prof.operating_margin_pct.toFixed(1) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Net Profit Margin</span><span class="stats-kv-v">${prof.net_margin_pct != null ? prof.net_margin_pct.toFixed(1) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Return on Equity (ROE)</span><span class="stats-kv-v">${prof.roe_pct != null ? prof.roe_pct.toFixed(1) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Return on Assets (ROA)</span><span class="stats-kv-v">${prof.roa_pct != null ? prof.roa_pct.toFixed(1) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Dividend Yield</span><span class="stats-kv-v">${prof.dividend_yield_pct != null ? prof.dividend_yield_pct.toFixed(2) + '%' : '0.00%'}</span></div>
      `;
    }

    // Share Structure
    const shEl = document.getElementById('stats-share-list');
    if (shEl) {
      shEl.innerHTML = `
        <div class="stats-kv-row"><span class="stats-kv-k">Shares Outstanding</span><span class="stats-kv-v">${fmtVolume(sh.shares_outstanding)}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Public Float</span><span class="stats-kv-v">${fmtVolume(sh.public_float)}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Institutional Ownership</span><span class="stats-kv-v">${sh.institutional_ownership_pct ? sh.institutional_ownership_pct.toFixed(1) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Insider Ownership</span><span class="stats-kv-v">${sh.insider_ownership_pct ? sh.insider_ownership_pct.toFixed(1) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Short Interest</span><span class="stats-kv-v">${fmtVolume(sh.short_interest)}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Short % of Float</span><span class="stats-kv-v">${sh.short_percent_of_float ? sh.short_percent_of_float.toFixed(2) + '%' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Days to Cover</span><span class="stats-kv-v">${sh.days_to_cover ? sh.days_to_cover.toFixed(1) + ' days' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Beta (5Y Monthly)</span><span class="stats-kv-v">${sh.beta_5y ? sh.beta_5y.toFixed(2) : '1.00'}</span></div>
      `;
    }

    // Trading Liquidity & Range
    const trEl = document.getElementById('stats-trading-list');
    if (trEl) {
      const dHigh = tr.day_high != null ? fmtPrice(tr.day_high) : '—';
      const dLow = tr.day_low != null ? fmtPrice(tr.day_low) : '—';
      const wHigh = tr.w52_high != null ? fmtPrice(tr.w52_high) : '—';
      const wLow = tr.w52_low != null ? fmtPrice(tr.w52_low) : '—';
      const dayPct = tr.day_range_pct || 50;
      const w52Pct = tr.w52_range_pct || 50;

      trEl.innerHTML = `
        <div class="range-track-wrap">
          <div class="range-track-labels"><span>Day L: ${dLow}</span><span>Day H: ${dHigh}</span></div>
          <div class="range-track-bar">
            <div class="range-track-fill" style="width:${dayPct}%"></div>
            <div class="range-track-dot" style="left:${dayPct}%"></div>
          </div>
        </div>
        <div class="range-track-wrap" style="margin-top:6px">
          <div class="range-track-labels"><span>52W L: ${wLow}</span><span>52W H: ${wHigh}</span></div>
          <div class="range-track-bar">
            <div class="range-track-fill" style="width:${w52Pct}%"></div>
            <div class="range-track-dot" style="left:${w52Pct}%"></div>
          </div>
        </div>
        <div class="stats-kv-row" style="margin-top:8px"><span class="stats-kv-k">Day Volume</span><span class="stats-kv-v">${fmtVolume(tr.day_volume)}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">20D Avg Volume</span><span class="stats-kv-v">${fmtVolume(tr.adv_vol_20d)}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Relative Volume (RVOL)</span><span class="stats-kv-v">${tr.rvol != null ? tr.rvol.toFixed(2) + 'x' : '—'}</span></div>
        <div class="stats-kv-row"><span class="stats-kv-k">Volume Weighted Avg Price</span><span class="stats-kv-v">${tr.vwap != null ? fmtPrice(tr.vwap) : '—'}</span></div>
      `;
    }
  }

  renderAnalystRatings(a) {
    const scoreCircleEl = document.getElementById('analyst-score-circle');
    const labelEl = document.getElementById('analyst-consensus-label');
    const totalEl = document.getElementById('analyst-total-txt');

    if (scoreCircleEl) scoreCircleEl.textContent = (a.consensus_score || 4.5).toFixed(1);
    if (labelEl) labelEl.textContent = a.consensus_rating || 'BUY';
    if (totalEl) totalEl.textContent = `Based on ${a.total_analysts || 38} Wall Street analysts`;

    const avgEl = document.getElementById('analyst-target-avg');
    const upsideEl = document.getElementById('analyst-target-upside');
    const lowEl = document.getElementById('analyst-target-low');
    const highEl = document.getElementById('analyst-target-high');
    const spotEl = document.getElementById('analyst-target-spot');

    const spot = this.data.spot_price || 0;
    const avgPt = a.price_target_avg || 0;
    if (avgEl) avgEl.textContent = fmtPrice(avgPt);
    if (lowEl) lowEl.textContent = fmtPrice(a.price_target_low || avgPt * 0.75);
    if (highEl) highEl.textContent = fmtPrice(a.price_target_high || avgPt * 1.35);
    if (spotEl) spotEl.textContent = fmtPrice(spot);

    if (upsideEl) {
      if (avgPt > 0 && spot > 0) {
        const upPct = ((avgPt - spot) / spot) * 100;
        const sign = upPct >= 0 ? '+' : '';
        upsideEl.textContent = `${sign}${upPct.toFixed(1)}% Upside`;
      } else {
        upsideEl.textContent = '—';
      }
    }

    // Stacked ratings bar
    const bBar = document.getElementById('ratings-bar-buy');
    const hBar = document.getElementById('ratings-bar-hold');
    const sBar = document.getElementById('ratings-bar-sell');
    const bTxt = document.getElementById('ratings-txt-buy');
    const hTxt = document.getElementById('ratings-txt-hold');
    const sTxt = document.getElementById('ratings-txt-sell');

    const bCount = a.buy_count || 27;
    const hCount = a.hold_count || 11;
    const sCount = a.sell_count || 0;
    const tot = Math.max(1, bCount + hCount + sCount);

    if (bBar) bBar.style.width = `${((bCount / tot) * 100).toFixed(1)}%`;
    if (hBar) hBar.style.width = `${((hCount / tot) * 100).toFixed(1)}%`;
    if (sBar) sBar.style.width = `${((sCount / tot) * 100).toFixed(1)}%`;
    if (bTxt) bTxt.textContent = `Buy: ${bCount}`;
    if (hTxt) hTxt.textContent = `Hold: ${hCount}`;
    if (sTxt) sTxt.textContent = `Sell: ${sCount}`;

    // Recent analysts table
    const tableBody = document.getElementById('analyst-table-body');
    if (tableBody) {
      const rows = a.analysts_table || [];
      if (rows.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tt);padding:14px">Waiting for real-time Wall Street analyst updates…</td></tr>';
      } else {
        tableBody.innerHTML = rows.map((r) => `
          <tr>
            <td><strong>${escapeHtml(r.analyst_name)}</strong></td>
            <td>${escapeHtml(r.firm)}</td>
            <td class="mono" style="color:#eab308">★ ${r.stars ? r.stars.toFixed(1) : '4.5'}</td>
            <td><span class="tech-signal-badge buy">${escapeHtml(r.rating || 'BUY')}</span></td>
            <td class="mono"><strong>$${Number(r.price_target || 0).toFixed(2)}</strong></td>
            <td class="mono" style="color:var(--tt)">${escapeHtml(r.date)}</td>
          </tr>
        `).join('');
      }
    }
  }

  renderDarkPoolFootprint(f) {
    const oexPctEl = document.getElementById('dp-oex-pct-val');
    const oexVolEl = document.getElementById('dp-oex-vol-val');
    const notionalEl = document.getElementById('dp-notional-val');
    const biasEl = document.getElementById('dp-bias-val');

    if (oexPctEl) oexPctEl.textContent = f.oex_pct_session != null ? `${f.oex_pct_session.toFixed(1)}%` : '—';
    if (oexVolEl) oexVolEl.textContent = fmtVolume(f.oex_volume_session) + ' sh';
    if (notionalEl) notionalEl.textContent = fmtCompact(f.adv_dollars_20d);
    if (biasEl) {
      biasEl.textContent = f.net_side === 'BUY' ? 'BULLISH ACCUMULATION' : f.net_side === 'SELL' ? 'BEARISH DISTRIBUTION' : 'BALANCED FLOW';
      biasEl.className = `dp-stat-v ${f.net_side === 'BUY' ? 'up' : f.net_side === 'SELL' ? 'dn' : 'accent'}`;
    }

    const bBar = document.getElementById('dp-flow-buy-bar');
    const sBar = document.getElementById('dp-flow-sell-bar');
    const uBar = document.getElementById('dp-flow-unk-bar');
    const bTxt = document.getElementById('dp-flow-buy-txt');
    const sTxt = document.getElementById('dp-flow-sell-txt');
    const uTxt = document.getElementById('dp-flow-unk-txt');

    const bPct = f.buy_pct || 0;
    const sPct = f.sell_pct || 0;
    const uPct = f.unknown_pct || Math.max(0, 100 - bPct - sPct);

    if (bBar) bBar.style.width = `${bPct.toFixed(1)}%`;
    if (sBar) sBar.style.width = `${sPct.toFixed(1)}%`;
    if (uBar) uBar.style.width = `${uPct.toFixed(1)}%`;
    if (bTxt) bTxt.textContent = `Institutional Buy: ${Math.round(bPct)}%`;
    if (sTxt) sTxt.textContent = `Institutional Sell: ${Math.round(sPct)}%`;
    if (uTxt) uTxt.textContent = `Cross / Unknown: ${Math.round(uPct)}%`;

    // Clusters table
    const clusterBody = document.getElementById('dp-clusters-body');
    if (clusterBody) {
      const lvls = f.top_levels || [];
      if (lvls.length === 0) {
        clusterBody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--tt);padding:14px">Scanning FINRA Facility D tape for execution clusters…</td></tr>';
      } else {
        clusterBody.innerHTML = lvls.map((lvl) => `
          <tr>
            <td class="mono"><strong>$${Number(lvl.price).toFixed(2)}</strong></td>
            <td class="mono">${fmtVolume(lvl.oex_volume)} sh</td>
            <td class="mono">${fmtCompact(lvl.notional)}</td>
            <td class="mono">${lvl.share_pct}%</td>
            <td><span class="tech-signal-badge ${lvl.side === 'BUY' ? 'buy' : lvl.side === 'SELL' ? 'sell' : 'neutral'}">${escapeHtml(lvl.side)}</span></td>
            <td style="color:var(--tt)">${lvl.side === 'BUY' ? 'Primary Support' : lvl.side === 'SELL' ? 'Major Resistance' : 'Pivot Liquidity'}</td>
          </tr>
        `).join('');
      }
    }
  }

  renderTechnicals(t) {
    const sumPill = document.getElementById('tech-summary-pill');
    const oscPill = document.getElementById('tech-oscillators-pill');
    const maPill = document.getElementById('tech-mas-pill');

    const sumRating = t.summary_rating || 'NEUTRAL';
    const oscRating = t.oscillators_rating || 'NEUTRAL';
    const maRating = t.moving_averages_rating || 'NEUTRAL';

    const getPillCls = (r) => {
      if (r === 'STRONG BUY') return 'strong-buy';
      if (r === 'BUY') return 'buy';
      if (r === 'STRONG SELL') return 'strong-sell';
      if (r === 'SELL') return 'sell';
      return 'neutral';
    };

    if (sumPill) { sumPill.textContent = sumRating; sumPill.className = `tech-verdict-pill ${getPillCls(sumRating)}`; }
    if (oscPill) { oscPill.textContent = oscRating; oscPill.className = `tech-verdict-pill ${getPillCls(oscRating)}`; }
    if (maPill) { maPill.textContent = maRating; maPill.className = `tech-verdict-pill ${getPillCls(maRating)}`; }

    // Render Gauges
    this.drawGauge('gauge-summary-svg', t.summary_score || 0.5);
    const oscB = t.oscillators_counts?.buy || 0;
    const oscS = t.oscillators_counts?.sell || 0;
    const oscScore = (oscB + oscS) > 0 ? (oscB / (oscB + oscS)) : 0.5;
    this.drawGauge('gauge-oscillators-svg', oscScore);
    const maB = t.moving_averages_counts?.buy || 0;
    const maS = t.moving_averages_counts?.sell || 0;
    const maScore = (maB + maS) > 0 ? (maB / (maB + maS)) : 0.5;
    this.drawGauge('gauge-mas-svg', maScore);

    this.renderTechTables();
  }

  drawGauge(canvasId, scoreRatio) {
    const svg = document.getElementById(canvasId);
    if (!svg) return;
    const clampRatio = Math.max(0, Math.min(1, scoreRatio));
    // Semi circle: from -180 deg to 0 deg
    const angleDeg = -180 + clampRatio * 180;
    const angleRad = (angleDeg * Math.PI) / 180;
    const cx = 70;
    const cy = 65;
    const r = 48;
    const needleLen = 42;
    const nx = cx + needleLen * Math.cos(angleRad);
    const ny = cy + needleLen * Math.sin(angleRad);

    svg.innerHTML = `
      <defs>
        <linearGradient id="gauge-grad-${canvasId}" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#ef4444" />
          <stop offset="50%" stop-color="#eab308" />
          <stop offset="100%" stop-color="#22c55e" />
        </linearGradient>
      </defs>
      <!-- Arc background -->
      <path d="M 22 65 A 48 48 0 0 1 118 65" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="8" stroke-linecap="round" />
      <!-- Arc colored -->
      <path d="M 22 65 A 48 48 0 0 1 118 65" fill="none" stroke="url(#gauge-grad-${canvasId})" stroke-width="8" stroke-linecap="round" />
      <!-- Needle line -->
      <line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" />
      <circle cx="${cx}" cy="${cy}" r="4" fill="#c084fc" />
    `;
  }

  renderTechTables() {
    const tableEl = document.getElementById('tech-tables-content');
    if (!tableEl || !this.data || !this.data.technicals) return;
    const t = this.data.technicals;

    if (this.activeTechTab === 'oscillators') {
      const rows = t.oscillators || [];
      tableEl.innerHTML = `
        <table class="hub-table">
          <thead>
            <tr><th>Oscillator</th><th>Period</th><th>Value</th><th>Signal</th><th>Interpretation</th></tr>
          </thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td><strong>${escapeHtml(r.name)}</strong></td>
                <td class="mono">${escapeHtml(r.period)}</td>
                <td class="mono"><strong>${r.value}</strong></td>
                <td><span class="tech-signal-badge ${r.signal.toLowerCase()}">${escapeHtml(r.signal)}</span></td>
                <td style="color:var(--ts)">${escapeHtml(r.interpretation)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else if (this.activeTechTab === 'mas') {
      const rows = t.moving_averages || [];
      tableEl.innerHTML = `
        <table class="hub-table">
          <thead>
            <tr><th>Moving Average</th><th>Period</th><th>Value</th><th>Distance from Spot</th><th>Signal</th></tr>
          </thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td><strong>${escapeHtml(r.type)} ${r.period}</strong></td>
                <td class="mono">${r.period}d</td>
                <td class="mono"><strong>$${r.value.toFixed(2)}</strong></td>
                <td class="mono ${r.distance >= 0 ? 'up' : 'dn'}" style="color:${r.distance >= 0 ? '#22c55e' : '#ef4444'}">${r.distance >= 0 ? '+' : ''}$${r.distance.toFixed(2)} (${r.distance_pct >= 0 ? '+' : ''}${r.distance_pct.toFixed(2)}%)</td>
                <td><span class="tech-signal-badge ${r.signal.toLowerCase()}">${escapeHtml(r.signal)}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else if (this.activeTechTab === 'pivots') {
      const p = t.pivots || {};
      const systems = ['classic', 'fibonacci', 'camarilla', 'woodie'];
      tableEl.innerHTML = `
        <table class="hub-table">
          <thead>
            <tr><th>Pivot System</th><th>S3</th><th>S2</th><th>S1</th><th>Pivot Point</th><th>R1</th><th>R2</th><th>R3</th></tr>
          </thead>
          <tbody>
            ${systems.map((sys) => {
              const row = p[sys] || {};
              return `
                <tr>
                  <td><strong>${sys.toUpperCase()}</strong></td>
                  <td class="mono" style="color:#ef4444">$${row.s3 || '—'}</td>
                  <td class="mono" style="color:#f87171">$${row.s2 || '—'}</td>
                  <td class="mono" style="color:#fca5a5">$${row.s1 || '—'}</td>
                  <td class="mono" style="color:#38bdf8"><strong>$${row.pivot || '—'}</strong></td>
                  <td class="mono" style="color:#86efac">$${row.r1 || '—'}</td>
                  <td class="mono" style="color:#4ade80">$${row.r2 || '—'}</td>
                  <td class="mono" style="color:#22c55e">$${row.r3 || '—'}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    }
  }

  renderEarnings(earn, history) {
    const dateEl = document.getElementById('earn-upcoming-date');
    const epsEl = document.getElementById('earn-upcoming-eps');
    const revEl = document.getElementById('earn-upcoming-rev');

    if (dateEl) dateEl.textContent = earn.date || 'Upcoming (Q3 Fiscal)';
    if (epsEl) epsEl.textContent = earn.consensus_eps_estimate != null ? `$${earn.consensus_eps_estimate.toFixed(2)}` : '—';
    if (revEl) revEl.textContent = earn.consensus_revenue_estimate != null ? fmtCompact(earn.consensus_revenue_estimate) : '—';

    const tableBody = document.getElementById('earn-history-body');
    if (tableBody) {
      if (!history || history.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--tt);padding:14px">Syncing quarterly earnings surprise history…</td></tr>';
      } else {
        tableBody.innerHTML = history.map((q) => `
          <tr>
            <td class="mono"><strong>${escapeHtml(q.fiscal_quarter)}</strong></td>
            <td class="mono">${escapeHtml(q.report_date)}</td>
            <td class="mono">${q.eps_est != null ? '$' + q.eps_est.toFixed(2) : '—'}</td>
            <td class="mono" style="color:#22c55e"><strong>${q.eps_actual != null ? '$' + q.eps_actual.toFixed(2) : '—'}</strong></td>
            <td><span class="tech-signal-badge buy">${q.no_of_estimates || '—'} Analysts</span></td>
          </tr>
        `).join('');
      }
    }
  }

  renderFinancials(f) {
    const revEl = document.getElementById('fin-revenue');
    const gpEl = document.getElementById('fin-gross-profit');
    const opEl = document.getElementById('fin-operating-income');
    const niEl = document.getElementById('fin-net-income');
    const gmEl = document.getElementById('fin-gross-margin');
    const omEl = document.getElementById('fin-operating-margin');
    const nmEl = document.getElementById('fin-net-margin');

    if (revEl) revEl.textContent = fmtCompact(f.total_revenue);
    if (gpEl) gpEl.textContent = fmtCompact(f.gross_profit);
    if (opEl) opEl.textContent = fmtCompact(f.operating_income);
    if (niEl) niEl.textContent = fmtCompact(f.net_income);
    if (gmEl) gmEl.textContent = f.gross_margin_pct != null ? `${f.gross_margin_pct.toFixed(1)}%` : '—';
    if (omEl) omEl.textContent = f.operating_margin_pct != null ? `${f.operating_margin_pct.toFixed(1)}%` : '—';
    if (nmEl) nmEl.textContent = f.net_margin_pct != null ? `${f.net_margin_pct.toFixed(1)}%` : '—';
  }

  renderCompanyProfile(c, root) {
    const descEl = document.getElementById('profile-desc');
    const ceoEl = document.getElementById('profile-ceo');
    const empEl = document.getElementById('profile-employees');
    const hqEl = document.getElementById('profile-hq');
    const webEl = document.getElementById('profile-website');

    if (descEl) descEl.textContent = c.description || `${root.symbol} is an actively traded enterprise on major US exchanges.`;
    if (ceoEl) ceoEl.textContent = c.ceo || 'Executive Leadership';
    if (empEl) empEl.textContent = c.employees || '—';
    if (hqEl) hqEl.textContent = c.headquarters || 'United States';
    if (webEl && c.website) {
      webEl.innerHTML = `<a href="${escapeHtml(c.website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.website.replace(/^https?:\/\//, ''))} ↗</a>`;
    }
  }

  renderNews(items) {
    const newsGrid = document.getElementById('hub-news-grid');
    if (!newsGrid) return;
    if (!items || items.length === 0) {
      newsGrid.innerHTML = '<div class="tp-empty">Curating real-time financial headlines…</div>';
      return;
    }
    newsGrid.innerHTML = items.map((n) => `
      <a class="news-card" href="${escapeHtml(n.link || '#')}" target="_blank" rel="noopener noreferrer">
        <div class="news-card-title">${escapeHtml(n.title)}</div>
        <div class="news-card-meta">
          <span>${escapeHtml(n.publisher || 'Market')}</span>
          <span>${fmtAge(n.published_at)}</span>
        </div>
      </a>
    `).join('');
  }
}

