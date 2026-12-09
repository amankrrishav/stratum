import { useMemo, useState } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef } from 'ag-grid-community';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { stratumCompactGridTheme } from '../lib/gridTheme';
import { cn, fmtBucketHeaderTs, fmtMoney, fmtPrice, fmtVol } from '../lib/format';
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
        cellClass: 'text-slate-300',
      },
      {
        headerName: 'Price',
        field: 'price',
        width: 74,
        type: 'rightAligned',
        valueFormatter: (p) => fmtPrice(p.value as number),
      },
      {
        headerName: 'Size',
        field: 'size',
        width: 70,
        type: 'rightAligned',
        valueFormatter: (p) => Math.round(Number(p.value || 0)).toLocaleString(),
        cellStyle: { color: '#7dd3fc' },
      },
      {
        headerName: 'EMO',
        field: 'emo_side',
        width: 50,
        valueFormatter: (p) => (p.value === 'UNKNOWN' ? 'UNK' : String(p.value || 'UNK')),
        cellStyle: (p) => ({
          color: p.value === 'BUY' ? '#4ade80' : p.value === 'SELL' ? '#f87171' : '#64748b',
          fontWeight: 600,
        }),
      },
      {
        headerName: 'LR',
        field: 'lr_side',
        width: 48,
        valueFormatter: (p) => (p.value === 'UNKNOWN' ? 'UNK' : String(p.value || 'UNK')),
        cellStyle: (p) => ({
          color: p.value === 'BUY' ? '#4ade80' : p.value === 'SELL' ? '#f87171' : '#64748b',
          fontWeight: 600,
        }),
      },
      {
        headerName: 'Tags',
        flex: 1,
        minWidth: 78,
        sortable: false,
        cellRenderer: (p: { data?: ClassifiedPrint }) => {
          const t = p.data;
          if (!t) return null;
          return (
            <div className="flex items-center gap-1 h-full">
              {t.iso && (
                <span className="rounded border border-indigo-400/35 bg-indigo-500/15 px-1 py-0.5 font-sans text-[9px] font-semibold text-indigo-300">
                  ISO
                </span>
              )}
              {t.stale && (
                <span className="rounded border border-amber-500/35 bg-amber-500/15 px-1 py-0.5 font-sans text-[9px] text-amber-300">
                  STALE
                </span>
              )}
              {t.late_report && (
                <span className="rounded border border-amber-500/35 bg-amber-500/15 px-1 py-0.5 font-sans text-[9px] text-amber-300">
                  LATE
                </span>
              )}
              {t.cluster_id != null && (
                <span className="rounded border border-slate-700 bg-slate-800/80 px-1 py-0.5 font-sans text-[9px] text-slate-300">
                  P{t.cluster_id}
                </span>
              )}
              {!t.iso && !t.stale && !t.late_report && t.cluster_id == null && (
                <span className="text-[10px] text-slate-500">{Math.round(t.conf * 100)}%</span>
              )}
            </div>
          );
        },
      },
    ],
    []
  );

  // Average NBBO spread range across matched prints in this bucket
  const nbboRange = useMemo(() => {
    const quoted = (detail?.trades ?? []).filter((t) => t.bid != null && t.ask != null && t.ask > t.bid);
    if (!quoted.length) return null;
    const avgBid = quoted.reduce((a, t) => a + Number(t.bid), 0) / quoted.length;
    const avgAsk = quoted.reduce((a, t) => a + Number(t.ask), 0) / quoted.length;
    const avgPx = quoted.reduce((a, t) => a + t.price, 0) / quoted.length;
    const pos = avgAsk > avgBid ? Math.max(4, Math.min(96, ((avgPx - avgBid) / (avgAsk - avgBid)) * 100)) : 50;
    return { avgBid, avgAsk, avgPx, pos, count: quoted.length };
  }, [detail]);

  if (collapsed) return null;

  const side = detail?.side || bucket?.side || 'UNKNOWN';
  const sideLabel =
    side === 'BUY' ? 'Buy side' : side === 'SELL' ? 'Sell side' : side === 'MIXED' ? 'Mixed flow' : 'Midpoint';
  const sideBadgeCls =
    side === 'BUY'
      ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
      : side === 'SELL'
        ? 'border-red-500/35 bg-red-500/12 text-red-300'
        : side === 'MIXED'
          ? 'border-amber-500/35 bg-amber-500/12 text-amber-300'
          : 'border-slate-700 bg-slate-800/70 text-slate-400';

  const buyPct = Number(detail?.buy_pct ?? bucket?.buy_pct ?? 0);
  const sellPct = Number(detail?.sell_pct ?? bucket?.sell_pct ?? 0);
  const unkPct = Number(detail?.unk_pct ?? bucket?.unk_pct ?? 0);
  const known = buyPct + sellPct;
  const markerPos = nbboRange ? nbboRange.pos : known > 0 ? Math.max(4, Math.min(96, (buyPct / known) * 100)) : 50;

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
        : '—';

  return (
    <aside
      aria-label="Bucket Print Inspector"
      className="flex w-full lg:w-[400px] lg:min-w-[400px] shrink-0 flex-col border-t lg:border-t-0 lg:border-l border-slate-800/80 bg-[#0b111b]"
    >
      {/* Header */}
      <div className="flex items-start justify-between border-b border-slate-800/80 bg-[#090e17] px-4 py-3">
        <div>
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-bold text-white">{detail?.symbol || symbol}</span>
            <span className="font-mono text-xs text-slate-400">
              {bucket ? `${fmtPrice(bucket.close)} · Vol ${fmtVol(bucket.volume)}` : '—'}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-slate-500">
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
          className="rounded-md p-1 text-slate-400 hover:bg-slate-800/70 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Hero Notional + NBBO / Directional Track (Screenshot 1 Detail Style) */}
      <div className="border-b border-slate-800/80 px-4 py-3.5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-400">Institutional fill · Lee-Ready + EMO</span>
          <div className="flex items-center gap-1">
            {isoCount > 0 && (
              <span className="rounded border border-indigo-400/35 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                Sweep ×{isoCount}
              </span>
            )}
            <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-semibold', sideBadgeCls)}>
              {sideLabel}
            </span>
            <span className="rounded border border-slate-800 bg-[#080d15] px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
              {conf}
            </span>
          </div>
        </div>

        <div className="mb-3 flex items-baseline gap-2.5">
          <span className="font-mono text-2xl font-bold tracking-tight text-white tabular-nums">
            {heroNotional}
          </span>
          {nbboRange && (
            <span className="font-mono text-xs font-medium text-sky-300 tabular-nums">
              avg {fmtPrice(nbboRange.avgPx)}
            </span>
          )}
        </div>

        {/* Hairline NBBO Spread / Buy-Sell Balance Slider */}
        <div className="mb-2 flex items-center gap-2.5 font-mono text-[11px] text-slate-400 tabular-nums">
          <span className={nbboRange ? 'text-slate-400' : 'text-emerald-400'}>
            {nbboRange ? `Bid ${fmtPrice(nbboRange.avgBid)}` : `Buy ${buyPct.toFixed(0)}%`}
          </span>
          <div className="relative h-0.5 flex-1 rounded bg-slate-800">
            <div
              className="h-0.5 rounded bg-gradient-to-r from-emerald-400 via-sky-400 to-red-400 opacity-75"
              style={{ width: '100%' }}
            />
            <div
              className="absolute top-1/2 h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow"
              style={{ left: `${markerPos.toFixed(1)}%` }}
            />
          </div>
          <span className={nbboRange ? 'text-slate-400' : 'text-red-400'}>
            {nbboRange ? `Ask ${fmtPrice(nbboRange.avgAsk)}` : `Sell ${sellPct.toFixed(0)}%`}
          </span>
        </div>

        <div className="text-[11px] text-slate-400">
          {loading
            ? 'Enriching NBBO quotes and classifying prints…'
            : detail
              ? `${detail.large_prints} institutional prints · Buy ${buyPct.toFixed(0)}% / Sell ${sellPct.toFixed(0)}% · ${unkPct.toFixed(0)}% midpoint`
              : 'Click any row in the flow grid or marker on the chart.'}
        </div>
      </div>

      {/* Diagnostic Question Cards (Screenshot 1 Right Pane) */}
      <div className="border-b border-slate-800/80 px-4 py-2.5">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs font-medium text-slate-400">BVC confirmation?</span>
          <span
            className={cn(
              'rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium',
              detail?.bvc_agrees === true
                ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                : detail?.bvc_agrees === false
                  ? 'border-amber-500/35 bg-amber-500/12 text-amber-300'
                  : 'border-slate-700 bg-[#080d15] text-slate-300'
            )}
          >
            {bvcStatus}
          </span>
        </div>
        <div className="text-xs text-slate-300">
          Bulk volume implies <strong className="text-white">{bvcText}</strong> · Stale &gt;{effStale}ms:{' '}
          <strong className="text-white">{detail?.stale_count ?? 0}</strong> · Late:{' '}
          <strong className="text-white">{detail?.late_count ?? 0}</strong>
        </div>
      </div>

      <div className="border-b border-slate-800/80 px-4 py-2.5">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs font-medium text-slate-400">Clustered sweep?</span>
          <span className="rounded border border-slate-700 bg-[#080d15] px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
            {progs.length ? `${progs.length} cluster${progs.length > 1 ? 's' : ''}` : 'Single prints'}
          </span>
        </div>
        <div className="text-xs text-slate-300">
          {progs.length
            ? `P${progs[0].cluster_id} (${progs[0].side}): ${progs[0].print_count} prints, ${fmtVol(progs[0].total_shares)} sh (${fmtMoney(progs[0].total_notional)}).`
            : 'Printed independently outside any 90s same-side program sequence.'}
        </div>
      </div>

      {/* 4x2 Hairline Telemetry Strip */}
      <div className="grid grid-cols-4 gap-x-2 gap-y-2.5 border-b border-slate-800/80 bg-[#090e17] px-4 py-3">
        <div>
          <div className="text-[10px] text-slate-500">OEX Vol</div>
          <div className="font-mono text-xs font-semibold text-white tabular-nums">
            {detail ? `${fmtVol(detail.oex_volume)}` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Notional</div>
          <div className="font-mono text-xs font-semibold text-white tabular-nums">
            {detail ? fmtMoney(detail.total_notional) : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">OEX %</div>
          <div className="font-mono text-xs font-semibold text-amber-300 tabular-nums">
            {detail ? `${detail.oex_pct.toFixed(1)}%` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Prints</div>
          <div className="font-mono text-xs font-semibold text-sky-300 tabular-nums">
            {detail ? detail.large_prints : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Base / Z</div>
          <div className="font-mono text-xs font-semibold text-slate-200 tabular-nums">
            {detail
              ? `${detail.baseline_oex_pct != null ? `${detail.baseline_oex_pct.toFixed(1)}%` : '—'} / ${detail.z_score != null ? `${detail.z_score.toFixed(2)}σ` : '—'}`
              : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Programs</div>
          <div className="font-mono text-xs font-semibold text-slate-200 tabular-nums">
            {progs.length ? `${progs.length} (${progs.reduce((a, p) => a + p.print_count, 0)})` : '0'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Mid / Unk</div>
          <div className="font-mono text-xs font-semibold text-slate-300 tabular-nums">
            {detail ? `${unkPct.toFixed(1)}%` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-500">Quotes</div>
          <div className="font-mono text-xs font-semibold text-slate-300 tabular-nums">
            {detail ? detail.quotes_enriched.toLocaleString() : '—'}
          </div>
        </div>
      </div>

      {/* Classified Prints AG Grid */}
      <div className="relative flex-1 min-h-[280px]">
        {detail && detail.trades.length > 0 ? (
          <div className="h-[280px] lg:absolute lg:inset-0 lg:h-full w-full">
            <AgGridReact<ClassifiedPrint>
              theme={stratumCompactGridTheme}
              rowData={detail.trades}
              columnDefs={printCols}
              defaultColDef={{ sortable: true, resizable: true, suppressMovable: true }}
              suppressCellFocus
            />
          </div>
        ) : (
          <div className="flex h-36 items-center justify-center px-4 text-center text-xs text-slate-500">
            {loading
              ? 'Loading FINRA Facility D prints…'
              : 'No qualifying institutional FINRA (D) prints in this bucket.'}
          </div>
        )}
      </div>

      {/* Collapsible Methodology Footer */}
      <div className="border-t border-slate-800/80 bg-[#090e17] px-4 py-2">
        <button
          type="button"
          onClick={() => setLimitsOpen((o) => !o)}
          className="flex w-full items-center justify-between text-[11px] font-medium text-slate-500 hover:text-slate-200"
        >
          <span>Methodology &amp; limits</span>
          {limitsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        {limitsOpen && (
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
            Midpoint dark prints remain UNKNOWN (never forced). FINRA off-exchange trades can report late; anomalies reflect past volume, not price forecasts.
          </p>
        )}
      </div>
    </aside>
  );
}
