import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import { CandlestickChart, LineChart, RotateCcw } from 'lucide-react';
import { cn, fmtMoney, fmtPrice, fmtTsShort, fmtVol } from '../lib/format';
import type { CandleBucket, DarkPoolLevel, Resolution } from '../types';

interface DualChartPaneProps {
  symbol: string;
  resolution: Resolution;
  candles: CandleBucket[];
  levels: DarkPoolLevel[];
  selectedTime: number | null;
  spotPrice: number | null;
  changePct: number | null;
  modeLabel: string;
  effectiveNotional: number;
  effectiveStaleMs: number;
  baselineMode: string;
  showExtendedHours: boolean;
  onToggleExtendedHours: () => void;
  onSelectBucket: (bucket: CandleBucket) => void;
}

export function DualChartPane({
  symbol,
  resolution,
  candles,
  levels,
  selectedTime,
  spotPrice,
  changePct,
  modeLabel,
  effectiveNotional,
  effectiveStaleMs,
  baselineMode,
  showExtendedHours,
  onToggleExtendedHours,
  onSelectBucket,
}: DualChartPaneProps) {
  const candleWrapRef = useRef<HTMLDivElement>(null);
  const oexWrapRef = useRef<HTMLDivElement>(null);

  const candleChartRef = useRef<IChartApi | null>(null);
  const oexChartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const baselineSeriesRef = useRef<ISeriesApi<'Baseline'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const oexSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const pocLineRef = useRef<IPriceLine | null>(null);
  const avgLineRef = useRef<IPriceLine | null>(null);
  const bucketMapRef = useRef<Map<number, CandleBucket>>(new Map());
  const onSelectRef = useRef(onSelectBucket);
  onSelectRef.current = onSelectBucket;

  const [chartStyle, setChartStyle] = useState<'candles' | 'baseline'>('candles');
  const [hovered, setHovered] = useState<CandleBucket | null>(null);
  const [meanBaseline, setMeanBaseline] = useState<number | null>(null);
  const fitKeyRef = useRef<string>('');

  const isIntraday = resolution === '1m' || resolution === '1h';
  const visibleCandles = useMemo(
    () => (showExtendedHours || !isIntraday ? candles : candles.filter((c) => c.session === 'REG')),
    [candles, showExtendedHours, isIntraday]
  );

  // Initialize synchronized charts once
  useEffect(() => {
    const cEl = candleWrapRef.current;
    const oEl = oexWrapRef.current;
    if (!cEl || !oEl) return;

    const baseOpts = {
      layout: {
        background: { type: ColorType.Solid, color: '#0b111b' },
        textColor: '#64748b',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.06)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.06)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(56, 189, 248, 0.35)', style: 2, labelBackgroundColor: '#101827' },
        horzLine: { color: 'rgba(56, 189, 248, 0.25)', style: 2, labelBackgroundColor: '#101827' },
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        minimumWidth: 68,
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        timeVisible: true,
        secondsVisible: false,
      },
    };

    const cChart = createChart(cEl, {
      ...baseOpts,
      timeScale: { ...baseOpts.timeScale, visible: false },
    });
    const oChart = createChart(oEl, baseOpts);

    const cSeries = cChart.addCandlestickSeries({
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    });
    cSeries.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.20 } });

    const bSeries = cChart.addBaselineSeries({
      baseValue: { type: 'price', price: 0 },
      topLineColor: '#38bdf8',
      topFillColor1: 'rgba(56, 189, 248, 0.14)',
      topFillColor2: 'rgba(56, 189, 248, 0.0)',
      bottomLineColor: '#ef4444',
      bottomFillColor1: 'rgba(239, 68, 68, 0.0)',
      bottomFillColor2: 'rgba(239, 68, 68, 0.12)',
      lineWidth: 2,
      baseLineVisible: true,
      baseLineColor: 'rgba(148, 163, 184, 0.25)',
      baseLineWidth: 1,
      baseLineStyle: 2,
      visible: false,
    });
    bSeries.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.20 } });

    const vSeries = cChart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
    });
    cChart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.84, bottom: 0.0 } });

    const oSeries = oChart.addHistogramSeries({
      priceFormat: { type: 'percent', precision: 1, minMove: 0.1 },
      base: 0,
    });

    candleChartRef.current = cChart;
    oexChartRef.current = oChart;
    candleSeriesRef.current = cSeries;
    baselineSeriesRef.current = bSeries;
    volumeSeriesRef.current = vSeries;
    oexSeriesRef.current = oSeries;

    let syncingRange = false;
    let syncingXhair = false;

    cChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      oChart.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
    });
    oChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      cChart.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
    });

    cChart.subscribeCrosshairMove((param) => {
      if (syncingXhair) return;
      syncingXhair = true;
      const t = typeof param.time === 'number' ? param.time : null;
      const b = t != null ? bucketMapRef.current.get(t) : undefined;
      if (b) {
        oChart.setCrosshairPosition(b.oex_pct, b.time as Time, oSeries);
        setHovered(b);
      } else {
        oChart.clearCrosshairPosition();
        setHovered(null);
      }
      syncingXhair = false;
    });

    oChart.subscribeCrosshairMove((param) => {
      if (syncingXhair) return;
      syncingXhair = true;
      const t = typeof param.time === 'number' ? param.time : null;
      const b = t != null ? bucketMapRef.current.get(t) : undefined;
      if (b) {
        cChart.setCrosshairPosition(b.close, b.time as Time, cSeries);
        setHovered(b);
      } else {
        cChart.clearCrosshairPosition();
        setHovered(null);
      }
      syncingXhair = false;
    });

    const onClick = (param: { time?: Time }) => {
      if (typeof param.time !== 'number') return;
      const b = bucketMapRef.current.get(param.time);
      if (b) onSelectRef.current(b);
    };
    cChart.subscribeClick(onClick);
    oChart.subscribeClick(onClick);

    const resize = () => {
      if (cEl.clientWidth > 0 && cEl.clientHeight > 0) {
        cChart.applyOptions({ width: cEl.clientWidth, height: cEl.clientHeight });
      }
      if (oEl.clientWidth > 0 && oEl.clientHeight > 0) {
        oChart.applyOptions({ width: oEl.clientWidth, height: oEl.clientHeight });
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(cEl);
    ro.observe(oEl);
    resize();

    return () => {
      ro.disconnect();
      cChart.remove();
      oChart.remove();
    };
  }, []);

  useEffect(() => {
    candleSeriesRef.current?.applyOptions({ visible: chartStyle === 'candles' });
    baselineSeriesRef.current?.applyOptions({ visible: chartStyle === 'baseline' });
  }, [chartStyle]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey) return;
      if (e.key === 'r' || e.key === 'R') {
        candleChartRef.current?.timeScale().fitContent();
        oexChartRef.current?.timeScale().fitContent();
      } else if (e.key === 'c' || e.key === 'C') {
        setChartStyle('candles');
      } else if (e.key === 'l' || e.key === 'L') {
        setChartStyle('baseline');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const cSeries = candleSeriesRef.current;
    const bSeries = baselineSeriesRef.current;
    const vSeries = volumeSeriesRef.current;
    const oSeries = oexSeriesRef.current;
    const cChart = candleChartRef.current;
    const oChart = oexChartRef.current;
    if (!cSeries || !bSeries || !vSeries || !oSeries || !cChart || !oChart) return;

    const map = new Map<number, CandleBucket>();
    for (const c of visibleCandles) map.set(c.time, c);
    bucketMapRef.current = map;

    oChart.applyOptions({
      timeScale: { timeVisible: isIntraday, secondsVisible: false },
    });

    cSeries.setData(
      visibleCandles.map((c) => {
        const isExt = c.session === 'PRE' || c.session === 'POST';
        const isUp = c.close >= c.open;
        const col = isExt
          ? isUp
            ? 'rgba(34, 197, 94, 0.42)'
            : 'rgba(239, 68, 68, 0.42)'
          : isUp
            ? '#22c55e'
            : '#ef4444';
        return {
          time: c.time as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          color: col,
          borderColor: col,
          wickColor: col,
        };
      })
    );

    if (visibleCandles.length > 0) {
      let basePx = visibleCandles[0].open;
      if (isIntraday) {
        const etFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
        const last = visibleCandles[visibleCandles.length - 1];
        const lastDate = etFmt.format(new Date(last.time * 1000));
        const dayBars = visibleCandles.filter((c) => etFmt.format(new Date(c.time * 1000)) === lastDate);
        const reg = dayBars.find((c) => c.session === 'REG') ?? dayBars[0];
        if (reg && Number.isFinite(reg.open)) basePx = reg.open;
      }
      bSeries.applyOptions({ baseValue: { type: 'price', price: basePx } });
      bSeries.setData(visibleCandles.map((c) => ({ time: c.time as Time, value: c.close })));
    } else {
      bSeries.setData([]);
    }

    vSeries.setData(
      visibleCandles.map((c) => {
        const isUp = c.close >= c.open;
        const col = c.flagged
          ? 'rgba(245, 158, 11, 0.58)'
          : isUp
            ? 'rgba(34, 197, 94, 0.24)'
            : 'rgba(239, 68, 68, 0.24)';
        return { time: c.time as Time, value: c.volume || 0, color: col };
      })
    );

    oSeries.setData(
      visibleCandles.map((c) => ({
        time: c.time as Time,
        value: c.has_tick_data ? c.oex_pct : 0,
        color: !c.has_tick_data
          ? 'rgba(148, 163, 184, 0.06)'
          : c.flagged
            ? '#f59e0b'
            : 'rgba(99, 102, 241, 0.45)',
      }))
    );

    if (avgLineRef.current) {
      oSeries.removePriceLine(avgLineRef.current);
      avgLineRef.current = null;
    }

    const tickPcts = visibleCandles.filter((c) => c.has_tick_data).map((c) => c.oex_pct);
    if (tickPcts.length > 0) {
      const mean = tickPcts.reduce((a, b) => a + b, 0) / tickPcts.length;
      setMeanBaseline(mean);
      avgLineRef.current = oSeries.createPriceLine({
        price: Number(mean.toFixed(1)),
        color: '#475569',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'AVG',
      });
    } else {
      setMeanBaseline(null);
    }

    const curFitKey = `${symbol}:${resolution}:${showExtendedHours ? 'ext' : 'reg'}`;
    if (visibleCandles.length > 0 && fitKeyRef.current !== curFitKey) {
      fitKeyRef.current = curFitKey;
      cChart.timeScale().fitContent();
      oChart.timeScale().fitContent();
    } else if (visibleCandles.length === 0) {
      fitKeyRef.current = '';
    }
  }, [visibleCandles, isIntraday, symbol, resolution, showExtendedHours]);

  useEffect(() => {
    const cSeries = candleSeriesRef.current;
    if (!cSeries) return;
    const markers: SeriesMarker<Time>[] = visibleCandles
      .filter((c) => c.flagged || c.time === selectedTime)
      .map((c) => {
        if (c.time === selectedTime && !c.flagged) {
          return {
            time: c.time as Time,
            position: 'aboveBar',
            color: '#38bdf8',
            shape: 'circle',
            text: 'SEL',
          };
        }
        if (c.side === 'BUY') {
          return { time: c.time as Time, position: 'belowBar', color: '#22c55e', shape: 'arrowUp', text: 'DP' };
        }
        if (c.side === 'SELL') {
          return { time: c.time as Time, position: 'aboveBar', color: '#ef4444', shape: 'arrowDown', text: 'DP' };
        }
        return { time: c.time as Time, position: 'aboveBar', color: '#f59e0b', shape: 'circle', text: 'DP' };
      });
    cSeries.setMarkers(markers);
  }, [visibleCandles, selectedTime]);

  useEffect(() => {
    const cSeries = candleSeriesRef.current;
    if (!cSeries) return;
    if (pocLineRef.current) {
      cSeries.removePriceLine(pocLineRef.current);
      pocLineRef.current = null;
    }
    if (levels.length > 0 && levels[0].price > 0) {
      pocLineRef.current = cSeries.createPriceLine({
        price: Number(levels[0].price),
        color: '#f59e0b',
        lineWidth: 1,
        lineStyle: 0,
        axisLabelVisible: true,
        title: 'DP POC',
      });
    }
  }, [levels]);

  const activeBar = hovered ?? visibleCandles[visibleCandles.length - 1] ?? null;
  const maxLvlVol = useMemo(
    () => Math.max(...levels.map((l) => Number(l.oex_volume) || 0), 1),
    [levels]
  );
  const sortedLevels = useMemo(() => [...levels].sort((a, b) => b.price - a.price), [levels]);
  const pocPrice = levels[0]?.price;

  const displayPx = spotPrice ?? activeBar?.close ?? null;
  const flaggedCount = visibleCandles.filter((c) => c.flagged).length;
  const effNotTxt =
    effectiveNotional >= 1e6 ? `$${(effectiveNotional / 1e6).toFixed(2)}M` : `$${Math.round(effectiveNotional / 1e3)}K`;

  return (
    <section
      className="flex flex-col border-b border-slate-800/80 bg-[#0b111b]"
      aria-label="Price and Off-Exchange Chart"
    >
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#090e17] px-3 py-1.5">
        <div className="flex items-center gap-2.5">
          <div className="inline-flex items-center gap-2 rounded-md border border-slate-800 bg-[#0b111b] px-2.5 py-0.5 font-mono text-xs">
            <span className="font-bold text-white">{symbol}</span>
            <span className="text-slate-200 tabular-nums">{fmtPrice(displayPx)}</span>
            {changePct != null && (
              <span className={cn('text-[11px] font-semibold tabular-nums', changePct >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                {changePct >= 0 ? '+' : ''}
                {changePct.toFixed(2)}%
              </span>
            )}
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            {resolution.toUpperCase()} · {modeLabel} ·{' '}
            <span className={flaggedCount > 0 ? 'text-amber-300 font-semibold' : 'text-slate-500'}>
              {flaggedCount} FLAGGED
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isIntraday && (
            <button
              type="button"
              onClick={onToggleExtendedHours}
              className={cn(
                'rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                showExtendedHours
                  ? 'border-sky-500/35 bg-sky-500/15 text-sky-200'
                  : 'border-transparent text-slate-500 hover:text-slate-200'
              )}
            >
              Pre/Post
            </button>
          )}

          <div className="inline-flex rounded-md border border-slate-800 bg-[#070b11] p-0.5">
            <button
              type="button"
              onClick={() => setChartStyle('candles')}
              title="Candlesticks (C)"
              className={cn(
                'rounded-sm p-1 transition-colors',
                chartStyle === 'candles' ? 'bg-slate-800 text-sky-300' : 'text-slate-500 hover:text-slate-200'
              )}
            >
              <CandlestickChart className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setChartStyle('baseline')}
              title="Baseline Line (L)"
              className={cn(
                'rounded-sm p-1 transition-colors',
                chartStyle === 'baseline' ? 'bg-slate-800 text-sky-300' : 'text-slate-500 hover:text-slate-200'
              )}
            >
              <LineChart className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              candleChartRef.current?.timeScale().fitContent();
              oexChartRef.current?.timeScale().fitContent();
            }}
            title="Reset zoom (R)"
            className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#0b111b] px-2 py-0.5 text-[11px] text-slate-400 hover:border-slate-700 hover:text-white transition-colors"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Inline OHLCV + DP Readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/60 bg-[#080d15] px-3 py-1 font-mono text-[11px] text-slate-400 tabular-nums">
        {activeBar ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-slate-500">{fmtTsShort(activeBar.time, resolution)}</span>
            <span>
              O <strong className="font-medium text-slate-100">{fmtPrice(activeBar.open)}</strong>
            </span>
            <span>
              H <strong className="font-medium text-slate-100">{fmtPrice(activeBar.high)}</strong>
            </span>
            <span>
              L <strong className="font-medium text-slate-100">{fmtPrice(activeBar.low)}</strong>
            </span>
            <span>
              C <strong className="font-medium text-slate-100">{fmtPrice(activeBar.close)}</strong>
            </span>
            <span>
              Vol <strong className="font-medium text-slate-100">{fmtVol(activeBar.volume)}</strong>
            </span>
          </div>
        ) : (
          <span>Hover chart to inspect OHLCV and off-exchange prints</span>
        )}

        {activeBar && (
          <div className="flex items-center gap-2 text-slate-400">
            {activeBar.has_tick_data ? (
              <>
                <span className={activeBar.flagged ? 'text-amber-300 font-semibold' : 'text-sky-300'}>
                  OEX {activeBar.oex_pct.toFixed(1)}%
                </span>
                <span>· DP {fmtVol(activeBar.oex_volume)}</span>
                <span>· Blk {activeBar.large_prints}</span>
                {activeBar.z_score != null && <span>· Z {activeBar.z_score.toFixed(2)}σ</span>}
              </>
            ) : (
              <span className="text-slate-600">Price bar only</span>
            )}
          </div>
        )}
      </div>

      {/* Main Chart + Indigo/Amber Darkpool Depth Dock (Screenshots 3 & 5) */}
      <div className="flex flex-col md:flex-row">
        <div className="min-w-0 flex-1">
          <div ref={candleWrapRef} className="relative h-[320px] w-full bg-[#0b111b]">
            {visibleCandles.length === 0 && (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-500">
                No cached bars for this window.
              </div>
            )}
          </div>

          <div className="flex items-center justify-between border-y border-slate-800/80 bg-[#090e17] px-3 py-1 text-[10px] text-slate-500">
            <span className="font-medium uppercase tracking-wider text-slate-400">Off-Exchange % (FINRA D)</span>
            <span className="font-mono tabular-nums">
              {meanBaseline != null ? `AVG ${meanBaseline.toFixed(1)}% · ` : ''}
              BLK ≥{effNotTxt} · STALE {Math.round(effectiveStaleMs)}ms · {baselineMode.toUpperCase()}
            </span>
          </div>

          <div ref={oexWrapRef} className="h-[96px] w-full bg-[#0b111b]" />
        </div>

        {/* Right-Docked Darkpool Volume-by-Price Profile */}
        <aside className="flex w-full md:w-60 shrink-0 flex-col border-t md:border-t-0 md:border-l border-slate-800/80 bg-[#090e17] p-3">
          <div className="mb-1.5 flex items-center justify-between border-b border-slate-800/80 pb-1.5">
            <span className="text-[11px] font-semibold text-white">Darkpool Levels</span>
            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
              {pocPrice != null ? `POC $${pocPrice.toFixed(2)}` : 'POC —'}
            </span>
          </div>
          <div className="mb-2 flex items-center justify-between text-[10px] text-slate-500">
            <span>FINRA D · Share Vol</span>
            <span className="font-mono text-indigo-400">{sortedLevels.length} nodes</span>
          </div>

          {sortedLevels.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-center text-[11px] text-slate-600">
              No off-exchange price nodes cached yet.
            </div>
          ) : (
            <div className="flex flex-1 flex-col justify-around gap-1.5">
              {sortedLevels.map((lvl) => {
                const isPoc = lvl.price === pocPrice;
                const widthPct = Math.max(12, Math.round((lvl.oex_volume / maxLvlVol) * 100));
                return (
                  <div
                    key={lvl.price}
                    title={`$${lvl.price.toFixed(2)} · ${fmtVol(lvl.oex_volume)} sh · ${fmtMoney(lvl.notional)} (${lvl.side})`}
                    className="grid grid-cols-[46px_1fr] items-center gap-2"
                  >
                    <span
                      className={cn(
                        'font-mono text-[10px] text-right tabular-nums',
                        isPoc ? 'font-bold text-amber-300' : 'text-slate-400'
                      )}
                    >
                      {fmtVol(lvl.oex_volume)}
                    </span>
                    <div className="relative flex h-4 items-center justify-end overflow-hidden rounded-sm bg-[#070b11]">
                      <div
                        className={cn(
                          'h-3.5 rounded-sm transition-all',
                          isPoc
                            ? 'bg-gradient-to-l from-amber-400/90 via-indigo-400/80 to-indigo-600/80 border-y border-amber-300/70'
                            : 'bg-indigo-500/60'
                        )}
                        style={{ width: `${widthPct}%` }}
                      />
                      <span className="absolute right-1.5 font-mono text-[10px] font-medium text-slate-100 tabular-nums drop-shadow">
                        ${lvl.price.toFixed(2)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
