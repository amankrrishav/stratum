import type {
  BucketDetail,
  CacheHealthResponse,
  CandlesResponse,
  DetectionSettings,
  FinraMoversResponse,
  MacroResponse,
  Resolution,
  ScannerWarmStatus,
  ScannerWatchlistResponse,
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
    const reqHeaders = new Headers(fetchOpts.headers);
    if (fetchOpts.body != null && !reqHeaders.has('Content-Type')) {
      reqHeaders.set('Content-Type', 'application/json');
    }
    res = await fetch(url, {
      ...fetchOpts,
      headers: reqHeaders,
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

export function fetchDefaults(signal?: AbortSignal): Promise<{ tickers: string[]; thresholds: Partial<DetectionSettings> }> {
  return request('/api/defaults', { signal });
}

export function fetchMacro(signal?: AbortSignal): Promise<MacroResponse> {
  return request('/api/macro', { timeoutMs: 25_000, signal });
}

export function fetchTickerIntel(symbol: string, force = false, signal?: AbortSignal): Promise<TickerIntel> {
  return request(`/api/ticker-intel?symbol=${encodeURIComponent(symbol)}&force=${force}`, {
    timeoutMs: 40_000,
    signal,
  });
}

export function searchTickers(
  query = '',
  limit = 15,
  signal?: AbortSignal
): Promise<{ query: string; results: SearchResult[] }> {
  return request(`/api/search?q=${encodeURIComponent(query)}&limit=${limit}`, { signal });
}

export function fetchCandles(
  params: DetectionSettings & {
    symbol: string;
    resolution: Resolution;
    auto_fetch?: boolean;
    signal?: AbortSignal;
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
  return request(`/api/candles?${qs.toString()}`, { timeoutMs: 45_000, signal: params.signal });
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
    signal?: AbortSignal;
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
  return request(`/api/trades?${qs.toString()}`, { timeoutMs: 45_000, signal: params.signal });
}

export function fetchStatus(symbol: string, signal?: AbortSignal): Promise<StatusResponse> {
  return request(`/api/status?symbol=${encodeURIComponent(symbol)}`, { timeoutMs: 20_000, signal });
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

export function fetchWatchlistScanner(
  params: DetectionSettings & {
    symbols?: string[];
    resolution: '1m' | '1h' | '1d';
    sort_by?: 'score' | 'z_score' | 'oex_pct' | 'notional' | 'short_pct' | 'net_delta';
    limit?: number;
    signal?: AbortSignal;
  }
): Promise<ScannerWatchlistResponse> {
  const qs = new URLSearchParams({
    mode: 'watchlist',
    resolution: params.resolution,
    lookback_days: String(params.lookback_days),
    z_threshold: String(params.z_threshold),
    min_size: String(params.min_size),
    min_notional: String(params.min_notional),
    size_mode: params.size_mode,
    stale_ms: String(params.stale_ms),
    auto_stale: String(params.auto_stale),
    auto_adv: String(params.auto_adv),
    exclude_retail_subpenny: String(params.exclude_retail_subpenny),
    suppress_auction: String(params.suppress_auction),
    sort_by: params.sort_by || 'score',
    limit: String(params.limit ?? 25),
  });
  if (params.symbols && params.symbols.length > 0) {
    qs.set('symbols', params.symbols.join(','));
  }
  return request(`/api/scanner?${qs.toString()}`, { timeoutMs: 35_000, signal: params.signal });
}

export function fetchFinraMoversScanner(
  opts: { min_total_vol?: number; limit?: number; signal?: AbortSignal } = {}
): Promise<FinraMoversResponse> {
  const qs = new URLSearchParams({
    mode: 'finra_movers',
    min_total_vol: String(opts.min_total_vol ?? 500_000),
    limit: String(opts.limit ?? 35),
  });
  return request(`/api/scanner?${qs.toString()}`, { timeoutMs: 25_000, signal: opts.signal });
}

export function warmScanner(
  symbols?: string[],
  days = 1,
  force = false
): Promise<{ started: boolean; queued_symbols: string[]; message: string }> {
  return request('/api/scanner/warm', {
    method: 'POST',
    body: JSON.stringify({ symbols: symbols?.length ? symbols : null, days, force }),
    timeoutMs: 25_000,
  });
}

export function fetchCacheStats(): Promise<CacheHealthResponse> {
  return request('/api/cache/stats', { timeoutMs: 15_000 });
}

export function pruneCache(keepDays = 45, pruneQuotesDays = 14): Promise<{
  total_deleted: number;
  db_size_bytes: number;
  wal_size_bytes: number;
}> {
  return request('/api/cache/prune', {
    method: 'POST',
    body: JSON.stringify({ keep_days: keepDays, prune_quotes_days: pruneQuotesDays }),
    timeoutMs: 25_000,
  });
}

export function subscribeStatusStream(
  symbol: string,
  handlers: {
    onStatus: (status: StatusResponse) => void;
    onComplete?: (status: StatusResponse) => void;
    onError?: () => void;
  }
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    handlers.onError?.();
    return () => {};
  }

  const url = `${API_BASE}/api/stream/status?symbol=${encodeURIComponent(symbol)}`;
  const es = new EventSource(url);
  let closed = false;

  const cleanup = () => {
    if (!closed) {
      closed = true;
      es.close();
    }
  };

  es.addEventListener('status', (ev) => {
    if (closed) return;
    try {
      const data = JSON.parse((ev as MessageEvent).data) as StatusResponse;
      handlers.onStatus(data);
    } catch {}
  });

  es.addEventListener('complete', (ev) => {
    if (closed) return;
    try {
      const data = JSON.parse((ev as MessageEvent).data) as StatusResponse;
      handlers.onComplete?.(data);
    } catch {}
    cleanup();
  });

  es.addEventListener('error', (ev) => {
    if (closed) return;
    const rawData = (ev as MessageEvent).data;
    if (typeof rawData === 'string' && rawData) {
      try {
        const data = JSON.parse(rawData) as StatusResponse;
        handlers.onComplete?.(data);
        cleanup();
        return;
      } catch {}
    }
    cleanup();
    handlers.onError?.();
  });

  return cleanup;
}

export function subscribeScannerStream(
  opts: { symbols?: string[]; resolution?: '1m' | '1h' | '1d' },
  handlers: {
    onSnapshot: (snap: ScannerWatchlistResponse) => void;
    onComplete?: (warmStatus: ScannerWarmStatus) => void;
    onError?: () => void;
  }
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    handlers.onError?.();
    return () => {};
  }

  const qs = new URLSearchParams({ resolution: opts.resolution || '1h' });
  if (opts.symbols?.length) qs.set('symbols', opts.symbols.join(','));
  const es = new EventSource(`${API_BASE}/api/stream/scanner?${qs.toString()}`);
  let closed = false;

  const cleanup = () => {
    if (!closed) {
      closed = true;
      es.close();
    }
  };

  es.addEventListener('scanner', (ev) => {
    if (closed) return;
    try {
      const data = JSON.parse((ev as MessageEvent).data) as ScannerWatchlistResponse;
      handlers.onSnapshot(data);
    } catch {}
  });

  es.addEventListener('complete', (ev) => {
    if (closed) return;
    try {
      const data = JSON.parse((ev as MessageEvent).data) as ScannerWarmStatus;
      handlers.onComplete?.(data);
    } catch {}
    cleanup();
  });

  es.addEventListener('error', () => {
    cleanup();
    handlers.onError?.();
  });

  return cleanup;
}
