const PURPLE = '#c084fc';
const PURPLE_FILL = 'rgba(192, 132, 252, 0.09)';
const PURPLE_FILL_SELECTED = 'rgba(192, 132, 252, 0.20)';
const PURPLE_BORDER = 'rgba(192, 132, 252, 0.45)';
const PURPLE_BORDER_SELECTED = '#c084fc';

class DarkPoolOverlayRenderer {
  constructor(items) {
    this._items = items;
  }

  draw(target) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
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
          context.font = '9px "JetBrains Mono", "Courier New", monospace';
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
  }

  zOrder() {
    return 'bottom';
  }

  update(items) {
    this._items = items;
  }

  renderer() {
    return new DarkPoolOverlayRenderer(this._items);
  }
}

class DarkPoolOverlayPrimitive {
  constructor() {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
    this._paneView = new DarkPoolOverlayPaneView(this);
    this._zones = [];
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

  setZones(zones, selectedTime = null) {
    this._zones = zones || [];
    this._selectedTime = selectedTime;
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
    this._paneView.update(items);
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
        background: { color: '#0d0d0d' },
        textColor: '#787878',
        fontFamily: '"JetBrains Mono", "Fira Code", monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#171717' },
        horzLines: { color: '#171717' },
      },
      crosshair: {
        mode: window.LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: 'rgba(120,120,120,0.45)', style: 2, labelBackgroundColor: '#1c1c1c' },
        horzLine: { color: 'rgba(120,120,120,0.35)', style: 2, labelBackgroundColor: '#1c1c1c' },
      },
      rightPriceScale: {
        borderColor: '#2a2a2a',
        minimumWidth: 68,
      },
      timeScale: {
        borderColor: '#2a2a2a',
        timeVisible: true,
        secondsVisible: false,
      },
    };

    this.candleChart = window.LightweightCharts.createChart(candleContainer, {
      ...baseOpts,
      timeScale: { ...baseOpts.timeScale, visible: false },
    });

    this.oexChart = window.LightweightCharts.createChart(oexContainer, baseOpts);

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

    this.volumeSeries = this.candleChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    this.candleChart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.80, bottom: 0.0 },
    });

    this.oexSeries = this.oexChart.addHistogramSeries({
      priceFormat: { type: 'percent', precision: 1, minMove: 0.1 },
      base: 0,
    });

    this.overlay = new DarkPoolOverlayPrimitive();
    this.candleSeries.attachPrimitive(this.overlay);

    this._wireSync();
    this._wireResize();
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
          this.candleChart.setCrosshairPosition(b.close, b.time, this.candleSeries);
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
      this.candles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    this.volumeSeries.setData(
      this.candles.map((c) => ({
        time: c.time,
        value: Number.isFinite(c.volume) ? c.volume : 0,
        color: c.flagged
          ? 'rgba(192, 132, 252, 0.55)'
          : c.close >= c.open
            ? 'rgba(34, 197, 94, 0.34)'
            : 'rgba(239, 68, 68, 0.34)',
      }))
    );

    this.oexSeries.setData(
      this.candles.map((c) => ({
        time: c.time,
        value: c.has_tick_data ? c.oex_pct : 0,
        color: !c.has_tick_data
          ? '#1c1c1c'
          : c.flagged
            ? 'rgba(192, 132, 252, 0.72)'
            : '#2f2f2f',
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
    this.overlay.setZones(flaggedZones, selectedTime);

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

