import { useEffect, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { cn, fmtMoney } from '../lib/format';
import type { DetectionSettings, SizeMode } from '../types';

const LOOKBACK_STEPS = [5, 10, 30, 90];

export const DEFAULT_SETTINGS: DetectionSettings = {
  z_threshold: 2.0,
  min_size: 10000,
  min_notional: 200000,
  size_mode: 'or',
  lookback_days: 30,
  stale_ms: 500,
  auto_stale: true,
  auto_adv: true,
  exclude_retail_subpenny: true,
  suppress_auction: true,
};

interface SettingsDrawerProps {
  open: boolean;
  value: DetectionSettings;
  onClose: () => void;
  onApply: (next: DetectionSettings) => void;
  onBackfill10d: () => void;
}

export function SettingsDrawer({ open, value, onClose, onApply, onBackfill10d }: SettingsDrawerProps) {
  const [draft, setDraft] = useState<DetectionSettings>(value);

  useEffect(() => {
    setDraft(value);
  }, [value, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const lookbackIdx = Math.max(0, LOOKBACK_STEPS.indexOf(draft.lookback_days));
  const strictnessLabel =
    draft.z_threshold >= 2.5 || draft.min_notional >= 500_000
      ? 'High Conviction Blocks'
      : draft.z_threshold <= 1.5
        ? 'Broad Discovery'
        : 'Balanced Institutional';

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm"
    >
      <aside
        aria-label="Detection Settings"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-sm flex-col overflow-y-auto border-l border-slate-800/80 bg-[#0b111b] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">Thresholds &amp; Filters</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800/70 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 flex items-center justify-between rounded-lg border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[11px]">
          <span className="font-medium text-sky-200">{strictnessLabel}</span>
          <span className="font-mono text-sky-300 tabular-nums">
            Z ≥ {draft.z_threshold.toFixed(1)}σ · {draft.min_notional > 0 ? fmtMoney(draft.min_notional) : 'All $'}
          </span>
        </div>

        <div className="space-y-4 text-xs">
          <div className="rounded-lg border border-slate-800/70 bg-[#080d15] p-3 space-y-4">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Anomaly &amp; Size Sensitivity
            </div>
            <div>
              <div className="mb-1.5 flex justify-between text-slate-300">
                <span>OEX Z-Score Floor</span>
                <span className="font-mono font-semibold text-sky-300">{draft.z_threshold.toFixed(1)}σ</span>
              </div>
              <input
                type="range"
                min={10}
                max={40}
                value={Math.round(draft.z_threshold * 10)}
                onChange={(e) => setDraft({ ...draft, z_threshold: Number(e.target.value) / 10 })}
                className="zinc-range"
              />
            </div>

            <div>
              <div className="mb-1.5 flex justify-between text-slate-300">
                <span>Min Block Shares</span>
                <span className="font-mono font-semibold text-white">{draft.min_size.toLocaleString()}</span>
              </div>
              <input
                type="range"
                min={0}
                max={50}
                value={Math.round(draft.min_size / 1000)}
                onChange={(e) => setDraft({ ...draft, min_size: Number(e.target.value) * 1000 })}
                className="zinc-range"
              />
            </div>

            <div>
              <div className="mb-1.5 flex justify-between text-slate-300">
                <span>Min Block Notional</span>
                <span className="font-mono font-semibold text-white">
                  {draft.min_notional >= 1_000_000
                    ? `$${(draft.min_notional / 1_000_000).toFixed(1)}M`
                    : `$${(draft.min_notional / 1000).toFixed(0)}K`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={50}
                value={Math.round(draft.min_notional / 100000)}
                onChange={(e) => setDraft({ ...draft, min_notional: Number(e.target.value) * 100000 })}
                className="zinc-range"
              />
            </div>

            <div className="flex items-center justify-between border-t border-slate-800/70 pt-2.5">
              <label htmlFor="size-mode-select" className="text-slate-300">
                Block Match Rule
              </label>
              <select
                id="size-mode-select"
                value={draft.size_mode}
                onChange={(e) => setDraft({ ...draft, size_mode: e.target.value as SizeMode })}
                className="rounded-md border border-slate-700 bg-[#0b111b] px-2 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              >
                <option value="or">Shares OR Notional</option>
                <option value="and">Shares AND Notional</option>
              </select>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800/70 bg-[#080d15] p-3 space-y-4">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Time Window &amp; Quote Guard
            </div>
            <div>
              <div className="mb-1.5 flex justify-between text-slate-300">
                <span>1d Lookback Window</span>
                <span className="font-mono font-semibold text-white">{draft.lookback_days}d</span>
              </div>
              <input
                type="range"
                min={0}
                max={3}
                value={lookbackIdx}
                onChange={(e) => setDraft({ ...draft, lookback_days: LOOKBACK_STEPS[Number(e.target.value)] })}
                className="zinc-range"
              />
            </div>

            <div>
              <div className="mb-1.5 flex justify-between text-slate-300">
                <span>Stale Quote Floor</span>
                <span className="font-mono font-semibold text-white">{draft.stale_ms}ms</span>
              </div>
              <input
                type="range"
                min={100}
                max={2000}
                step={100}
                value={draft.stale_ms}
                onChange={(e) => setDraft({ ...draft, stale_ms: Number(e.target.value) })}
                className="zinc-range"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-800/60 rounded-lg border border-slate-800/70 bg-[#080d15] px-3">
            {(
              [
                ['auto_stale', 'Adaptive Quote Stale Cutoff'],
                ['auto_adv', 'Scale Block $ to 20d ADV'],
                ['exclude_retail_subpenny', 'Exclude Sub-Penny Retail Fills'],
                ['suppress_auction', 'Suppress 1m Open/Close Auctions'],
              ] as Array<[keyof DetectionSettings, string]>
            ).map(([key, label]) => {
              const checked = Boolean(draft[key]);
              return (
                <label key={key} className="flex cursor-pointer items-center justify-between py-2.5">
                  <span className="text-slate-300">{label}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    onClick={() => setDraft({ ...draft, [key]: !checked })}
                    className={cn(
                      'relative h-5 w-9 rounded-full transition-colors',
                      checked ? 'bg-sky-400' : 'bg-slate-800'
                    )}
                  >
                    <span
                      className={cn(
                        'absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform',
                        checked ? 'translate-x-4 bg-slate-950' : 'translate-x-0 bg-slate-400'
                      )}
                    />
                  </button>
                </label>
              );
            })}
          </div>
        </div>

        <div className="mt-5 space-y-2">
          <button
            type="button"
            onClick={() => {
              onApply(draft);
              onClose();
            }}
            className="w-full rounded-lg bg-sky-400 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300 transition-colors"
          >
            Apply &amp; Recompute
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onBackfill10d();
            }}
            className="w-full rounded-lg border border-slate-700 bg-slate-900/70 py-2 text-xs font-medium text-slate-200 hover:border-slate-600 hover:bg-slate-800"
          >
            Backfill Past 10 Days Ticks
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(DEFAULT_SETTINGS);
              onApply(DEFAULT_SETTINGS);
            }}
            className="w-full py-1.5 text-[11px] font-medium text-slate-500 hover:text-slate-300"
          >
            Reset defaults
          </button>
        </div>

        <div className="mt-auto border-t border-slate-800/70 pt-4 text-[11px] leading-relaxed text-slate-500">
          <div className="font-semibold text-slate-300">Askrovane Pvt Ltd · Stratum</div>
          <p className="mt-1">
            Reads Alpaca <code className="text-sky-300">delayed_sip</code> (15m delayed). Off-exchange prints matched via FINRA code <code className="text-sky-300">D</code>.
          </p>
        </div>
      </aside>
    </div>
  );
}
