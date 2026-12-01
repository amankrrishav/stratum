import { useMemo } from 'react';
import { Check } from 'lucide-react';
import { cn, deriveDarkPoolLevels, fmtMoney, fmtVol } from '../../lib/format';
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
        <circle cx="46" cy="46" r={r} fill="none" stroke="#18181b" strokeWidth="9" />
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
          stroke="#52525b"
          strokeWidth="9"
          strokeDasharray={`${unkLen} ${circ}`}
          strokeDashoffset={-(buyLen + sellLen)}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono text-sm font-bold text-zinc-100 tabular-nums">
          {oexPct != null ? `${oexPct.toFixed(1)}%` : '—'}
        </span>
        <span className="font-mono text-[9px] uppercase text-zinc-500">OEX %</span>
      </div>
    </div>
  );
}

export function DarkPoolSection({ intel, candles }: DarkPoolSectionProps) {
  const dp = intel?.darkpool_footprint ?? {};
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

  const flaggedCount = useMemo(() => candles.filter((c) => c.flagged).length, [candles]);
  const netBiasText =
    dp.net_side === 'BUY'
      ? 'BULLISH ACCUMULATION'
      : dp.net_side === 'SELL'
        ? 'BEARISH DISTRIBUTION'
        : dp.net_side === 'MIXED'
          ? 'BALANCED TWO-SIDED'
          : 'MIDPOINT / NEUTRAL';

  return (
    <section id="sec-darkpool" className="border-b border-zinc-800 bg-zinc-950">
      <SectionHeader
        num="02"
        title="Dark Pool Footprint & Execution Nodes"
        badge="FINRA FACILITY D"
        rightSlot={
          pocPrice != null ? (
            <span className="font-mono text-[10px] text-amber-400">POC ${pocPrice.toFixed(2)}</span>
          ) : undefined
        }
      />

      {/* Top Row: Flow Classification Donut + 4 Metrics */}
      <div className="grid grid-cols-1 gap-px border-b border-zinc-800 bg-zinc-800 lg:grid-cols-12">
        {/* Donut Card (Screenshot 4 style) */}
        <div className="flex items-center gap-5 bg-zinc-950 p-4 lg:col-span-5">
          <FlowDonut oexPct={dp.oex_pct_session} buyPct={bPct} sellPct={sPct} unkPct={uPct} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Directional Split
              </span>
              <span
                className={cn(
                  'font-mono text-[10px] font-semibold',
                  dp.net_side === 'BUY'
                    ? 'text-emerald-400'
                    : dp.net_side === 'SELL'
                      ? 'text-red-400'
                      : 'text-zinc-400'
                )}
              >
                {netBiasText}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-2 text-zinc-300">
                <span className="h-2 w-2 rounded-xs bg-emerald-500" />
                Institutional Buy
              </span>
              <span className="font-mono font-semibold text-zinc-100 tabular-nums">{bPct.toFixed(1)}%</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-2 text-zinc-300">
                <span className="h-2 w-2 rounded-xs bg-red-500" />
                Institutional Sell
              </span>
              <span className="font-mono font-semibold text-zinc-100 tabular-nums">{sPct.toFixed(1)}%</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-2 text-zinc-400">
                <span className="h-2 w-2 rounded-xs bg-zinc-600" />
                Midpoint / Cross
              </span>
              <span className="font-mono text-zinc-400 tabular-nums">{uPct.toFixed(1)}%</span>
            </div>
          </div>
        </div>

        {/* 4 Metric Tiles */}
        <div className="grid grid-cols-2 gap-px bg-zinc-800 lg:col-span-7 sm:grid-cols-4">
          <div className="bg-zinc-950 p-4">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">Session OEX Vol</div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-amber-400 tabular-nums">
              {fmtVol(dp.oex_volume_session)}
            </div>
            <div className="mt-1 font-mono text-[10px] text-zinc-500">FINRA D shares</div>
          </div>
          <div className="bg-zinc-950 p-4">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">Session Total</div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-zinc-100 tabular-nums">
              {fmtVol(dp.total_volume_session)}
            </div>
            <div className="mt-1 font-mono text-[10px] text-zinc-500">All US exchanges</div>
          </div>
          <div className="bg-zinc-950 p-4">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">20D Avg $ Vol</div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-zinc-100 tabular-nums">
              {fmtMoney(dp.adv_dollars_20d)}
            </div>
            <div className="mt-1 font-mono text-[10px] text-zinc-500">ADV scale baseline</div>
          </div>
          <div className="bg-zinc-950 p-4">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">Flagged Bars</div>
            <div className="mt-1.5 font-mono text-lg font-semibold text-zinc-100 tabular-nums">
              {flaggedCount}
            </div>
            <div className="mt-1 font-mono text-[10px] text-zinc-500">Active anomalies</div>
          </div>
        </div>
      </div>

      {/* Bottom Split: Screenshot-3 Volume by Price Histogram + Borderless Nodes Table */}
      <div className="grid grid-cols-1 gap-px bg-zinc-800 lg:grid-cols-12">
        <div className="bg-zinc-950 p-4 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between text-[11px]">
            <span className="font-semibold uppercase tracking-wider text-zinc-400">
              Volume by Price Node
            </span>
            <span className="font-mono text-zinc-500">FINRA/Nasdaq TRF</span>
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
                    className="grid grid-cols-[60px_1fr_92px] items-center gap-2.5 font-mono text-[11px] tabular-nums"
                  >
                    <span className={cn('text-right', isPoc ? 'font-bold text-amber-400' : 'text-zinc-400')}>
                      ${lvl.price.toFixed(2)}
                    </span>
                    <div className="relative flex h-3.5 items-center bg-zinc-900/70">
                      <div className="pointer-events-none absolute inset-y-0 left-1/4 w-px bg-zinc-800/80" />
                      <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-zinc-800/80" />
                      <div className="pointer-events-none absolute inset-y-0 left-3/4 w-px bg-zinc-800/80" />
                      <div
                        className={cn(
                          'relative z-10 h-2.5 rounded-[1px] transition-all',
                          isPoc ? 'bg-amber-400' : 'bg-zinc-500/80'
                        )}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                    <span className="text-right text-zinc-300">
                      {fmtVol(lvl.oex_volume)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="mt-4 space-y-1 border-t border-zinc-900 pt-3 text-[11px] text-zinc-500">
            <div className="flex items-center gap-2">
              <Check className="h-3 w-3 text-zinc-400 shrink-0" />
              <span>FINRA/Nasdaq TRF prints anchored by share volume per price cluster.</span>
            </div>
            <div className="flex items-center gap-2">
              <Check className="h-3 w-3 text-zinc-400 shrink-0" />
              <span>Point of Control (amber) marks heaviest off-exchange concentration.</span>
            </div>
          </div>
        </div>

        <div className="bg-zinc-950 p-4 lg:col-span-7">
          <div className="mb-2 flex items-center justify-between text-[11px]">
            <span className="font-semibold uppercase tracking-wider text-zinc-400">
              Execution Clusters Matrix
            </span>
            <span className="font-mono text-zinc-500">{levels.length} clusters</span>
          </div>
          {levels.length === 0 ? (
            <EmptyNotice text="Waiting for FINRA Facility D print aggregation…" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    <th className="py-2 pr-3 text-left">Price Node</th>
                    <th className="py-2 px-3 text-right">DP Vol</th>
                    <th className="py-2 px-3 text-right">Notional</th>
                    <th className="py-2 px-3 text-right">Share %</th>
                    <th className="py-2 px-3 text-left">Side</th>
                    <th className="py-2 pl-3 text-left">Role</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900 font-mono tabular-nums">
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
                      <tr key={lvl.price} className="hover:bg-zinc-900/50">
                        <td className={cn('py-2 pr-3 font-semibold', isPoc ? 'text-amber-400' : 'text-zinc-100')}>
                          ${lvl.price.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right text-zinc-200">{fmtVol(lvl.oex_volume)}</td>
                        <td className="py-2 px-3 text-right text-zinc-200">{fmtMoney(lvl.notional)}</td>
                        <td className="py-2 px-3 text-right text-zinc-400">{lvl.share_pct.toFixed(1)}%</td>
                        <td className="py-2 px-3">
                          <SignalBadge value={lvl.side} />
                        </td>
                        <td className="py-2 pl-3 font-sans text-[11px] text-zinc-400">{role}</td>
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
