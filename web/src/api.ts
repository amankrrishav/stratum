import type {
  BucketDetail,
  CandlesResponse,
  DetectionSettings,
  MacroResponse,
  Resolution,
  SearchResult,
  StatusResponse,
  TickerIntel,
} from './types';

const PARAM_API = new URLSearchParams(window.location.search).get('api');
const STORED_API = localStorage.getItem('dp_api_base');
const IS_GITHUB_PAGES = window.location.hostname.endsWith('github.io');

export const API_BASE = (
  PARAM_API ||
  STORED_API ||
  (IS_GITHUB_PAGES ? 'https://darkpool-detector-api.onrender.com' : '')
).replace(/\/$/, '');

async function request<T>(path: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const url = `${API_BASE}${path}`;
  const { timeoutMs = 25000, signal: callerSignal, ...fetchOpts } = options;
  const controller = !callerSignal ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...fetchOpts,
      signal: callerSignal || controller?.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Request timeout (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!res.ok) {
    const text = await res.text();
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text);
      if (parsed.detail) msg = String(parsed.detail);
    } catch {
      if (text) msg = text.slice(0, 140);
    }
    throw new Error(msg);
  }

  return res.json() as Promise<T>;
}

export function fetchDefaults(): Promise<{ tickers: string[]; thresholds: Partial<DetectionSettings> }> {
  return request('/api/defaults');
}

export function fetchMacro(): Promise<MacroResponse> {
  return request('/api/macro');
}

export function fetchTickerIntel(symbol: string, force = false): Promise<TickerIntel> {
  return request(`/api/ticker-intel?symbol=${encodeURIComponent(symbol)}&force=${force}`);
}

export function searchTickers(query = '', limit = 15): Promise<{ query: string; results: SearchResult[] }> {
  return request(`/api/search?q=${encodeURIComponent(query)}&limit=${limit}`);
}

export function fetchCandles(
  params: DetectionSettings & {
    symbol: string;
    resolution: Resolution;
    auto_fetch?: boolean;
  }
): Promise<CandlesResponse> {
  const qs = new URLSearchParams({
    symbol: params.symbol,
    resolution: params.resolution,
    lookback_days: String(params.lookback_days),
    z_threshold: String(params.z_threshold),
    min_size: String(params.min_size),
    min_notional: String(params.min_notional),
    size_mode: params.size_mode,
    stale_ms: String(params.stale_ms),
    auto_stale: String(params.auto_stale ?? true),
    auto_adv: String(params.auto_adv ?? true),
    exclude_retail_subpenny: String(params.exclude_retail_subpenny ?? true),
    suppress_auction: String(params.suppress_auction),
    auto_fetch: String(params.auto_fetch ?? true),
  });
  return request(`/api/candles?${qs.toString()}`);
}

export function fetchBucketDetail(
  params: DetectionSettings & {
    symbol: string;
    resolution: Resolution;
    bucket_time: number;
    bvc_buy_fraction?: number | null;
    z_score?: number | null;
    baseline_oex_pct?: number | null;
    oex_pct?: number;
    oex_volume?: number;
    volume?: number;
    close?: number;
  }
): Promise<BucketDetail> {
  const qs = new URLSearchParams({
    symbol: params.symbol,
    resolution: params.resolution,
    bucket_time: String(params.bucket_time),
    min_size: String(params.min_size),
    min_notional: String(params.min_notional),
    size_mode: params.size_mode,
    stale_ms: String(params.stale_ms),
    auto_stale: String(params.auto_stale ?? true),
    auto_adv: String(params.auto_adv ?? true),
    exclude_retail_subpenny: String(params.exclude_retail_subpenny ?? true),
  });
  if (params.bvc_buy_fraction != null) qs.set('bvc_buy_fraction', String(params.bvc_buy_fraction));
  if (params.z_score != null) qs.set('z_score', String(params.z_score));
  if (params.baseline_oex_pct != null) qs.set('baseline_oex_pct', String(params.baseline_oex_pct));
  if (params.oex_pct != null) qs.set('oex_pct', String(params.oex_pct));
  if (params.oex_volume != null) qs.set('oex_volume', String(params.oex_volume));
  if (params.volume != null) qs.set('total_volume', String(params.volume));
  if (params.close != null) qs.set('ref_price', String(params.close));
  return request(`/api/trades?${qs.toString()}`);
}

export function fetchStatus(symbol: string): Promise<StatusResponse> {
  return request(`/api/status?symbol=${encodeURIComponent(symbol)}`);
}

export function triggerBackfill(
  symbol: string,
  days = 5,
  force = false
): Promise<{ mode: string; message: string }> {
  return request('/api/fetch', {
    method: 'POST',
    body: JSON.stringify({ symbol, days, force }),
  });
}
