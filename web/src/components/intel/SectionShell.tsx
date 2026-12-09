import type { ReactNode } from 'react';
import { cn } from '../../lib/format';

interface SectionHeaderProps {
  num: string;
  title: string;
  badge: string;
  rightSlot?: ReactNode;
}

export function SectionHeader({ num, title, badge, rightSlot }: SectionHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#090e17] px-4 py-2.5">
      <div className="flex items-center gap-2.5">
        <span className="rounded border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300 tabular-nums">
          {num}
        </span>
        <h2 className="text-xs font-semibold uppercase tracking-wider text-white">{title}</h2>
      </div>
      <div className="flex items-center gap-2">
        {rightSlot}
        <span className="rounded border border-slate-800 bg-[#0b111b] px-2 py-0.5 font-mono text-[10px] text-slate-400">
          {badge}
        </span>
      </div>
    </div>
  );
}

interface KvRowProps {
  label: string;
  value: string;
  tone?: 'up' | 'down' | 'amber' | 'sky' | 'default';
}

export function KvRow({ label, value, tone = 'default' }: KvRowProps) {
  const valCls =
    tone === 'up'
      ? 'text-emerald-400'
      : tone === 'down'
        ? 'text-red-400'
        : tone === 'amber'
          ? 'text-amber-300'
          : tone === 'sky'
            ? 'text-sky-300'
            : 'text-slate-200';

  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-800/50 py-1.5 last:border-b-0 text-xs">
      <span className="text-slate-400">{label}</span>
      <span className={cn('font-mono font-medium tabular-nums text-right', valCls)}>{value}</span>
    </div>
  );
}

interface RangeTrackProps {
  lowLabel: string;
  highLabel: string;
  pct: number | null | undefined;
}

export function RangeTrack({ lowLabel, highLabel, pct }: RangeTrackProps) {
  const clamped = Math.max(0, Math.min(100, Number(pct ?? 50)));
  return (
    <div>
      <div className="mb-1 flex justify-between font-mono text-[10px] text-slate-400 tabular-nums">
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </div>
      <div className="relative h-1.5 rounded-full border border-slate-800/80 bg-[#070b11]">
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-500/80 to-sky-400"
          style={{ width: `${clamped}%` }}
        />
        <div
          className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#070b11] bg-white shadow"
          style={{ left: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

const SIGNAL_STYLES: Record<string, string> = {
  'STRONG BUY': 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300',
  BUY: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  'MODERATE BUY': 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  'STRONG SELL': 'border-red-500/35 bg-red-500/12 text-red-300',
  SELL: 'border-red-500/30 bg-red-500/10 text-red-400',
  'MODERATE SELL': 'border-red-500/30 bg-red-500/10 text-red-400',
  MIXED: 'border-amber-500/35 bg-amber-500/12 text-amber-300',
  HOLD: 'border-slate-700 bg-slate-900 text-slate-300',
  NEUTRAL: 'border-slate-800 bg-slate-900 text-slate-400',
  UNKNOWN: 'border-slate-800 bg-slate-900 text-slate-500',
};

export function SignalBadge({ value }: { value: string | null | undefined }) {
  const key = (value || 'NEUTRAL').toUpperCase();
  const cls = SIGNAL_STYLES[key] || SIGNAL_STYLES.NEUTRAL;
  return (
    <span className={cn('inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold', cls)}>
      {key}
    </span>
  );
}

export function EmptyNotice({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center rounded-md border border-slate-800/70 bg-[#080d15] px-4 py-8 text-center font-mono text-xs text-slate-500">
      {text}
    </div>
  );
}
