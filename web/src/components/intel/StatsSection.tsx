import { cn, fmtMoney, fmtPrice, fmtVol } from '../../lib/format';
import type { TickerIntel } from '../../types';
import { KvRow, RangeTrack, SectionHeader } from './SectionShell';

interface StatsSectionProps {
  intel: TickerIntel | null;
}

const fmtRatio = (v: number | null | undefined, suffix = 'x', digits = 1): string =>
  v != null && Number.isFinite(v) && v !== 0 ? `${v.toFixed(digits)}${suffix}` : '—';

const fmtPct = (v: number | null | undefined, digits = 1): string =>
  v != null && Number.isFinite(v) ? `${v.toFixed(digits)}%` : '—';

export function StatsSection({ intel }: StatsSectionProps) {
  const val = intel?.key_stats?.valuation ?? {};
  const prof = intel?.key_stats?.profitability ?? {};
  const sh = intel?.key_stats?.share_structure ?? {};
  const liq = intel?.key_stats?.trading_liquidity ?? {};

  const instPct = Math.max(0, Math.min(100, sh.institutional_ownership_pct ?? 0));
  const insiderPct = Math.max(0, Math.min(100 - instPct, sh.insider_ownership_pct ?? 0));
  const publicRemPct = Math.max(0, 100 - instPct - insiderPct);

  return (
    <section id="sec-stats" className="border-b border-zinc-800 bg-zinc-950">
      <SectionHeader num="01" title="Key Statistics" badge="VALUATION · MARGINS · LIQUIDITY" />

      <div className="grid grid-cols-1 gap-px bg-zinc-800 md:grid-cols-2 xl:grid-cols-4">
        {/* Valuation Multiples */}
        <div className="bg-zinc-950 p-4">
          <div className="mb-3 border-b border-zinc-900 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              <span>Valuation</span>
              <span className="font-mono text-zinc-400">Fwd P/E {fmtRatio(val.pe_forward)}</span>
            </div>
            <div className="mt-1 font-mono text-xl font-semibold text-zinc-50 tabular-nums">
              {fmtMoney(val.market_cap)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">Market Capitalization</div>
          </div>
          <KvRow label="Enterprise Value" value={fmtMoney(val.enterprise_value)} />
          <KvRow label="P/E Ratio (TTM)" value={fmtRatio(val.pe_trailing)} />
          <KvRow label="Forward P/E" value={fmtRatio(val.pe_forward)} />
          <KvRow label="PEG Ratio" value={fmtRatio(val.peg_ratio, '', 2)} />
          <KvRow label="Price / Sales" value={fmtRatio(val.price_to_sales)} />
          <KvRow label="Price / Book" value={fmtRatio(val.price_to_book)} />
          <KvRow label="EV / EBITDA" value={fmtRatio(val.ev_to_ebitda)} />
          <KvRow label="EV / Revenue" value={fmtRatio(val.ev_to_revenue)} />
        </div>

        {/* Profitability & Margins */}
        <div className="bg-zinc-950 p-4">
          <div className="mb-3 border-b border-zinc-900 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              <span>Profitability</span>
              <span className="font-mono text-emerald-400">ROE {fmtPct(prof.roe_pct)}</span>
            </div>
            <div
              className={cn(
                'mt-1 font-mono text-xl font-semibold tabular-nums',
                (prof.net_margin_pct ?? 0) >= 0 ? 'text-zinc-50' : 'text-red-400'
              )}
            >
              {fmtPct(prof.net_margin_pct)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">Net Profit Margin (TTM)</div>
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

        {/* Share Structure & Short Interest */}
        <div className="bg-zinc-950 p-4">
          <div className="mb-3 border-b border-zinc-900 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              <span>Ownership &amp; Short</span>
              <span className="font-mono text-zinc-400">Beta {sh.beta_5y != null ? sh.beta_5y.toFixed(2) : '—'}</span>
            </div>
            <div className="mt-1 font-mono text-xl font-semibold text-zinc-50 tabular-nums">
              {fmtPct(sh.institutional_ownership_pct)}
            </div>
            <div className="mt-2 flex h-1.5 overflow-hidden rounded-sm bg-zinc-900">
              <div className="bg-zinc-200" style={{ width: `${instPct}%` }} title={`Institutions ${instPct.toFixed(1)}%`} />
              <div className="bg-amber-400" style={{ width: `${insiderPct}%` }} title={`Insiders ${insiderPct.toFixed(1)}%`} />
              <div className="bg-zinc-700" style={{ width: `${publicRemPct}%` }} title={`Other ${publicRemPct.toFixed(1)}%`} />
            </div>
            <div className="mt-1 flex justify-between font-mono text-[9px] text-zinc-500">
              <span>Inst {fmtPct(sh.institutional_ownership_pct)}</span>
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
        <div className="bg-zinc-950 p-4">
          <div className="mb-3 border-b border-zinc-900 pb-3">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              <span>Liquidity</span>
              <span className="font-mono text-zinc-400">VWAP {fmtPrice(liq.vwap)}</span>
            </div>
            <div
              className={cn(
                'mt-1 font-mono text-xl font-semibold tabular-nums',
                (liq.rvol ?? 0) >= 1.5 ? 'text-amber-400' : 'text-zinc-50'
              )}
            >
              {liq.rvol != null ? `${liq.rvol.toFixed(2)}x` : '—'}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">Relative Volume (vs 20D ADV)</div>
          </div>

          <div className="mb-3 space-y-2.5 border-b border-zinc-900 pb-3">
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
            value={
              liq.vwap_dist_pct != null
                ? `${liq.vwap_dist_pct >= 0 ? '+' : ''}${liq.vwap_dist_pct.toFixed(2)}%`
                : '—'
            }
            tone={liq.vwap_dist_pct != null ? (liq.vwap_dist_pct >= 0 ? 'up' : 'down') : 'default'}
          />
        </div>
      </div>
    </section>
  );
}
