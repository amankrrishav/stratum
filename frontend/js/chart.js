/* ==========================================================
   STRATUM — DualChartManager (Clean Unusual Whales Style)
   Zero full-height purple curtains; subtle session shading,
   crisp candle markers for flagged blocks, & POC price line.
   ========================================================== */

class SessionCasingRenderer {
  constructor(casings = [], selectedX = null) {
    this._casings = casings;
    this._selectedX = selectedX;
  }

  draw(target) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      for (const c of this._casings) {
        const left = Math.round(c.startX);
        const w = Math.max(2, Math.round(c.endX - c.startX));

        context.fillStyle = 'rgba(17, 23, 34, 0.42)';
        context.fillRect(left, 0, w, mediaSize.height);

        context.strokeStyle = 'rgba(255, 255, 255, 0.05)';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(left + 0.5, 0);
        context.lineTo(left + 0.5, mediaSize.height);
        context.moveTo(left + w - 0.5, 0);
        context.lineTo(left + w - 0.5, mediaSize.height);
        context.stroke();

        if (c.label && w >= 42) {
          context.font = '500 9px "Inter", sans-serif';
          context.textAlign = 'left';
          context.fillStyle = 'rgba(132, 146, 166, 0.48)';
          context.fillText(c.label, left + 5, 12);
        }
      }

      // Clean subtle vertical guide only on the currently selected candle
      if (this._selectedX != null) {
        const x = Math.round(this._selectedX) + 0.5;
        context.strokeStyle = 'rgba(91, 141, 239, 0.55)';
        context.lineWidth = 1;
        context.setLineDash([3, 3]);
        context.beginPath();
        context.moveTo(x, 0);
        context.lineTo(x, mediaSize.height);
        context.stroke();
        context.setLineDash([]);
      }
    });
  }
}

class SessionCasingPaneView {
  constructor() {
    this._casings = [];
    this._selectedX = null;
  }
  zOrder() { return 'bottom'; }
  update(casings = [], selectedX = null) {
    this._casings = casings;
    this._selectedX = selectedX;
  }
  renderer() {
    return new SessionCasingRenderer(this._casings, this._selectedX);
  }
}

class SessionCasingPrimitive {
  constructor() {
    this._chart = null;
    this._requestUpdate = null;
    this._paneView = new SessionCasingPaneView();
    this._candles = [];
    this._selectedTime = null;
  }

  attached({ chart, requestUpdate }) {
    this._chart = chart;
    this._requestUpdate = requestUpdate;
  }

  detached() {
    this._chart = null;
    this._requestUpdate = null;
  }

  setState(candles, selectedTime = null) {
    if (candles) this._candles = candles;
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
    const halfW = Math.max(4, barSpacing * 0.86) / 2;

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
          label: seg.sess === 'PRE' ? 'PRE' : 'POST',
        });
      }
    }

    const selX = this._selectedTime != null ? ts.timeToCoordinate(this._selectedTime) : null;
    this._paneView.update(casingItems, selX);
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
    this.pocLine = null;
    this._syncingRange = false;
    this._syncingCrosshair = false;

    const baseOpts = {
      layout: {
        background: { color: '#090d13' },
        textColor: '#7f8ea3',
        fontFamily: '"JetBrains Mono", "Inter", monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.035)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.035)' },
      },
      crosshair: {
        mode: window.LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: 'rgba(148,163,184,0.3)', style: 2, labelBackgroundColor: '#161e2c' },
        horzLine: { color: 'rgba(148,163,184,0.25)', style: 2, labelBackgroundColor: '#161e2c' },
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        minimumWidth: 66,
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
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
      upColor: '#2ea063',
      downColor: '#d14b52',
      borderVisible: false,
      wickUpColor: '#2ea063',
      wickDownColor: '#d14b52',
    });
    this.candleSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.08, bottom: 0.20 },
    });

    this.baselineSeries = this.candleChart.addBaselineSeries({
      baseValue: { type: 'price', price: 0 },
      topLineColor: '#2ea063',
      topFillColor1: 'rgba(46, 160, 99, 0.10)',
      topFillColor2: 'rgba(46, 160, 99, 0.0)',
      bottomLineColor: '#d14b52',
      bottomFillColor1: 'rgba(209, 75, 82, 0.0)',
      bottomFillColor2: 'rgba(209, 75, 82, 0.10)',
      lineWidth: 1.8,
      lineStyle: 0,
      baseLineVisible: true,
      baseLineColor: 'rgba(255, 255, 255, 0.18)',
      baseLineWidth: 1,
      baseLineStyle: 2,
      crosshairMarkerVisible: true,
      crosshairMarkerRadius: 4,
      crosshairMarkerBorderColor: '#f1f5f9',
      crosshairMarkerBorderWidth: 1.5,
      crosshairMarkerBackgroundColor: '#090d13',
      priceLineVisible: true,
      lastValueVisible: true,
    });
    this.baselineSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.08, bottom: 0.20 },
    });
    this.baselineSeries.applyOptions({ visible: false });

    this.volumeSeries = this.candleChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    this.candleChart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.84, bottom: 0.0 },
    });

    this.oexSeries = this.oexChart.addHistogramSeries({
      priceFormat: { type: 'percent', precision: 1, minMove: 0.1 },
      base: 0,
    });

    this.overlay = new SessionCasingPrimitive();
    this.volumeSeries.attachPrimitive(this.overlay);

    this._wireSync();
    this._wireResize();
  }

  setDarkPoolLevels(levels) {
    if (this.pocLine) {
      this.candleSeries.removePriceLine(this.pocLine);
      this.pocLine = null;
    }
    if (Array.isArray(levels) && levels.length > 0) {
      const poc = Number(levels[0].price);
      if (Number.isFinite(poc) && poc > 0) {
        this.pocLine = this.candleSeries.createPriceLine({
          price: poc,
          color: '#e5a93c',
          lineWidth: 1,
          lineStyle: 0,
          axisLabelVisible: true,
          title: 'DP POC',
        });
      }
    }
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
          const bodyColor = isUp ? 'rgba(46, 160, 99, 0.42)' : 'rgba(209, 75, 82, 0.42)';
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
        }
        const bodyColor = isUp ? '#2ea063' : '#d14b52';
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

    // Screenshot 5 META-style compact markers on flagged dark pool candles (replaces purple full-height curtains)
    const markers = this.candles
      .filter((c) => c.flagged)
      .map((c) => {
        if (c.side === 'BUY') {
          return { time: c.time, position: 'belowBar', color: '#49c481', shape: 'arrowUp', text: 'DP' };
        }
        if (c.side === 'SELL') {
          return { time: c.time, position: 'aboveBar', color: '#ea6b72', shape: 'arrowDown', text: 'DP' };
        }
        return { time: c.time, position: 'aboveBar', color: '#7c83f7', shape: 'circle', text: 'DP' };
      });
    this.candleSeries.setMarkers(markers);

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
          col = 'rgba(92, 94, 230, 0.52)';
        } else if (isUp) {
          col = isExt ? 'rgba(46, 160, 99, 0.14)' : 'rgba(46, 160, 99, 0.28)';
        } else {
          col = isExt ? 'rgba(209, 75, 82, 0.14)' : 'rgba(209, 75, 82, 0.28)';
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
          ? 'rgba(255, 255, 255, 0.04)'
          : c.flagged
            ? '#5c5ee6'
            : 'rgba(132, 146, 166, 0.34)',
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
        color: '#566376',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'AVG',
      });
    }

    this.overlay.setState(this.candles, selectedTime);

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
