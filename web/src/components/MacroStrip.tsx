import { cn } from '../lib/format';
import type { MacroQuote } from '../types';

const SKELETON: MacroQuote[] = [
  { id: 'SPX', label: 'S&P 500', symbol: '^GSPC', proxy_symbol: 'SPY', price: null, prev_close: null, change: null, change_pct: null, unit: '', as_of: null },
  { id: 'NDX', label: 'NASDAQ 100', symbol: '^NDX', proxy_symbol: 'QQQ', price: null, prev_close: null, change: null, change_pct: null, unit: '', as_of: null },
  { id: 'RUT', label: 'RUSSELL 2000', symbol: '^RUT', proxy_symbol: 'IWM', price: null, prev_close: null, change: null, change_pct: null, unit: '', as_of: null },
  { id: 'VIX', label: 'VIX', symbol: '^VIX', proxy_symbol: 'VIXY', price: null, prev_close: null, change: null, change_pct: null, unit: '', as_of: null },
  { id: 'US10Y', label: 'US 10Y', symbol: '^TNX', proxy_symbol: 'IEF', price: null, prev_close: null, change: null, change_pct: null, unit: '%', as_of: null },
];

function fmtMacroPrice(item: MacroQuote): string {
  if (item.price == null) return '—';
  if (item.id === 'US10Y' || item.unit === '%') return `${Number(item.price).toFixed(3)}%`;
  return Number(item.price).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtMacroDelta(item: MacroQuote): { text: string; tone: 'up' | 'dn' | 'flat' } {
  if (item.change == null || item.change_pct == null) return { text: '—', tone: 'flat' };
  const chg = Number(item.change);
  const pct = Number(item.change_pct);
  const text =
    item.id === 'US10Y'
      ? `${chg * 100 >= 0 ? '+' : ''}${(chg * 100).toFixed(1)}bp`
      : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;

  const tone =
    item.id === 'VIX'
      ? chg > 0
        ? 'dn'
        : chg < 0
          ? 'up'
          : 'flat'
      : chg > 0
        ? 'up'
        : chg < 0
          ? 'dn'
          : 'flat';
  return { text, tone };
}

interface MacroStripProps {
  items: MacroQuote[];
  source: string;
  activeSymbol: string;
  onSelectProxy: (sym: string) => void;
}

export function MacroStrip({ items, source, activeSymbol, onSelectProxy }: MacroStripProps) {
  const list = items.length ? items : SKELETON;
  const vix = list.find((i) => i.id === 'VIX')?.price;
  const regime =
    source === 'unavailable'
      ? 'FEED OFFLINE'
      : vix != null
        ? `${vix >= 22 ? 'ELEVATED VOL' : vix < 15 ? 'LOW VOL' : 'NORMAL VOL'} · ${source.toUpperCase()}`
        : source.toUpperCase();

  return (
    <section
      aria-label="Market Benchmarks"
      className="flex h-8 items-center gap-3 overflow-x-auto border-b border-slate-800/70 bg-[#080d15] px-4 text-[11px]"
    >
      <div className="flex items-center gap-1 overflow-x-auto">
        {list.map((item) => {
          const { text, tone } = fmtMacroDelta(item);
          const isActive = item.proxy_symbol === activeSymbol;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => item.proxy_symbol && onSelectProxy(item.proxy_symbol)}
              title={`${item.label} (${item.symbol}) · Click for ${item.proxy_symbol} dark pool flow`}
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 transition-colors',
                isActive
                  ? 'border-sky-500/35 bg-sky-500/15 text-sky-100'
                  : 'border-transparent hover:bg-slate-800/50'
              )}
            >
              <span className="font-medium text-slate-500">{item.id}</span>
              <span className="font-mono font-medium text-slate-200 tabular-nums">{fmtMacroPrice(item)}</span>
              <span
                className={cn(
                  'font-mono tabular-nums',
                  tone === 'up' ? 'text-emerald-400' : tone === 'dn' ? 'text-red-400' : 'text-slate-500'
                )}
              >
                {text}
              </span>
            </button>
          );
        })}
      </div>

      <span
        className={cn(
          'ml-auto shrink-0 rounded border px-2 py-0.5 font-mono text-[10px] tracking-wide',
          vix != null && vix >= 22
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            : 'border-slate-800 bg-[#0b111b] text-slate-400'
        )}
      >
        {regime}
      </span>
    </section>
  );
}
