import { useMemo, useState } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef, RowClickedEvent } from 'ag-grid-community';
import { stratumGridTheme } from '../lib/gridTheme';
import { cn, fmtMoney, fmtPrice, fmtTsShort, fmtVol } from '../lib/format';
import type { CandleBucket, Resolution } from '../types';

type FilterMode = 'all' | 'flagged' | 'BUY' | 'SELL' | 'MIXED';

interface FlowGridProps {
  symbol: string;
  resolution: Resolution;
  candles: CandleBucket[];
  selectedTime: number | null;
  onSelectBucket: (bucket: CandleBucket) => void;
}

export function FlowGrid({ symbol, resolution, candles, selectedTime, onSelectBucket }: FlowGridProps) {
  const [filter, setFilter] = useState<FilterMode>('all');

  const tickCandles = useMemo(() => candles.filter((c) => c.has_tick_data), [candles]);
  const flaggedCount = useMemo(() => tickCandles.filter((c) => c.flagged).length, [tickCandles]);
  const summaryStats = useMemo(() => {
    let dpVol = 0;
    let dpNotional = 0;
    let buyWeighted = 0;
    let knownWeighted = 0;
    for (const c of tickCandles) {
      dpVol += c.oex_volume || 0;
      dpNotional += c.notional || 0;
      const b = c.buy_pct || 0;
      const s = c.sell_pct || 0;
      if (b + s > 0) {
        buyWeighted += b;
        knownWeighted += b + s;
      }
    }
    return {
      dpVol,
      dpNotional,
      buyShare: knownWeighted > 0 ? Math.round((buyWeighted / knownWeighted) * 100) : null,
    };
  }, [tickCandles]);

  const rowData = useMemo(() => {
    const sorted = [...tickCandles].sort((a, b) => b.time - a.time);
    if (filter === 'flagged') return sorted.filter((c) => c.flagged);
    if (filter === 'BUY' || filter === 'SELL' || filter === 'MIXED') {
      return sorted.filter((c) => c.side === filter);
    }
    return sorted;
  }, [tickCandles, filter]);

  const colDefs = useMemo<ColDef<CandleBucket>[]>(
    () => [
      {
        headerName: 'Time · ET',
        field: 'time',
        width: 122,
        valueFormatter: (p) => (p.value != null ? fmtTsShort(Number(p.value), resolution) : '—'),
        cellClass: 'text-slate-400',
      },
      {
        headerName: 'Ticker',
        width: 72,
        valueGetter: () => symbol,
        cellClass: 'font-semibold text-white',
      },
      {
        headerName: 'Side',
        field: 'side',
        width: 88,
        cellRenderer: (p: { data?: CandleBucket }) => {
          const b = p.data;
          if (!b) return null;
          const s = b.side || (b.flagged ? 'UNKNOWN' : 'MID');
          const cls =
            s === 'BUY'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : s === 'SELL'
                ? 'border-red-500/30 bg-red-500/10 text-red-300'
                : s === 'MIXED'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400';
          return (
            <div className="flex items-center h-full">
              <span className={cn('rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold', cls)}>
                {s}
              </span>
            </div>
          );
        },
      },
      {
        headerName: 'Close',
        field: 'close',
        width: 90,
        type: 'rightAligned',
        valueFormatter: (p) => fmtPrice(p.value as number),
        cellStyle: (p) => {
          const b = p.data;
          if (!b) return undefined;
          return { color: b.close >= b.open ? '#4ade80' : '#f87171' };
        },
      },
      {
        headerName: 'OEX %',
        field: 'oex_pct',
        width: 84,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? `${Number(p.value).toFixed(1)}%` : '—'),
        cellStyle: (p) =>
          p.data?.flagged ? { color: '#fbbf24', fontWeight: 600 } : { color: '#cbd5e1', fontWeight: 400 },
      },
      {
        headerName: 'Prints',
        field: 'large_prints',
        width: 70,
        type: 'rightAligned',
        cellStyle: { color: '#7dd3fc' },
      },
      {
        headerName: 'DP Vol',
        field: 'oex_volume',
        width: 96,
        type: 'rightAligned',
        valueFormatter: (p) => fmtVol(p.value as number),
        cellStyle: (p) =>
          p.data?.flagged || (p.data?.oex_volume ?? 0) >= 500_000
            ? { color: '#f8fafc', fontWeight: 600 }
            : { color: '#94a3b8', fontWeight: 400 },
      },
      {
        headerName: 'Notional',
        field: 'notional',
        width: 98,
        type: 'rightAligned',
        valueFormatter: (p) => fmtMoney(p.value as number),
        cellClass: 'text-slate-200',
      },
      {
        headerName: 'Z-Score',
        field: 'z_score',
        width: 84,
        type: 'rightAligned',
        valueFormatter: (p) =>
          p.value != null ? `${Number(p.value) >= 0 ? '+' : ''}${Number(p.value).toFixed(2)}σ` : '—',
        cellStyle: (p) =>
          p.value != null && Number(p.value) >= 2
            ? { color: '#fbbf24', fontWeight: 600 }
            : { color: '#64748b', fontWeight: 400 },
      },
      {
        headerName: 'LR / EMO Balance',
        width: 122,
        sortable: false,
        cellRenderer: (p: { data?: CandleBucket }) => {
          const b = p.data;
          if (!b) return null;
          const bp = Math.max(0, Math.min(100, b.buy_pct || 0));
          const sp = Math.max(0, Math.min(100, b.sell_pct || 0));
          const known = bp + sp;
          return (
            <div className="flex h-full items-center gap-1.5">
              <div className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-slate-900">
                <div className="bg-emerald-500" style={{ width: `${bp}%` }} />
                <div className="bg-red-500" style={{ width: `${sp}%` }} />
              </div>
              <span className="w-7 text-right font-mono text-[10px] text-slate-400 tabular-nums">
                {known > 0 ? `${Math.round(bp)}%` : '—'}
              </span>
            </div>
          );
        },
      },
      {
        headerName: 'Tags',
        flex: 1,
        minWidth: 160,
        sortable: false,
        cellRenderer: (p: { data?: CandleBucket }) => {
          const b = p.data;
          if (!b) return null;
          return (
            <div className="flex items-center gap-1 h-full">
              {b.flagged && (
                <span className="rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-300">
                  Anomaly
                </span>
              )}
              {b.programs > 0 && (
                <span className="rounded border border-indigo-400/35 bg-indigo-500/15 px-1.5 py-0.5 font-sans text-[10px] font-medium text-indigo-300">
                  {b.programs} Sweep
                </span>
              )}
              {b.confidence === 'HIGH' && (
                <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-sans text-[10px] text-sky-300">
                  High Conf
                </span>
              )}
              {!b.flagged && b.programs === 0 && (
                <span className="font-sans text-[10px] text-slate-600">Baseline</span>
              )}
            </div>
          );
        },
      },
    ],
    [symbol, resolution]
  );

  const defaultColDef = useMemo<ColDef>(
    () => ({
      sortable: true,
      resizable: true,
      suppressMovable: true,
    }),
    []
  );

  return (
    <section className="flex flex-1 flex-col bg-[#0b111b] min-h-[280px]" aria-label="Dark Pool Flow Grid">
      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#090e17] px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-white">FINRA D Bucket Flow</span>
          <div className="flex items-center rounded-md border border-slate-800 bg-[#070b11] p-0.5">
            {(
              [
                ['all', 'All'],
                ['flagged', 'Flagged'],
                ['BUY', 'Buy'],
                ['SELL', 'Sell'],
                ['MIXED', 'Mixed'],
              ] as Array<[FilterMode, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={cn(
                  'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                  filter === k ? 'bg-slate-800 text-sky-300' : 'text-slate-500 hover:text-slate-200'
                )}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] text-slate-400 tabular-nums">
          <span>DP {fmtVol(summaryStats.dpVol)} sh</span>
          <span className="text-slate-800">·</span>
          <span className="text-slate-200">{fmtMoney(summaryStats.dpNotional)}</span>
          {summaryStats.buyShare != null && (
            <>
              <span className="text-slate-800">·</span>
              <span className={summaryStats.buyShare >= 50 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                {summaryStats.buyShare}% Buy
              </span>
            </>
          )}
          <span className="text-slate-800">·</span>
          <span className="rounded border border-slate-800 bg-[#0b111b] px-2 py-0.5 text-[10px] text-slate-400">
            {rowData.length} buckets / {flaggedCount} flagged
          </span>
        </div>
      </div>

      {/* AG Grid */}
      <div className="h-[310px] w-full flex-1 min-h-[260px]">
        <AgGridReact<CandleBucket>
          theme={stratumGridTheme}
          rowData={rowData}
          columnDefs={colDefs}
          defaultColDef={defaultColDef}
          getRowId={(p) => String(p.data.time)}
          rowSelection={{ mode: 'singleRow', checkboxes: false, enableClickSelection: true }}
          getRowStyle={(p) =>
            p.data?.time === selectedTime
              ? { backgroundColor: '#131d2e', boxShadow: 'inset 2px 0 0 #38bdf8' }
              : undefined
          }
          onRowClicked={(e: RowClickedEvent<CandleBucket>) => {
            if (e.data) onSelectBucket(e.data);
          }}
          suppressCellFocus
          animateRows={false}
          domLayout="normal"
        />
      </div>
    </section>
  );
}
