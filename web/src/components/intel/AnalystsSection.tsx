import { useMemo } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef } from 'ag-grid-community';
import { cn, fmtPrice } from '../../lib/format';
import { stratumCompactGridTheme } from '../../lib/gridTheme';
import type { AnalystRow, TickerIntel } from '../../types';
import { EmptyNotice, SectionHeader, SignalBadge } from './SectionShell';

interface AnalystsSectionProps {
  intel: TickerIntel | null;
}

export function AnalystsSection({ intel }: AnalystsSectionProps) {
  const a = intel?.analyst_ratings ?? {};
  const spot = intel?.spot_price ?? null;

  const buyCount = a.buy_count ?? 0;
  const holdCount = a.hold_count ?? 0;
  const sellCount = a.sell_count ?? 0;
  const sumRatings = buyCount + holdCount + sellCount;
  const totalAnalysts = a.total_analysts ?? sumRatings;
  const denom = Math.max(1, sumRatings);

  const avgPt = a.price_target_avg && a.price_target_avg > 0 ? a.price_target_avg : null;
  const lowPt = a.price_target_low && a.price_target_low > 0 ? a.price_target_low : null;
  const highPt = a.price_target_high && a.price_target_high > 0 ? a.price_target_high : null;

  const upsidePct = avgPt != null && spot != null && spot > 0 ? ((avgPt - spot) / spot) * 100 : null;

  // Compute clamped relative positions on [minScale, maxScale]
  const pts = [lowPt, highPt, avgPt, spot].filter((x): x is number => x != null && x > 0);
  const scaleMin = pts.length ? Math.min(...pts) : 0;
  const scaleMax = pts.length ? Math.max(...pts) : 1;
  const span = Math.max(0.01, scaleMax - scaleMin);
  const toPct = (v: number | null) =>
    v != null && pts.length > 1 ? Math.max(4, Math.min(96, ((v - scaleMin) / span) * 100)) : 50;

  const spotPos = toPct(spot);
  const avgPos = toPct(avgPt);
  const lowPos = toPct(lowPt);
  const highPos = toPct(highPt);

  const rows = a.analysts_table ?? [];

  const colDefs = useMemo<ColDef<AnalystRow>[]>(
    () => [
      {
        headerName: 'Analyst',
        field: 'analyst_name',
        minWidth: 145,
        flex: 1,
        cellClass: 'font-sans font-medium text-slate-100',
      },
      {
        headerName: 'Firm',
        field: 'firm',
        minWidth: 145,
        flex: 1,
        cellClass: 'font-sans text-slate-400',
      },
      {
        headerName: 'Rank',
        field: 'stars',
        width: 82,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? `${Number(p.value).toFixed(1)}★` : '—'),
        cellClass: 'text-amber-300',
      },
      {
        headerName: 'Action',
        field: 'action',
        width: 114,
        cellClass: 'font-sans text-slate-300',
      },
      {
        headerName: 'Rating',
        field: 'rating',
        width: 120,
        cellRenderer: (p: { value?: string }) => <SignalBadge value={p.value} />,
      },
      {
        headerName: 'Target',
        field: 'price_target',
        width: 100,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value && Number(p.value) > 0 ? fmtPrice(Number(p.value)) : '—'),
        cellClass: 'font-semibold text-sky-200',
      },
      {
        headerName: 'Date',
        field: 'date',
        width: 108,
        cellClass: 'text-slate-500',
      },
    ],
    []
  );

  return (
    <section id="sec-analysts" className="border-b border-slate-800/80 bg-[#0b111b]">
      <SectionHeader
        num="03"
        title="Analyst Ratings & Price Targets"
        badge={
          a.source === 'tipranks'
            ? 'TIPRANKS CONSENSUS'
            : a.source === 'nasdaq'
              ? 'NASDAQ CONSENSUS'
              : 'ANALYST CONSENSUS'
        }
      />

      {/* Top 3-Column Bento */}
      <div className="grid grid-cols-1 gap-px border-b border-slate-800/80 bg-slate-800/60 lg:grid-cols-3">
        {/* Consensus */}
        <div className="flex items-center gap-4 bg-[#0b111b] p-4">
          <div className="flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-xl border border-sky-500/25 bg-[#0e1624] shadow-inner">
            <span className="font-mono text-xl font-bold text-slate-100 tabular-nums">
              {a.consensus_score != null ? a.consensus_score.toFixed(1) : '—'}
            </span>
            <span className="font-mono text-[9px] text-slate-500">/ 5.0</span>
          </div>
          <div>
            <div className="mb-1.5">
              <SignalBadge value={a.consensus_rating || 'NEUTRAL'} />
            </div>
            <div className="text-xs font-medium text-slate-200">
              {totalAnalysts > 0 ? `${totalAnalysts} Wall Street Analysts` : 'No analyst consensus loaded'}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">12-month rating aggregate</div>
          </div>
        </div>

        {/* 12M Target Horizon Dispersion Track */}
        <div className="bg-[#0b111b] p-4">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-slate-500">12M Target Dispersion</span>
            {upsidePct != null && (
              <span
                className={cn(
                  'font-mono text-[11px] font-semibold tabular-nums',
                  upsidePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                )}
              >
                {upsidePct >= 0 ? '+' : ''}
                {upsidePct.toFixed(1)}% implied
              </span>
            )}
          </div>

          <div className="mb-3 flex items-baseline gap-2.5 font-mono">
            <span className="text-xl font-semibold text-slate-100 tabular-nums">{fmtPrice(avgPt)}</span>
            <span className="text-[10px] text-slate-500">AVG TARGET</span>
          </div>

          {/* Dispersion track */}
          <div className="relative mb-2 h-5">
            <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-slate-900" />
            {lowPt != null && highPt != null && (
              <div
                className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-gradient-to-r from-indigo-500/60 to-sky-400/70"
                style={{ left: `${lowPos}%`, width: `${Math.max(2, highPos - lowPos)}%` }}
              />
            )}
            {spot != null && (
              <div
                className="absolute top-1/2 h-3.5 w-1 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-amber-400 shadow"
                style={{ left: `${spotPos}%` }}
                title={`Spot ${fmtPrice(spot)}`}
              />
            )}
            {avgPt != null && (
              <div
                className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#0b111b] bg-sky-300 shadow"
                style={{ left: `${avgPos}%` }}
                title={`Avg PT ${fmtPrice(avgPt)}`}
              />
            )}
          </div>

          <div className="flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
            <span>Low {fmtPrice(lowPt)}</span>
            <span className="text-amber-300">Spot {fmtPrice(spot)}</span>
            <span>High {fmtPrice(highPt)}</span>
          </div>
        </div>

        {/* Recommendation Breakdown */}
        <div className="bg-[#0b111b] p-4">
          <div className="mb-2 flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-500">
            <span>Recommendations</span>
            <span className="font-mono text-slate-400 tabular-nums">{sumRatings} total</span>
          </div>
          <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-900">
            <div className="bg-emerald-500" style={{ width: `${(buyCount / denom) * 100}%` }} />
            <div className="bg-slate-500" style={{ width: `${(holdCount / denom) * 100}%` }} />
            <div className="bg-rose-500" style={{ width: `${(sellCount / denom) * 100}%` }} />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-slate-800/80 bg-slate-800/60 font-mono text-[11px] tabular-nums">
            <div className="bg-[#070b11] px-2.5 py-2">
              <div className="text-[10px] text-slate-500">Buy</div>
              <div className="font-semibold text-emerald-400">
                {buyCount} ({Math.round((buyCount / denom) * 100)}%)
              </div>
            </div>
            <div className="bg-[#070b11] px-2.5 py-2">
              <div className="text-[10px] text-slate-500">Hold</div>
              <div className="font-semibold text-slate-300">
                {holdCount} ({Math.round((holdCount / denom) * 100)}%)
              </div>
            </div>
            <div className="bg-[#070b11] px-2.5 py-2">
              <div className="text-[10px] text-slate-500">Sell</div>
              <div className="font-semibold text-rose-400">
                {sellCount} ({Math.round((sellCount / denom) * 100)}%)
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Seamless AG Grid Wall Street Actions */}
      <div className="bg-[#0b111b]">
        <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#090e17] px-4 py-2 text-[11px]">
          <span className="font-semibold uppercase tracking-wider text-slate-400">Institutional Analyst Actions</span>
          <span className="font-mono text-slate-500">{rows.length} calls</span>
        </div>
        {rows.length === 0 ? (
          <div className="p-4">
            <EmptyNotice text="No individual Wall Street analyst reports returned for this ticker." />
          </div>
        ) : (
          <AgGridReact<AnalystRow>
            theme={stratumCompactGridTheme}
            rowData={rows}
            columnDefs={colDefs}
            defaultColDef={{ sortable: true, resizable: true, suppressMovable: true }}
            domLayout="autoHeight"
            suppressCellFocus
          />
        )}
      </div>
    </section>
  );
}
