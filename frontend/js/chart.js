const PURPLE = '#a78bfa';
const PURPLE_FILL = 'rgba(167, 139, 250, 0.10)';
const PURPLE_FILL_SELECTED = 'rgba(56, 189, 248, 0.18)';
const PURPLE_BORDER = 'rgba(167, 139, 250, 0.45)';
const PURPLE_BORDER_SELECTED = '#38bdf8';

function fmtCompact(v) {
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(Math.round(v));
}

class DarkPoolOverlayRenderer {
  constructor(items, casings = []) {
    this._items = items;
    this._casings = casings;
  }

  draw(target) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      for (const c of this._casings) {
        const left = Math.round(c.startX);
        const w = Math.max(2, Math.round(c.endX - c.startX));

        context.fillStyle = 'rgba(15, 23, 42, 0.46)';
        context.fillRect(left, 0, w, mediaSize.height);

        context.strokeStyle = 'rgba(99, 102, 241, 0.22)';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(left + 0.5, 0);
        context.lineTo(left + 0.5, mediaSize.height);
        context.moveTo(left + w - 0.5, 0);
        context.lineTo(left + w - 0.5, mediaSize.height);
        context.stroke();

        if (c.label && w >= 32) {
          context.font = '600 9px "Inter", sans-serif';
          context.textAlign = 'left';
          context.fillStyle = 'rgba(148, 163, 184, 0.55)';
          context.fillText(c.label, left + 4, 12);
        }
      }

      for (const item of this._items) {
        const halfW = item.width / 2;
        const left = Math.round(item.x - halfW);
        const w = Math.max(4, Math.round(item.width));

        context.fillStyle = item.selected ? PURPLE_FILL_SELECTED : PURPLE_FILL;
        context.fillRect(left, 0, w, mediaSize.height);

        context.strokeStyle = item.selected ? PURPLE_BORDER_SELECTED : PURPLE_BORDER;
        context.lineWidth = item.selected ? 1.5 : 1;
        context.beginPath();
        context.moveTo(left + 0.5, 0);
        context.lineTo(left + 0.5, mediaSize.height);
        context.moveTo(left + w - 0.5, 0);
        context.lineTo(left + w - 0.5, mediaSize.height);
        context.stroke();

        if (item.label) {
          context.font = '600 9px "JetBrains Mono", monospace';
          context.textAlign = 'center';
          context.fillStyle = item.labelColor;
          context.fillText(item.label, item.x, 12);
        }
      }
    });
  }
}

class DarkPoolOverlayPaneView {
  constructor() {
    this._items = [];
    this._casings = [];
  }
  zOrder() { return 'bottom'; }
  update(items, casings = []) {
    this._items = items;
    this._casings = casings;
  }
  renderer() {
    return new DarkPoolOverlayRenderer(this._items, this._casings);
  }
}

class DarkPoolOverlayPrimitive {
  constructor() {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
    this._paneView = new DarkPoolOverlayPaneView();
    this._zones = [];
    this._candles = [];
    this._selectedTime = null;
  }

  attached({ chart, series, requestUpdate }) {
    this._chart = chart;
    this._series = series;
    this._requestUpdate = requestUpdate;
  }

  detached() {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
  }

  setZones(zones, selectedTime = null, candles = null) {
    this._zones = zones || [];
    this._selectedTime = selectedTime;
    if (candles) this._candles = candles;
    if (this._requestUpdate) this._requestUpdate();
  }

  setSelectedTime(selectedTime) {
    this._selectedTime = selectedTime;
    if (this._requestUpdate) this._requestUpdate();
  }

  updateAllViews() {
    if (!this._chart) return;
    const ts = this._chart.timeScale();
    const barSpacing = ts.options().barSpacing || 8;
    const width = Math.max(4, barSpacing * 0.86);
    const halfW = width / 2;

    const casingItems = [];
    if (this._candles && this._candles.length) {
      let curSess = null;
      let startIdx = -1;
      const segments = [];
      for (let i = 0; i < this._candles.length; i++) {
        const sess = this._candles[i].session;
        if (sess === 'PRE' || sess === 'POST') {
          if (curSess !== sess) {
            if (curSess !== null && startIdx !== -1) segments.push({ sess: curSess, start: startIdx, end: i - 1 });
            curSess = sess;
            startIdx = i;
          }
        } else if (curSess !== null && startIdx !== -1) {
          segments.push({ sess: curSess, start: startIdx, end: i - 1 });
          curSess = null;
          startIdx = -1;
        }
      }
      if (curSess !== null && startIdx !== -1) {
        segments.push({ sess: curSess, start: startIdx, end: this._candles.length - 1 });
      }

      for (const seg of segments) {
        const x1 = ts.timeToCoordinate(this._candles[seg.start].time);
        const x2 = ts.timeToCoordinate(this._candles[seg.end].time);
        if (x1 === null && x2 === null) continue;
        const startX = (x1 !== null ? x1 : -100) - halfW;
        const endX = (x2 !== null ? x2 : 20000) + halfW;
        casingItems.push({
          startX: Math.min(startX, endX),
          endX: Math.max(startX, endX),
          session: seg.sess,
          label: seg.sess === 'PRE' ? 'PRE-MKT' : 'POST-MKT',
        });
      }
    }

    const items = [];
    for (const z of this._zones) {
      const x = ts.timeToCoordinate(z.time);
      if (x === null || Number.isNaN(x)) continue;

      let label = '';
      let labelColor = PURPLE;
      if (z.side === 'BUY') {
        label = z.buy_pct > 0 ? `B ${Math.round(z.buy_pct)}%` : 'BUY';
        labelColor = '#4ade80';
      } else if (z.side === 'SELL') {
        label = z.sell_pct > 0 ? `S ${Math.round(z.sell_pct)}%` : 'SELL';
        labelColor = '#f87171';
      } else if (z.side === 'MIXED') {
        label = 'MIX';
        labelColor = '#fbbf24';
      } else if (z.flagged) {
        label = 'DP';
      }

      items.push({
        x,
        width,
        label,
        labelColor,
        selected: z.time === this._selectedTime,
      });
    }
    this._paneView.update(items, casingItems);
  }

  paneViews() {
    return [this._paneView];
  }
}

/* ── Screenshot 5 Right-Edge Dark Pool Horizontal Price Profile Overlay ── */
class DarkPoolPriceProfileRenderer {
  constructor(bars) {
    this._bars = bars;
  }

  draw(target) {
    if (!this._bars.length) return;
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const maxBarW = Math.min(130, mediaSize.width * 0.20);
      const rightEdge = mediaSize.width - 2;

      for (const b of this._bars) {
        if (b.y < 14 || b.y > mediaSize.height - 14) continue;
        const barW = Math.max(10, Math.round(b.ratio * maxBarW));
        const x = rightEdge - barW;
        const h = b.isPoc ? 9 : 7;
        const y = Math.round(b.y - h / 2);

        context.fillStyle = b.isPoc
          ? 'rgba(167, 139, 250, 0.72)'
          : 'rgba(99, 102, 241, 0.42)';
        context.fillRect(x, y, barW, h);

        if (b.isPoc) {
          context.strokeStyle = 'rgba(250, 204, 21, 0.85)';
          context.lineWidth = 1;
          context.beginPath();
          context.moveTo(Math.max(0, x - 36), Math.round(b.y) + 0.5);
          context.lineTo(rightEdge, Math.round(b.y) + 0.5);
          context.stroke();
        }

        context.font = '600 9px "JetBrains Mono", monospace';
        context.textAlign = 'right';
        context.fillStyle = b.isPoc ? '#f8fafc' : 'rgba(203, 213, 225, 0.80)';
        context.fillText(b.label, x - 5, Math.round(b.y + 3));
      }
    });
  }
}

class DarkPoolPriceProfilePaneView {
  constructor() {
    this._bars = [];
  }
  zOrder() { return 'top'; }
  update(bars) { this._bars = bars; }
  renderer() { return new DarkPoolPriceProfileRenderer(this._bars); }
}

class DarkPoolPriceProfilePrimitive {
  constructor() {
    this._series = null;
    this._requestUpdate = null;
    this._levels = [];
    this._paneView = new DarkPoolPriceProfilePaneView();
  }

  attached({ series, requestUpdate }) {
    this._series = series;
    this._requestUpdate = requestUpdate;
  }

  detached() {
    this._series = null;
    this._requestUpdate = null;
  }

  setLevels(levels) {
    this._levels = Array.isArray(levels) ? levels : [];
    if (this._requestUpdate) this._requestUpdate();
  }

  updateAllViews() {
    if (!this._series || !this._levels.length) {
      this._paneView.update([]);
      return;
    }
    const maxVol = Math.max(...this._levels.map((l) => Number(l.oex_volume) || 0), 1);
    const bars = [];
    this._levels.forEach((lvl, idx) => {
      const y = this._series.priceToCoordinate(Number(lvl.price));
      if (y === null || Number.isNaN(y)) return;
      const vol = Number(lvl.oex_volume) || 0;
      bars.push({
        y,
        ratio: vol / maxVol,
        isPoc: idx === 0,
        label: fmtCompact(vol),
      });
    });
    this._paneView.update(bars);
  }

  paneViews() {
    return [this._paneView];
  }
}

export class DualChartManager {
  constructor(candleContainer, oexContainer, { onHover, onSelect }) {
    this.candleContainer = candleContainer;
    this.oexContainer = oexContainer;
    this.onHover = onHover;
    this.onSelect = onSelect;
    this.bucketMap = new Map();
    this.candles = [];
    this.baselineLine = null;
    this._syncingRange = false;
    this._syncingCrosshair = false;

    const baseOpts = {
      layout: {
        background: { color: '#070b13' },
        textColor: '#94a3b8',
        fontFamily: '"JetBrains Mono", "Inter", monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: 'rgba(71, 98, 145, 0.12)' },
        horzLines: { color: 'rgba(71, 98, 145, 0.12)' },
      },
      crosshair: {
        mode: window.LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: 'rgba(148,163,184,0.35)', style: 2, labelBackgroundColor: '#16223b' },
        horzLine: { color: 'rgba(148,163,184,0.28)', style: 2, labelBackgroundColor: '#16223b' },
      },
      rightPriceScale: {
        borderColor: 'rgba(71, 98, 145, 0.28)',
        minimumWidth: 68,
      },
      timeScale: {
        borderColor: 'rgba(71, 98, 145, 0.28)',
        timeVisible: true,
        secondsVisible: false,
      },
    };

    this.candleChart = window.LightweightCharts.createChart(candleContainer, {
      ...baseOpts,
      timeScale: { ...baseOpts.timeScale, visible: false },
    });

    this.oexChart = window.LightweightCharts.createChart(oexContainer, baseOpts);
    this.chartStyle = 'candles';

    this.candleSeries = this.candleChart.addCandlestickSeries({
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    });
    this.candleSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.08, bottom: 0.22 },
    });

    this.baselineSeries = this.candleChart.addBaselineSeries({
      baseValue: { type: 'price', price: 0 },
      topLineColor: '#22c55e',
      topFillColor1: 'rgba(34, 197, 94, 0.12)',
      topFillColor2: 'rgba(34, 197, 94, 0.0)',
      bottomLineColor: '#ef4444',
      bottomFillColor1: 'rgba(239, 68, 68, 0.0)',
      bottomFillColor2: 'rgba(239, 68, 68, 0.12)',
      lineWidth: 2,
      lineStyle: 0,
      baseLineVisible: true,
      baseLineColor: 'rgba(255, 255, 255, 0.22)',
      baseLineWidth: 1,
      baseLineStyle: 2,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: '#ffffff',
      crosshairMarkerBorderWidth: 1.5,
      crosshairMarkerBackgroundColor: '#070b13',
      priceLineVisible: true,
      lastValueVisible: true,
    });
    this.baselineSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.08, bottom: 0.22 },
    });
    this.baselineSeries.applyOptions({ visible: false });

    this.volumeSeries = this.candleChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    this.candleChart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.82, bottom: 0.0 },
    });

    this.oexSeries = this.oexChart.addHistogramSeries({
      priceFormat: { type: 'percent', precision: 1, minMove: 0.1 },
      base: 0,
    });

    this.overlay = new DarkPoolOverlayPrimitive();
    this.volumeSeries.attachPrimitive(this.overlay);

    this.priceProfileOverlay = new DarkPoolPriceProfilePrimitive();
    this.candleSeries.attachPrimitive(this.priceProfileOverlay);

    this._wireSync();
    this._wireResize();
  }

  setDarkPoolLevels(levels) {
    this.priceProfileOverlay.setLevels(levels);
  }

  setChartStyle(style) {
    if (style !== 'candles' && style !== 'baseline') return;
    this.chartStyle = style;
    const isCandles = style === 'candles';
    this.candleSeries.applyOptions({ visible: isCandles });
    this.baselineSeries.applyOptions({ visible: !isCandles });
  }

  getBasePrice() {
    return this.basePrice ?? (this.candles.length ? this.candles[0].open : null);
  }

  _wireSync() {
    this.candleChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (this._syncingRange || !range) return;
      this._syncingRange = true;
      this.oexChart.timeScale().setVisibleLogicalRange(range);
      this._syncingRange = false;
    });

    this.oexChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (this._syncingRange || !range) return;
      this._syncingRange = true;
      this.candleChart.timeScale().setVisibleLogicalRange(range);
      this._syncingRange = false;
    });

    this.candleChart.subscribeCrosshairMove((param) => {
      if (this._syncingCrosshair) return;
      this._syncingCrosshair = true;
      if (param.time != null && this.bucketMap.has(param.time)) {
        const b = this.bucketMap.get(param.time);
        if (typeof this.oexChart.setCrosshairPosition === 'function') {
          this.oexChart.setCrosshairPosition(b.oex_pct, b.time, this.oexSeries);
        }
        this.onHover(b);
      } else {
        if (typeof this.oexChart.clearCrosshairPosition === 'function') {
          this.oexChart.clearCrosshairPosition();
        }
        this.onHover(null);
      }
      this._syncingCrosshair = false;
    });

    this.oexChart.subscribeCrosshairMove((param) => {
      if (this._syncingCrosshair) return;
      this._syncingCrosshair = true;
      if (param.time != null && this.bucketMap.has(param.time)) {
        const b = this.bucketMap.get(param.time);
        if (typeof this.candleChart.setCrosshairPosition === 'function') {
          const activeSeries = this.chartStyle === 'baseline' ? this.baselineSeries : this.candleSeries;
          this.candleChart.setCrosshairPosition(b.close, b.time, activeSeries);
        }
        this.onHover(b);
      } else {
        if (typeof this.candleChart.clearCrosshairPosition === 'function') {
          this.candleChart.clearCrosshairPosition();
        }
        this.onHover(null);
      }
      this._syncingCrosshair = false;
    });

    const handleClick = (param) => {
      if (!param || param.time == null) return;
      const bucket = this.bucketMap.get(param.time);
      if (bucket) {
        this.overlay.setSelectedTime(bucket.time);
        this.onSelect(bucket);
      }
    };
    this.candleChart.subscribeClick(handleClick);
    this.oexChart.subscribeClick(handleClick);
  }

  _wireResize() {
    const resize = () => {
      if (this.candleContainer.clientWidth > 0) {
        this.candleChart.applyOptions({
          width: this.candleContainer.clientWidth,
          height: this.candleContainer.clientHeight,
        });
      }
      if (this.oexContainer.clientWidth > 0) {
        this.oexChart.applyOptions({
          width: this.oexContainer.clientWidth,
          height: this.oexContainer.clientHeight,
        });
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(this.candleContainer);
    ro.observe(this.oexContainer);
    resize();
  }

  setSelectedTime(time) {
    this.overlay.setSelectedTime(time);
  }

  setData(candles, resolution, selectedTime = null, { preserveView = false } = {}) {
    const hadCandles = this.candles.length > 0;
    this.candles = candles || [];
    this.bucketMap.clear();
    for (const c of this.candles) {
      this.bucketMap.set(c.time, c);
    }

    const showIntradayTime = resolution === '1m' || resolution === '1h';
    this.oexChart.applyOptions({
      timeScale: { timeVisible: showIntradayTime, secondsVisible: false },
    });

    this.candleSeries.setData(
      this.candles.map((c) => {
        const isExt = c.session === 'PRE' || c.session === 'POST';
        const isUp = c.close >= c.open;
        if (isExt) {
          const bodyColor = isUp ? 'rgba(34, 197, 94, 0.42)' : 'rgba(239, 68, 68, 0.42)';
          const wickColor = isUp ? 'rgba(34, 197, 94, 0.50)' : 'rgba(239, 68, 68, 0.50)';
          return {
            time: c.time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            color: bodyColor,
            borderColor: bodyColor,
            wickColor,
          };
        }
        const bodyColor = isUp ? '#22c55e' : '#ef4444';
        return {
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          color: bodyColor,
          borderColor: bodyColor,
          wickColor: bodyColor,
        };
      })
    );

    if (this.candles.length > 0) {
      let basePrice = this.candles[0].open;
      if (resolution === '1m' || resolution === '1h') {
        const last = this.candles[this.candles.length - 1];
        const lastTs = typeof last.time === 'number' ? last.time : Math.floor(new Date(last.time).getTime() / 1000);
        const lastDateStr = new Date(lastTs * 1000).toISOString().slice(0, 10);
        const dayCandles = this.candles.filter((c) => {
          const ts = typeof c.time === 'number' ? c.time : Math.floor(new Date(c.time).getTime() / 1000);
          return new Date(ts * 1000).toISOString().slice(0, 10) === lastDateStr;
        });
        const regBar = dayCandles.find((c) => c.session === 'REG') || dayCandles[0];
        if (regBar && Number.isFinite(regBar.open)) basePrice = regBar.open;
      }
      this.basePrice = basePrice;
      this.baselineSeries.applyOptions({ baseValue: { type: 'price', price: basePrice } });
      this.baselineSeries.setData(this.candles.map((c) => ({ time: c.time, value: c.close })));
    } else {
      this.basePrice = null;
      this.baselineSeries.setData([]);
    }

    this.volumeSeries.setData(
      this.candles.map((c) => {
        const isExt = c.session === 'PRE' || c.session === 'POST';
        const isUp = c.close >= c.open;
        let col;
        if (c.flagged) {
          col = isExt ? 'rgba(167, 139, 250, 0.42)' : 'rgba(167, 139, 250, 0.68)';
        } else if (isUp) {
          col = isExt ? 'rgba(34, 197, 94, 0.16)' : 'rgba(34, 197, 94, 0.36)';
        } else {
          col = isExt ? 'rgba(239, 68, 68, 0.16)' : 'rgba(239, 68, 68, 0.36)';
        }
        return {
          time: c.time,
          value: Number.isFinite(c.volume) ? c.volume : 0,
          color: col,
        };
      })
    );

    this.oexSeries.setData(
      this.candles.map((c) => ({
        time: c.time,
        value: c.has_tick_data ? c.oex_pct : 0,
        color: !c.has_tick_data
          ? 'rgba(17, 26, 46, 0.5)'
          : c.flagged
            ? 'rgba(167, 139, 250, 0.80)'
            : 'rgba(71, 98, 145, 0.36)',
      }))
    );

    if (this.baselineLine) {
      this.oexSeries.removePriceLine(this.baselineLine);
      this.baselineLine = null;
    }

    const tickPcts = this.candles.filter((c) => c.has_tick_data).map((c) => c.oex_pct);
    let meanBaseline = null;
    if (tickPcts.length > 0) {
      meanBaseline = tickPcts.reduce((a, b) => a + b, 0) / tickPcts.length;
      this.baselineLine = this.oexSeries.createPriceLine({
        price: Number(meanBaseline.toFixed(1)),
        color: '#64748b',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'AVG',
      });
    }

    const flaggedZones = this.candles.filter((c) => c.flagged);
    this.overlay.setZones(flaggedZones, selectedTime, this.candles);

    if (!preserveView || !hadCandles) {
      this.resetView();
    }
    return meanBaseline;
  }

  resetView() {
    this.candleChart.priceScale('right').applyOptions({ autoScale: true });
    this.oexChart.priceScale('right').applyOptions({ autoScale: true });
    this.candleChart.timeScale().fitContent();
    this.oexChart.timeScale().fitContent();
  }

  clearSelection() {
    this.overlay.setSelectedTime(null);
  }
}
