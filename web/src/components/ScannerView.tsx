import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef, RowClickedEvent } from 'ag-grid-community';
import { Activity, Database, Flame, RefreshCw, Trash2, Zap } from 'lucide-react';
import {
  fetchCacheStats,
  fetchFinraMoversScanner,
  fetchWatchlistScanner,
  pruneCache,
  subscribeScannerStream,
  warmScanner,
} from '../api';
import { cn, fmtMoney, fmtPrice, fmtSignedDollar, fmtVol, sanitizeSymbol } from '../lib/format';
import { stratumGridTheme } from '../lib/gridTheme';
import type {
  CacheHealthResponse,
  DetectionSettings,
  FinraMoverItem,
  Resolution,
  ScannerWarmStatus,
  ScannerWatchlistItem,
} from '../types';

type ScannerMode = 'watchlist' | 'finra_movers';
type SortKey = 'score' | 'z_score' | 'oex_pct' | 'notional' | 'short_pct' | 'net_delta';

interface ScannerViewProps {
  activeSymbol: string;
  tickers: string[];
  resolution: Resolution;
  settings: DetectionSettings;
  onSelectSymbol: (sym: string) => void;
}

const REGIME_BADGE: Record<string, { label: string; cls: string }> = {
  BULLISH_ABSORPTION: {
    label: 'BULLISH ABSORPTION',
    cls: 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300',
  },
  BEARISH_DISTRIBUTION: {
    label: 'BEARISH DISTRIBUTION',
    cls: 'border-red-500/40 bg-red-500/12 text-red-300',
  },
  SHORT_HEDGING_DOMINANCE: {
    label: 'SHORT HEDGING',
    cls: 'border-amber-500/40 bg-amber-500/12 text-amber-300',
  },
  MOMENTUM_ACCUMULATION: {
    label: 'ACCUMULATION',
    cls: 'border-emerald-500/30 bg-emerald-500/8 text-emerald-400',
  },
  MOMENTUM_DISTRIBUTION: {
    label: 'DISTRIBUTION',
    cls: 'border-red-500/30 bg-red-500/8 text-red-400',
  },
  BALANCED_FLOW: {
    label: 'BALANCED',
    cls: 'border-slate-700 bg-slate-900 text-slate-400',
  },
};

const QUICK_PRESETS: Array<{ label: string; syms: string[] }> = [
  { label: 'Mega Tech', syms: ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'META', 'GOOGL', 'TSLA'] },
  { label: 'AI & Semis', syms: ['NVDA', 'AMD', 'AVGO', 'MU', 'SMCI', 'TSM', 'NBIS'] },
];

export function ScannerView({
  activeSymbol,
  tickers,
  resolution,
  settings,
  onSelectSymbol,
}: ScannerViewProps) {
  const [mode, setMode] = useState<ScannerMode>('watchlist');
  const [sortBy, setSortBy] = useState<SortKey>('score');
  const [minFinraVol, setMinFinraVol] = useState<number>(500_000);
  const [customInput, setCustomInput] = useState('');
  const [customSymbols, setCustomSymbols] = useState<string[]>([]);

  const [watchlistRows, setWatchlistRows] = useState<ScannerWatchlistItem[]>([]);
  const [finraRows, setFinraRows] = useState<FinraMoverItem[]>([]);
  const [warmStatus, setWarmStatus] = useState<ScannerWarmStatus | null>(null);
  const [cacheHealth, setCacheHealth] = useState<CacheHealthResponse | null>(null);
  const [finraDate, setFinraDate] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [warmingBusy, setWarmingBusy] = useState(false);
  const [pruningBusy, setPruningBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const streamCleanupRef = useRef<(() => void) | null>(null);
  const scanSeqRef = useRef(0);
  const scanAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const scanRes = resolution === '1m' || resolution === '1h' || resolution === '1d' ? resolution : '1h';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scanAbortRef.current?.abort();
    };
  }, []);

  const loadCacheHealth = useCallback(async () => {
    try {
      const h = await fetchCacheStats();
      if (mountedRef.current) setCacheHealth(h);
    } catch {}
  }, []);

  const loadScanner = useCallback(async () => {
    const seq = ++scanSeqRef.current;
    scanAbortRef.current?.abort();
    const ctrl = new AbortController();
    scanAbortRef.current = ctrl;
    setLoading(true);

    try {
      if (mode === 'watchlist') {
        const res = await fetchWatchlistScanner({
          ...settings,
          resolution: scanRes,
          symbols: customSymbols.length ? customSymbols : undefined,
          sort_by: sortBy,
          limit: 30,
          signal: ctrl.signal,
        });
        if (!mountedRef.current || seq !== scanSeqRef.current || ctrl.signal.aborted) return;
        setWatchlistRows(res.items || []);
        setWarmStatus(res.warm_status || null);
      } else {
        const res = await fetchFinraMoversScanner({
          min_total_vol: minFinraVol,
          limit: 40,
          signal: ctrl.signal,
        });
        if (!mountedRef.current || seq !== scanSeqRef.current || ctrl.signal.aborted) return;
        setFinraRows(res.items || []);
        setFinraDate(res.latest_date || null);
      }
      void loadCacheHealth();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      if (mountedRef.current && seq === scanSeqRef.current) {
        setStatusMsg(`Scan error: ${(err as Error).message}`);
      }
    } finally {
      if (mountedRef.current && seq === scanSeqRef.current) {
        setLoading(false);
      }
    }
  }, [mode, settings, scanRes, customSymbols, sortBy, minFinraVol, loadCacheHealth]);

  useEffect(() => {
    void loadScanner();
    return () => {
      streamCleanupRef.current?.();
      streamCleanupRef.current = null;
    };
  }, [loadScanner]);

  const startSseWatch = useCallback(() => {
    streamCleanupRef.current?.();
    streamCleanupRef.current = subscribeScannerStream(
      {
        symbols: customSymbols.length ? customSymbols : undefined,
        resolution: scanRes,
      },
      {
        onSnapshot: (snap) => {
          if (!mountedRef.current) return;
          setWatchlistRows(snap.items || []);
          setWarmStatus(snap.warm_status || null);
          if (snap.warm_status?.running && snap.warm_status.current_symbol) {
            setStatusMsg(
              `SSE live stream: hydrating ${snap.warm_status.current_symbol} (${snap.warm_status.remaining_count} queued)…`
            );
          }
          void loadCacheHealth();
        },
        onComplete: (ws) => {
          if (!mountedRef.current) return;
          streamCleanupRef.current = null;
          setWarmStatus(ws);
          setStatusMsg(
            ws.completed_symbols.length > 0
              ? `Hydrated ${ws.completed_symbols.length} symbol(s) into persistent SQLite cache.`
              : null
          );
          void loadScanner();
        },
        onError: () => {
          streamCleanupRef.current = null;
        },
      }
    );
  }, [customSymbols, scanRes, loadCacheHealth, loadScanner]);

  const handleWarmQueue = async () => {
    setWarmingBusy(true);
    setStatusMsg('Queueing uncached watchlist symbols for SIP hydration…');
    try {
      const targetSyms = customSymbols.length ? customSymbols : tickers;
      const res = await warmScanner(targetSyms, 1, false);
      setStatusMsg(res.message);
      if (res.started) {
        startSseWatch();
      } else {
        void loadScanner();
      }
    } catch (err) {
      setStatusMsg(`Hydration failed: ${(err as Error).message}`);
    } finally {
      setWarmingBusy(false);
    }
  };

  const handlePrune = async () => {
    setPruningBusy(true);
    try {
      const res = await pruneCache(45, 14);
      setStatusMsg(
        `SQLite pruned ${res.total_deleted.toLocaleString()} expired rows · DB ${(res.db_size_bytes / 1048576).toFixed(2)} MB`
      );
      void loadCacheHealth();
    } catch (err) {
      setStatusMsg(`Prune failed: ${(err as Error).message}`);
    } finally {
      setPruningBusy(false);
    }
  };

  const applyCustomSymbols = () => {
    const parsed = customInput
      .split(/[\s,;]+/)
      .map((s) => sanitizeSymbol(s))
      .filter(Boolean);
    setCustomSymbols([...new Set(parsed)]);
    setMode('watchlist');
  };

  const topAnomaly = useMemo(() => {
    const list = mode === 'watchlist' ? watchlistRows : finraRows;
    if (!list.length) return null;
    return list.reduce((best, cur) => (cur.anomaly_score > best.anomaly_score ? cur : best), list[0]);
  }, [mode, watchlistRows, finraRows]);

  const watchlistCols = useMemo<ColDef<ScannerWatchlistItem>[]>(
    () => [
      {
        headerName: 'Ticker',
        field: 'symbol',
        width: 92,
        cellRenderer: (p: { data?: ScannerWatchlistItem }) => {
          const r = p.data;
          if (!r) return null;
          return (
            <div className="flex items-center gap-1.5 h-full">
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full shrink-0',
                  r.fetch_in_progress
                    ? 'bg-amber-400 animate-pulse'
                    : r.has_tick_data
                      ? 'bg-emerald-400'
                      : 'bg-slate-600'
                )}
              />
              <span className={cn('font-mono font-bold', r.symbol === activeSymbol ? 'text-sky-300' : 'text-white')}>
                {r.symbol}
              </span>
            </div>
          );
        },
      },
      {
        headerName: 'Score',
        field: 'anomaly_score',
        width: 80,
        type: 'rightAligned',
        cellRenderer: (p: { data?: ScannerWatchlistItem }) => {
          const s = p.data?.anomaly_score ?? 0;
          const cls =
            s >= 55
              ? 'text-amber-300 font-bold'
              : s >= 30
                ? 'text-sky-300 font-semibold'
                : 'text-slate-400';
          return <span className={cn('font-mono tabular-nums', cls)}>{s.toFixed(1)}</span>;
        },
      },
      {
        headerName: 'Spot / Chg',
        field: 'price',
        width: 122,
        type: 'rightAligned',
        cellRenderer: (p: { data?: ScannerWatchlistItem }) => {
          const r = p.data;
          if (!r) return null;
          return (
            <div className="flex items-center justify-end gap-1.5 font-mono text-[11px] tabular-nums">
              <span className="text-slate-200">{fmtPrice(r.price)}</span>
              {r.change_pct != null && (
                <span className={r.change_pct >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                  {r.change_pct >= 0 ? '+' : ''}
                  {r.change_pct.toFixed(1)}%
                </span>
              )}
            </div>
          );
        },
      },
      {
        headerName: 'Regime',
        field: 'absorption_signal',
        width: 164,
        cellRenderer: (p: { data?: ScannerWatchlistItem }) => {
          const sig = p.data?.absorption_signal || 'BALANCED_FLOW';
          const cfg = REGIME_BADGE[sig] || REGIME_BADGE.BALANCED_FLOW;
          return (
            <div className="flex items-center h-full">
              <span className={cn('rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium', cfg.cls)}>
                {cfg.label}
              </span>
            </div>
          );
        },
      },
      {
        headerName: 'Net DP $',
        field: 'net_delta_dollars',
        width: 102,
        type: 'rightAligned',
        valueFormatter: (p) => fmtSignedDollar(p.value as number),
        cellStyle: (p) => {
          const v = Number(p.value || 0);
          if (v > 0) return { color: '#4ade80', fontWeight: 600 };
          if (v < 0) return { color: '#f87171', fontWeight: 600 };
          return { color: '#64748b', fontWeight: 400 };
        },
      },
      {
        headerName: 'Max Z',
        field: 'max_z_score',
        width: 86,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? `${Number(p.value) >= 0 ? '+' : ''}${Number(p.value).toFixed(2)}σ` : '—'),
        cellStyle: (p) =>
          p.value != null && Number(p.value) >= 2.0
            ? { color: '#fbbf24', fontWeight: 600 }
            : { color: '#94a3b8', fontWeight: 400 },
      },
      {
        headerName: 'OEX %',
        field: 'oex_pct',
        width: 82,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? `${Number(p.value).toFixed(1)}%` : '—'),
      },
      {
        headerName: 'ISO Sweeps',
        field: 'iso_count',
        width: 102,
        type: 'rightAligned',
        valueFormatter: (p) => {
          const r = p.data as ScannerWatchlistItem | undefined;
          if (!r || !r.iso_count) return '—';
          return `${r.iso_count} (${fmtMoney(r.iso_notional)})`;
        },
        cellStyle: { color: '#a5b4fc' },
      },
      {
        headerName: 'RegSHO Short',
        field: 'finra_short_pct',
        width: 112,
        type: 'rightAligned',
        cellRenderer: (p: { data?: ScannerWatchlistItem }) => {
          const r = p.data;
          if (!r || r.finra_short_pct == null) return <span className="text-slate-600">—</span>;
          const pct = r.finra_short_pct;
          const cls = pct >= 55 ? 'text-red-400 font-semibold' : pct <= 40 ? 'text-emerald-400' : 'text-slate-300';
          return <span className={cn('font-mono tabular-nums', cls)}>{pct.toFixed(1)}%</span>;
        },
      },
      {
        headerName: 'Institutional Signals',
        field: 'signals',
        flex: 1,
        minWidth: 220,
        sortable: false,
        cellRenderer: (p: { data?: ScannerWatchlistItem }) => {
          const r = p.data;
          if (!r) return null;
          if (!r.signals?.length) {
            return (
              <span className="font-mono text-[10px] text-slate-600">
                {r.has_tick_data ? 'Normal Flow' : 'Needs SIP Hydrate'}
              </span>
            );
          }
          return (
            <div className="flex items-center gap-1 h-full overflow-hidden">
              {r.signals.map((tag) => (
                <span
                  key={tag}
                  className="rounded border border-slate-700/80 bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] text-sky-200 whitespace-nowrap"
                >
                  {tag}
                </span>
              ))}
            </div>
          );
        },
      },
    ],
    [activeSymbol]
  );

  const finraCols = useMemo<ColDef<FinraMoverItem>[]>(
    () => [
      {
        headerName: 'Ticker',
        field: 'symbol',
        width: 88,
        cellClass: 'font-mono font-bold text-white',
      },
      {
        headerName: 'Security',
        field: 'name',
        width: 190,
        cellClass: 'text-slate-400 text-xs',
      },
      {
        headerName: 'Score',
        field: 'anomaly_score',
        width: 78,
        type: 'rightAligned',
        valueFormatter: (p) => Number(p.value || 0).toFixed(1),
        cellStyle: { color: '#38bdf8', fontWeight: 600 },
      },
      {
        headerName: 'Short %',
        field: 'short_vol_pct',
        width: 92,
        type: 'rightAligned',
        valueFormatter: (p) => `${Number(p.value || 0).toFixed(2)}%`,
        cellStyle: (p) =>
          Number(p.value || 0) >= 55
            ? { color: '#f87171', fontWeight: 600 }
            : { color: '#cbd5e1', fontWeight: 400 },
      },
      {
        headerName: '5D Avg',
        field: 'avg_5d_short_pct',
        width: 88,
        type: 'rightAligned',
        valueFormatter: (p) => `${Number(p.value || 0).toFixed(2)}%`,
      },
      {
        headerName: 'Δ vs 5D',
        field: 'delta_short_pct',
        width: 96,
        type: 'rightAligned',
        valueFormatter: (p) => {
          const v = Number(p.value || 0);
          return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
        },
        cellStyle: (p) =>
          Number(p.value || 0) >= 0 ? { color: '#f87171', fontWeight: 600 } : { color: '#4ade80', fontWeight: 600 },
      },
      {
        headerName: 'Exempt %',
        field: 'short_exempt_pct',
        width: 92,
        type: 'rightAligned',
        valueFormatter: (p) => `${Number(p.value || 0).toFixed(3)}%`,
      },
      {
        headerName: 'TRF Total Vol',
        field: 'total_volume',
        width: 112,
        type: 'rightAligned',
        valueFormatter: (p) => fmtVol(p.value as number),
      },
      {
        headerName: 'Trend',
        field: 'trend',
        width: 145,
        cellRenderer: (p: { value?: string }) => {
          const t = String(p.value || 'BALANCED');
          const cls =
            t === 'HIGH_SHORT_FLOW' || t === 'RISING_SHORT'
              ? 'border-red-500/40 bg-red-500/12 text-red-300'
              : t === 'ELEVATED_EXEMPT'
                ? 'border-amber-500/40 bg-amber-500/12 text-amber-300'
                : t === 'COVERING_DROP'
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400';
          return (
            <div className="flex items-center h-full">
              <span className={cn('rounded border px-1.5 py-0.5 font-mono text-[10px]', cls)}>
                {t.replace(/_/g, ' ')}
              </span>
            </div>
          );
        },
      },
      {
        headerName: 'RegSHO Signals',
        field: 'signals',
        flex: 1,
        minWidth: 180,
        sortable: false,
        cellRenderer: (p: { data?: FinraMoverItem }) => {
          const tags = p.data?.signals || [];
          return (
            <div className="flex items-center gap-1 h-full">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                >
                  {tag}
                </span>
              ))}
            </div>
          );
        },
      },
    ],
    []
  );

  const defaultColDef = useMemo<ColDef>(
    () => ({
      sortable: true,
      resizable: true,
      suppressMovable: true,
    }),
    []
  );

  const tickReadyCount = watchlistRows.filter((r) => r.has_tick_data).length;
  const flaggedSyms = watchlistRows.filter((r) => r.flagged_buckets > 0).length;
  const dbMb = cacheHealth ? (cacheHealth.db_size_bytes / 1_048_576).toFixed(2) : '—';
  const printCount = cacheHealth?.table_counts?.oex_prints ?? 0;

  return (
    <section className="flex flex-1 flex-col bg-[#070b11] min-h-0" aria-label="Dark Pool Anomaly Scanner">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#090e17] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-800 bg-[#070b11] p-0.5">
            <button
              type="button"
              onClick={() => setMode('watchlist')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                mode === 'watchlist' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              )}
            >
              <Activity className="h-3.5 w-3.5 text-sky-400" />
              Watchlist Dark Pool
            </button>
            <button
              type="button"
              onClick={() => setMode('finra_movers')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                mode === 'finra_movers' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              )}
            >
              <Flame className="h-3.5 w-3.5 text-red-400" />
              Market-Wide RegSHO Movers
            </button>
          </div>

          {mode === 'watchlist' && (
            <>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyCustomSymbols();
                  }}
                  placeholder="Custom: NVDA, AMD, SMCI..."
                  className="h-7 w-48 rounded-md border border-slate-800 bg-[#0b111b] px-2.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={applyCustomSymbols}
                  className="h-7 rounded-md border border-slate-800 bg-[#0b111b] px-2.5 text-[11px] font-medium text-slate-300 hover:border-slate-700 hover:text-white"
                >
                  Scan
                </button>
                {QUICK_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setCustomInput(p.syms.join(', '));
                      setCustomSymbols(p.syms);
                    }}
                    className="hidden xl:inline-flex h-7 items-center rounded-md border border-slate-800/80 bg-[#0b111b] px-2 text-[10px] text-slate-400 hover:border-sky-500/40 hover:text-sky-200"
                  >
                    {p.label}
                  </button>
                ))}
                {customSymbols.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomInput('');
                      setCustomSymbols([]);
                    }}
                    className="h-7 rounded-md border border-slate-800 px-2 text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    Reset
                  </button>
                )}
              </div>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                aria-label="Sort scanner rows"
                className="h-7 rounded-md border border-slate-800 bg-[#0b111b] px-2 font-mono text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
              >
                <option value="score">Sort: Anomaly Score</option>
                <option value="z_score">Sort: Max TOD Z-Score</option>
                <option value="oex_pct">Sort: Dark Pool OEX %</option>
                <option value="net_delta">Sort: Net $ Delta</option>
                <option value="notional">Sort: Total Notional</option>
                <option value="short_pct">Sort: RegSHO Short %</option>
              </select>
            </>
          )}

          {mode === 'finra_movers' && (
            <select
              value={minFinraVol}
              onChange={(e) => setMinFinraVol(Number(e.target.value))}
              aria-label="Minimum RegSHO daily TRF volume"
              className="h-7 rounded-md border border-slate-800 bg-[#0b111b] px-2 font-mono text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
            >
              <option value={500_000}>Min Vol: 500K+</option>
              <option value={2_000_000}>Min Vol: 2M+</option>
              <option value={5_000_000}>Min Vol: 5M+</option>
              <option value={10_000_000}>Min Vol: 10M+</option>
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === 'watchlist' && (
            <button
              type="button"
              disabled={warmingBusy || Boolean(warmStatus?.running)}
              onClick={() => void handleWarmQueue()}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-sky-400/35 bg-sky-500/15 px-2.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <Zap className={cn('h-3.5 w-3.5 text-sky-300', (warmingBusy || warmStatus?.running) && 'animate-pulse')} />
              <span>{warmStatus?.running ? `Hydrating ${warmStatus.current_symbol}…` : 'Hydrate Watchlist'}</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadScanner()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-800 bg-[#0b111b] px-2.5 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
            <span>Rescan</span>
          </button>
        </div>
      </div>

      {/* Summary Cards Strip */}
      <div className="grid grid-cols-1 gap-px border-b border-slate-800/80 bg-slate-800/60 sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-[#0b111b] px-4 py-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
            {mode === 'watchlist' ? 'Watchlist Coverage' : 'RegSHO Tape Universe'}
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono">
            <span className="text-base font-semibold text-white">
              {mode === 'watchlist' ? `${tickReadyCount} / ${watchlistRows.length}` : `${finraRows.length} Movers`}
            </span>
            <span className="text-[11px] text-slate-500">
              {mode === 'watchlist' ? `${flaggedSyms} flagged anomalies` : finraDate ? `date ${finraDate}` : 'no FINRA cache'}
            </span>
          </div>
        </div>

        <div className="bg-[#0b111b] px-4 py-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500">Top Institutional Alert</div>
          {topAnomaly ? (
            <div className="mt-1 flex items-center gap-2 font-mono">
              <button
                type="button"
                onClick={() => onSelectSymbol(topAnomaly.symbol)}
                className="text-base font-bold text-sky-300 hover:underline"
              >
                {topAnomaly.symbol}
              </button>
              <span className="text-xs text-slate-300">Score {topAnomaly.anomaly_score.toFixed(1)}</span>
              <span className="truncate text-[10px] text-slate-500">{topAnomaly.signals[0] || ''}</span>
            </div>
          ) : (
            <div className="mt-1 font-mono text-sm text-slate-600">—</div>
          )}
        </div>

        <div className="bg-[#0b111b] px-4 py-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500">SSE &amp; Queue Status</div>
          <div className="mt-1 truncate font-mono text-xs text-slate-300">
            {warmStatus?.running
              ? `Live SSE: ${warmStatus.current_symbol} (${warmStatus.remaining_count} left)`
              : statusMsg || 'Click any ticker row to inspect its tape flow'}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 bg-[#0b111b] px-4 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
              <Database className="h-3 w-3 text-sky-400" />
              SQLite Persistence ({cacheHealth?.journal_mode?.toUpperCase() || 'WAL'})
            </div>
            <div className="mt-1 font-mono text-xs text-slate-300 tabular-nums">
              {dbMb} MB · {printCount.toLocaleString()} prints · {cacheHealth?.tick_symbols_count ?? 0} syms
            </div>
          </div>
          <button
            type="button"
            disabled={pruningBusy}
            onClick={() => void handlePrune()}
            title="Prune expired tick & quote cache rows (>45d ticks, >14d quotes)"
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-slate-800 bg-[#090e17] px-2 font-mono text-[10px] text-slate-400 hover:border-slate-700 hover:text-slate-200 disabled:opacity-50"
          >
            <Trash2 className="h-3 w-3" />
            Prune
          </button>
        </div>
      </div>

      {/* AG Grid Scanner Table */}
      <div className="flex-1 min-h-[460px] w-full">
        {mode === 'watchlist' ? (
          <AgGridReact<ScannerWatchlistItem>
            theme={stratumGridTheme}
            rowData={watchlistRows}
            columnDefs={watchlistCols}
            defaultColDef={defaultColDef}
            rowHeight={34}
            headerHeight={32}
            animateRows={false}
            getRowId={(p) => p.data.symbol}
            onRowClicked={(e: RowClickedEvent<ScannerWatchlistItem>) => {
              if (e.data?.symbol) onSelectSymbol(e.data.symbol);
            }}
            rowStyle={{ cursor: 'pointer' }}
            overlayNoRowsTemplate='<span class="font-mono text-xs text-slate-500">No scanner rows yet — click Hydrate Watchlist or Rescan.</span>'
          />
        ) : (
          <AgGridReact<FinraMoverItem>
            theme={stratumGridTheme}
            rowData={finraRows}
            columnDefs={finraCols}
            defaultColDef={defaultColDef}
            rowHeight={34}
            headerHeight={32}
            animateRows={false}
            getRowId={(p) => `${p.data.symbol}-${p.data.trade_date}`}
            onRowClicked={(e: RowClickedEvent<FinraMoverItem>) => {
              if (e.data?.symbol) onSelectSymbol(e.data.symbol);
            }}
            rowStyle={{ cursor: 'pointer' }}
            overlayNoRowsTemplate='<span class="font-mono text-xs text-slate-500">No FINRA RegSHO files cached yet.</span>'
          />
        )}
      </div>
    </section>
  );
}
