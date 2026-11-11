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

export class DetailPane {
  constructor(onClose) {
    this.el = document.getElementById('detail-pane');
    this.tsEl = document.getElementById('detail-ts');
    this.tickerEl = document.getElementById('detail-ticker');
    this.subEl = document.getElementById('detail-sub');
    this.verdictEl = document.getElementById('detail-verdict');
    this.confEl = document.getElementById('detail-conf-badge');
    this.buyPctEl = document.getElementById('detail-buy-pct');
    this.sellPctEl = document.getElementById('detail-sell-pct');
    this.unkPctEl = document.getElementById('detail-unk-pct');
    this.buyBarEl = document.getElementById('detail-buy-bar');
    this.sellBarEl = document.getElementById('detail-sell-bar');
    this.unkBarEl = document.getElementById('detail-unk-bar');
    this.bvcLineEl = document.getElementById('detail-bvc-line');
    this.oexVolEl = document.getElementById('detail-oex-vol');
    this.oexPctEl = document.getElementById('detail-oex-pct');
    this.printsEl = document.getElementById('detail-prints-count');
    this.notionalEl = document.getElementById('detail-notional');
    this.baselineZEl = document.getElementById('detail-baseline-z');
    this.programsEl = document.getElementById('detail-programs');
    this.tradesEl = document.getElementById('trade-list-wrap');
    this.limitsBanner = document.getElementById('limits-banner');
    this.limitsChevron = document.getElementById('limits-chevron');

    document.getElementById('detail-close-btn').addEventListener('click', () => {
      this.close();
      if (onClose) onClose();
    });

    document.getElementById('limits-banner-toggle').addEventListener('click', () => {
      const collapsed = this.limitsBanner.classList.toggle('collapsed');
      this.limitsChevron.textContent = collapsed ? 'show' : 'hide';
    });
  }

  openLoading(bucket, symbol, resolution) {
    this.el.classList.add('open');
    this.tsEl.textContent = `${fmtBucketTs(bucket.time, resolution)} · ${resolution.toUpperCase()} BUCKET`;
    this.tickerEl.textContent = symbol;
    this.subEl.textContent = `Close $${bucket.close.toFixed(2)} · OEX ${bucket.oex_pct.toFixed(1)}%`;
    this.tradesEl.innerHTML = '<div class="detail-empty">Enriching NBBO quotes and classifying prints…</div>';
  }

  render(detail, candle) {
    this.el.classList.add('open');
    this.tsEl.textContent = `${fmtBucketTs(detail.bucket_time, detail.resolution)} · ${detail.resolution.toUpperCase()} BUCKET${detail.auction_window ? ' · AUCTION' : ''}`;
    this.tickerEl.textContent = detail.symbol;
    this.subEl.textContent = candle
      ? `Close $${candle.close.toFixed(2)} · Vol ${fmtVol(candle.volume)}`
      : `Total Vol ${fmtVol(detail.total_volume)}`;

    const side = detail.side || 'UNKNOWN';
    this.verdictEl.textContent = side;
    this.verdictEl.className = 'side-verdict ' + (
      side === 'BUY' ? 'buy' : side === 'SELL' ? 'sell' : side === 'MIXED' ? 'mix' : 'unk'
    );

    const conf = detail.confidence || 'LOW';
    this.confEl.textContent = `${conf} CONFIDENCE`;
    this.confEl.className = `conf-badge ${conf.toLowerCase()}`;

    this.buyPctEl.textContent = `${detail.buy_pct.toFixed(1)}%`;
    this.sellPctEl.textContent = `${detail.sell_pct.toFixed(1)}%`;
    this.unkPctEl.textContent = `${detail.unk_pct.toFixed(1)}%`;
    this.buyBarEl.style.width = `${Math.min(100, detail.buy_pct)}%`;
    this.sellBarEl.style.width = `${Math.min(100, detail.sell_pct)}%`;
    this.unkBarEl.style.width = `${Math.min(100, detail.unk_pct)}%`;

    const bvcStr = detail.bvc_buy_fraction != null
      ? `${Math.round(detail.bvc_buy_fraction * 100)}% buy (${detail.bvc_agrees === true ? 'agrees' : detail.bvc_agrees === false ? 'diverges' : 'n/a'})`
      : 'n/a';
    const effStale = detail.effective_stale_ms ? Math.round(detail.effective_stale_ms) : 500;
    this.bvcLineEl.innerHTML = `BVC: <strong>${bvcStr}</strong> · Stale &gt;${effStale}ms: <strong>${detail.stale_count}</strong> · Late: <strong>${detail.late_count ?? 0}</strong> · Retail: <strong>${detail.retail_count ?? 0}</strong>`;

    this.oexVolEl.textContent = `${fmtVol(detail.oex_volume)} sh`;
    this.oexPctEl.textContent = `${detail.oex_pct.toFixed(1)}%`;
    this.printsEl.textContent = String(detail.large_prints);
    this.notionalEl.textContent = fmtMoney(detail.total_notional);

    const baseStr = detail.baseline_oex_pct != null ? `${detail.baseline_oex_pct.toFixed(1)}%` : '—';
    const zStr = detail.z_score != null ? `${detail.z_score.toFixed(2)}σ` : '—';
    this.baselineZEl.textContent = `${baseStr} / ${zStr}`;
    this.programsEl.textContent = detail.programs.length
      ? `${detail.programs.length} (${detail.programs.reduce((a, p) => a + p.print_count, 0)} prints)`
      : '0';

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

      return `<div class="trade-row" title="${quoteHint}">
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
    this.el.classList.remove('open');
  }
}

