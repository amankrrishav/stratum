import { useEffect, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { cn, fmtPrice } from '../lib/format';
import type { CandleBucket, TickerIntel } from '../types';
import { AnalystsSection } from './intel/AnalystsSection';
import { DarkPoolSection } from './intel/DarkPoolSection';
import { EarningsFinancialsSection } from './intel/EarningsFinancialsSection';
import { ProfileNewsSection } from './intel/ProfileNewsSection';
import { StatsSection } from './intel/StatsSection';
import { TechnicalsSection } from './intel/TechnicalsSection';

const SECTIONS = [
  { id: 'sec-stats', num: '01', label: 'Key Stats' },
  { id: 'sec-darkpool', num: '02', label: 'Dark Pool' },
  { id: 'sec-analysts', num: '03', label: 'Analysts' },
  { id: 'sec-technicals', num: '04', label: 'Technicals' },
  { id: 'sec-earnings', num: '05', label: 'Earnings' },
  { id: 'sec-financials', num: '06', label: 'Financials' },
  { id: 'sec-profile', num: '07', label: 'Profile' },
  { id: 'sec-news', num: '08', label: 'News' },
] as const;

interface IntelligenceHubProps {
  symbol: string;
  intel: TickerIntel | null;
  candles: CandleBucket[];
  embedded?: boolean;
}

export function IntelligenceHub({ symbol, intel, candles, embedded = false }: IntelligenceHubProps) {
  const [activeSec, setActiveSec] = useState<string>(SECTIONS[0].id);
  const [showBackTop, setShowBackTop] = useState(false);

  useEffect(() => {
    let rafId: number | null = null;
    const updateScrollState = () => {
      rafId = null;
      const y = window.scrollY || window.pageYOffset;
      setShowBackTop(y > 520);

      let current: string = SECTIONS[0].id;
      for (const sec of SECTIONS) {
        const el = document.getElementById(sec.id);
        if (el) {
          const top = el.getBoundingClientRect().top + y - 120;
          if (y >= top) current = sec.id;
        }
      }
      setActiveSec(current);
    };

    const onScroll = () => {
      if (rafId == null) {
        rafId = window.requestAnimationFrame(updateScrollState);
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (rafId != null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  const jumpTo = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const y = el.getBoundingClientRect().top + window.scrollY - 92;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    setActiveSec(id);
  };

  const spot = intel?.spot_price ?? (candles.length ? candles[candles.length - 1].close : null);
  const chg = intel?.change ?? null;
  const chgPct = intel?.change_pct ?? null;

  const secReady: Record<string, boolean> = {
    'sec-stats': Boolean(intel?.key_stats?.valuation?.market_cap != null),
    'sec-darkpool': Boolean(
      (intel?.darkpool_footprint?.top_levels?.length ?? 0) > 0 ||
        intel?.darkpool_footprint?.oex_pct_session != null ||
        candles.some((c) => c.has_tick_data)
    ),
    'sec-analysts': Boolean((intel?.analyst_ratings?.total_analysts ?? 0) > 0 || intel?.analyst_ratings?.price_target_avg != null),
    'sec-technicals': Boolean((intel?.technicals?.oscillators?.length ?? 0) > 0),
    'sec-earnings': Boolean((intel?.earnings_history?.length ?? 0) > 0 || intel?.earnings?.consensus_eps_estimate != null),
    'sec-financials': Boolean(intel?.financials?.total_revenue != null),
    'sec-profile': Boolean(intel?.company_profile?.description || (intel?.key_facts?.length ?? 0) > 0),
    'sec-news': Boolean((intel?.news?.length ?? 0) > 0),
  };

  return (
    <div
      id="intelligence-hub"
      className={cn('flex flex-col bg-[#070b11]', embedded && 'border-t border-slate-800/80')}
    >
      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 bg-[#090e17] px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-bold tracking-tight text-white">{intel?.symbol || symbol}</h1>
            <span className="rounded border border-slate-800 bg-[#0b111b] px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              {intel?.exchange || 'US'}
            </span>
            <span className="rounded border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
              8-SECTION TELEMETRY
            </span>
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {intel?.name || symbol} · {intel?.sector || 'US Equity'} / {intel?.industry || 'Market'}
          </div>
        </div>

        <div className="text-right font-mono tabular-nums">
          <div className="text-lg font-semibold text-white">{fmtPrice(spot)}</div>
          {chg != null && chgPct != null ? (
            <div className={cn('text-xs font-medium', chg >= 0 ? 'text-emerald-400' : 'text-red-400')}>
              {chg >= 0 ? '+' : ''}
              {chg.toFixed(2)} ({chgPct >= 0 ? '+' : ''}
              {chgPct.toFixed(2)}%)
            </div>
          ) : (
            <div className="text-xs text-slate-500">—</div>
          )}
        </div>
      </div>

      {/* Sticky 8-Section Jump Dock */}
      <nav
        aria-label="Intelligence Sections"
        className="sticky top-12 z-30 flex items-center justify-between gap-3 border-b border-slate-800/80 bg-[#070b11]/95 px-4 py-2 backdrop-blur-md"
      >
        <div className="flex items-center gap-1 overflow-x-auto">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => jumpTo(s.id)}
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                activeSec === s.id
                  ? 'border-sky-500/35 bg-sky-500/15 text-white'
                  : 'border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  secReady[s.id] ? 'bg-emerald-400' : 'bg-slate-700'
                )}
              />
              <span className="font-mono text-[10px] text-slate-500">{s.num}</span>
              <span>{s.label}</span>
            </button>
          ))}
        </div>

        {showBackTop && (
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="hidden sm:inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-[#0b111b] px-2.5 py-1 font-mono text-[10px] text-sky-300 hover:border-sky-500/40 hover:text-white transition-colors"
          >
            <ArrowUp className="h-3 w-3" />
            <span>{embedded ? 'Chart' : 'Top'}</span>
          </button>
        )}
      </nav>

      {/* The 8 Hairline Bento & AG Grid Sections */}
      <StatsSection intel={intel} />
      <DarkPoolSection intel={intel} candles={candles} />
      <AnalystsSection intel={intel} />
      <TechnicalsSection intel={intel} />
      <EarningsFinancialsSection intel={intel} />
      <ProfileNewsSection symbol={symbol} intel={intel} />
    </div>
  );
}
