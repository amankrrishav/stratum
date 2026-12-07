import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { CandleBucket, DarkPoolLevel, Resolution } from '../types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function fmtVol(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

export function fmtMoney(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return '—';
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return Math.abs(v) >= 10 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`;
}

export function fmtTsShort(sec: number, resolution: Resolution | string): string {
  const d = new Date(sec * 1000);
  if (resolution === '1d' || resolution === '1w' || resolution === '1M' || resolution === '1Y') {
    return d.toISOString().slice(0, 10);
  }
  return d.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function fmtBucketHeaderTs(sec: number, resolution: string): string {
  const d = new Date(sec * 1000);
  if (resolution === '1d' || resolution === '1w' || resolution === '1M' || resolution === '1Y') {
    return d.toISOString().slice(0, 10);
  }
  return d.toLocaleString([], {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function fmtAge(epochSec: number | null | undefined): string {
  if (!epochSec) return '';
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - epochSec));
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** Fallback price-level clustering from tick-backed candles when profile top_levels is empty. */
export function deriveDarkPoolLevels(
  profileLevels: DarkPoolLevel[] | undefined,
  candles: CandleBucket[]
): DarkPoolLevel[] {
  if (profileLevels && profileLevels.length > 0) {
    return profileLevels;
  }
  const tickBars = candles.filter((c) => c.has_tick_data && c.oex_volume > 0);
  if (!tickBars.length) return [];

  const ref = tickBars[tickBars.length - 1].close || 100;
  const step = ref >= 500 ? 2.0 : ref >= 150 ? 1.0 : ref >= 40 ? 0.5 : 0.25;
  const map = new Map<number, { price: number; oex_volume: number; notional: number; buy: number; sell: number }>();
  let totalVol = 0;

  for (const c of tickBars) {
    const lvl = Number((Math.round(c.close / step) * step).toFixed(2));
    const cur = map.get(lvl) ?? { price: lvl, oex_volume: 0, notional: 0, buy: 0, sell: 0 };
    cur.oex_volume += c.oex_volume;
    cur.notional += c.notional || c.oex_volume * c.close;
    if (c.side === 'BUY') cur.buy += c.oex_volume;
    else if (c.side === 'SELL') cur.sell += c.oex_volume;
    totalVol += c.oex_volume;
    map.set(lvl, cur);
  }

  return [...map.values()]
    .sort((a, b) => b.oex_volume - a.oex_volume)
    .slice(0, 8)
    .map((item) => {
      const known = item.buy + item.sell;
      const side =
        known <= 0
          ? 'UNKNOWN'
          : item.buy / known >= 0.6
            ? 'BUY'
            : item.sell / known >= 0.6
              ? 'SELL'
              : 'MIXED';
      return {
        price: item.price,
        oex_volume: item.oex_volume,
        notional: item.notional,
        share_pct: totalVol > 0 ? Number(((item.oex_volume / totalVol) * 100).toFixed(1)) : 0,
        side,
      };
    });
}
