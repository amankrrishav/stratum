import { useMemo, useState } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef } from 'ag-grid-community';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { zincCompactGridTheme } from '../lib/gridTheme';
import { cn, fmtBucketHeaderTs, fmtMoney, fmtVol } from '../lib/format';
import type { BucketDetail, CandleBucket, ClassifiedPrint } from '../types';

interface PrintInspectorProps {
  symbol: string;
  resolution: string;
  bucket: CandleBucket | null;
  detail: BucketDetail | null;
  loading: boolean;
  collapsed: boolean;
  onCollapse: () => void;
}

export function PrintInspector({
  symbol,
  resolution,
  bucket,
  detail,
  loading,
  collapsed,
  onCollapse,
}: PrintInspectorProps) {
  const [limitsOpen, setLimitsOpen] = useState(false);

  const printCols = useMemo<ColDef<ClassifiedPrint>[]>(
    () => [
      {
        headerName: 'Time',
        field: 'ts',
        width: 72,
        valueFormatter: (p) => String(p.value || '').slice(11, 19),
        cellClass: 'text-zinc-200',
      },
      {
        headerName: 'Price',
        field: 'price',
        width: 70,
        type: 'rightAligned',
        valueFormatter: (p) => `$${Number(p.value || 0).toFixed(2)}`,
      },
      {
        headerName: 'Size',
        field: 'size',
        width: 68,
        type: 'rightAligned',
        valueFormatter: (p) => Math.round(Number(p.value || 0)).toLocaleString(),
      },
      {
        headerName: 'EMO',
        field: 'emo_side',
        width: 50,
        valueFormatter: (p) => (p.value === 'UNKNOWN' ? 'UNK' : String(p.value || 'UNK')),
        cellStyle: (p) => ({
          color: p.value === 'BUY' ? '#4ade80' : p.value === 'SELL' ? '#f87171' : '#71717a',
          fontWeight: 600,
        }),
      },
      {
        headerName: 'LR',
        field: 'lr_side',
        width: 48,
        valueFormatter: (p) => (p.value === 'UNKNOWN' ? 'UNK' : String(p.value || 'UNK')),
        cellStyle: (p) => ({
          color: p.value === 'BUY' ? '#4ade80' : p.value === 'SELL' ? '#f87171' : '#71717a',
          fontWeight: 600,
        }),
      },
      {
        headerName: 'Tags',
        flex: 1,
        minWidth: 74,
        sortable: false,
        cellRenderer: (p: { data?: ClassifiedPrint }) => {
          const t = p.data;
          if (!t) return null;
          return (
            <div className="flex items-center gap-1 h-full">
              {t.iso && (
                <span className="rounded bg-zinc-800 px-1 py-0.5 font-sans text-[9px] font-semibold text-zinc-200">
                  ISO
                </span>
              )}
              {t.stale && (
                <span className="rounded bg-amber-500/15 px-1 py-0.5 font-sans text-[9px] text-amber-300">
                  STALE
                </span>
              )}
              {t.late_report && (
                <span className="rounded bg-amber-500/15 px-1 py-0.5 font-sans text-[9px] text-amber-300">
                  LATE
                </span>
              )}
              {t.cluster_id != null && (
                <span className="rounded bg-zinc-800 px-1 py-0.5 font-sans text-[9px] text-zinc-400">
                  P{t.cluster_id}
                </span>
              )}
              {!t.iso && !t.stale && !t.late_report && t.cluster_id == null && (
                <span className="text-[10px] text-zinc-500">{Math.round(t.conf * 100)}%</span>
              )}
            </div>
          );
        },
      },
    ],
    []
  );

  if (collapsed) return null;

  const side = detail?.side || bucket?.side || 'UNKNOWN';
  const sideLabel =
    side === 'BUY' ? 'Buy side' : side === 'SELL' ? 'Sell side' : side === 'MIXED' ? 'Mixed flow' : 'Midpoint';
  const sideCls =
    side === 'BUY'
      ? 'text-emerald-400'
      : side === 'SELL'
        ? 'text-red-400'
        : side === 'MIXED'
          ? 'text-amber-400'
          : 'text-zinc-400';

  const buyPct = Number(detail?.buy_pct ?? bucket?.buy_pct ?? 0);
  const sellPct = Number(detail?.sell_pct ?? bucket?.sell_pct ?? 0);
  const unkPct = Number(detail?.unk_pct ?? bucket?.unk_pct ?? 0);
  const known = buyPct + sellPct;
  const markerPos = known > 0 ? Math.max(4, Math.min(96, (buyPct / known) * 100)) : 50;

  const progs = detail?.programs ?? [];
  const isoCount = (detail?.trades ?? []).filter((t) => t.iso).length;
  const conf = detail?.confidence ?? bucket?.confidence ?? 'LOW';
  const effStale = detail?.effective_stale_ms ? Math.round(detail.effective_stale_ms) : 500;
  const bvcText =
    detail?.bvc_buy_fraction != null ? `${Math.round(detail.bvc_buy_fraction * 100)}% buy` : 'n/a';
  const bvcStatus =
    detail?.bvc_agrees === true ? 'Agrees' : detail?.bvc_agrees === false ? 'Diverges' : 'Neutral';

  const heroNotional =
    detail && detail.total_notional > 0
      ? fmtMoney(detail.total_notional)
      : bucket && bucket.notional > 0
        ? fmtMoney(bucket.notional)
        : bucket
          ? `$${bucket.close.toFixed(2)}`
          : '—';

  return (
    <aside
      aria-label="Bucket Print Inspector"
      className="flex w-full lg:w-[390px] lg:min-w-[390px] shrink-0 flex-col border-t lg:border-t-0 lg:border-l border-zinc-800 bg-zinc-950"
    >
      {/* Header */}
      <div className="flex items-start justify-between border-b border-zinc-800 px-4 py-3">
        <div>
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold text-zinc-100">{detail?.symbol || symbol}</span>
            <span className="font-mono text-xs text-zinc-400">
              {bucket ? `$${bucket.close.toFixed(2)} · Vol ${fmtVol(bucket.volume)}` : '—'}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-zinc-500">
            {detail
              ? `${fmtBucketHeaderTs(detail.bucket_time, detail.resolution)} · ${detail.resolution.toUpperCase()} BUCKET${detail.auction_window ? ' · AUCTION' : ''}`
              : bucket
                ? `${fmtBucketHeaderTs(bucket.time, resolution)} · ${resolution.toUpperCase()} BUCKET`
                : 'Select a chart bar or flow row'}
          </div>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          aria-label="Collapse inspector"
          className="rounded p-1 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Hero Notional + Balance Track */}
      <div className="border-b border-zinc-800 px-4 py-3.5">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-400">Institutional fill · Lee-Ready + EMO</span>
          <div className="flex items-center gap-1">
            {isoCount > 0 && (
              <span className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
                ISO ×{isoCount}
              </span>
            )}
            <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
              {conf}
            </span>
          </div>
        </div>

        <div className="mb-3 flex items-baseline gap-2.5">
          <span className="font-mono text-2xl font-semibold tracking-tight text-zinc-50 tabular-nums">
            {heroNotional}
          </span>
          <span className={cn('text-xs font-semibold', sideCls)}>{sideLabel}</span>
        </div>

        {/* Hairline Buy/Sell Balance Bar */}
        <div className="mb-2 flex items-center gap-2.5 font-mono text-[11px] text-zinc-400 tabular-nums">
          <span className="text-emerald-400">Buy {buyPct.toFixed(0)}%</span>
          <div className="relative h-px flex-1 bg-zinc-700">
            <div className="h-px bg-zinc-300" style={{ width: `${Math.min(100, buyPct)}%` }} />
            <div
              className="absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 bg-zinc-100"
              style={{ left: `${markerPos.toFixed(1)}%` }}
            />
          </div>
          <span className="text-red-400">Sell {sellPct.toFixed(0)}%</span>
        </div>

        <div className="text-[11px] text-zinc-500">
          {loading
            ? 'Enriching NBBO quotes and classifying prints…'
            : detail
              ? `${detail.large_prints} institutional prints · ${unkPct.toFixed(0)}% midpoint/cross`
              : 'Click any row in the flow grid or marker on the chart.'}
        </div>
      </div>

      {/* Diagnostic Rows */}
      <div className="border-b border-zinc-800 px-4 py-2.5">
        <div className="mb-0.5 flex items-center justify-between">
          <span className="text-xs font-medium text-zinc-400">BVC volume confirmation</span>
          <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-300">
            {bvcStatus}
          </span>
        </div>
        <div className="text-xs text-zinc-300">
          BVC implies <strong>{bvcText}</strong> · Stale &gt;{effStale}ms:{' '}
          <strong>{detail?.stale_count ?? 0}</strong> · Late: <strong>{detail?.late_count ?? 0}</strong>
        </div>
      </div>

      <div className="border-b border-zinc-800 px-4 py-2.5">
        <div className="mb-0.5 flex items-center justify-between">
          <span className="text-xs font-medium text-zinc-400">90s cluster programs</span>
          <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-300">
            {progs.length ? `${progs.length} cluster${progs.length > 1 ? 's' : ''}` : 'Single prints'}
          </span>
        </div>
        <div className="text-xs text-zinc-300">
          {progs.length
            ? `P${progs[0].cluster_id} (${progs[0].side}): ${progs[0].print_count} prints, ${fmtVol(progs[0].total_shares)} sh (${fmtMoney(progs[0].total_notional)}).`
            : 'Printed independently, not grouped into a 90s sweep cluster.'}
        </div>
      </div>

      {/* 4x2 Metrics Strip */}
      <div className="grid grid-cols-4 gap-x-2 gap-y-2.5 border-b border-zinc-800 px-4 py-3">
        <div>
          <div className="text-[10px] text-zinc-500">OEX Vol</div>
          <div className="font-mono text-xs font-semibold text-zinc-100 tabular-nums">
            {detail ? `${fmtVol(detail.oex_volume)}` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-zinc-500">Notional</div>
          <div className="font-mono text-xs font-semibold text-zinc-100 tabular-nums">
            {detail ? fmtMoney(detail.total_notional) : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-zinc-500">OEX %</div>
          <div className="font-mono text-xs font-semibold text-amber-400 tabular-nums">
            {detail ? `${detail.oex_pct.toFixed(1)}%` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-zinc-500">Prints</div>
          <div className="font-mono text-xs font-semibold text-zinc-100 tabular-nums">
            {detail ? detail.large_prints : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-zinc-500">Base / Z</div>
          <div className="font-mono text-xs font-semibold text-zinc-200 tabular-nums">
            {detail
              ? `${detail.baseline_oex_pct != null ? `${detail.baseline_oex_pct.toFixed(1)}%` : '—'} / ${detail.z_score != null ? `${detail.z_score.toFixed(2)}σ` : '—'}`
              : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-zinc-500">Programs</div>
          <div className="font-mono text-xs font-semibold text-zinc-200 tabular-nums">
            {progs.length ? `${progs.length} (${progs.reduce((a, p) => a + p.print_count, 0)})` : '0'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-zinc-500">Mid / Unk</div>
          <div className="font-mono text-xs font-semibold text-zinc-300 tabular-nums">
            {detail ? `${unkPct.toFixed(1)}%` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-zinc-500">Quotes</div>
          <div className="font-mono text-xs font-semibold text-zinc-300 tabular-nums">
            {detail ? detail.quotes_enriched.toLocaleString() : '—'}
          </div>
        </div>
      </div>

      {/* Classified Prints AG Grid */}
      <div className="relative flex-1 min-h-[280px]">
        {detail && detail.trades.length > 0 ? (
          <div className="h-[280px] lg:absolute lg:inset-0 lg:h-full w-full">
            <AgGridReact<ClassifiedPrint>
              theme={zincCompactGridTheme}
              rowData={detail.trades}
              columnDefs={printCols}
              defaultColDef={{ sortable: true, resizable: true, suppressMovable: true }}
              suppressCellFocus
            />
          </div>
        ) : (
          <div className="flex h-36 items-center justify-center px-4 text-center text-xs text-zinc-500">
            {loading
              ? 'Loading FINRA Facility D prints…'
              : 'No qualifying institutional FINRA (D) prints in this bucket.'}
          </div>
        )}
      </div>

      {/* Collapsible Methodology Footer */}
      <div className="border-t border-zinc-800 px-4 py-2">
        <button
          type="button"
          onClick={() => setLimitsOpen((o) => !o)}
          className="flex w-full items-center justify-between text-[11px] font-medium text-zinc-500 hover:text-zinc-300"
        >
          <span>Methodology &amp; limits</span>
          {limitsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        {limitsOpen && (
          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">
            Midpoint dark prints remain UNKNOWN (never forced). FINRA off-exchange trades can report late; anomalies reflect past volume, not price forecasts.
          </p>
        )}
      </div>
    </aside>
  );
}
