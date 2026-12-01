import { useMemo, useState } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef, RowClickedEvent } from 'ag-grid-community';
import { zincGridTheme } from '../lib/gridTheme';
import { cn, fmtMoney, fmtTsShort, fmtVol } from '../lib/format';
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
        headerName: 'Time (ET)',
        field: 'time',
        width: 120,
        valueFormatter: (p) => (p.value != null ? fmtTsShort(Number(p.value), resolution) : '—'),
        cellClass: 'text-zinc-400',
      },
      {
        headerName: 'Ticker',
        width: 72,
        valueGetter: () => symbol,
        cellClass: 'font-semibold text-zinc-100',
      },
      {
        headerName: 'Side',
        field: 'side',
        width: 86,
        cellRenderer: (p: { data?: CandleBucket }) => {
          const b = p.data;
          if (!b) return null;
          const s = b.side || (b.flagged ? 'UNKNOWN' : 'MID');
          const cls =
            s === 'BUY'
              ? 'text-emerald-400'
              : s === 'SELL'
                ? 'text-red-400'
                : s === 'MIXED'
                  ? 'text-amber-400'
                  : 'text-zinc-500';
          return <span className={cn('font-semibold text-[11px]', cls)}>{s}</span>;
        },
      },
      {
        headerName: 'Close',
        field: 'close',
        width: 88,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? `$${Number(p.value).toFixed(2)}` : '—'),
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
          p.data?.flagged ? { color: '#fbbf24', fontWeight: 600 } : { color: '#d4d4d8', fontWeight: 400 },
      },
      {
        headerName: 'Prints',
        field: 'large_prints',
        width: 72,
        type: 'rightAligned',
      },
      {
        headerName: 'DP Vol',
        field: 'oex_volume',
        width: 96,
        type: 'rightAligned',
        valueFormatter: (p) => fmtVol(p.value as number),
        cellStyle: (p) =>
          p.data?.flagged || (p.data?.oex_volume ?? 0) >= 500_000
            ? { color: '#fafafa', fontWeight: 600 }
            : { color: '#a1a1aa', fontWeight: 400 },
      },
      {
        headerName: 'Notional',
        field: 'notional',
        width: 98,
        type: 'rightAligned',
        valueFormatter: (p) => fmtMoney(p.value as number),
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
            : { color: '#71717a', fontWeight: 400 },
      },
      {
        headerName: 'LR / EMO Balance',
        width: 118,
        sortable: false,
        cellRenderer: (p: { data?: CandleBucket }) => {
          const b = p.data;
          if (!b) return null;
          const bp = Math.max(0, Math.min(100, b.buy_pct || 0));
          const sp = Math.max(0, Math.min(100, b.sell_pct || 0));
          const known = bp + sp;
          return (
            <div className="flex h-full items-center gap-1.5">
              <div className="flex h-1.5 flex-1 overflow-hidden rounded-sm bg-zinc-900">
                <div className="bg-emerald-500" style={{ width: `${bp}%` }} />
                <div className="bg-red-500" style={{ width: `${sp}%` }} />
              </div>
              <span className="w-7 text-right font-mono text-[10px] text-zinc-500 tabular-nums">
                {known > 0 ? `${Math.round(bp)}%` : '—'}
              </span>
            </div>
          );
        },
      },
      {
        headerName: 'Signals',
        flex: 1,
        minWidth: 145,
        sortable: false,
        cellRenderer: (p: { data?: CandleBucket }) => {
          const b = p.data;
          if (!b) return null;
          return (
            <div className="flex items-center gap-1 h-full">
              {b.flagged && (
                <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-300">
                  Anomaly
                </span>
              )}
              {b.programs > 0 && (
                <span className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 font-sans text-[10px] font-medium text-zinc-200">
                  {b.programs} Prog
                </span>
              )}
              {b.confidence === 'HIGH' && (
                <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-sans text-[10px] text-zinc-400">
                  High Conf
                </span>
              )}
              {!b.flagged && b.programs === 0 && (
                <span className="font-sans text-[10px] text-zinc-600">Baseline</span>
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
    <section className="flex flex-1 flex-col bg-zinc-950 min-h-[280px]" aria-label="Dark Pool Flow Grid">
      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-zinc-300">FINRA D Bucket Flow</span>
          <div className="flex items-center rounded border border-zinc-800 bg-zinc-900/70 p-0.5">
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
                  'rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors',
                  filter === k ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                )}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-500 tabular-nums">
          <span>DP {fmtVol(summaryStats.dpVol)} sh</span>
          <span className="text-zinc-800">·</span>
          <span>{fmtMoney(summaryStats.dpNotional)}</span>
          {summaryStats.buyShare != null && (
            <>
              <span className="text-zinc-800">·</span>
              <span className={summaryStats.buyShare >= 50 ? 'text-emerald-400' : 'text-red-400'}>
                {summaryStats.buyShare}% Buy
              </span>
            </>
          )}
          <span className="text-zinc-800">·</span>
          <span className="text-zinc-400">
            {rowData.length} buckets / {flaggedCount} flagged
          </span>
        </div>
      </div>

      {/* AG Grid */}
      <div className="h-[310px] w-full flex-1 min-h-[260px]">
        <AgGridReact<CandleBucket>
          theme={zincGridTheme}
          rowData={rowData}
          columnDefs={colDefs}
          defaultColDef={defaultColDef}
          getRowId={(p) => String(p.data.time)}
          rowSelection={{ mode: 'singleRow', checkboxes: false, enableClickSelection: true }}
          getRowStyle={(p) =>
            p.data?.time === selectedTime ? { backgroundColor: '#18181b', boxShadow: 'inset 2px 0 0 #f59e0b' } : undefined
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
