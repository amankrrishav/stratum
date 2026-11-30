import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { cn, deriveDarkPoolLevels, fmtAge, fmtMoney, fmtPrice, fmtVol } from '../lib/format';
import type { CandleBucket, TickerIntel } from '../types';

interface TickerSnapshotProps {
  symbol: string;
  intel: TickerIntel | null;
  candles: CandleBucket[];
}

export function TickerSnapshot({ symbol, intel, candles }: TickerSnapshotProps) {
  const [techTab, setTechTab] = useState<'oscillators' | 'mas'>('oscillators');

  const spot = intel?.spot_price ?? null;
  const chg = intel?.change ?? null;
  const chgPct = intel?.change_pct ?? null;

  const val = intel?.key_stats?.valuation ?? {};
  const prof = intel?.key_stats?.profitability ?? {};
  const share = intel?.key_stats?.share_structure ?? {};
  const liq = intel?.key_stats?.trading_liquidity ?? {};
  const dp = intel?.darkpool_footprint ?? {};
  const tech = intel?.technicals ?? {};
  const analyst = intel?.analyst_ratings ?? {};
  const earn = intel?.earnings ?? {};
  const earnHist = intel?.earnings_history ?? [];
  const news = intel?.news ?? [];
  const facts = intel?.key_facts ?? [];

  const levels = deriveDarkPoolLevels(dp.top_levels, candles);
  const maxLvlVol = Math.max(...levels.map((l) => Number(l.oex_volume) || 0), 1);
  const sortedLevels = [...levels].sort((a, b) => b.price - a.price);

  const bPct = Number(dp.buy_pct ?? 0);
  const sPct = Number(dp.sell_pct ?? 0);
  const uPct = bPct + sPct > 0 || dp.unknown_pct ? Number(dp.unknown_pct ?? Math.max(0, 100 - bPct - sPct)) : 100;

  const buyCount = analyst.buy_count ?? 0;
  const holdCount = analyst.hold_count ?? 0;
  const sellCount = analyst.sell_count ?? 0;
  const totalRec = Math.max(1, buyCount + holdCount + sellCount);
  const avgPt = analyst.price_target_avg ?? 0;
  const upsidePct = avgPt > 0 && spot && spot > 0 ? ((avgPt - spot) / spot) * 100 : null;

  const dayPct = Number(liq.day_range_pct ?? 50);
  const w52Pct = Number(liq.w52_range_pct ?? 50);

  return (
    <div className="flex flex-col bg-zinc-950">
      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 px-5 py-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-zinc-50">{intel?.symbol || symbol}</h1>
            <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              {intel?.exchange || 'US'}
            </span>
          </div>
          <div className="mt-0.5 text-xs text-zinc-400">
            {intel?.name || symbol} · {intel?.sector || 'US Equity'} / {intel?.industry || 'Market'}
          </div>
        </div>

        <div className="text-right font-mono tabular-nums">
          <div className="text-xl font-semibold text-zinc-50">{fmtPrice(spot)}</div>
          {chg != null && chgPct != null ? (
            <div className={cn('text-xs', chg >= 0 ? 'text-emerald-400' : 'text-red-400')}>
              {chg >= 0 ? '+' : ''}
              {chg.toFixed(2)} ({chgPct >= 0 ? '+' : ''}
              {chgPct.toFixed(2)}%)
            </div>
          ) : (
            <div className="text-xs text-zinc-500">—</div>
          )}
        </div>
      </div>

      {/* 3-Panel Dense Bento Grid */}
      <div className="grid grid-cols-1 gap-px bg-zinc-800 xl:grid-cols-3">
        {/* PANEL 1: MARKET PROFILE & KEY FACTS */}
        <section className="flex flex-col bg-zinc-950 p-5">
          <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              1 · Market Profile &amp; Stats
            </h2>
            <span className="font-mono text-[10px] text-zinc-500">MICROSTRUCTURE</span>
          </div>

          {/* Range Bars */}
          <div className="mb-4 space-y-2.5">
            <div>
              <div className="mb-1 flex justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
                <span>Day L {fmtPrice(liq.day_low)}</span>
                <span>Day H {fmtPrice(liq.day_high)}</span>
              </div>
              <div className="relative h-1.5 rounded bg-zinc-900">
                <div className="h-full rounded bg-zinc-500" style={{ width: `${dayPct}%` }} />
                <div
                  className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-zinc-950 bg-zinc-100"
                  style={{ left: `${dayPct}%` }}
                />
              </div>
            </div>

            <div>
              <div className="mb-1 flex justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
                <span>52W L {fmtPrice(liq.w52_low)}</span>
                <span>52W H {fmtPrice(liq.w52_high)}</span>
              </div>
              <div className="relative h-1.5 rounded bg-zinc-900">
                <div className="h-full rounded bg-zinc-500" style={{ width: `${w52Pct}%` }} />
                <div
                  className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-zinc-950 bg-zinc-100"
                  style={{ left: `${w52Pct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Dense KV Table */}
          <div className="grid grid-cols-2 gap-x-5 gap-y-1.5 border-y border-zinc-800/80 py-3 text-xs">
            {[
              ['Market Cap', fmtMoney(val.market_cap)],
              ['P/E (TTM / Fwd)', `${val.pe_trailing ? `${val.pe_trailing.toFixed(1)}x` : '—'} / ${val.pe_forward ? `${val.pe_forward.toFixed(1)}x` : '—'}`],
              ['Gross / Net Mgn', `${prof.gross_margin_pct?.toFixed(1) ?? '—'}% / ${prof.net_margin_pct?.toFixed(1) ?? '—'}%`],
              ['Short % Float', share.short_percent_of_float != null ? `${share.short_percent_of_float.toFixed(2)}%` : '—'],
              ['Day Vol / 20D ADV', `${fmtVol(liq.day_volume)} / ${fmtVol(liq.adv_vol_20d)}`],
              ['RVOL / VWAP', `${liq.rvol != null ? `${liq.rvol.toFixed(2)}x` : '—'} / ${fmtPrice(liq.vwap)}`],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-2 py-0.5">
                <span className="text-zinc-500">{k}</span>
                <span className="font-mono font-medium text-zinc-200 tabular-nums">{v}</span>
              </div>
            ))}
          </div>

          {/* Synthesized Executive Facts */}
          <div className="mt-4 space-y-2.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Key Telemetry</div>
            {facts.length === 0 ? (
              <div className="text-xs text-zinc-600">Synthesizing live daily telemetry…</div>
            ) : (
              facts.map((f, i) => (
                <div key={i} className="border-b border-zinc-900 pb-2 last:border-b-0">
                  <div
                    className={cn(
                      'mb-0.5 font-mono text-[10px] font-semibold uppercase',
                      f.type === 'up' || f.type === 'bullish'
                        ? 'text-emerald-400'
                        : f.type === 'down' || f.type === 'dn' || f.type === 'bearish'
                          ? 'text-red-400'
                          : f.type === 'accent'
                            ? 'text-amber-400'
                            : 'text-zinc-400'
                    )}
                  >
                    {f.tag}
                  </div>
                  <div className="text-xs font-medium text-zinc-100">{f.headline}</div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">{f.detail}</div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* PANEL 2: DARK POOL FOOTPRINT & TECHNICALS */}
        <section className="flex flex-col bg-zinc-950 p-5">
          <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              2 · Dark Pool Clusters &amp; Technicals
            </h2>
            <span className="font-mono text-[10px] text-amber-400">
              {dp.oex_pct_session != null ? `${dp.oex_pct_session.toFixed(1)}% OEX` : 'FINRA D'}
            </span>
          </div>

          {/* Directional Flow Bar */}
          <div className="mb-4">
            <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
              <span>Flow Direction (LR + EMO + BVC)</span>
              <span className="font-mono text-zinc-200">{dp.net_side || 'UNKNOWN'}</span>
            </div>
            <div className="flex h-2 overflow-hidden rounded bg-zinc-900">
              <div className="bg-emerald-500" style={{ width: `${bPct}%` }} />
              <div className="bg-red-500" style={{ width: `${sPct}%` }} />
              <div className="bg-zinc-600" style={{ width: `${uPct}%` }} />
            </div>
            <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
              <span className="text-emerald-400">Buy {bPct.toFixed(0)}%</span>
              <span className="text-red-400">Sell {sPct.toFixed(0)}%</span>
              <span>Unk {uPct.toFixed(0)}%</span>
            </div>
          </div>

          {/* Volume-by-Price Horizontal Profile */}
          <div className="mb-4 border-y border-zinc-800/80 py-3">
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-medium text-zinc-400">Top FINRA D Execution Nodes</span>
              <span className="font-mono text-zinc-500">{fmtVol(dp.oex_volume_session)} sh</span>
            </div>
            {sortedLevels.length === 0 ? (
              <div className="text-xs text-zinc-600">No dark pool clusters cached yet.</div>
            ) : (
              <div className="space-y-1.5">
                {sortedLevels.map((lvl) => {
                  const isPoc = lvl.price === levels[0]?.price;
                  const pct = Math.max(8, Math.round((lvl.oex_volume / maxLvlVol) * 100));
                  return (
                    <div key={lvl.price} className="grid grid-cols-[56px_1fr_70px] items-center gap-2 font-mono text-[11px] tabular-nums">
                      <span className={cn('text-right', isPoc ? 'font-bold text-zinc-100' : 'text-zinc-400')}>
                        ${lvl.price.toFixed(2)}
                      </span>
                      <div className="h-2.5 bg-zinc-900 rounded-sm overflow-hidden">
                        <div
                          className={cn('h-full rounded-sm', isPoc ? 'bg-amber-400' : 'bg-zinc-600')}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-right text-zinc-400">{fmtVol(lvl.oex_volume)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Technicals Verdict + Compact Table */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium text-zinc-300">Technicals:</span>
                <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-100">
                  {tech.summary_rating || 'NEUTRAL'}
                </span>
              </div>
              <div className="flex rounded border border-zinc-800 bg-zinc-900 p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setTechTab('oscillators')}
                  className={cn('rounded-sm px-2 py-0.5', techTab === 'oscillators' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500')}
                >
                  Oscillators
                </button>
                <button
                  type="button"
                  onClick={() => setTechTab('mas')}
                  className={cn('rounded-sm px-2 py-0.5', techTab === 'mas' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500')}
                >
                  MAs
                </button>
              </div>
            </div>

            <div className="max-h-56 overflow-y-auto border border-zinc-800/80">
              <table className="w-full text-[11px]">
                <thead className="bg-zinc-900/70 text-zinc-500">
                  <tr>
                    <th className="px-2.5 py-1.5 text-left font-medium">Indicator</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">Value</th>
                    <th className="px-2.5 py-1.5 text-right font-medium">Signal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900 font-mono tabular-nums">
                  {techTab === 'oscillators'
                    ? (tech.oscillators ?? []).map((o) => (
                        <tr key={o.name}>
                          <td className="px-2.5 py-1 font-sans text-zinc-300">{o.name}</td>
                          <td className="px-2.5 py-1 text-right text-zinc-200">{o.value}</td>
                          <td
                            className={cn(
                              'px-2.5 py-1 text-right font-semibold',
                              o.signal === 'BUY' ? 'text-emerald-400' : o.signal === 'SELL' ? 'text-red-400' : 'text-zinc-500'
                            )}
                          >
                            {o.signal}
                          </td>
                        </tr>
                      ))
                    : (tech.moving_averages ?? []).map((m) => (
                        <tr key={`${m.type}-${m.period}`}>
                          <td className="px-2.5 py-1 font-sans text-zinc-300">
                            {m.type} {m.period}
                          </td>
                          <td className="px-2.5 py-1 text-right text-zinc-200">${m.value.toFixed(2)}</td>
                          <td
                            className={cn(
                              'px-2.5 py-1 text-right font-semibold',
                              m.signal === 'BUY' ? 'text-emerald-400' : 'text-red-400'
                            )}
                          >
                            {m.signal}
                          </td>
                        </tr>
                      ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* PANEL 3: ANALYST TARGETS, EARNINGS & NEWS */}
        <section className="flex flex-col bg-zinc-950 p-5">
          <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              3 · Consensus, Earnings &amp; News
            </h2>
            <span className="font-mono text-[10px] text-zinc-500">{analyst.consensus_rating || 'CONSENSUS'}</span>
          </div>

          {/* Price Target + Buy/Hold/Sell */}
          <div className="mb-4 grid grid-cols-2 gap-3 border-b border-zinc-800/80 pb-3">
            <div>
              <div className="text-[10px] text-zinc-500">12M Avg Target</div>
              <div className="flex items-baseline gap-2 font-mono tabular-nums">
                <span className="text-lg font-semibold text-zinc-100">{avgPt > 0 ? fmtPrice(avgPt) : '—'}</span>
                {upsidePct != null && (
                  <span className={cn('text-xs', upsidePct >= 0 ? 'text-emerald-400' : 'text-red-400')}>
                    {upsidePct >= 0 ? '+' : ''}
                    {upsidePct.toFixed(1)}%
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-[10px] text-zinc-500 tabular-nums">
                L {fmtPrice(analyst.price_target_low || null)} · H {fmtPrice(analyst.price_target_high || null)}
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-[10px] text-zinc-500">
                Analysts ({analyst.total_analysts ?? totalRec})
              </div>
              <div className="flex h-2 overflow-hidden rounded bg-zinc-900">
                <div className="bg-emerald-500" style={{ width: `${(buyCount / totalRec) * 100}%` }} />
                <div className="bg-amber-400" style={{ width: `${(holdCount / totalRec) * 100}%` }} />
                <div className="bg-red-500" style={{ width: `${(sellCount / totalRec) * 100}%` }} />
              </div>
              <div className="mt-1.5 flex justify-between font-mono text-[10px] tabular-nums">
                <span className="text-emerald-400">B {buyCount}</span>
                <span className="text-amber-400">H {holdCount}</span>
                <span className="text-red-400">S {sellCount}</span>
              </div>
            </div>
          </div>

          {/* Earnings Summary */}
          <div className="mb-4 border-b border-zinc-800/80 pb-3">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-400">Next Earnings</span>
              <span className="font-mono text-zinc-200">{earn.date || 'Upcoming'}</span>
            </div>
            <div className="flex justify-between font-mono text-[11px] text-zinc-400 tabular-nums">
              <span>
                Est EPS:{' '}
                <strong className="text-zinc-200">
                  {earn.consensus_eps_estimate != null ? `$${earn.consensus_eps_estimate.toFixed(2)}` : '—'}
                </strong>
              </span>
              <span>Recent Quarters: {earnHist.length}</span>
            </div>
          </div>

          {/* News Radar */}
          <div className="flex-1">
            <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Headlines
            </div>
            {news.length === 0 ? (
              <div className="text-xs text-zinc-600">No recent headlines available.</div>
            ) : (
              <div className="space-y-2.5">
                {news.slice(0, 6).map((n, i) => (
                  <a
                    key={i}
                    href={n.link || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group block border-b border-zinc-900 pb-2 last:border-b-0"
                  >
                    <div className="flex items-start justify-between gap-2 text-xs font-medium text-zinc-200 group-hover:text-zinc-50">
                      <span className="line-clamp-2">{n.title}</span>
                      <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-zinc-600 group-hover:text-zinc-300" />
                    </div>
                    <div className="mt-1 flex justify-between font-mono text-[10px] text-zinc-500">
                      <span>{n.publisher || 'Market'}</span>
                      <span>{fmtAge(n.published_at)}</span>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
