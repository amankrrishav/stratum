/* ==========================================================
   STRATUM — Live Dark Pool Flow Table (Screenshot 1)
   ========================================================== */

function fmtVol(v) {
  if (v == null) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtMoney(v) {
  if (v == null || v <= 0) return '—';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function fmtTs(sec, resolution) {
  const d = new Date(sec * 1000);
  if (resolution === '1d' || resolution === '1w' || resolution === '1M' || resolution === '1Y') {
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

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export class FlowTableManager {
  constructor({ onSelectBucket }) {
    this.onSelectBucket = onSelectBucket;
    this.tbodyEl = document.getElementById('flow-table-body');
    this.countTextEl = document.getElementById('flow-count-text');
    this.pillsEl = document.getElementById('flow-filter-pills');
    this.scrollEl = document.getElementById('flow-table-scroll');

    this.filter = 'all';
    this.symbol = 'NVDA';
    this.resolution = '1h';
    this.candles = [];
    this.selectedTime = null;

    this._wireEvents();
  }

  _wireEvents() {
    if (this.pillsEl) {
      this.pillsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.flow-pill');
        if (!btn) return;
        this.pillsEl.querySelectorAll('.flow-pill').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        this.filter = btn.dataset.filter || 'all';
        this.render();
      });
    }
  }

  setFullHeight(isFull) {
    if (this.scrollEl) {
      this.scrollEl.classList.toggle('full-height', Boolean(isFull));
    }
  }

  setData(symbol, resolution, candles, selectedTime = null) {
    this.symbol = symbol;
    this.resolution = resolution;
    this.candles = (candles || []).filter((c) => c.has_tick_data);
    this.selectedTime = selectedTime;
    this.render();
  }

  setSelectedTime(time) {
    this.selectedTime = time;
    if (!this.tbodyEl) return;
    this.tbodyEl.querySelectorAll('tr[data-time]').forEach((tr) => {
      tr.classList.toggle('selected', Number(tr.dataset.time) === time);
    });
  }

  _filteredRows() {
    // Newest first, prioritizing flagged buckets if same filter
    const list = [...this.candles].sort((a, b) => b.time - a.time);
    if (this.filter === 'flagged') {
      return list.filter((c) => c.flagged);
    }
    if (this.filter === 'BUY' || this.filter === 'SELL' || this.filter === 'MIXED') {
      return list.filter((c) => c.side === this.filter);
    }
    return list;
  }

  render() {
    if (!this.tbodyEl) return;
    const rows = this._filteredRows();
    const flaggedCount = this.candles.filter((c) => c.flagged).length;

    if (this.countTextEl) {
      this.countTextEl.textContent = `${rows.length} buckets · ${flaggedCount} flagged`;
    }

    if (!rows.length) {
      this.tbodyEl.innerHTML = `
        <tr>
          <td colspan="10" style="text-align:center;color:var(--tt);padding:26px;font-family:var(--font)">
            No tick-backed dark pool buckets match the active filter (${escapeHtml(this.filter)}).
          </td>
        </tr>
      `;
      return;
    }

    const display = rows.slice(0, 120);
    this.tbodyEl.innerHTML = display.map((b) => {
      const side = b.side || (b.flagged ? 'UNKNOWN' : '—');
      const isSelected = b.time === this.selectedTime;
      const isUp = b.close >= b.open;
      const tags = [];
      if (b.flagged) tags.push('<span class="uw-tag purple">Anomaly</span>');
      if (b.programs > 0) tags.push(`<span class="uw-tag blue">${b.programs} Prog</span>`);
      if (b.side === 'BUY') tags.push('<span class="uw-tag bullish">Bullish</span>');
      else if (b.side === 'SELL') tags.push('<span class="uw-tag bearish">Bearish</span>');
      else if (b.side === 'MIXED') tags.push('<span class="uw-tag amber">Mixed</span>');
      if (b.confidence === 'HIGH') tags.push('<span class="uw-tag slate">High Conf</span>');
      if (b.session === 'PRE' || b.session === 'POST') tags.push(`<span class="uw-tag slate">${b.session}</span>`);
      if (!tags.length) tags.push('<span class="uw-tag slate">Baseline</span>');

      const zTxt = b.z_score != null ? `${b.z_score >= 0 ? '+' : ''}${b.z_score.toFixed(2)}σ` : '—';
      const volHighlight = b.oex_volume >= 500_000 || b.flagged ? 'flow-size-hi' : '';

      return `
        <tr class="${isSelected ? 'selected' : ''}" data-time="${b.time}">
          <td class="flow-time">${fmtTs(b.time, this.resolution)}</td>
          <td class="flow-sym">${escapeHtml(this.symbol)}</td>
          <td><span class="flow-side-txt ${escapeHtml(side)}">${escapeHtml(side)}</span></td>
          <td class="num" style="color:${isUp ? 'var(--green-bright)' : 'var(--red-bright)'}">$${b.close.toFixed(2)}</td>
          <td class="num ${b.flagged ? 'flow-oex-flag' : ''}">${b.oex_pct.toFixed(1)}%</td>
          <td class="num">${b.large_prints}</td>
          <td class="num ${volHighlight}">${fmtVol(b.oex_volume)}</td>
          <td class="num">${fmtMoney(b.notional)}</td>
          <td class="num" style="color:${(b.z_score || 0) >= 2 ? 'var(--purple)' : 'var(--ts)'}">${zTxt}</td>
          <td>${tags.join('')}</td>
        </tr>
      `;
    }).join('');

    this.tbodyEl.querySelectorAll('tr[data-time]').forEach((tr) => {
      tr.addEventListener('click', () => {
        const t = Number(tr.dataset.time);
        const bucket = this.candles.find((c) => c.time === t);
        if (bucket && this.onSelectBucket) {
          this.setSelectedTime(t);
          this.onSelectBucket(bucket);
        }
      });
    });
  }
}
