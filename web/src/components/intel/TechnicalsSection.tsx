import { useMemo, useState } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef } from 'ag-grid-community';
import { cn, fmtPrice, fmtSignedPct } from '../../lib/format';
import { stratumCompactGridTheme } from '../../lib/gridTheme';
import type { MovingAverageRow, OscillatorRow, TickerIntel } from '../../types';
import { EmptyNotice, SectionHeader, SignalBadge } from './SectionShell';

interface TechnicalsSectionProps {
  intel: TickerIntel | null;
}

type TechTab = 'oscillators' | 'mas' | 'pivots';

function polarToXY(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number) {
  const s = polarToXY(cx, cy, r, startDeg);
  const e = polarToXY(cx, cy, r, endDeg);
  return `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} A ${r} ${r} 0 0 1 ${e.x.toFixed(1)} ${e.y.toFixed(1)}`;
}

function SegmentedGauge({
  label,
  rating,
  scoreRatio,
  countsText,
}: {
  label: string;
  rating: string;
  scoreRatio: number;
  countsText: string;
}) {
  const clamped = Math.max(0, Math.min(1, scoreRatio));
  const needleDeg = -180 + clamped * 180;
  const cx = 80;
  const cy = 72;
  const tip = polarToXY(cx, cy, 44, needleDeg);

  // 5 arc segments across [-180, 0]
  const segments = [
    { start: -180, end: -146, color: '#f43f5e', active: clamped < 0.22 },
    { start: -142, end: -110, color: '#fb7185', active: clamped >= 0.22 && clamped < 0.42 },
    { start: -106, end: -74, color: '#94a3b8', active: clamped >= 0.42 && clamped <= 0.58 },
    { start: -70, end: -38, color: '#38bdf8', active: clamped > 0.58 && clamped <= 0.78 },
    { start: -34, end: 0, color: '#34d399', active: clamped > 0.78 },
  ];

  return (
    <div className="flex flex-col items-center justify-center bg-[#0b111b] p-4">
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</div>
      <svg viewBox="0 0 160 86" className="h-[78px] w-[160px]" aria-label={`${label} gauge`}>
        {segments.map((seg, i) => (
          <path
            key={i}
            d={describeArc(cx, cy, 52, seg.start, seg.end)}
            fill="none"
            stroke={seg.active ? seg.color : '#1e293b'}
            strokeWidth={seg.active ? 7 : 5}
            strokeLinecap="round"
          />
        ))}
        <line
          x1={cx}
          y1={cy}
          x2={tip.x.toFixed(1)}
          y2={tip.y.toFixed(1)}
          stroke="#e2e8f0"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <circle cx={cx} cy={cy} r="3.5" fill="#e2e8f0" />
        <text x={cx} y={cy - 10} textAnchor="middle" fill="#94a3b8" fontSize="10" fontFamily="JetBrains Mono, monospace">
          {Math.round(clamped * 100)}
        </text>
      </svg>
      <div className="mt-0.5">
        <SignalBadge value={rating} />
      </div>
      <div className="mt-1.5 font-mono text-[10px] text-slate-500 tabular-nums">{countsText}</div>
    </div>
  );
}

const fmtPivotPx = (v: number | null | undefined) => (v != null && Number.isFinite(v) ? fmtPrice(v) : '—');

export function TechnicalsSection({ intel }: TechnicalsSectionProps) {
  const [tab, setTab] = useState<TechTab>('oscillators');
  const tech = intel?.technicals ?? {};
  const spot = intel?.spot_price ?? null;

  const oscRows = tech.oscillators ?? [];
  const maRows = tech.moving_averages ?? [];

  const oscCounts = tech.oscillators_counts ?? {};
  const maCounts = tech.moving_averages_counts ?? {};
  const oscRatio =
    (oscCounts.buy ?? 0) + (oscCounts.sell ?? 0) > 0
      ? (oscCounts.buy ?? 0) / ((oscCounts.buy ?? 0) + (oscCounts.sell ?? 0))
      : 0.5;
  const maRatio =
    (maCounts.buy ?? 0) + (maCounts.sell ?? 0) > 0
      ? (maCounts.buy ?? 0) / ((maCounts.buy ?? 0) + (maCounts.sell ?? 0))
      : 0.5;

  const pivotEntries = useMemo(() => {
    const p = tech.pivots ?? {};
    return (['classic', 'fibonacci', 'camarilla', 'woodie'] as const)
      .filter((k) => Boolean(p[k]))
      .map((sys) => ({ system: sys.toUpperCase(), ...p[sys] }));
  }, [tech.pivots]);

  const oscCols = useMemo<ColDef<OscillatorRow>[]>(
    () => [
      { headerName: 'Oscillator', field: 'name', width: 175, cellClass: 'font-sans font-medium text-slate-100' },
      { headerName: 'Period', field: 'period', width: 95, cellClass: 'text-slate-400' },
      {
        headerName: 'Value',
        field: 'value',
        width: 95,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? Number(p.value).toFixed(2) : '—'),
        cellClass: 'text-slate-200',
      },
      {
        headerName: 'Signal',
        field: 'signal',
        width: 115,
        cellRenderer: (p: { value?: string }) => <SignalBadge value={p.value} />,
      },
      {
        headerName: 'Quantitative Interpretation',
        field: 'interpretation',
        flex: 1,
        minWidth: 180,
        cellClass: 'font-sans text-slate-400 text-[11px]',
      },
    ],
    []
  );

  const maCols = useMemo<ColDef<MovingAverageRow>[]>(
    () => [
      {
        headerName: 'Moving Average',
        width: 155,
        valueGetter: (p) => (p.data ? `${p.data.type} ${p.data.period}` : ''),
        cellClass: 'font-sans font-medium text-slate-100',
      },
      {
        headerName: 'Period',
        field: 'period',
        width: 90,
        valueFormatter: (p) => (p.value != null ? `${p.value}d` : '—'),
        cellClass: 'text-slate-400',
      },
      {
        headerName: 'Level',
        field: 'value',
        width: 110,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? fmtPrice(Number(p.value)) : '—'),
        cellClass: 'text-slate-200',
      },
      {
        headerName: 'Spot Spread',
        field: 'distance_pct',
        width: 215,
        cellRenderer: (p: { data?: MovingAverageRow }) => {
          const r = p.data;
          if (!r) return null;
          const isAbove = r.distance >= 0;
          const barW = Math.max(6, Math.min(100, Math.abs(r.distance_pct) * 4));
          return (
            <div className="flex h-full items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-900">
                <div
                  className={isAbove ? 'h-full bg-emerald-500' : 'h-full bg-rose-500'}
                  style={{ width: `${barW}%` }}
                />
              </div>
              <span className={isAbove ? 'text-emerald-400' : 'text-rose-400'}>
                {isAbove ? '+' : ''}
                ${r.distance.toFixed(2)} ({fmtSignedPct(r.distance_pct, 2)})
              </span>
            </div>
          );
        },
      },
      {
        headerName: 'Signal',
        field: 'signal',
        flex: 1,
        minWidth: 115,
        cellRenderer: (p: { value?: string }) => <SignalBadge value={p.value} />,
      },
    ],
    []
  );

  const classicPivot = tech.pivots?.classic;

  return (
    <section id="sec-technicals" className="border-b border-slate-800/80 bg-[#0b111b]">
      <SectionHeader
        num="04"
        title="Technicals, Oscillators & Pivot Points"
        badge={tech.summary_rating || 'QUANTITATIVE'}
      />

      {/* 3 Segmented Gauges */}
      <div className="grid grid-cols-1 gap-px border-b border-slate-800/80 bg-slate-800/60 md:grid-cols-3">
        <SegmentedGauge
          label="Overall Summary"
          rating={tech.summary_rating || 'NEUTRAL'}
          scoreRatio={tech.summary_score ?? 0.5}
          countsText={`Composite index ${((tech.summary_score ?? 0.5) * 100).toFixed(0)}/100`}
        />
        <SegmentedGauge
          label="Oscillators"
          rating={tech.oscillators_rating || 'NEUTRAL'}
          scoreRatio={oscRatio}
          countsText={`Buy ${oscCounts.buy ?? 0} · Neutral ${oscCounts.neutral ?? 0} · Sell ${oscCounts.sell ?? 0}`}
        />
        <SegmentedGauge
          label="Moving Averages"
          rating={tech.moving_averages_rating || 'NEUTRAL'}
          scoreRatio={maRatio}
          countsText={`Buy ${maCounts.buy ?? 0} · Sell ${maCounts.sell ?? 0}`}
        />
      </div>

      {/* Sub-Tabs Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#090e17] px-4 py-2">
        <div className="inline-flex rounded-full border border-slate-800/90 bg-[#070b11] p-0.5 text-[11px]">
          {(
            [
              ['oscillators', `Oscillators (${oscRows.length})`],
              ['mas', `Moving Averages (${maRows.length})`],
              ['pivots', `Pivot Points (${pivotEntries.length})`],
            ] as Array<[TechTab, string]>
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={cn(
                'rounded-full px-3 py-1 font-medium transition-colors',
                tab === k ? 'bg-[#131d2d] text-sky-200 shadow-sm' : 'text-slate-400 hover:text-slate-200'
              )}
            >
              {lbl}
            </button>
          ))}
        </div>
        <span className="font-mono text-[10px] text-slate-500">Computed from daily OHLCV history</span>
      </div>

      {tab === 'oscillators' &&
        (oscRows.length ? (
          <AgGridReact<OscillatorRow>
            theme={stratumCompactGridTheme}
            rowData={oscRows}
            columnDefs={oscCols}
            defaultColDef={{ sortable: true, resizable: true, suppressMovable: true }}
            domLayout="autoHeight"
            suppressCellFocus
          />
        ) : (
          <div className="p-4">
            <EmptyNotice text="No daily history cached to compute oscillators." />
          </div>
        ))}

      {tab === 'mas' &&
        (maRows.length ? (
          <AgGridReact<MovingAverageRow>
            theme={stratumCompactGridTheme}
            rowData={maRows}
            columnDefs={maCols}
            defaultColDef={{ sortable: true, resizable: true, suppressMovable: true }}
            domLayout="autoHeight"
            suppressCellFocus
          />
        ) : (
          <div className="p-4">
            <EmptyNotice text="No daily history cached to compute moving averages." />
          </div>
        ))}

      {tab === 'pivots' && (
        <div className="bg-[#0b111b] p-4">
          {classicPivot && spot != null && (
            <div className="mb-3 flex flex-wrap items-center gap-3 border-b border-slate-800/70 pb-2.5 font-mono text-[11px] tabular-nums">
              <span className="text-slate-500">CLASSIC PROXIMITY:</span>
              <span className="text-rose-400">S1 {fmtPivotPx(classicPivot.s1)}</span>
              <span className="text-slate-300">Pivot {fmtPivotPx(classicPivot.pivot)}</span>
              <span className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-amber-300">
                Spot {fmtPrice(spot)}
              </span>
              <span className="text-emerald-400">R1 {fmtPivotPx(classicPivot.r1)}</span>
            </div>
          )}

          {pivotEntries.length === 0 ? (
            <EmptyNotice text="Pivot point levels unavailable without daily bars." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-2 pr-3 text-left">System</th>
                    <th className="py-2 px-3 text-right">S3</th>
                    <th className="py-2 px-3 text-right">S2</th>
                    <th className="py-2 px-3 text-right">S1</th>
                    <th className="py-2 px-3 text-right text-sky-300">Pivot</th>
                    <th className="py-2 px-3 text-right">R1</th>
                    <th className="py-2 px-3 text-right">R2</th>
                    <th className="py-2 pl-3 text-right">R3</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                  {pivotEntries.map((row) => (
                    <tr key={row.system} className="transition-colors hover:bg-[#111927]">
                      <td className="py-2 pr-3 font-sans font-semibold text-slate-200">{row.system}</td>
                      <td className="py-2 px-3 text-right text-rose-400">{fmtPivotPx(row.s3)}</td>
                      <td className="py-2 px-3 text-right text-rose-400/80">{fmtPivotPx(row.s2)}</td>
                      <td className="py-2 px-3 text-right text-rose-300/80">{fmtPivotPx(row.s1)}</td>
                      <td className="py-2 px-3 text-right font-bold text-slate-100">{fmtPivotPx(row.pivot)}</td>
                      <td className="py-2 px-3 text-right text-emerald-300/80">{fmtPivotPx(row.r1)}</td>
                      <td className="py-2 px-3 text-right text-emerald-400/80">{fmtPivotPx(row.r2)}</td>
                      <td className="py-2 pl-3 text-right text-emerald-400">{fmtPivotPx(row.r3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
