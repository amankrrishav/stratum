import { cn, fmtMoney, fmtPct, fmtPrice, fmtRatio, fmtSignedPct, fmtVol } from '../../lib/format';
import type { TickerIntel } from '../../types';
import { KvRow, RangeTrack, SectionHeader } from './SectionShell';

interface StatsSectionProps {
  intel: TickerIntel | null;
}

export function StatsSection({ intel }: StatsSectionProps) {
  const val = intel?.key_stats?.valuation ?? {};
  const prof = intel?.key_stats?.profitability ?? {};
  const sh = intel?.key_stats?.share_structure ?? {};
  const liq = intel?.key_stats?.trading_liquidity ?? {};

  const instPct = Math.max(0, Math.min(100, sh.institutional_ownership_pct ?? 0));
  const insiderPct = Math.max(0, Math.min(100 - instPct, sh.insider_ownership_pct ?? 0));
  const publicRemPct = Math.max(0, 100 - instPct - insiderPct);

  return (
    <section id="sec-stats" className="border-b border-slate-800/80 bg-[#0b111b]">
      <SectionHeader num="01" title="Key Statistics" badge="VALUATION · MARGINS · LIQUIDITY" />

      <div className="grid grid-cols-1 gap-px bg-slate-800/70 md:grid-cols-2 xl:grid-cols-4">
        {/* Valuation Multiples */}
        <div className="bg-[#0b111b] p-4">
          <div className="mb-3 border-b border-slate-800/60 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Valuation</span>
              <span className="font-mono text-sky-300">Fwd P/E {fmtRatio(val.pe_forward)}</span>
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-white tabular-nums">
              {fmtMoney(val.market_cap)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">Market Capitalization</div>
          </div>
          <KvRow label="Enterprise Value" value={fmtMoney(val.enterprise_value)} />
          <KvRow label="P/E Ratio (TTM)" value={fmtRatio(val.pe_trailing)} />
          <KvRow label="Forward P/E" value={fmtRatio(val.pe_forward)} tone="sky" />
          <KvRow label="PEG Ratio" value={fmtRatio(val.peg_ratio, '', 2)} />
          <KvRow label="Price / Sales" value={fmtRatio(val.price_to_sales)} />
          <KvRow label="Price / Book" value={fmtRatio(val.price_to_book)} />
          <KvRow label="EV / EBITDA" value={fmtRatio(val.ev_to_ebitda)} />
          <KvRow label="EV / Revenue" value={fmtRatio(val.ev_to_revenue)} />
        </div>

        {/* Profitability & Margins */}
        <div className="bg-[#0b111b] p-4">
          <div className="mb-3 border-b border-slate-800/60 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Profitability</span>
              <span className="font-mono text-emerald-400">ROE {fmtPct(prof.roe_pct)}</span>
            </div>
            <div
              className={cn(
                'mt-1 font-mono text-xl font-bold tabular-nums',
                (prof.net_margin_pct ?? 0) >= 0 ? 'text-white' : 'text-red-400'
              )}
            >
              {fmtPct(prof.net_margin_pct)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">Net Profit Margin (TTM)</div>
          </div>
          <KvRow label="Diluted EPS (TTM)" value={prof.eps_ttm != null ? `$${prof.eps_ttm.toFixed(2)}` : '—'} />
          <KvRow label="Forward EPS" value={prof.eps_forward != null ? `$${prof.eps_forward.toFixed(2)}` : '—'} />
          <KvRow label="Gross Margin" value={fmtPct(prof.gross_margin_pct)} />
          <KvRow label="Operating Margin" value={fmtPct(prof.operating_margin_pct)} />
          <KvRow label="Net Profit Margin" value={fmtPct(prof.net_margin_pct)} />
          <KvRow label="Return on Equity" value={fmtPct(prof.roe_pct)} />
          <KvRow label="Return on Assets" value={fmtPct(prof.roa_pct)} />
          <KvRow label="Dividend Yield" value={fmtPct(prof.dividend_yield_pct, 2)} />
        </div>

        {/* Share Structure & Short Interest (Screenshot 4 Ownership Bar) */}
        <div className="bg-[#0b111b] p-4">
          <div className="mb-3 border-b border-slate-800/60 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Ownership &amp; Short</span>
              <span className="font-mono text-slate-300">Beta {sh.beta_5y != null ? sh.beta_5y.toFixed(2) : '—'}</span>
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-white tabular-nums">
              {fmtPct(sh.institutional_ownership_pct)}
            </div>
            <div className="mt-2 flex h-2 overflow-hidden rounded bg-[#070b11]">
              <div className="bg-sky-400" style={{ width: `${instPct}%` }} title={`Institutions ${instPct.toFixed(1)}%`} />
              <div className="bg-amber-400" style={{ width: `${insiderPct}%` }} title={`Insiders ${insiderPct.toFixed(1)}%`} />
              <div className="bg-slate-700" style={{ width: `${publicRemPct}%` }} title={`Other ${publicRemPct.toFixed(1)}%`} />
            </div>
            <div className="mt-1.5 flex justify-between font-mono text-[9px] text-slate-400">
              <span className="text-sky-300">Inst {fmtPct(sh.institutional_ownership_pct)}</span>
              <span>Insider {fmtPct(sh.insider_ownership_pct)}</span>
              <span>Short {fmtPct(sh.short_percent_of_float, 2)}</span>
            </div>
          </div>
          <KvRow label="Shares Outstanding" value={fmtVol(sh.shares_outstanding)} />
          <KvRow label="Public Float" value={fmtVol(sh.public_float)} />
          <KvRow label="Float %" value={fmtPct(sh.float_pct)} />
          <KvRow label="Short Interest" value={fmtVol(sh.short_interest)} />
          <KvRow
            label="Short % of Float"
            value={fmtPct(sh.short_percent_of_float, 2)}
            tone={(sh.short_percent_of_float ?? 0) >= 10 ? 'amber' : 'default'}
          />
          <KvRow label="Days to Cover" value={sh.days_to_cover != null ? `${sh.days_to_cover.toFixed(1)}d` : '—'} />
        </div>

        {/* Trading Liquidity & Price Range */}
        <div className="bg-[#0b111b] p-4">
          <div className="mb-3 border-b border-slate-800/60 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Liquidity</span>
              <span className="font-mono text-sky-300">VWAP {fmtPrice(liq.vwap)}</span>
            </div>
            <div
              className={cn(
                'mt-1 font-mono text-xl font-bold tabular-nums',
                (liq.rvol ?? 0) >= 1.5 ? 'text-amber-300' : 'text-white'
              )}
            >
              {liq.rvol != null ? `${liq.rvol.toFixed(2)}x` : '—'}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-500">Relative Volume (vs 20D ADV)</div>
          </div>

          <div className="mb-3 space-y-2.5 border-b border-slate-800/60 pb-3">
            <RangeTrack
              lowLabel={`Day L ${fmtPrice(liq.day_low)}`}
              highLabel={`Day H ${fmtPrice(liq.day_high)}`}
              pct={liq.day_range_pct}
            />
            <RangeTrack
              lowLabel={`52W L ${fmtPrice(liq.w52_low)}`}
              highLabel={`52W H ${fmtPrice(liq.w52_high)}`}
              pct={liq.w52_range_pct}
            />
          </div>
          <KvRow label="Day Volume" value={fmtVol(liq.day_volume)} />
          <KvRow label="20D Avg Volume" value={fmtVol(liq.adv_vol_20d)} />
          <KvRow label="20D Avg $ Vol" value={fmtMoney(liq.adv_dollars_20d)} />
          <KvRow
            label="VWAP Spread"
            value={fmtSignedPct(liq.vwap_dist_pct)}
            tone={liq.vwap_dist_pct != null ? (liq.vwap_dist_pct >= 0 ? 'up' : 'down') : 'default'}
          />
        </div>
      </div>
    </section>
  );
}
