import { useEffect, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { searchTickers } from '../api';
import { cn } from '../lib/format';
import type { Resolution, SearchResult, ViewTab } from '../types';

const RESOLUTIONS: Resolution[] = ['1m', '1h', '1d', '1w', '1M', '1Y'];

interface NavbarProps {
  symbol: string;
  tickers: string[];
  resolution: Resolution;
  activeView: ViewTab;
  modeLabel: string;
  modeState: 'live' | 'demo' | 'error' | 'connecting';
  backfillBusy: boolean;
  onSelectSymbol: (sym: string) => void;
  onSelectResolution: (res: Resolution) => void;
  onSelectView: (view: ViewTab) => void;
  onBackfill: () => void;
  onOpenSettings: () => void;
  onRetryConnection?: () => void;
}

export function Navbar({
  symbol,
  tickers,
  resolution,
  activeView,
  modeLabel,
  modeState,
  backfillBusy,
  onSelectSymbol,
  onSelectResolution,
  onSelectView,
  onBackfill,
  onOpenSettings,
  onRetryConnection,
}: NavbarProps) {
  const [query, setQuery] = useState(symbol);
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [navigatedDropdown, setNavigatedDropdown] = useState(false);

  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setQuery(symbol);
  }, [symbol]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const runSearch = async (filter: string) => {
    const seq = ++seqRef.current;
    try {
      const res = await searchTickers(filter, 15);
      if (seq !== seqRef.current) return;
      const list = res.results || [];
      setResults(list);
      setActiveIdx(0);
      setNavigatedDropdown(false);
      setOpen(list.length > 0);
    } catch {
      if (seq !== seqRef.current) return;
      const clean = filter.trim().toUpperCase();
      const fallback = (clean ? tickers.filter((t) => t.includes(clean)) : tickers).map((s) => ({
        symbol: s,
        name: 'US Equity',
        exchange: 'US',
      }));
      setResults(fallback);
      setActiveIdx(0);
      setNavigatedDropdown(false);
      setOpen(fallback.length > 0);
    }
  };

  const commitSymbol = (sym: string) => {
    const clean = sym.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
    if (!clean) return;
    setOpen(false);
    setQuery(clean);
    onSelectSymbol(clean);
  };

  const dotClass =
    modeState === 'live'
      ? 'bg-emerald-500'
      : modeState === 'error'
        ? 'bg-red-500'
        : modeState === 'demo'
          ? 'bg-amber-500'
          : 'bg-amber-400 animate-pulse';

  return (
    <header className="sticky top-0 z-40 flex h-12 items-center gap-2 sm:gap-3 border-b border-zinc-800 bg-zinc-950/95 px-3 sm:px-4 backdrop-blur overflow-x-auto">
      {/* Monochrome Brand */}
      <button
        type="button"
        onClick={() => onSelectView('terminal')}
        className="flex items-center gap-2 pr-3 border-r border-zinc-800 text-left shrink-0"
        title="Stratum · Askrovane Pvt Ltd"
      >
        <svg viewBox="0 0 20 20" className="h-4 w-4 text-zinc-100" fill="none">
          <rect x="2" y="11" width="3" height="7" fill="currentColor" opacity="0.45" />
          <rect x="7" y="6" width="3" height="12" fill="currentColor" opacity="0.75" />
          <rect x="12" y="3" width="3" height="15" fill="#f59e0b" />
          <rect x="17" y="8" width="2" height="10" fill="currentColor" opacity="0.6" />
        </svg>
        <span className="text-sm font-semibold tracking-tight text-zinc-100">STRATUM</span>
      </button>

      {/* Ticker Search */}
      <div ref={wrapRef} className="relative shrink-0">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          maxLength={24}
          spellCheck={false}
          autoComplete="off"
          placeholder="Ticker (/)"
          aria-label="Search US-listed ticker or company"
          onFocus={() => {
            inputRef.current?.select();
            setNavigatedDropdown(false);
            runSearch('');
          }}
          onChange={(e) => {
            const val = e.target.value;
            setQuery(val);
            setNavigatedDropdown(false);
            if (timerRef.current) window.clearTimeout(timerRef.current);
            timerRef.current = window.setTimeout(() => runSearch(val), 110);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && open && results.length) {
              e.preventDefault();
              setNavigatedDropdown(true);
              setActiveIdx((i) => (i + 1) % results.length);
            } else if (e.key === 'ArrowUp' && open && results.length) {
              e.preventDefault();
              setNavigatedDropdown(true);
              setActiveIdx((i) => (i - 1 + results.length) % results.length);
            } else if (e.key === 'Enter') {
              const picked = navigatedDropdown && open && results[activeIdx] ? results[activeIdx] : null;
              if (picked) {
                commitSymbol(picked.symbol);
              } else {
                commitSymbol(query);
              }
            } else if (e.key === 'Escape') {
              setOpen(false);
              setNavigatedDropdown(false);
              setQuery(symbol);
            }
          }}
          className="h-7 w-40 rounded border border-zinc-800 bg-zinc-900 pl-8 pr-7 font-mono text-xs font-semibold text-zinc-100 placeholder:font-sans placeholder:font-normal placeholder:text-zinc-500 focus:w-52 focus:border-zinc-600 focus:outline-none transition-all"
        />
        <button
          type="button"
          aria-label="Toggle ticker dropdown"
          onClick={() => (open ? setOpen(false) : runSearch(''))}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-500 hover:text-zinc-200"
        >
          <ChevronDown className="h-3 w-3" />
        </button>

        {open && results.length > 0 && (
          <div className="absolute left-0 top-full z-50 mt-1.5 max-h-80 w-72 overflow-y-auto rounded border border-zinc-800 bg-zinc-950 p-1 shadow-2xl">
            {results.map((item, idx) => (
              <button
                key={item.symbol}
                type="button"
                onClick={() => commitSymbol(item.symbol)}
                className={cn(
                  'grid w-full grid-cols-[60px_1fr_48px] items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs',
                  idx === activeIdx ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-300 hover:bg-zinc-900'
                )}
              >
                <span className="font-mono font-semibold text-zinc-100">{item.symbol}</span>
                <span className="truncate text-zinc-400">{item.name || 'US Equity'}</span>
                <span className="text-right text-[10px] text-zinc-500">{item.exchange || 'US'}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Watchlist Strip */}
      <nav className="hidden lg:flex items-center gap-0.5 overflow-x-auto" aria-label="Watchlist">
        {tickers.slice(0, 7).map((sym) => (
          <button
            key={sym}
            type="button"
            onClick={() => onSelectSymbol(sym)}
            className={cn(
              'rounded px-2 py-1 font-mono text-[11px] font-medium transition-colors',
              sym === symbol
                ? 'bg-zinc-800 text-zinc-100 font-semibold'
                : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
            )}
          >
            {sym}
          </button>
        ))}
      </nav>

      {/* Right Controls */}
      <div className="ml-auto flex items-center gap-2 shrink-0">
        {/* View Tabs */}
        <div className="flex items-center rounded border border-zinc-800 bg-zinc-900/70 p-0.5" role="tablist">
          {(
            [
              ['terminal', 'Terminal'],
              ['scanner', 'Scanner'],
              ['charts', 'Multi-Charts'],
              ['intelligence', 'Intelligence'],
            ] as Array<[ViewTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeView === id}
              onClick={() => onSelectView(id)}
              className={cn(
                'rounded-sm px-2.5 py-1 text-xs font-medium transition-colors',
                activeView === id ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Timeframes */}
        <div className="hidden sm:flex items-center rounded border border-zinc-800 bg-zinc-900/70 p-0.5">
          {RESOLUTIONS.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onSelectResolution(tf)}
              className={cn(
                'rounded-sm px-2 py-1 font-mono text-[11px] transition-colors',
                resolution === tf ? 'bg-zinc-100 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-200'
              )}
            >
              {tf}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={backfillBusy}
          onClick={onBackfill}
          title="Fetch additional 5 days of SIP ticks"
          className="inline-flex h-7 items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900 px-2.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40"
        >
          <RefreshCw className={cn('h-3 w-3', backfillBusy && 'animate-spin')} />
          <span>+5d</span>
        </button>

        {modeState === 'error' && onRetryConnection ? (
          <button
            type="button"
            onClick={onRetryConnection}
            title="Click to reconnect to API server"
            className="inline-flex items-center gap-1.5 rounded border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20"
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', dotClass)} />
            <span className="font-mono">{modeLabel}</span>
          </button>
        ) : (
          <div className="flex items-center gap-1.5 px-1.5 text-[11px] font-medium text-zinc-400">
            <span className={cn('h-1.5 w-1.5 rounded-full', dotClass)} />
            <span className="hidden sm:inline font-mono">{modeLabel}</span>
          </div>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          title="Thresholds & Detection Filters"
          aria-label="Open detection settings"
          className="inline-flex h-7 w-7 items-center justify-center rounded border border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
