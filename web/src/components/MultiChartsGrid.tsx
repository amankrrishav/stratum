import { useEffect, useMemo, useRef, useState } from 'react';
import { ColorType, createChart, type Time } from 'lightweight-charts';
import { fetchCandles } from '../api';
import { cn } from '../lib/format';
import type { DetectionSettings, Resolution } from '../types';

interface MiniCardData {
  symbol: string;
  price: number | null;
  changePct: number | null;
  flagged: number;
}

interface MiniChartCardProps {
  symbol: string;
  wide: boolean;
  resolution: Resolution;
  settings: DetectionSettings;
  onSelectSymbol: (sym: string) => void;
}

function MiniChartCard({ symbol, wide, resolution, settings, onSelectSymbol }: MiniChartCardProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [meta, setMeta] = useState<MiniCardData>({ symbol, price: null, changePct: null, flagged: 0 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#09090b' },
        textColor: '#71717a',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.035)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.035)' },
      },
      rightPriceScale: { borderColor: '#27272a', minimumWidth: 58 },
      timeScale: {
        borderColor: '#27272a',
        timeVisible: resolution === '1m' || resolution === '1h',
        secondsVisible: false,
      },
    });

    const series = chart.addCandlestickSeries({
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    });

    const resize = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        chart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    let cancelled = false;
    fetchCandles({ symbol, resolution, auto_fetch: false, ...settings })
      .then((res) => {
        if (cancelled) return;
        const list = res.candles || [];
        if (!list.length) return;
        series.setData(
          list.map((c) => ({
            time: c.time as Time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          }))
        );
        chart.timeScale().fitContent();
        const first = list[0];
        const last = list[list.length - 1];
        const pct = first.open > 0 ? ((last.close - first.open) / first.open) * 100 : 0;
        setMeta({
          symbol,
          price: last.close,
          changePct: pct,
          flagged: list.filter((c) => c.flagged).length,
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      ro.disconnect();
      chart.remove();
    };
  }, [symbol, resolution, settings]);

  return (
    <div
      className={cn(
        'flex flex-col bg-zinc-950 min-h-[280px]',
        wide ? 'lg:col-span-3 min-h-[310px]' : 'lg:col-span-2'
      )}
    >
      <button
        type="button"
        onClick={() => onSelectSymbol(symbol)}
        className="flex items-center justify-between border-b border-zinc-800 bg-zinc-950 px-3 py-2 text-left hover:bg-zinc-900/70"
      >
        <div className="inline-flex items-center gap-2 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-xs">
          <span className="font-bold text-zinc-100">{symbol}</span>
          <span className="text-zinc-300 tabular-nums">
            {meta.price != null ? `$${meta.price.toFixed(2)}` : '—'}
          </span>
          {meta.changePct != null && (
            <span className={cn('text-[11px] tabular-nums', meta.changePct >= 0 ? 'text-emerald-400' : 'text-red-400')}>
              {meta.changePct >= 0 ? '+' : ''}
              {meta.changePct.toFixed(2)}%
            </span>
          )}
        </div>
        <span className="font-mono text-[10px] text-zinc-500">
          {resolution.toUpperCase()} · {meta.flagged} FLAGGED
        </span>
      </button>
      <div ref={wrapRef} className="w-full flex-1 min-h-[240px]" />
    </div>
  );
}

interface MultiChartsGridProps {
  activeSymbol: string;
  tickers: string[];
  resolution: Resolution;
  settings: DetectionSettings;
  onSelectSymbol: (sym: string) => void;
}

export function MultiChartsGrid({
  activeSymbol,
  tickers,
  resolution,
  settings,
  onSelectSymbol,
}: MultiChartsGridProps) {
  const symbols = useMemo(() => {
    const pool = [activeSymbol, 'SPY', 'QQQ', ...tickers];
    const out: string[] = [];
    for (const s of pool) {
      const clean = s.toUpperCase().trim();
      if (clean && !out.includes(clean)) out.push(clean);
      if (out.length >= 5) break;
    }
    return out;
  }, [activeSymbol, tickers]);

  return (
    <section className="flex flex-1 flex-col bg-zinc-950" aria-label="Multi-Ticker Charts">
      <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2 text-xs text-zinc-400">
        <span>Market watch matrix — click any ticker header to load its dark pool flow.</span>
        <span className="font-mono text-[11px] text-zinc-500">{resolution.toUpperCase()}</span>
      </div>
      <div className="grid flex-1 grid-cols-1 gap-px bg-zinc-800 lg:grid-cols-6">
        {symbols.map((sym, idx) => (
          <MiniChartCard
            key={sym}
            symbol={sym}
            wide={idx < 2}
            resolution={resolution}
            settings={settings}
            onSelectSymbol={onSelectSymbol}
          />
        ))}
      </div>
    </section>
  );
}
