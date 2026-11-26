const PURPLE = '#c084fc';
const PURPLE_FILL = 'rgba(192, 132, 252, 0.09)';
const PURPLE_FILL_SELECTED = 'rgba(192, 132, 252, 0.20)';
const PURPLE_BORDER = 'rgba(192, 132, 252, 0.45)';
const PURPLE_BORDER_SELECTED = '#c084fc';

class DarkPoolOverlayRenderer {
  constructor(items, casings = []) {
    this._items = items;
    this._casings = casings;
  }

  draw(target) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      // 1. Session Casings (Pre & Post Market minimal casing & background tint)
      for (const c of this._casings) {
        const left = Math.round(c.startX);
        const w = Math.max(2, Math.round(c.endX - c.startX));

        // Subtle dark slate casing fill
        context.fillStyle = 'rgba(15, 23, 42, 0.44)';
        context.fillRect(left, 0, w, mediaSize.height);

        // Faint border lines to mark session start/end
        context.strokeStyle = 'rgba(129, 140, 248, 0.22)';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(left + 0.5, 0);
        context.lineTo(left + 0.5, mediaSize.height);
        context.moveTo(left + w - 0.5, 0);
        context.lineTo(left + w - 0.5, mediaSize.height);
        context.stroke();

        // Discreet monospace session tag at the top
        if (c.label && w >= 32) {
          context.font = '8px "Inter", "Helvetica Neue", sans-serif';
          context.textAlign = 'left';
          context.fillStyle = 'rgba(148, 163, 184, 0.55)';
          context.fillText(c.label, left + 4, 11);
        }
      }

      // 2. Dark pool prints overlay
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
          context.font = '9px "Inter", "Helvetica Neue", sans-serif';
          context.textAlign = 'center';
          context.fillStyle = item.labelColor;
          context.fillText(item.label, item.x, 12);
        }
      }
    });
  }
}

class DarkPoolOverlayPaneView {
  constructor(primitive) {
    this._primitive = primitive;
    this._items = [];
    this._casings = [];
  }

  zOrder() {
    return 'bottom';
  }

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
    this._paneView = new DarkPoolOverlayPaneView(this);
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

    // 1. Compute Pre/Post Market casings
    const casingItems = [];
    if (this._candles && this._candles.length) {
      let curSess = null;
      let startIdx = -1;
      const segments = [];
      for (let i = 0; i < this._candles.length; i++) {
        const sess = this._candles[i].session;
        if (sess === 'PRE' || sess === 'POST') {
          if (curSess !== sess) {
            if (curSess !== null && startIdx !== -1) {
              segments.push({ sess: curSess, start: startIdx, end: i - 1 });
            }
            curSess = sess;
            startIdx = i;
          }
        } else {
          if (curSess !== null && startIdx !== -1) {
            segments.push({ sess: curSess, start: startIdx, end: i - 1 });
            curSess = null;
            startIdx = -1;
          }
        }
      }
      if (curSess !== null && startIdx !== -1) {
        segments.push({ sess: curSess, start: startIdx, end: this._candles.length - 1 });
      }

      for (const seg of segments) {
        const t1 = this._candles[seg.start].time;
        const t2 = this._candles[seg.end].time;
        const x1 = ts.timeToCoordinate(t1);
        const x2 = ts.timeToCoordinate(t2);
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

    // 2. Compute dark pool anomalous zones
    const items = [];
    for (const z of this._zones) {
      const x = ts.timeToCoordinate(z.time);
      if (x === null || Number.isNaN(x)) continue;

      let label = '';
      let labelColor = PURPLE;
      if (z.side === 'BUY') {
        label = z.buy_pct > 0 ? `B ${Math.round(z.buy_pct)}%` : 'BUY';
        labelColor = '#22c55e';
      } else if (z.side === 'SELL') {
        label = z.sell_pct > 0 ? `S ${Math.round(z.sell_pct)}%` : 'SELL';
        labelColor = '#ef4444';
      } else if (z.side === 'MIXED') {
        label = 'MIX';
        labelColor = '#f97316';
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
        background: { color: '#0b1120' },
        textColor: '#94a3b8',
        fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(56, 78, 119, 0.12)' },
        horzLines: { color: 'rgba(56, 78, 119, 0.12)' },
      },
      crosshair: {
        mode: window.LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: 'rgba(148,163,184,0.3)', style: 2, labelBackgroundColor: '#131c31' },
        horzLine: { color: 'rgba(148,163,184,0.25)', style: 2, labelBackgroundColor: '#131c31' },
      },
      rightPriceScale: {
        borderColor: 'rgba(56, 78, 119, 0.35)',
        minimumWidth: 68,
      },
      timeScale: {
        borderColor: 'rgba(56, 78, 119, 0.35)',
        timeVisible: true,
        secondsVisible: false,
      },
    };

    this.candleChart = window.LightweightCharts.createChart(candleContainer, {
      ...baseOpts,
      timeScale: { ...baseOpts.timeScale, visible: false },
    });

    this.oexChart = window.LightweightCharts.createChart(oexContainer, baseOpts);

    this.chartStyle = 'candles'; // 'candles' | 'baseline'

    this.candleSeries = this.candleChart.addCandlestickSeries({
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    });
    this.candleSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.06, bottom: 0.22 },
    });

    this.baselineSeries = this.candleChart.addBaselineSeries({
      baseValue: { type: 'price', price: 0 },
      topLineColor: '#22c55e',
      topFillColor1: 'rgba(0, 0, 0, 0)',
      topFillColor2: 'rgba(0, 0, 0, 0)',
      bottomLineColor: '#ef4444',
      bottomFillColor1: 'rgba(0, 0, 0, 0)',
      bottomFillColor2: 'rgba(0, 0, 0, 0)',
      lineWidth: 2,
      lineStyle: 0,
      baseLineVisible: true,
      baseLineColor: 'rgba(255, 255, 255, 0.20)',
      baseLineWidth: 1,
      baseLineStyle: 2,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: '#ffffff',
      crosshairMarkerBorderWidth: 1.5,
      crosshairMarkerBackgroundColor: '#0b1120',
      priceLineVisible: true,
      lastValueVisible: true,
    });
    this.baselineSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.06, bottom: 0.22 },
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

    this._wireSync();
    this._wireResize();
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
      this.candleChart.applyOptions({
        width: this.candleContainer.clientWidth,
        height: this.candleContainer.clientHeight,
      });
      this.oexChart.applyOptions({
        width: this.oexContainer.clientWidth,
        height: this.oexContainer.clientHeight,
      });
    };
    const ro = new ResizeObserver(resize);
    ro.observe(this.candleContainer);
    ro.observe(this.oexContainer);
    resize();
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
          const wickColor = isUp ? 'rgba(34, 197, 94, 0.48)' : 'rgba(239, 68, 68, 0.48)';
          return {
            time: c.time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            color: bodyColor,
            borderColor: bodyColor,
            wickColor: wickColor,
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

    // Set TradingView Baseline (Red/Green Line) Series data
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
        if (regBar && Number.isFinite(regBar.open)) {
          basePrice = regBar.open;
        }
      }
      this.basePrice = basePrice;
      this.baselineSeries.applyOptions({
        baseValue: { type: 'price', price: basePrice },
      });
      this.baselineSeries.setData(
        this.candles.map((c) => ({
          time: c.time,
          value: c.close,
        }))
      );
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
          col = isExt ? 'rgba(192, 132, 252, 0.40)' : 'rgba(192, 132, 252, 0.65)';
        } else if (isUp) {
          col = isExt ? 'rgba(34, 197, 94, 0.16)' : 'rgba(34, 197, 94, 0.38)';
        } else {
          col = isExt ? 'rgba(239, 68, 68, 0.16)' : 'rgba(239, 68, 68, 0.38)';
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
          ? 'rgba(15, 23, 42, 0.5)'
          : c.flagged
            ? 'rgba(192, 132, 252, 0.72)'
            : 'rgba(56, 78, 119, 0.25)',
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
        color: '#525252',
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

