import { useMemo } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef } from 'ag-grid-community';
import { cn, fmtMoney } from '../../lib/format';
import { stratumCompactGridTheme } from '../../lib/gridTheme';
import type { EarningsQuarterRow, TickerIntel } from '../../types';
import { EmptyNotice, SectionHeader } from './SectionShell';

interface EarningsFinancialsProps {
  intel: TickerIntel | null;
}

function EpsBarsSvg({ rows }: { rows: EarningsQuarterRow[] }) {
  const list = [...rows].reverse().slice(-8);
  const vals = list.flatMap((r) => [r.eps_est ?? 0, r.eps_actual ?? 0]).map((v) => Math.abs(v));
  const maxVal = Math.max(...vals, 0.1);

  return (
    <div className="bg-[#0b111b] p-4">
      <div className="mb-3 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        <span>Quarterly EPS Consensus Trajectory</span>
        <div className="flex items-center gap-3 font-mono text-[10px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-indigo-400/70" />
            Est
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-emerald-400" />
            Actual
          </span>
        </div>
      </div>

      {list.length === 0 ? (
        <EmptyNotice text="No quarterly EPS forecast bars available." />
      ) : (
        <div className="flex h-36 items-end justify-between gap-2 border-b border-slate-800/80 px-1 pt-4 pb-1">
          {list.map((q, idx) => {
            const est = q.eps_est ?? 0;
            const act = q.eps_actual;
            const estH = Math.max(6, Math.round((Math.abs(est) / maxVal) * 86));
            const actH = act != null ? Math.max(6, Math.round((Math.abs(act) / maxVal) * 86)) : 0;
            const beat = act != null ? (q.eps_est != null ? act >= q.eps_est : act >= 0) : true;

            return (
              <div
                key={`${q.fiscal_quarter}-${q.report_date}-${idx}`}
                className="flex flex-1 flex-col items-center justify-end"
              >
                <div className="mb-1 font-mono text-[9px] text-slate-300 tabular-nums">
                  {act != null ? `$${act.toFixed(2)}` : est !== 0 ? `$${est.toFixed(2)}` : '—'}
                </div>
                <div className="flex items-end gap-1">
                  <div
                    className="w-3 rounded-t-[2px] border border-indigo-400/30 bg-indigo-500/45"
                    style={{ height: `${estH}px` }}
                    title={`Est: $${est.toFixed(2)}`}
                  />
                  {act != null && (
                    <div
                      className={cn(
                        'w-3 rounded-t-[2px]',
                        beat ? 'bg-emerald-500' : 'bg-rose-500'
                      )}
                      style={{ height: `${actH}px` }}
                      title={`Actual: $${act.toFixed(2)}`}
                    />
                  )}
                </div>
                <div className="mt-1.5 max-w-[54px] truncate font-mono text-[9px] text-slate-500">
                  {q.fiscal_quarter}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function EarningsFinancialsSection({ intel }: EarningsFinancialsProps) {
  const earn = intel?.earnings ?? {};
  const history = intel?.earnings_history ?? [];
  const fin = intel?.financials ?? {};

  const earnCols = useMemo<ColDef<EarningsQuarterRow>[]>(
    () => [
      { headerName: 'Quarter', field: 'fiscal_quarter', flex: 1, minWidth: 110, cellClass: 'font-medium text-slate-100' },
      { headerName: 'Period End', field: 'report_date', width: 120, cellClass: 'text-slate-400' },
      {
        headerName: 'EPS Est',
        field: 'eps_est',
        width: 100,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? `$${Number(p.value).toFixed(2)}` : '—'),
        cellClass: 'text-slate-300',
      },
      {
        headerName: 'Reported',
        field: 'eps_actual',
        width: 105,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value != null ? `$${Number(p.value).toFixed(2)}` : 'Pending'),
        cellStyle: (p) => {
          const est = p.data?.eps_est;
          const act = p.data?.eps_actual;
          if (act == null || est == null) return { color: '#64748b', fontWeight: 400 };
          return { color: act >= est ? '#34d399' : '#fb7185', fontWeight: 600 };
        },
      },
      {
        headerName: 'Analysts',
        field: 'no_of_estimates',
        width: 90,
        type: 'rightAligned',
        valueFormatter: (p) => (p.value ? String(p.value) : '—'),
        cellClass: 'text-slate-500',
      },
    ],
    []
  );

  const totalRev = fin.total_revenue && fin.total_revenue > 0 ? fin.total_revenue : null;
  const incomeItems = [
    { label: 'Total Revenue', short: 'Rev', val: fin.total_revenue, tone: 'bg-sky-400' },
    { label: 'Gross Profit', short: 'Gross', val: fin.gross_profit, tone: 'bg-indigo-400' },
    { label: 'Operating Income', short: 'OpInc', val: fin.operating_income, tone: 'bg-emerald-400/85' },
    { label: 'Net Income', short: 'Net', val: fin.net_income, tone: 'bg-emerald-500' },
  ];

  const marginItems = [
    { label: 'Gross Profit Margin', pct: fin.gross_margin_pct },
    { label: 'Operating Margin', pct: fin.operating_margin_pct },
    { label: 'Net Profit Margin', pct: fin.net_margin_pct },
  ];

  return (
    <>
      {/* SECTION 05: EARNINGS & ESTIMATES */}
      <section id="sec-earnings" className="border-b border-slate-800/80 bg-[#0b111b]">
        <SectionHeader num="05" title="Earnings & Consensus Estimates" badge="NASDAQ" />

        <div className="grid grid-cols-1 gap-px border-b border-slate-800/80 bg-slate-800/60 sm:grid-cols-3">
          <div className="bg-[#0b111b] px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Upcoming / Fiscal End</div>
            <div className="mt-1 font-mono text-base font-semibold text-slate-100">{earn.date || 'Upcoming'}</div>
          </div>
          <div className="bg-[#0b111b] px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Consensus EPS Estimate</div>
            <div className="mt-1 font-mono text-base font-semibold text-sky-300 tabular-nums">
              {earn.consensus_eps_estimate != null ? `$${earn.consensus_eps_estimate.toFixed(2)}` : '—'}
            </div>
          </div>
          <div className="bg-[#0b111b] px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Consensus Revenue Estimate</div>
            <div className="mt-1 font-mono text-base font-semibold text-slate-100 tabular-nums">
              {fmtMoney(earn.consensus_revenue_estimate)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-px bg-slate-800/60 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <EpsBarsSvg rows={history} />
          </div>

          <div className="bg-[#0b111b] lg:col-span-7">
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#090e17] px-4 py-2 text-[11px]">
              <span className="font-semibold uppercase tracking-wider text-slate-400">Quarterly Estimates History</span>
              <span className="font-mono text-slate-500">{history.length} periods</span>
            </div>
            {history.length === 0 ? (
              <div className="p-4">
                <EmptyNotice text="No historical quarterly forecast table available from Nasdaq." />
              </div>
            ) : (
              <AgGridReact<EarningsQuarterRow>
                theme={stratumCompactGridTheme}
                rowData={history}
                columnDefs={earnCols}
                defaultColDef={{ sortable: true, resizable: true, suppressMovable: true }}
                domLayout="autoHeight"
                suppressCellFocus
              />
            )}
          </div>
        </div>
      </section>

      {/* SECTION 06: FINANCIALS (TTM) */}
      <section id="sec-financials" className="border-b border-slate-800/80 bg-[#0b111b]">
        <SectionHeader num="06" title="Financials & Profitability (TTM)" badge="INCOME STATEMENT" />

        <div className="grid grid-cols-1 gap-px bg-slate-800/60 lg:grid-cols-12">
          {/* Vertical Waterfall Bars */}
          <div className="bg-[#0b111b] p-4 lg:col-span-5">
            <div className="mb-3 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Income Cascade (TTM)</span>
              <span className="font-mono text-slate-500">USD Scale</span>
            </div>
            <div className="flex h-40 items-end justify-around gap-4 border-b border-slate-800/80 px-3 pt-5 pb-1">
              {incomeItems.map((item) => {
                const ratio =
                  totalRev && item.val != null
                    ? Math.max(4, Math.min(100, Math.round((Math.abs(item.val) / totalRev) * 100)))
                    : 0;
                const neg = item.val != null && item.val < 0;
                return (
                  <div key={item.short} className="flex flex-1 flex-col items-center justify-end">
                    <div className="mb-1.5 font-mono text-[10px] font-semibold text-slate-200 tabular-nums">
                      {fmtMoney(item.val)}
                    </div>
                    <div
                      className={cn(
                        'w-8 rounded-t-[3px] transition-all',
                        neg ? 'bg-rose-500' : item.val != null ? item.tone : 'bg-slate-800'
                      )}
                      style={{ height: `${item.val != null ? Math.max(8, Math.round(ratio * 0.92)) : 6}px` }}
                    />
                    <div className="mt-1.5 font-mono text-[10px] text-slate-500">{item.short}</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Horizontal Breakdown + Margins */}
          <div className="grid grid-cols-1 gap-px bg-slate-800/60 sm:grid-cols-2 lg:col-span-7">
            <div className="bg-[#0b111b] p-4">
              <div className="mb-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Statement Totals
              </div>
              <div className="space-y-3">
                {incomeItems.map((item) => {
                  const pctOfRev = totalRev && item.val != null ? (item.val / totalRev) * 100 : null;
                  return (
                    <div
                      key={item.label}
                      className="flex items-center justify-between border-b border-slate-800/60 pb-2 text-xs last:border-b-0"
                    >
                      <div>
                        <div className="text-slate-300">{item.label}</div>
                        {pctOfRev != null && (
                          <div className="font-mono text-[10px] text-slate-500">{pctOfRev.toFixed(1)}% of rev</div>
                        )}
                      </div>
                      <span className="font-mono font-semibold text-slate-100 tabular-nums">{fmtMoney(item.val)}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-[#0b111b] p-4">
              <div className="mb-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Profitability Margins
              </div>
              <div className="space-y-3.5">
                {marginItems.map((m) => {
                  const pct = m.pct;
                  const width = pct != null ? Math.max(2, Math.min(100, Math.abs(pct))) : 0;
                  return (
                    <div key={m.label}>
                      <div className="mb-1 flex items-center justify-between text-xs">
                        <span className="text-slate-400">{m.label}</span>
                        <span
                          className={cn(
                            'font-mono font-semibold tabular-nums',
                            pct == null ? 'text-slate-500' : pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          )}
                        >
                          {pct != null ? `${pct.toFixed(2)}%` : '—'}
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-slate-900">
                        <div
                          className={cn(
                            'h-full rounded-full',
                            pct != null && pct < 0
                              ? 'bg-rose-500'
                              : 'bg-gradient-to-r from-indigo-500 to-sky-400'
                          )}
                          style={{ width: `${width}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
