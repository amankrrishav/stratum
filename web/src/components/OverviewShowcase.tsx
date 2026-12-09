import { ArrowRight, Check, Layers, Radar, ShieldCheck, TrendingUp } from 'lucide-react';
import {
  buildSparkPolyline,
  cn,
  fmtMoney,
  fmtPct,
  fmtPrice,
  fmtVol,
} from '../lib/format';
import type {
  CandleBucket,
  DarkPoolLevel,
  MacroQuote,
  StatusResponse,
  TickerIntel,
  ViewTab,
} from '../types';

interface OverviewShowcaseProps {
  symbol: string;
  intel: TickerIntel | null;
  candles: CandleBucket[];
  levels: DarkPoolLevel[];
  macroItems: MacroQuote[];
  statusInfo: StatusResponse | null;
  tickers: string[];
  onNavigate: (view: ViewTab) => void;
  onSelectSymbol: (sym: string) => void;
}

export function OverviewShowcase({
  symbol,
  intel,
  candles,
  levels,
  macroItems,
  statusInfo,
  tickers,
  onNavigate,
  onSelectSymbol,
}: OverviewShowcaseProps) {
  const dp = intel?.darkpool_footprint ?? {};
  const sh = intel?.key_stats?.share_structure ?? {};
  const an = intel?.analyst_ratings ?? {};
  const finra = intel?.finra_short_volume ?? dp.finra_short_volume;
  const spot = intel?.spot_price ?? (candles.length ? candles[candles.length - 1].close : null);

  const sortedLevels = [...levels].slice(0, 6);
  const maxLvl = Math.max(...sortedLevels.map((l) => l.oex_volume || 0), 1);

  const instPct = Math.max(0, Math.min(100, sh.institutional_ownership_pct ?? 0));
  const insiderPct = Math.max(0, Math.min(100 - instPct, sh.insider_ownership_pct ?? 0));
  const otherPct = Math.max(0, 100 - instPct - insiderPct);

  const buyPct = Number(dp.buy_pct ?? 0);
  const sellPct = Number(dp.sell_pct ?? 0);
  const unkPct = Number(dp.unknown_pct ?? Math.max(0, 100 - buyPct - sellPct));
  const totFlow = Math.max(1, buyPct + sellPct + unkPct);
  const ringR = 30;
  const ringC = 2 * Math.PI * ringR;
  const buyLen = (buyPct / totFlow) * ringC;
  const sellLen = (sellPct / totFlow) * ringC;
  const unkLen = Math.max(0, ringC - buyLen - sellLen);

  const shortHist = finra?.history ?? [];
  const priceSeries = buildSparkPolyline(candles.slice(-24).map((c) => c.close));
  const oexSeries = buildSparkPolyline(
    candles.filter((c) => c.has_tick_data).slice(-24).map((c) => c.oex_pct)
  );
  const bvcSeries = buildSparkPolyline(
    candles
      .filter((c) => c.bvc_buy_fraction != null)
      .slice(-24)
      .map((c) => Number(c.bvc_buy_fraction) * 100)
  );
  const shortSeries = buildSparkPolyline(shortHist.slice(-10).map((s) => s.short_vol_pct));

  const buyCount = an.buy_count ?? 0;
  const holdCount = an.hold_count ?? 0;
  const sellCount = an.sell_count ?? 0;
  const totAnalysts = an.total_analysts ?? buyCount + holdCount + sellCount;

  return (
    <div className="flex flex-col bg-[#070b11] px-4 py-8 sm:px-6 lg:px-8 space-y-8">
      {/* Editorial Marketing Hero */}
      <section className="mx-auto w-full max-w-[1440px]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/70 pb-8">
          <div className="max-w-3xl">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-sky-400/25 bg-sky-500/10 px-3 py-1 font-mono text-[11px] text-sky-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>STRATUM BY ASKROVANE PVT LTD · ZERO BLACK-BOX ML</span>
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-5xl leading-[1.12]">
              Data your brokerage doesn&apos;t show.
              <span className="block bg-gradient-to-r from-sky-400 via-blue-400 to-indigo-400 bg-clip-text text-transparent">
                Institutional-grade. Built transparently.
              </span>
            </h1>
            <p className="mt-4 max-w-2xl text-sm leading-relaxed text-slate-400">
              Track FINRA Facility <code className="text-sky-300">D</code> off-exchange dark pool blocks,
              adaptively calibrated NBBO print direction, daily FINRA RegSHO short ratios, SEC EDGAR XBRL
              fundamentals, and Wall Street consensus targets — unified in one sub-10ms local SQLite terminal.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('terminal')}
                className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-100 transition-colors"
              >
                <span>Open {symbol} Live Terminal</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('scanner')}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0b111b] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-sky-500/50 hover:text-white transition-colors"
              >
                <Radar className="h-3.5 w-3.5 text-sky-400" />
                <span>Launch Anomaly Scanner</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('intelligence')}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b111b] px-4 py-2 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white transition-colors"
              >
                <Layers className="h-3.5 w-3.5 text-indigo-400" />
                <span>8-Section Intel Suite</span>
              </button>
            </div>
          </div>

          {/* Live Ticker Preview Badge */}
          <div className="stratum-card min-w-[260px] rounded-xl p-4">
            <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
              <span>Active Live Telemetry</span>
              <span className="text-sky-400">{intel?.exchange || 'US'}</span>
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-4">
              <span className="font-mono text-2xl font-bold text-white">{symbol}</span>
              <span className="font-mono text-xl font-semibold text-slate-100 tabular-nums">{fmtPrice(spot)}</span>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 border-t border-slate-800/80 pt-3 font-mono text-[11px] tabular-nums">
              <div>
                <div className="text-[9px] text-slate-500">OEX %</div>
                <div className="text-amber-300 font-semibold">{fmtPct(dp.oex_pct_session)}</div>
              </div>
              <div>
                <div className="text-[9px] text-slate-500">SHORT %</div>
                <div className="text-sky-300 font-semibold">{fmtPct(finra?.short_vol_pct)}</div>
              </div>
              <div>
                <div className="text-[9px] text-slate-500">TARGET</div>
                <div className="text-emerald-400 font-semibold">{fmtPrice(an.price_target_avg)}</div>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1 border-t border-slate-800/80 pt-2.5">
              {tickers.slice(0, 5).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onSelectSymbol(t)}
                  className={cn(
                    'rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                    t === symbol ? 'bg-sky-400 text-slate-950 font-semibold' : 'bg-slate-800/70 text-slate-400 hover:text-white'
                  )}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Top 2 Bento Telemetry Modules (Screenshot 3 Layout) */}
      <section className="mx-auto grid w-full max-w-[1440px] grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Card 1: Live Dark Pool Depth Matrix */}
        <div className="stratum-card rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-white">Dark Pool Level Depth</span>
              <span className="font-mono text-[11px] text-slate-400">
                FINRA Facility D · {symbol}
              </span>
            </div>

            {sortedLevels.length > 0 ? (
              <div className="space-y-2 rounded-lg border border-slate-800/80 bg-[#070b11]/80 p-3">
                {sortedLevels.map((lvl, idx) => {
                  const pct = Math.max(10, Math.round((lvl.oex_volume / maxLvl) * 100));
                  const isPoc = idx === 0;
                  return (
                    <div
                      key={lvl.price}
                      className="grid grid-cols-[58px_1fr_68px] items-center gap-2 font-mono text-[11px] tabular-nums"
                    >
                      <span className={isPoc ? 'font-bold text-amber-300' : 'text-slate-400'}>
                        ${lvl.price.toFixed(2)}
                      </span>
                      <div className="relative flex h-3.5 items-center rounded-sm bg-slate-900">
                        <div
                          className={cn(
                            'h-2.5 rounded-sm transition-all',
                            isPoc
                              ? 'bg-gradient-to-r from-indigo-500 via-sky-400 to-amber-300'
                              : 'bg-indigo-500/65'
                          )}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-right text-slate-300">{fmtVol(lvl.oex_volume)} sh</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-lg border border-slate-800/80 bg-[#070b11]/80 p-6 text-center font-mono text-xs text-slate-500">
                Stream {symbol} SIP trades in Terminal to populate live price nodes.
              </div>
            )}
          </div>

          <div className="mt-4 space-y-1.5 border-t border-slate-800/70 pt-3 text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span>FINRA/Nasdaq TRF off-exchange prints clustered with 5-day time decay &amp; POC anchor</span>
            </div>
            <div className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span>Late-reported prints (L/Z/P/G) and sub-penny retail separated cleanly from institutional flow</span>
            </div>
          </div>
        </div>

        {/* Card 2: Analyst Consensus & Target Trajectory */}
        <div className="stratum-card rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-white">Wall Street Targets &amp; Coverage</span>
              <span className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                {an.source === 'nasdaq' ? 'NASDAQ LIVE' : 'CONSENSUS'}
              </span>
            </div>

            <div className="rounded-lg border border-slate-800/80 bg-[#070b11]/80 p-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[11px] text-slate-400">Mean Price Target ({totAnalysts} analysts)</div>
                  <div className="mt-1 flex items-baseline gap-2 font-mono">
                    <span className="text-2xl font-bold text-white tabular-nums">{fmtPrice(an.price_target_avg)}</span>
                    <span className="text-xs font-semibold text-emerald-400">{an.consensus_rating || 'UNAVAILABLE'}</span>
                  </div>
                </div>
                <div className="text-right font-mono text-xs tabular-nums">
                  <div className="text-slate-400">Range</div>
                  <div className="mt-1 text-slate-200">
                    {fmtPrice(an.price_target_low)} – {fmtPrice(an.price_target_high)}
                  </div>
                </div>
              </div>

              <div className="mt-4 flex h-2.5 overflow-hidden rounded-full bg-slate-900">
                <div
                  className="bg-emerald-500"
                  style={{ width: `${(buyCount / Math.max(1, buyCount + holdCount + sellCount)) * 100}%` }}
                />
                <div
                  className="bg-slate-500"
                  style={{ width: `${(holdCount / Math.max(1, buyCount + holdCount + sellCount)) * 100}%` }}
                />
                <div
                  className="bg-red-500"
                  style={{ width: `${(sellCount / Math.max(1, buyCount + holdCount + sellCount)) * 100}%` }}
                />
              </div>
              <div className="mt-2 flex justify-between font-mono text-[11px] text-slate-400 tabular-nums">
                <span className="text-emerald-400">Buy {buyCount}</span>
                <span>Hold {holdCount}</span>
                <span className="text-red-400">Sell {sellCount}</span>
              </div>
            </div>
          </div>

          <div className="mt-4 space-y-1.5 border-t border-slate-800/70 pt-3 text-xs text-slate-400">
            <div className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span>Pooled Nasdaq analyst consensus, target range, and covering institutional desks</span>
            </div>
            <div className="flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span>Paired with SEC EDGAR US-GAAP &amp; IFRS financial filings in one unified view</span>
            </div>
          </div>
        </div>
      </section>

      {/* 5 Mini Quantitative Signal Cards (Screenshot 3 Bottom Row Layout) */}
      <section className="mx-auto w-full max-w-[1440px]">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-400">
              Multi-Source Telemetry Engine
            </div>
            <h2 className="text-xl font-bold tracking-tight text-white">
              Transparent quantitative pipelines in one unified architecture.
            </h2>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[
            {
              title: 'Price Action',
              subtitle: `${symbol} recent trajectory`,
              value: fmtPrice(spot),
              points: priceSeries,
              tone: 'stroke-sky-400',
            },
            {
              title: 'Dark Pool OEX %',
              subtitle: 'Session TRF routing share',
              value: fmtPct(dp.oex_pct_session),
              points: oexSeries,
              tone: 'stroke-amber-400',
            },
            {
              title: 'RegSHO Short %',
              subtitle: finra?.latest_date || 'FINRA CNMS daily',
              value: fmtPct(finra?.short_vol_pct),
              points: shortSeries,
              tone: 'stroke-indigo-400',
            },
            {
              title: 'BVC Accumulation',
              subtitle: 'Parkinson-EWMA Φ(ΔP/σ)',
              value: bvcSeries ? 'Active' : 'Ready',
              points: bvcSeries,
              tone: 'stroke-emerald-400',
            },
            {
              title: 'Macro VIX',
              subtitle: 'Cross-asset risk proxy',
              value: macroItems.find((m) => m.id === 'VIX')?.price?.toFixed(2) ?? '—',
              points: buildSparkPolyline(
                macroItems.map((m) => Number(m.change_pct ?? 0) + 10)
              ),
              tone: 'stroke-slate-300',
            },
          ].map((card) => (
            <div key={card.title} className="stratum-card rounded-xl p-4">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>{card.value}</span>
                <TrendingUp className="h-3 w-3 text-slate-600" />
              </div>
              <svg viewBox="0 0 120 34" className="my-2 h-9 w-full overflow-visible">
                {card.points ? (
                  <polyline
                    fill="none"
                    className={card.tone}
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={card.points}
                  />
                ) : (
                  <line x1="2" y1="24" x2="118" y2="24" stroke="#1e293b" strokeWidth="1.5" strokeDasharray="3 3" />
                )}
              </svg>
              <div className="text-xs font-semibold text-white">{card.title}</div>
              <div className="mt-0.5 text-[11px] text-slate-500">{card.subtitle}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Bottom 2-Row Ownership, Flow & RegSHO Bento (Screenshot 4 Layout) */}
      <section className="mx-auto grid w-full max-w-[1440px] grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Ownership & Float Bar */}
        <div className="stratum-card rounded-xl p-5 lg:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-semibold text-white">Institutional Ownership</span>
            <span className="font-mono text-xs text-sky-300 tabular-nums">
              {fmtPct(sh.institutional_ownership_pct)} Held
            </span>
          </div>
          <div className="flex h-3.5 overflow-hidden rounded bg-slate-900">
            <div className="bg-sky-400" style={{ width: `${instPct}%` }} title={`Institutions ${instPct.toFixed(1)}%`} />
            <div className="bg-amber-400" style={{ width: `${insiderPct}%` }} title={`Insiders ${insiderPct.toFixed(1)}%`} />
            <div className="bg-slate-700" style={{ width: `${otherPct}%` }} title={`Other ${otherPct.toFixed(1)}%`} />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
            <div>
              <div className="text-[10px] text-slate-500">Shares Out</div>
              <div className="text-slate-100 font-semibold">{fmtVol(sh.shares_outstanding)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Short Interest</div>
              <div className="text-slate-100 font-semibold">{fmtVol(sh.short_interest)}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500">Days to Cover</div>
              <div className="text-slate-100 font-semibold">
                {sh.days_to_cover != null ? `${sh.days_to_cover.toFixed(1)}d` : '—'}
              </div>
            </div>
          </div>
        </div>

        {/* Directional Tape Donut */}
        <div className="stratum-card rounded-xl p-5 lg:col-span-3 flex items-center gap-4">
          <div className="relative h-20 w-20 shrink-0">
            <svg viewBox="0 0 80 80" className="h-20 w-20 -rotate-90">
              <circle cx="40" cy="40" r={ringR} fill="none" stroke="#1e293b" strokeWidth="8" />
              <circle cx="40" cy="40" r={ringR} fill="none" stroke="#22c55e" strokeWidth="8" strokeDasharray={`${buyLen} ${ringC}`} />
              <circle cx="40" cy="40" r={ringR} fill="none" stroke="#ef4444" strokeWidth="8" strokeDasharray={`${sellLen} ${ringC}`} strokeDashoffset={-buyLen} />
              <circle cx="40" cy="40" r={ringR} fill="none" stroke="#475569" strokeWidth="8" strokeDasharray={`${unkLen} ${ringC}`} strokeDashoffset={-(buyLen + sellLen)} />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center font-mono">
              <span className="text-xs font-bold text-white">{fmtPct(dp.oex_pct_session, 0)}</span>
              <span className="text-[8px] text-slate-400">OEX</span>
            </div>
          </div>
          <div className="min-w-0 flex-1 space-y-1 text-xs">
            <div className="font-semibold text-white">Flow Split</div>
            <div className="flex justify-between font-mono text-[11px]">
              <span className="text-emerald-400">Buy</span>
              <span className="text-slate-200">{buyPct.toFixed(1)}%</span>
            </div>
            <div className="flex justify-between font-mono text-[11px]">
              <span className="text-red-400">Sell</span>
              <span className="text-slate-200">{sellPct.toFixed(1)}%</span>
            </div>
            <div className="flex justify-between font-mono text-[11px]">
              <span className="text-slate-400">Mid</span>
              <span className="text-slate-400">{unkPct.toFixed(1)}%</span>
            </div>
          </div>
        </div>

        {/* System Status & Persistence */}
        <div className="stratum-card rounded-xl p-5 lg:col-span-3 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-white">SQLite WAL Engine</span>
            <span className="font-mono text-[10px] text-emerald-400">
              {statusInfo?.mode === 'live_delayed_sip' ? 'LIVE SIP' : 'DEMO'}
            </span>
          </div>
          <div className="my-2 font-mono text-2xl font-bold text-white tabular-nums">
            {(statusInfo?.oex_prints_count ?? 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400">
            FINRA D prints cached locally for {symbol} · Quota {statusInfo?.api_calls_used_last_min ?? 0}/{statusInfo?.api_calls_limit_rpm ?? 180} rpm
          </div>
        </div>
      </section>

      {/* Honest Methodology Footer Card */}
      <section className="mx-auto w-full max-w-[1440px] rounded-xl border border-slate-800/80 bg-[#0b111b] p-5 text-xs text-slate-400">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <span className="font-semibold text-white">Askrovane Pvt Ltd · Stratum Quantitative Guarantees</span>
          <span className="font-mono text-[11px] text-slate-500">
            Zero ML predictions · Zero fabricated constants
          </span>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <div className="font-semibold text-slate-200">Deterministic Microstructure</div>
            <p className="mt-1 leading-relaxed">
              Lee-Ready quote + lit-only tick rules paired with EMO two-sided midpoint attribution and Parkinson-EWMA BVC confirmation.
            </p>
          </div>
          <div>
            <div className="font-semibold text-slate-200">Auditable Data Fidelity</div>
            <p className="mt-1 leading-relaxed">
              Unavailable financial ratios remain explicitly <code className="text-slate-300">—</code>; midpoint prints remain <code className="text-slate-300">UNKNOWN</code> without speculative guessing.
            </p>
          </div>
          <div>
            <div className="font-semibold text-slate-200">Multi-Day Persistence</div>
            <p className="mt-1 leading-relaxed">
              WAL-mode SQLite caches minute buckets, NBBO quotes, FINRA RegSHO files, and SEC XBRL filings for sub-10ms cross-view navigation.
            </p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3 text-[11px] text-slate-500">
          <span>Valuation Snapshot: Market Cap {fmtMoney(intel?.key_stats?.valuation?.market_cap)} · P/E {intel?.key_stats?.valuation?.pe_trailing ?? '—'}</span>
          <span>Askrovane Pvt Ltd · Quantitative Engineering</span>
        </div>
      </section>
    </div>
  );
}
