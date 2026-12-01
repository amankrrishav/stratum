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
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/35 px-4 py-2.5">
      <div className="flex items-center gap-2.5">
        <span className="font-mono text-[11px] font-semibold text-zinc-500 tabular-nums">{num}</span>
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-100">{title}</h2>
      </div>
      <div className="flex items-center gap-2">
        {rightSlot}
        <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
          {badge}
        </span>
      </div>
    </div>
  );
}

interface KvRowProps {
  label: string;
  value: string;
  tone?: 'up' | 'down' | 'amber' | 'default';
}

export function KvRow({ label, value, tone = 'default' }: KvRowProps) {
  const valCls =
    tone === 'up'
      ? 'text-emerald-400'
      : tone === 'down'
        ? 'text-red-400'
        : tone === 'amber'
          ? 'text-amber-400'
          : 'text-zinc-200';

  return (
    <div className="flex items-center justify-between gap-3 border-b border-zinc-900/80 py-1.5 last:border-b-0 text-xs">
      <span className="text-zinc-500">{label}</span>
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
      <div className="mb-1 flex justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </div>
      <div className="relative h-1.5 rounded-sm bg-zinc-900 border border-zinc-800/80">
        <div className="h-full bg-zinc-500/80" style={{ width: `${clamped}%` }} />
        <div
          className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-zinc-950 bg-zinc-100"
          style={{ left: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

const SIGNAL_STYLES: Record<string, string> = {
  'STRONG BUY': 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
  BUY: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  'MODERATE BUY': 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  'STRONG SELL': 'border-red-500/35 bg-red-500/10 text-red-300',
  SELL: 'border-red-500/30 bg-red-500/10 text-red-400',
  'MODERATE SELL': 'border-red-500/30 bg-red-500/10 text-red-400',
  MIXED: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  HOLD: 'border-zinc-700 bg-zinc-900 text-zinc-300',
  NEUTRAL: 'border-zinc-800 bg-zinc-900 text-zinc-400',
  UNKNOWN: 'border-zinc-800 bg-zinc-900 text-zinc-500',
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
    <div className="flex items-center justify-center border border-zinc-800/70 bg-zinc-950 px-4 py-8 text-center font-mono text-xs text-zinc-500">
      {text}
    </div>
  );
}
