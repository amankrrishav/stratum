function fmtVol(v) {
  if (v == null) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtMoney(v) {
  if (v == null) return '—';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function fmtBucketTs(sec, resolution) {
  const d = new Date(sec * 1000);
  if (resolution === '1d' || resolution === '1w' || resolution === '1M' || resolution === '1Y') {
    return d.toISOString().slice(0, 10);
  }
  return d.toLocaleString([], {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class DetailPane {
  constructor(onClose) {
    this.el = document.getElementById('detail-pane');
    this.tsEl = document.getElementById('detail-ts');
    this.tickerEl = document.getElementById('detail-ticker');
    this.subEl = document.getElementById('detail-sub');
    this.topBadgesEl = document.getElementById('detail-top-badges');
    this.heroNumEl = document.getElementById('detail-notional-hero');
    this.verdictEl = document.getElementById('detail-verdict');
    this.buyPctEl = document.getElementById('detail-buy-pct');
    this.sellPctEl = document.getElementById('detail-sell-pct');
    this.unkPctEl = document.getElementById('detail-unk-pct');
    this.buyBarEl = document.getElementById('detail-buy-bar');
    this.balanceMarkerEl = document.getElementById('detail-balance-marker');
    this.summaryLineEl = document.getElementById('detail-summary-line');
    this.bvcBadgeEl = document.getElementById('detail-bvc-badge');
    this.bvcLineEl = document.getElementById('detail-bvc-line');
    this.programsBadgeEl = document.getElementById('detail-programs-badge');
    this.programsDescEl = document.getElementById('detail-programs-desc');

    this.oexVolEl = document.getElementById('detail-oex-vol');
    this.oexPctEl = document.getElementById('detail-oex-pct');
    this.printsEl = document.getElementById('detail-prints-count');
    this.notionalEl = document.getElementById('detail-notional');
    this.baselineZEl = document.getElementById('detail-baseline-z');
    this.programsEl = document.getElementById('detail-programs');
    this.quotesEnrichedEl = document.getElementById('detail-quotes-enriched');
    this.tradesEl = document.getElementById('trade-list-wrap');
    this.limitsBanner = document.getElementById('limits-banner');
    this.limitsChevron = document.getElementById('limits-chevron');

    const closeBtn = document.getElementById('detail-close-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        this.collapse();
        if (onClose) onClose();
      });
    }

    const limitsToggle = document.getElementById('limits-banner-toggle');
    if (limitsToggle) {
      limitsToggle.addEventListener('click', () => {
        const collapsed = this.limitsBanner.classList.toggle('collapsed');
        this.limitsChevron.textContent = collapsed ? 'show' : 'hide';
      });
    }
  }

  isCollapsed() {
    return this.el.classList.contains('collapsed');
  }

  expand() {
    this.el.classList.remove('collapsed');
  }

  collapse() {
    this.el.classList.add('collapsed');
  }

  toggle() {
    this.el.classList.toggle('collapsed');
  }

  openLoading(bucket, symbol, resolution) {
    this.expand();
    this.tsEl.textContent = `${fmtBucketTs(bucket.time, resolution)} · ${resolution.toUpperCase()} BUCKET`;
    this.tickerEl.textContent = symbol;
    this.subEl.textContent = `$${bucket.close.toFixed(2)} · OEX ${bucket.oex_pct.toFixed(1)}%`;
    this.heroNumEl.textContent = fmtMoney(bucket.notional);
    this.tradesEl.innerHTML = '<div class="detail-empty">Enriching NBBO quotes and classifying prints…</div>';
  }

  render(detail, candle) {
    this.expand();
    this.tsEl.textContent = `${fmtBucketTs(detail.bucket_time, detail.resolution)} · ${detail.resolution.toUpperCase()} BUCKET${detail.auction_window ? ' · AUCTION' : ''}`;
    this.tickerEl.textContent = detail.symbol;
    this.subEl.textContent = candle
      ? `$${candle.close.toFixed(2)} · Vol ${fmtVol(candle.volume)}`
      : `Vol ${fmtVol(detail.total_volume)}`;

    const side = detail.side || 'UNKNOWN';
    const sideLabel = side === 'BUY' ? 'Buy side' : side === 'SELL' ? 'Sell side' : side === 'MIXED' ? 'Mixed flow' : 'Midpoint';
    this.verdictEl.textContent = sideLabel;
    this.verdictEl.className = 'side-verdict ' + (
      side === 'BUY' ? 'buy' : side === 'SELL' ? 'sell' : side === 'MIXED' ? 'mix' : 'unk'
    );

    const conf = detail.confidence || 'LOW';
    const sideTagCls = side === 'BUY' ? 'bullish' : side === 'SELL' ? 'bearish' : side === 'MIXED' ? 'amber' : 'slate';
    const confTagCls = conf === 'HIGH' ? 'bullish' : conf === 'MEDIUM' ? 'amber' : 'slate';
    if (this.topBadgesEl) {
      const isoCount = (detail.trades || []).filter((t) => t.iso).length;
      const isoBadge = isoCount > 0 ? `<span class="uw-tag purple">ISO ×${isoCount}</span>` : '';
      this.topBadgesEl.innerHTML = `${isoBadge}<span class="uw-tag ${sideTagCls}">${escapeHtml(side)}</span><span class="uw-tag ${confTagCls}">${escapeHtml(conf)} CONF</span>`;
    }

    this.heroNumEl.textContent = detail.total_notional > 0
      ? fmtMoney(detail.total_notional)
      : (candle ? `$${candle.close.toFixed(2)}` : '—');

    const buyPct = Number(detail.buy_pct || 0);
    const sellPct = Number(detail.sell_pct || 0);
    const unkPct = Number(detail.unk_pct || 0);

    this.buyPctEl.textContent = `Buy ${buyPct.toFixed(0)}%`;
    this.sellPctEl.textContent = `Sell ${sellPct.toFixed(0)}%`;
    this.unkPctEl.textContent = `${unkPct.toFixed(1)}%`;

    const knownTotal = buyPct + sellPct;
    const balancePos = knownTotal > 0 ? (buyPct / knownTotal) * 100 : 50;
    this.buyBarEl.style.width = `${Math.min(100, buyPct)}%`;
    if (this.balanceMarkerEl) {
      this.balanceMarkerEl.style.left = `${Math.max(4, Math.min(96, balancePos)).toFixed(1)}%`;
    }

    this.summaryLineEl.textContent = `${detail.large_prints} institutional prints across FINRA Facility D · ${unkPct.toFixed(0)}% midpoint/cross`;

    const bvcPct = detail.bvc_buy_fraction != null ? `${Math.round(detail.bvc_buy_fraction * 100)}% buy` : 'n/a';
    const bvcStatus = detail.bvc_agrees === true ? 'Agrees' : detail.bvc_agrees === false ? 'Diverges' : 'Neutral';
    const bvcCls = detail.bvc_agrees === true ? 'bullish' : detail.bvc_agrees === false ? 'amber' : 'slate';
    if (this.bvcBadgeEl) {
      this.bvcBadgeEl.className = `uw-tag ${bvcCls}`;
      this.bvcBadgeEl.textContent = bvcStatus;
    }
    const effStale = detail.effective_stale_ms ? Math.round(detail.effective_stale_ms) : 500;
    this.bvcLineEl.innerHTML = `BVC implies <strong>${bvcPct}</strong> · Stale &gt;${effStale}ms: <strong>${detail.stale_count}</strong> · Late: <strong>${detail.late_count ?? 0}</strong> · Retail: <strong>${detail.retail_count ?? 0}</strong>`;

    const progs = detail.programs || [];
    if (this.programsBadgeEl) {
      this.programsBadgeEl.textContent = progs.length ? `${progs.length} program${progs.length > 1 ? 's' : ''}` : 'Single prints';
      this.programsBadgeEl.className = `uw-tag ${progs.length ? 'purple' : 'slate'}`;
    }
    if (this.programsDescEl) {
      if (progs.length) {
        const topP = progs[0];
        this.programsDescEl.textContent = `Cluster P${topP.cluster_id} (${topP.side}): ${topP.print_count} prints, ${fmtVol(topP.total_shares)} sh (${fmtMoney(topP.total_notional)}) within 90s window.`;
      } else {
        this.programsDescEl.textContent = 'Printed independently, not grouped into a 90-second sweep cluster.';
      }
    }

    this.oexVolEl.textContent = `${fmtVol(detail.oex_volume)} sh`;
    this.oexPctEl.textContent = `${detail.oex_pct.toFixed(1)}%`;
    this.printsEl.textContent = String(detail.large_prints);
    this.notionalEl.textContent = fmtMoney(detail.total_notional);

    const baseStr = detail.baseline_oex_pct != null ? `${detail.baseline_oex_pct.toFixed(1)}%` : '—';
    const zStr = detail.z_score != null ? `${detail.z_score.toFixed(2)}σ` : '—';
    this.baselineZEl.textContent = `${baseStr} / ${zStr}`;
    this.programsEl.textContent = progs.length
      ? `${progs.length} (${progs.reduce((a, p) => a + p.print_count, 0)})`
      : '0';
    if (this.quotesEnrichedEl) {
      this.quotesEnrichedEl.textContent = detail.quotes_enriched ? `${detail.quotes_enriched.toLocaleString()}` : '0';
    }

    if (!detail.trades || detail.trades.length === 0) {
      this.tradesEl.innerHTML = '<div class="detail-empty">No qualifying institutional FINRA (D) prints in this bucket. Adjust Min Block thresholds in ⚙ if inspecting smaller prints.</div>';
      return;
    }

    this.tradesEl.innerHTML = detail.trades.map((t) => {
      const timeStr = t.ts.slice(11, 19);
      const emoCls = t.emo_side === 'BUY' ? 'buy' : t.emo_side === 'SELL' ? 'sell' : 'unk';
      const lrCls = t.lr_side === 'BUY' ? 'buy' : t.lr_side === 'SELL' ? 'sell' : 'unk';
      const emoTxt = t.emo_side === 'UNKNOWN' ? 'UNK' : t.emo_side;
      const lrTxt = t.lr_side === 'UNKNOWN' ? 'UNK' : t.lr_side;
      const tags = [];
      if (t.late_report) tags.push('<span class="tag stale">LATE</span>');
      if (t.retail_subpenny) tags.push('<span class="tag">RETAIL</span>');
      if (t.iso) tags.push('<span class="tag iso">ISO</span>');
      if (t.stale) tags.push('<span class="tag stale">STALE</span>');
      if (t.cluster_id != null) tags.push(`<span class="tag">P${t.cluster_id}</span>`);
      if (!tags.length) tags.push(`<span class="tag">${Math.round(t.conf * 100)}%</span>`);

      const quoteHint = t.bid != null && t.ask != null
        ? `NBBO ${t.bid.toFixed(2)}×${t.ask.toFixed(2)} (${t.quote_age_ms ?? '?'}ms) · ${t.reason}`
        : t.reason;

      return `<div class="trade-row" title="${escapeHtml(quoteHint)}">
        <span class="hi">${timeStr}</span>
        <span>$${t.price.toFixed(2)}</span>
        <span>${Math.round(t.size).toLocaleString()}</span>
        <span class="${emoCls}">${emoTxt}</span>
        <span class="${lrCls}">${lrTxt}</span>
        <span>${tags.join(' ')}</span>
      </div>`;
    }).join('');
  }

  close() {
    this.collapse();
  }
}
