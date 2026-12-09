import { useMemo } from 'react';
import { Check } from 'lucide-react';
import { cn, deriveDarkPoolLevels, fmtMoney, fmtSignedDollar, fmtVol } from '../../lib/format';
import type { CandleBucket, TickerIntel } from '../../types';
import { EmptyNotice, SectionHeader, SignalBadge } from './SectionShell';

interface DarkPoolSectionProps {
  intel: TickerIntel | null;
  candles: CandleBucket[];
}

function FlowDonut({
  oexPct,
  buyPct,
  sellPct,
  unkPct,
}: {
  oexPct: number | null | undefined;
  buyPct: number;
  sellPct: number;
  unkPct: number;
}) {
  const r = 36;
  const circ = 2 * Math.PI * r;
  const tot = Math.max(1, buyPct + sellPct + unkPct);
  const buyLen = (buyPct / tot) * circ;
  const sellLen = (sellPct / tot) * circ;
  const unkLen = Math.max(0, circ - buyLen - sellLen);

  return (
    <div className="relative h-24 w-24 shrink-0">
      <svg viewBox="0 0 92 92" className="h-24 w-24 -rotate-90">
        <circle cx="46" cy="46" r={r} fill="none" stroke="#111a29" strokeWidth="9" />
        <circle
          cx="46"
          cy="46"
          r={r}
          fill="none"
          stroke="#22c55e"
          strokeWidth="9"
          strokeDasharray={`${buyLen} ${circ}`}
          strokeDashoffset={0}
        />
        <circle
          cx="46"
          cy="46"
          r={r}
          fill="none"
          stroke="#ef4444"
          strokeWidth="9"
          strokeDasharray={`${sellLen} ${circ}`}
          strokeDashoffset={-buyLen}
        />
        <circle
          cx="46"
          cy="46"
          r={r}
          fill="none"
          stroke="#475569"
          strokeWidth="9"
          strokeDasharray={`${unkLen} ${circ}`}
          strokeDashoffset={-(buyLen + sellLen)}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono text-sm font-bold text-white tabular-nums">
          {oexPct != null ? `${oexPct.toFixed(1)}%` : '—'}
        </span>
        <span className="font-mono text-[9px] uppercase text-slate-400">OEX %</span>
      </div>
    </div>
  );
}

const REGIME_STYLES: Record<string, string> = {
  BULLISH_ABSORPTION: 'text-emerald-300 border-emerald-500/35 bg-emerald-500/12',
  MOMENTUM_ACCUMULATION: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10',
  BEARISH_DISTRIBUTION: 'text-red-300 border-red-500/35 bg-red-500/12',
  MOMENTUM_DISTRIBUTION: 'text-red-300 border-red-500/30 bg-red-500/10',
  SHORT_HEDGING_DOMINANCE: 'text-amber-300 border-amber-500/35 bg-amber-500/12',
  BALANCED_FLOW: 'text-slate-400 border-slate-700 bg-slate-900',
};

export function DarkPoolSection({ intel, candles }: DarkPoolSectionProps) {
  const dp = intel?.darkpool_footprint ?? {};
  const finraShort = intel?.finra_short_volume ?? dp.finra_short_volume;
  const breakdown = dp.flow_breakdown ?? {};
  const levels = useMemo(() => deriveDarkPoolLevels(dp.top_levels, candles), [dp.top_levels, candles]);
  const sortedByPrice = useMemo(() => [...levels].sort((a, b) => b.price - a.price), [levels]);
  const pocPrice = levels[0]?.price;
  const maxVol = Math.max(...levels.map((l) => l.oex_volume || 0), 1);

  const bPct = Number(dp.buy_pct ?? 0);
  const sPct = Number(dp.sell_pct ?? 0);
  const uPct =
    bPct + sPct > 0 || dp.unknown_pct
      ? Number(dp.unknown_pct ?? Math.max(0, 100 - bPct - sPct))
      : 100;

  const netBiasText =
    dp.net_side === 'BUY'
      ? 'ACCUMULATION'
      : dp.net_side === 'SELL'
        ? 'DISTRIBUTION'
        : dp.net_side === 'MIXED'
          ? 'TWO-SIDED'
          : 'NEUTRAL';

  const regime = dp.absorption_signal || 'BALANCED_FLOW';
  const regimeLabel = regime.replace(/_/g, ' ');
  const regimeCls = REGIME_STYLES[regime] || REGIME_STYLES.BALANCED_FLOW;

  const shortHist = finraShort?.history ?? [];
  const shortPct = finraShort?.short_vol_pct;

  return (
    <section id="sec-darkpool" className="border-b border-slate-800/80 bg-[#0b111b]">
      <SectionHeader
        num="02"
        title="Dark Pool Footprint & RegSHO Short Flow"
        badge="FINRA D · REGSHO"
        rightSlot={
          <div className="flex items-center gap-2">
            <span className={cn('rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold', regimeCls)}>
              {regimeLabel}
            </span>
            {pocPrice != null && (
              <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                POC ${pocPrice.toFixed(2)}
              </span>
            )}
          </div>
        }
      />

      {/* Top Row: Flow Classification Donut + 4 Metrics */}
      <div className="grid grid-cols-1 gap-px border-b border-slate-800/80 bg-slate-800/70 lg:grid-cols-12">
        <div className="flex items-center gap-5 bg-[#0b111b] p-4 lg:col-span-5">
          <FlowDonut oexPct={dp.oex_pct_session} buyPct={bPct} sellPct={sPct} unkPct={uPct} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Directional Split
              </span>
              <span
                className={cn(
                  'font-mono text-[10px] font-semibold',
                  dp.net_side === 'BUY'
                    ? 'text-emerald-400'
                    : dp.net_side === 'SELL'
                      ? 'text-red-400'
                      : 'text-slate-400'
                )}
              >
                {netBiasText}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-2 text-slate-200">
                <span className="h-2 w-2 rounded-xs bg-emerald-500" />
                Institutional Buy
              </span>
              <span className="font-mono font-semibold text-white tabular-nums">{bPct.toFixed(1)}%</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-2 text-slate-200">
                <span className="h-2 w-2 rounded-xs bg-red-500" />
                Institutional Sell
              </span>
              <span className="font-mono font-semibold text-white tabular-nums">{sPct.toFixed(1)}%</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-2 text-slate-400">
                <span className="h-2 w-2 rounded-xs bg-slate-600" />
                Midpoint / Cross
              </span>
              <span className="font-mono text-slate-400 tabular-nums">{uPct.toFixed(1)}%</span>
            </div>
          </div>
        </div>

        {/* 4 Metric Tiles */}
        <div className="grid grid-cols-2 gap-px bg-slate-800/70 lg:col-span-7 sm:grid-cols-4">
          <div className="bg-[#0b111b] p-4">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Session OEX Vol</div>
            <div className="mt-1.5 font-mono text-lg font-bold text-amber-300 tabular-nums">
              {fmtVol(dp.oex_volume_session)}
            </div>
            <div className="mt-1 font-mono text-[10px] text-slate-400">
              {breakdown.oddlot_oex_vol ? `+${fmtVol(breakdown.oddlot_oex_vol)} oddlot` : 'FINRA D shares'}
            </div>
          </div>

          <div className="bg-[#0b111b] p-4">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Net DP $ Delta</div>
            <div
              className={cn(
                'mt-1.5 font-mono text-lg font-bold tabular-nums',
                (dp.net_delta_dollars ?? dp.net_delta_shares ?? 0) > 0
                  ? 'text-emerald-400'
                  : (dp.net_delta_dollars ?? dp.net_delta_shares ?? 0) < 0
                    ? 'text-red-400'
                    : 'text-white'
              )}
            >
              {fmtSignedDollar(dp.net_delta_dollars)}
            </div>
            <div className="mt-1 font-mono text-[10px] text-slate-400">
              {dp.net_delta_shares != null && dp.net_delta_shares !== 0
                ? `${dp.net_delta_shares > 0 ? '+' : ''}${fmtVol(dp.net_delta_shares)} sh`
                : 'Buy − Sell notional'}
            </div>
          </div>

          <div className="bg-[#0b111b] p-4">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">FINRA Short Ratio</div>
            <div
              className={cn(
                'mt-1.5 font-mono text-lg font-bold tabular-nums',
                shortPct != null && shortPct >= 55 ? 'text-amber-300' : 'text-sky-300'
              )}
            >
              {shortPct != null ? `${shortPct.toFixed(1)}%` : '—'}
            </div>
            <div className="mt-1 font-mono text-[10px] text-slate-400">
              {finraShort?.avg_5d_short_pct != null
                ? `5D avg ${finraShort.avg_5d_short_pct.toFixed(1)}%`
                : 'TRF RegSHO daily'}
            </div>
          </div>

          <div className="bg-[#0b111b] p-4">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Sub-Type Mix</div>
            <div className="mt-1.5 font-mono text-lg font-bold text-white tabular-nums">
              {breakdown.iso_count ?? 0} <span className="text-xs font-normal text-indigo-300">ISO</span>
            </div>
            <div className="mt-1 font-mono text-[10px] text-slate-400">
              {breakdown.retail_subpenny_count ?? 0} retail · {dp.days_sampled || 1}d nodes
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Split: Volume by Price + RegSHO Short Spark Bars | Execution Clusters Matrix */}
      <div className="grid grid-cols-1 gap-px bg-slate-800/70 lg:grid-cols-12">
        <div className="flex flex-col justify-between bg-[#0b111b] p-4 lg:col-span-5">
          <div>
            <div className="mb-3 flex items-center justify-between text-[11px]">
              <span className="font-semibold uppercase tracking-wider text-slate-400">
                Volume by Price Node ({dp.days_sampled ? `${dp.days_sampled}D` : 'Session'})
              </span>
              <span className="font-mono text-slate-500">FINRA/Nasdaq TRF</span>
            </div>

            {sortedByPrice.length === 0 ? (
              <EmptyNotice text="No FINRA D price clusters cached for this session." />
            ) : (
              <div className="space-y-2">
                {sortedByPrice.map((lvl) => {
                  const isPoc = lvl.price === pocPrice;
                  const widthPct = Math.max(8, Math.round((lvl.oex_volume / maxVol) * 100));
                  return (
                    <div
                      key={lvl.price}
                      className="grid grid-cols-[60px_1fr_72px] items-center gap-2.5 font-mono text-[11px] tabular-nums"
                    >
                      <span className={cn('text-right', isPoc ? 'font-bold text-amber-300' : 'text-slate-400')}>
                        ${lvl.price.toFixed(2)}
                      </span>
                      <div className="relative flex h-3.5 items-center bg-[#070b11]">
                        <div className="pointer-events-none absolute inset-y-0 left-1/4 w-px bg-slate-800/70" />
                        <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-slate-800/70" />
                        <div className="pointer-events-none absolute inset-y-0 left-3/4 w-px bg-slate-800/70" />
                        <div
                          className={cn(
                            'relative z-10 h-2.5 rounded-[2px] transition-all',
                            isPoc
                              ? 'bg-gradient-to-r from-indigo-500 via-sky-400 to-amber-300'
                              : 'bg-indigo-500/70'
                          )}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                      <span className="text-right text-slate-200">{fmtVol(lvl.oex_volume)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {shortHist.length > 0 && (
            <div className="mt-5 border-t border-slate-800/70 pt-3">
              <div className="mb-2 flex items-center justify-between text-[10px]">
                <span className="font-semibold uppercase tracking-wider text-slate-400">
                  Daily TRF Short Ratio %
                </span>
                <span className="font-mono text-slate-500">
                  Exempt {fmtVol(finraShort?.short_exempt_volume)} sh
                </span>
              </div>
              <div className="flex h-16 items-end gap-2 border-b border-slate-800 px-1 pb-1">
                {shortHist.slice(-7).map((row) => {
                  const h = Math.max(8, Math.min(48, Math.round((row.short_vol_pct / 80) * 48)));
                  const isHigh = row.short_vol_pct >= 55;
                  return (
                    <div
                      key={row.trade_date}
                      title={`${row.trade_date}: ${row.short_vol_pct}% short (${fmtVol(row.short_volume)} / ${fmtVol(row.total_volume)} sh)`}
                      className="flex flex-1 flex-col items-center justify-end"
                    >
                      <span className="mb-1 font-mono text-[9px] text-slate-400 tabular-nums">
                        {Math.round(row.short_vol_pct)}
                      </span>
                      <div
                        className={cn(
                          'w-full max-w-[18px] rounded-t-[2px]',
                          isHigh ? 'bg-sky-400' : 'bg-indigo-500/55'
                        )}
                        style={{ height: `${h}px` }}
                      />
                      <span className="mt-1 font-mono text-[8px] text-slate-500">
                        {row.trade_date.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-4 space-y-1 border-t border-slate-800/70 pt-3 text-[11px] text-slate-400">
            <div className="flex items-center gap-2">
              <Check className="h-3 w-3 shrink-0 text-sky-400" />
              <span>Multi-day time-decayed TRF clusters (POC marks highest-conviction node).</span>
            </div>
            <div className="flex items-center gap-2">
              <Check className="h-3 w-3 shrink-0 text-sky-400" />
              <span>Retail sub-penny fills separated from institutional absorption delta.</span>
            </div>
          </div>
        </div>

        <div className="bg-[#0b111b] p-4 lg:col-span-7">
          <div className="mb-2 flex items-center justify-between text-[11px]">
            <span className="font-semibold uppercase tracking-wider text-slate-400">
              Execution Clusters Matrix
            </span>
            <span className="font-mono text-slate-500">{levels.length} clusters</span>
          </div>
          {levels.length === 0 ? (
            <EmptyNotice text="Waiting for FINRA Facility D print aggregation…" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-2 pr-3 text-left">Price Node</th>
                    <th className="py-2 px-3 text-right">DP Vol</th>
                    <th className="py-2 px-3 text-right">Notional</th>
                    <th className="py-2 px-3 text-right">Share %</th>
                    <th className="py-2 px-3 text-left">Side</th>
                    <th className="py-2 pl-3 text-left">Role</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50 font-mono tabular-nums">
                  {levels.map((lvl) => {
                    const isPoc = lvl.price === pocPrice;
                    const role = isPoc
                      ? 'Primary POC Anchor'
                      : lvl.side === 'BUY'
                        ? 'Support Accumulation'
                        : lvl.side === 'SELL'
                          ? 'Resistance Distribution'
                          : 'Balanced Pivot';
                    return (
                      <tr key={lvl.price} className="hover:bg-[#101827] transition-colors">
                        <td className={cn('py-2 pr-3 font-semibold', isPoc ? 'text-amber-300' : 'text-white')}>
                          ${lvl.price.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-200">{fmtVol(lvl.oex_volume)}</td>
                        <td className="py-2 px-3 text-right text-slate-200">{fmtMoney(lvl.notional)}</td>
                        <td className="py-2 px-3 text-right text-sky-300">{lvl.share_pct.toFixed(1)}%</td>
                        <td className="py-2 px-3">
                          <SignalBadge value={lvl.side} />
                        </td>
                        <td className="py-2 pl-3 font-sans text-[11px] text-slate-400">{role}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
