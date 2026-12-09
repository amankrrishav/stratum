import { useEffect, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, Search, SlidersHorizontal, Sparkles } from 'lucide-react';
import { searchTickers } from '../api';
import { cn, sanitizeSymbol } from '../lib/format';
import type { Resolution, SearchResult, ViewTab } from '../types';

const RESOLUTIONS: Resolution[] = ['1m', '1h', '1d', '1w', '1M', '1Y'];

const VIEW_TABS: Array<[ViewTab, string]> = [
  ['terminal', 'Terminal'],
  ['scanner', 'Scanner'],
  ['charts', 'Multi-Charts'],
  ['intelligence', 'Intelligence'],
  ['overview', 'Overview'],
];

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
  const abortRef = useRef<AbortController | null>(null);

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
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      abortRef.current?.abort();
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const runSearch = async (filter: string) => {
    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const res = await searchTickers(filter, 15, ctrl.signal);
      if (seq !== seqRef.current || ctrl.signal.aborted) return;
      const list = res.results || [];
      setResults(list);
      setActiveIdx(0);
      setNavigatedDropdown(false);
      setOpen(list.length > 0);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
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
    const clean = sanitizeSymbol(sym);
    if (!clean) return;
    setOpen(false);
    setQuery(clean);
    onSelectSymbol(clean);
  };

  const dotClass =
    modeState === 'live'
      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
      : modeState === 'error'
        ? 'bg-red-500'
        : modeState === 'demo'
          ? 'bg-amber-400'
          : 'bg-sky-400 animate-pulse';

  return (
    <header className="sticky top-0 z-40 flex h-12 items-center gap-2 sm:gap-3 border-b border-slate-800/80 bg-[#070b11]/90 px-3 sm:px-4 backdrop-blur-md overflow-x-auto">
      {/* Brand Identity */}
      <button
        type="button"
        onClick={() => onSelectView('terminal')}
        className="group flex items-center gap-2.5 pr-3 border-r border-slate-800/80 text-left shrink-0"
        title="Stratum · Institutional Dark Pool Terminal by Askrovane Pvt Ltd"
      >
        <div className="flex h-6 w-6 items-center justify-center rounded-md border border-sky-400/25 bg-sky-500/10 shadow-sm">
          <svg viewBox="0 0 20 20" className="h-3.5 w-3.5 text-sky-400" fill="none">
            <rect x="2" y="11" width="3" height="7" rx="0.5" fill="currentColor" opacity="0.45" />
            <rect x="7" y="6" width="3" height="12" rx="0.5" fill="currentColor" opacity="0.78" />
            <rect x="12" y="3" width="3" height="15" rx="0.5" fill="#f59e0b" />
            <rect x="17" y="8" width="2" height="10" rx="0.5" fill="currentColor" opacity="0.65" />
          </svg>
        </div>
        <div className="flex flex-col leading-none">
          <span className="text-[13px] font-bold tracking-tight text-white group-hover:text-sky-200 transition-colors">
            STRATUM
          </span>
          <span className="hidden xl:block font-mono text-[8px] tracking-widest text-slate-500 uppercase">
            Askrovane
          </span>
        </div>
      </button>

      {/* Ticker Search */}
      <div ref={wrapRef} className="relative shrink-0">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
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
            void runSearch('');
          }}
          onChange={(e) => {
            const val = e.target.value;
            setQuery(val);
            setNavigatedDropdown(false);
            if (timerRef.current) window.clearTimeout(timerRef.current);
            timerRef.current = window.setTimeout(() => void runSearch(val), 110);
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
          className="h-7 w-40 rounded-md border border-slate-800 bg-[#0b111b] pl-8 pr-7 font-mono text-xs font-semibold text-slate-100 placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 focus:w-52 focus:border-sky-500/60 focus:outline-none focus:ring-1 focus:ring-sky-500/20 transition-all"
        />
        <button
          type="button"
          aria-label="Toggle ticker dropdown"
          onClick={() => (open ? setOpen(false) : void runSearch(''))}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-slate-200"
        >
          <ChevronDown className="h-3 w-3" />
        </button>

        {open && results.length > 0 && (
          <div className="stratum-card absolute left-0 top-full z-50 mt-1.5 max-h-80 w-72 overflow-y-auto rounded-lg p-1 shadow-2xl">
            {results.map((item, idx) => (
              <button
                key={item.symbol}
                type="button"
                onClick={() => commitSymbol(item.symbol)}
                className={cn(
                  'grid w-full grid-cols-[62px_1fr_52px] items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
                  idx === activeIdx
                    ? 'bg-sky-500/15 text-white'
                    : 'text-slate-300 hover:bg-slate-800/60'
                )}
              >
                <span className="font-mono font-semibold text-sky-300">{item.symbol}</span>
                <span className="truncate text-slate-400">{item.name || 'US Equity'}</span>
                <span className="text-right font-mono text-[10px] text-slate-500">{item.exchange || 'US'}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Watchlist Quick Strip */}
      <nav className="hidden lg:flex items-center gap-0.5 overflow-x-auto" aria-label="Watchlist">
        {tickers.slice(0, 7).map((sym) => (
          <button
            key={sym}
            type="button"
            onClick={() => onSelectSymbol(sym)}
            className={cn(
              'rounded-md px-2 py-1 font-mono text-[11px] font-medium transition-colors',
              sym === symbol
                ? 'border border-sky-500/35 bg-sky-500/15 text-sky-200 font-semibold'
                : 'border border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
            )}
          >
            {sym}
          </button>
        ))}
      </nav>

      {/* Right Workspace Controls */}
      <div className="ml-auto flex items-center gap-2 shrink-0">
        {/* Main Navigation Pill Track */}
        <div
          className="flex items-center rounded-lg border border-slate-800/90 bg-[#0b111b] p-0.5"
          role="tablist"
          aria-label="Workspace Views"
        >
          {VIEW_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeView === id}
              onClick={() => onSelectView(id)}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-all',
                activeView === id
                  ? 'bg-slate-800/90 text-white shadow-sm ring-1 ring-white/10'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              {id === 'overview' && <Sparkles className="h-3 w-3 text-sky-400" />}
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Timeframe Selector */}
        <div className="hidden sm:flex items-center rounded-lg border border-slate-800/90 bg-[#0b111b] p-0.5">
          {RESOLUTIONS.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onSelectResolution(tf)}
              className={cn(
                'rounded-md px-2 py-1 font-mono text-[11px] transition-colors',
                resolution === tf
                  ? 'bg-sky-400 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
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
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-800 bg-[#0b111b] px-2.5 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white disabled:opacity-40 transition-colors"
        >
          <RefreshCw className={cn('h-3 w-3 text-sky-400', backfillBusy && 'animate-spin')} />
          <span>+5d</span>
        </button>

        {modeState === 'error' && onRetryConnection ? (
          <button
            type="button"
            onClick={onRetryConnection}
            title="Click to reconnect to API server"
            className="inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-2.5 py-0.5 text-[11px] font-medium text-red-300 hover:bg-red-500/20"
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', dotClass)} />
            <span className="font-mono">{modeLabel}</span>
          </button>
        ) : (
          <div className="inline-flex items-center gap-1.5 rounded-full border border-slate-800/80 bg-[#0b111b] px-2.5 py-0.5 text-[10px] font-medium text-slate-400">
            <span className={cn('h-1.5 w-1.5 rounded-full', dotClass)} />
            <span className="hidden md:inline font-mono">{modeLabel}</span>
          </div>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          title="Thresholds & Detection Filters"
          aria-label="Open detection settings"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-800 bg-[#0b111b] text-slate-400 hover:border-sky-500/40 hover:text-white transition-colors"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
