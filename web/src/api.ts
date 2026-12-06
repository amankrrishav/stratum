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

export const DEFAULT_REMOTE_API = 'https://darkpool-detector-api.onrender.com';

function resolveApiBase(): string {
  const params = new URLSearchParams(window.location.search);
  const paramApi = params.get('api')?.trim() || '';
  if (paramApi.toLowerCase() === 'reset') {
    localStorage.removeItem('dp_api_base');
  } else if (paramApi) {
    localStorage.setItem('dp_api_base', paramApi);
    return paramApi.replace(/\/$/, '');
  }

  const storedApi = localStorage.getItem('dp_api_base')?.trim() || '';
  const isHttpsPage = window.location.protocol === 'https:';
  if (storedApi && !(isHttpsPage && storedApi.startsWith('http://'))) {
    return storedApi.replace(/\/$/, '');
  }

  if (window.location.hostname.endsWith('github.io')) {
    return DEFAULT_REMOTE_API;
  }
  return '';
}

export const API_BASE = resolveApiBase();
export const IS_REMOTE_API = Boolean(API_BASE);

const TRANSIENT_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 524]);

export class ApiError extends Error {
  status?: number;
  transient: boolean;

  constructor(message: string, opts: { status?: number; transient: boolean }) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.transient = opts.transient;
  }
}

export function isTransientError(err: unknown): boolean {
  if (err instanceof ApiError) return err.transient;
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TypeError') return true;
    const msg = err.message.toLowerCase();
    return (
      msg.includes('timeout') ||
      msg.includes('failed to fetch') ||
      msg.includes('network') ||
      msg.includes('load failed')
    );
  }
  return false;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const id = window.setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        window.clearTimeout(id);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

async function requestOnce<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<T> {
  const url = `${API_BASE}${path}`;
  const { timeoutMs = 35_000, signal: callerSignal, ...fetchOpts } = options;
  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => controller.abort();
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...fetchOpts,
      signal: callerSignal?.aborted ? callerSignal : controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new ApiError(`Request timeout (${Math.round(timeoutMs / 1000)}s)`, { transient: true });
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(err instanceof Error ? err.message : 'Network error', { transient: true });
  } finally {
    window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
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
    throw new ApiError(msg, {
      status: res.status,
      transient: TRANSIENT_STATUS_CODES.has(res.status),
    });
  }

  return res.json() as Promise<T>;
}

async function request<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number; retries?: number } = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const maxRetries = options.retries ?? (method === 'GET' ? 2 : 0);

  let attempt = 0;
  while (true) {
    try {
      return await requestOnce<T>(path, options);
    } catch (err) {
      if (options.signal?.aborted) throw err;
      if (attempt >= maxRetries || !isTransientError(err)) {
        throw err;
      }
      attempt += 1;
      const delayMs = 1200 * attempt + Math.round(Math.random() * 400);
      await sleep(delayMs, options.signal ?? undefined);
    }
  }
}

export interface HealthResponse {
  status: string;
  product: string;
  alpaca_configured: boolean;
  feed: string;
  off_exchange_code: string;
}

export function pingHealth(timeoutMs = 20_000, signal?: AbortSignal): Promise<HealthResponse> {
  return requestOnce<HealthResponse>('/api/health', { timeoutMs, signal });
}

/**
 * Wake remote API container (Render free tier cold boots can take 30-75s after sleep).
 * Probes `/api/health` until 200 OK or maxWaitMs expires, reporting elapsed seconds to the UI.
 */
export async function wakeBackend(opts: {
  onProgress?: (elapsedSec: number, attempt: number) => void;
  maxWaitMs?: number;
  signal?: AbortSignal;
} = {}): Promise<HealthResponse> {
  const { onProgress, maxWaitMs = 120_000, signal } = opts;
  const startedAt = Date.now();
  let attempt = 0;
  let lastErr: unknown;

  const progressTimer = onProgress
    ? window.setInterval(() => {
        const sec = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
        onProgress(sec, attempt);
      }, 1000)
    : null;

  try {
    while (Date.now() - startedAt < maxWaitMs) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      attempt += 1;
      try {
        return await pingHealth(25_000, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        lastErr = err;
        if (!isTransientError(err)) throw err;
        onProgress?.(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)), attempt);
        const remaining = maxWaitMs - (Date.now() - startedAt);
        if (remaining <= 0) break;
        await sleep(Math.min(2200, remaining), signal);
      }
    }
  } finally {
    if (progressTimer != null) window.clearInterval(progressTimer);
  }

  throw lastErr instanceof Error
    ? lastErr
    : new ApiError('Backend server did not respond in time', { transient: true });
}

export function fetchDefaults(): Promise<{ tickers: string[]; thresholds: Partial<DetectionSettings> }> {
  return request('/api/defaults');
}

export function fetchMacro(): Promise<MacroResponse> {
  return request('/api/macro', { timeoutMs: 25_000 });
}

export function fetchTickerIntel(symbol: string, force = false): Promise<TickerIntel> {
  return request(`/api/ticker-intel?symbol=${encodeURIComponent(symbol)}&force=${force}`, {
    timeoutMs: 40_000,
  });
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
  return request(`/api/candles?${qs.toString()}`, { timeoutMs: 45_000 });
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
  return request(`/api/trades?${qs.toString()}`, { timeoutMs: 45_000 });
}

export function fetchStatus(symbol: string): Promise<StatusResponse> {
  return request(`/api/status?symbol=${encodeURIComponent(symbol)}`, { timeoutMs: 20_000 });
}

export function triggerBackfill(
  symbol: string,
  days = 5,
  force = false
): Promise<{ mode: string; message: string }> {
  return request('/api/fetch', {
    method: 'POST',
    body: JSON.stringify({ symbol, days, force }),
    timeoutMs: 30_000,
  });
}
