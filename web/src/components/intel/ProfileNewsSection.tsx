import { ExternalLink } from 'lucide-react';
import { cn, fmtAge } from '../../lib/format';
import type { TickerIntel } from '../../types';
import { EmptyNotice, KvRow, SectionHeader } from './SectionShell';

interface ProfileNewsProps {
  symbol: string;
  intel: TickerIntel | null;
}

const cleanHost = (url?: string | null) => (url ? url.replace(/^https?:\/\//, '').replace(/\/+$/, '') : '');
const safeHttpUrl = (url?: string | null): string | null => {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
};

export function ProfileNewsSection({ symbol, intel }: ProfileNewsProps) {
  const facts = intel?.key_facts ?? [];
  const prof = intel?.company_profile ?? {};
  const news = intel?.news ?? [];
  const safeWebsite = safeHttpUrl(prof.website);

  const empFormatted =
    prof.employees != null && prof.employees !== '—'
      ? Number.isFinite(Number(prof.employees))
        ? Number(prof.employees).toLocaleString()
        : String(prof.employees)
      : '—';

  return (
    <>
      {/* SECTION 07: COMPANY PROFILE & KEY FACTS */}
      <section id="sec-profile" className="border-b border-slate-800/80 bg-[#0b111b]">
        <SectionHeader num="07" title="Company Profile & Executive Telemetry" badge="GOVERNANCE · SIGNALS" />

        {/* Synthesized Key Facts Strip */}
        <div className="border-b border-slate-800/80">
          <div className="bg-[#090e17] px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Session Executive Signals
          </div>
          {facts.length === 0 ? (
            <div className="px-4 py-4 font-mono text-xs text-slate-500">Synthesizing live market telemetry…</div>
          ) : (
            <div className="grid grid-cols-1 gap-px bg-slate-800/60 md:grid-cols-2 xl:grid-cols-5">
              {facts.map((f, i) => {
                const isUp = f.type === 'up' || f.type === 'bullish';
                const isDn = f.type === 'down' || f.type === 'dn' || f.type === 'bearish';
                const isAcc = f.type === 'accent';
                const tagTone = isUp
                  ? 'text-emerald-400'
                  : isDn
                    ? 'text-rose-400'
                    : isAcc
                      ? 'text-amber-400'
                      : 'text-sky-400';
                const borderTone = isUp
                  ? 'border-l-emerald-500'
                  : isDn
                    ? 'border-l-rose-500'
                    : isAcc
                      ? 'border-l-amber-400'
                      : 'border-l-sky-500/70';

                return (
                  <div key={i} className={cn('border-l-2 bg-[#0b111b] p-3.5', borderTone)}>
                    <div className={cn('mb-1 font-mono text-[10px] font-semibold uppercase', tagTone)}>{f.tag}</div>
                    <div className="text-xs font-medium leading-snug text-slate-100">{f.headline}</div>
                    <div className="mt-1 text-[11px] leading-relaxed text-slate-400">{f.detail}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Description + Corporate Metadata */}
        <div className="grid grid-cols-1 gap-px bg-slate-800/60 lg:grid-cols-12">
          <div className="bg-[#0b111b] p-4 lg:col-span-7">
            <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Business Overview
            </div>
            <p className="text-xs leading-relaxed text-slate-300">
              {prof.description ||
                `${intel?.name || symbol} operates in the ${intel?.sector || 'US Equity'} (${intel?.industry || 'Market'}) segment on major US exchanges.`}
            </p>
          </div>

          <div className="bg-[#0b111b] p-4 lg:col-span-5">
            <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Corporate Registry
            </div>
            <KvRow label="Chief Executive" value={prof.ceo || '—'} />
            <KvRow label="Sector" value={prof.sector || intel?.sector || '—'} />
            <KvRow label="Industry" value={prof.industry || intel?.industry || '—'} />
            <KvRow label="Employees" value={empFormatted} />
            <KvRow label="Headquarters" value={prof.headquarters || '—'} />
            <div className="flex items-center justify-between gap-3 pt-1.5 text-xs">
              <span className="text-slate-500">Website</span>
              {safeWebsite ? (
                <a
                  href={safeWebsite}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-sky-300 hover:text-sky-200 hover:underline"
                >
                  <span>{cleanHost(safeWebsite)}</span>
                  <ExternalLink className="h-3 w-3 text-sky-400/70" />
                </a>
              ) : (
                <span className="font-mono text-slate-400">—</span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 08: NEWS RADAR */}
      <section id="sec-news" className="bg-[#0b111b]">
        <SectionHeader num="08" title="Catalysts & News Radar" badge={`${news.length} HEADLINES`} />

        {news.length === 0 ? (
          <div className="p-4">
            <EmptyNotice text="No recent market headlines returned for this ticker." />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-px bg-slate-800/60 md:grid-cols-2 xl:grid-cols-3">
            {news.map((item, idx) => {
              const link = safeHttpUrl(item.link);
              const content = (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-xs font-medium leading-relaxed text-slate-200 group-hover:text-sky-200">
                      {item.title}
                    </h3>
                    {link && (
                      <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600 group-hover:text-sky-300" />
                    )}
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-slate-800/70 pt-2 font-mono text-[10px] text-slate-500">
                    <span className="rounded border border-slate-800/90 bg-[#0d1522] px-1.5 py-0.5 uppercase text-sky-300/90">
                      {item.publisher || 'Market'}
                    </span>
                    <span>{fmtAge(item.published_at)}</span>
                  </div>
                </>
              );
              return link ? (
                <a
                  key={idx}
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex flex-col justify-between bg-[#0b111b] p-4 transition-colors hover:bg-[#111927]"
                >
                  {content}
                </a>
              ) : (
                <div key={idx} className="flex flex-col justify-between bg-[#0b111b] p-4">
                  {content}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
