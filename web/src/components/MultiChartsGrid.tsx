import { useEffect, useMemo, useRef, useState } from 'react';
import { ColorType, createChart, type Time } from 'lightweight-charts';
import { Layers } from 'lucide-react';
import { fetchCandles } from '../api';
import { cn, deriveDarkPoolLevels, fmtPrice, fmtVol } from '../lib/format';
import type { DarkPoolLevel, DetectionSettings, Resolution } from '../types';

const CARD_RESOLUTIONS: Resolution[] = ['1m', '1h', '1d'];

interface MiniCardData {
  price: number | null;
  changePct: number | null;
  flagged: number;
  levels: DarkPoolLevel[];
}

interface MiniChartCardProps {
  symbol: string;
  wide: boolean;
  defaultDpProfile: boolean;
  globalResolution: Resolution;
  settings: DetectionSettings;
  onSelectSymbol: (sym: string) => void;
}

function MiniChartCard({
  symbol,
  wide,
  defaultDpProfile,
  globalResolution,
  settings,
  onSelectSymbol,
}: MiniChartCardProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [localRes, setLocalRes] = useState<Resolution | null>(null);
  const [showDpProfile, setShowDpProfile] = useState(defaultDpProfile);
  const [meta, setMeta] = useState<MiniCardData>({
    price: null,
    changePct: null,
    flagged: 0,
    levels: [],
  });

  const activeRes = localRes ?? globalResolution;

  useEffect(() => {
    setLocalRes(null);
  }, [globalResolution]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const chart = createChart(el, {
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
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        minimumWidth: 62,
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.14)',
        timeVisible: activeRes === '1m' || activeRes === '1h',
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

    const ctrl = new AbortController();
    fetchCandles({ symbol, resolution: activeRes, auto_fetch: false, signal: ctrl.signal, ...settings })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        const list = res.candles || [];
        if (!list.length) {
          setMeta({ price: null, changePct: null, flagged: 0, levels: [] });
          return;
        }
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
          price: last.close,
          changePct: pct,
          flagged: list.filter((c) => c.flagged).length,
          levels: deriveDarkPoolLevels(undefined, list).sort((a, b) => b.price - a.price),
        });
      })
      .catch(() => {});

    return () => {
      ctrl.abort();
      ro.disconnect();
      chart.remove();
    };
  }, [symbol, activeRes, settings]);

  const maxLvlVol = Math.max(...meta.levels.map((l) => l.oex_volume || 0), 1);

  return (
    <div
      className={cn(
        'flex flex-col bg-[#0b111b] min-h-[290px]',
        wide ? 'lg:col-span-3 min-h-[325px]' : 'lg:col-span-2'
      )}
    >
      {/* Panel Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#090e17] px-3 py-1.5">
        <button
          type="button"
          onClick={() => onSelectSymbol(symbol)}
          className="inline-flex items-center gap-2 rounded-md border border-slate-800 bg-[#0b111b] px-2 py-0.5 font-mono text-xs hover:border-sky-500/40 transition-colors"
        >
          <span className="font-bold text-white">{symbol}</span>
          <span className="text-slate-200 tabular-nums">{fmtPrice(meta.price)}</span>
          {meta.changePct != null && (
            <span className={cn('text-[11px] font-semibold tabular-nums', meta.changePct >= 0 ? 'text-emerald-400' : 'text-red-400')}>
              {meta.changePct >= 0 ? '+' : ''}
              {meta.changePct.toFixed(2)}%
            </span>
          )}
        </button>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded border border-slate-800 bg-[#070b11] p-0.5 font-mono text-[10px]">
            {CARD_RESOLUTIONS.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setLocalRes(tf)}
                className={cn(
                  'rounded-sm px-1.5 py-0.5 transition-colors',
                  activeRes === tf ? 'bg-slate-800 text-sky-300 font-semibold' : 'text-slate-500 hover:text-slate-300'
                )}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowDpProfile((s) => !s)}
            title="Toggle Darkpool Depth Overlay"
            className={cn(
              'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors',
              showDpProfile
                ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300'
                : 'border-slate-800 text-slate-500 hover:text-slate-300'
            )}
          >
            <Layers className="h-2.5 w-2.5" />
            <span>DP</span>
          </button>

          <span className={cn('font-mono text-[10px]', meta.flagged > 0 ? 'text-amber-300' : 'text-slate-500')}>
            {meta.flagged}F
          </span>
        </div>
      </div>

      {/* Canvas + Inline Floating HUD + Optional Right-Docked Darkpool Histogram (Screenshot 5) */}
      <div className="relative flex flex-1 min-h-[245px]">
        <div ref={wrapRef} className="relative h-full min-h-[245px] flex-1 bg-[#0b111b]">
          <div className="pointer-events-none absolute top-2 left-2.5 z-10 inline-flex items-center gap-2 rounded border border-slate-800/80 bg-[#070b11]/85 px-2 py-0.5 font-mono text-[10px] backdrop-blur-sm">
            <span className="font-semibold text-white">{symbol}</span>
            <span className="text-slate-400">{activeRes.toUpperCase()}</span>
            {meta.price != null && <span className="text-sky-300">{fmtPrice(meta.price)}</span>}
          </div>
        </div>

        {showDpProfile && (
          <div className="flex w-36 shrink-0 flex-col justify-between border-l border-slate-800/80 bg-[#090e17] p-2">
            <div className="mb-1 flex items-center justify-between font-mono text-[9px] text-slate-500">
              <span>DARKPOOL</span>
              <span className="text-indigo-400">{meta.levels.length}</span>
            </div>
            {meta.levels.length === 0 ? (
              <div className="flex flex-1 items-center justify-center text-center font-mono text-[9px] text-slate-600">
                No tick nodes
              </div>
            ) : (
              <div className="flex flex-1 flex-col justify-around gap-1">
                {meta.levels.slice(0, 7).map((lvl, idx) => {
                  const pct = Math.max(12, Math.round((lvl.oex_volume / maxLvlVol) * 100));
                  const isPoc = idx === 0;
                  return (
                    <div key={lvl.price} className="grid grid-cols-[34px_1fr] items-center gap-1 font-mono text-[9px]">
                      <span className={cn('text-right tabular-nums', isPoc ? 'font-bold text-amber-300' : 'text-slate-500')}>
                        {fmtVol(lvl.oex_volume)}
                      </span>
                      <div className="relative flex h-3.5 items-center justify-end overflow-hidden rounded-[2px] bg-[#070b11]">
                        <div
                          className={cn(
                            'h-3 rounded-[2px]',
                            isPoc ? 'bg-gradient-to-l from-amber-400/90 to-indigo-500/80' : 'bg-indigo-500/60'
                          )}
                          style={{ width: `${pct}%` }}
                        />
                        <span className="absolute right-1 text-[8px] font-medium text-slate-100 tabular-nums drop-shadow">
                          ${lvl.price.toFixed(1)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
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
    <section className="flex flex-1 flex-col bg-[#070b11]" aria-label="Multi-Ticker Charts">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#090e17] px-4 py-2 text-xs text-slate-400">
        <span>Synchronized multi-ticker workspace — click any ticker badge to load full dark pool flow.</span>
        <span className="font-mono text-[11px] text-sky-400">DEFAULT {resolution.toUpperCase()}</span>
      </div>
      <div className="grid flex-1 grid-cols-1 gap-px bg-slate-800/70 lg:grid-cols-6">
        {symbols.map((sym, idx) => (
          <MiniChartCard
            key={sym}
            symbol={sym}
            wide={idx < 2}
            defaultDpProfile={idx === 1 || idx === 0}
            globalResolution={resolution}
            settings={settings}
            onSelectSymbol={onSelectSymbol}
          />
        ))}
      </div>
    </section>
  );
}
