import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IS_REMOTE_API,
  fetchBucketDetail,
  fetchCandles,
  fetchDefaults,
  fetchMacro,
  fetchStatus,
  fetchTickerIntel,
  isTransientError,
  subscribeStatusStream,
  triggerBackfill,
  wakeBackend,
} from './api';
import { DualChartPane } from './components/DualChartPane';
import { FlowGrid } from './components/FlowGrid';
import { IntelligenceHub } from './components/IntelligenceHub';
import { MacroStrip } from './components/MacroStrip';
import { MultiChartsGrid } from './components/MultiChartsGrid';
import { Navbar } from './components/Navbar';
import { OverviewShowcase } from './components/OverviewShowcase';
import { PrintInspector } from './components/PrintInspector';
import { ScannerView } from './components/ScannerView';
import { DEFAULT_SETTINGS, SettingsDrawer } from './components/SettingsDrawer';
import { deriveDarkPoolLevels, sanitizeSymbol } from './lib/format';
import type {
  BucketDetail,
  CandleBucket,
  DetectionSettings,
  MacroQuote,
  Resolution,
  StatusResponse,
  TickerIntel,
  ViewTab,
} from './types';

const DEFAULT_TICKERS = ['NBIS', 'AAOI', 'AEHR', 'CRDO', 'APLD', 'COHR', 'VST', 'AVGO', 'NVDA'];
const DP_POLL_MS = 1500;
const DP_OPTIMAL_TIMEOUT_MS = 12000;
const DP_RECOVERY_TIMEOUT_MS = 28000;
const DP_MAX_POLL_ERRORS = 4;

const isAbortErr = (err: unknown): boolean =>
  (err instanceof Error || err instanceof DOMException) && err.name === 'AbortError';

export default function App() {
  const [symbol, setSymbol] = useState('NVDA');
  const [tickers, setTickers] = useState<string[]>(DEFAULT_TICKERS);
  const [resolution, setResolution] = useState<Resolution>('1h');
  const [activeView, setActiveView] = useState<ViewTab>('terminal');
  const [settings, setSettings] = useState<DetectionSettings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [candles, setCandles] = useState<CandleBucket[]>([]);
  const [modeLabel, setModeLabel] = useState('CONNECTING');
  const [modeState, setModeState] = useState<'live' | 'demo' | 'error' | 'connecting'>('connecting');
  const [effNotional, setEffNotional] = useState(200_000);
  const [effStaleMs, setEffStaleMs] = useState(500);
  const [baselineMode, setBaselineMode] = useState('rolling_20');
  const [showExtHours, setShowExtHours] = useState(true);

  const [intel, setIntel] = useState<TickerIntel | null>(null);
  const [macroItems, setMacroItems] = useState<MacroQuote[]>([]);
  const [macroSource, setMacroSource] = useState('unavailable');

  const [selectedBucket, setSelectedBucket] = useState<CandleBucket | null>(null);
  const [bucketDetail, setBucketDetail] = useState<BucketDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);

  const [bannerMsg, setBannerMsg] = useState<string | null>(
    IS_REMOTE_API ? 'Connecting to Stratum API server…' : null
  );
  const [statusInfo, setStatusInfo] = useState<StatusResponse | null>(null);
  const [statusNote, setStatusNote] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' | 'muted' }>({
    text: 'Lee-Ready + EMO + BVC active (zero ML)',
    tone: 'muted',
  });
  const [backfillBusy, setBackfillBusy] = useState(false);

  const reqSeqRef = useRef(0);
  const intelSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);
  const sseCleanupRef = useRef<(() => void) | null>(null);
  const bootAbortRef = useRef<AbortController | null>(null);
  const candlesAbortRef = useRef<AbortController | null>(null);
  const intelAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const userSelectedSymRef = useRef(false);
  const activeSymbolRef = useRef(symbol);
  activeSymbolRef.current = symbol;
  const selectedBucketRef = useRef(selectedBucket);
  selectedBucketRef.current = selectedBucket;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current != null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (sseCleanupRef.current) {
      sseCleanupRef.current();
      sseCleanupRef.current = null;
    }
  }, []);

  const loadIntel = useCallback(async (sym: string) => {
    const targetSym = sanitizeSymbol(sym);
    if (!targetSym) return;
    intelAbortRef.current?.abort();
    const ctrl = new AbortController();
    intelAbortRef.current = ctrl;
    const seq = ++intelSeqRef.current;
    try {
      const data = await fetchTickerIntel(targetSym, false, ctrl.signal);
      if (ctrl.signal.aborted || seq !== intelSeqRef.current || activeSymbolRef.current !== targetSym) return;
      setIntel(data);
    } catch (err) {
      if (isAbortErr(err)) return;
      // Optional enrichment; chart & flow remain fully operational
    }
  }, []);

  const openBucketDetail = useCallback(
    async (bucket: CandleBucket, symOverride?: string, resOverride?: Resolution, cfgOverride?: DetectionSettings) => {
      const sym = symOverride ?? symbol;
      const res = resOverride ?? resolution;
      const cfg = cfgOverride ?? settings;
      detailAbortRef.current?.abort();
      const ctrl = new AbortController();
      detailAbortRef.current = ctrl;
      const detailSeq = ++detailSeqRef.current;

      setSelectedBucket(bucket);
      setInspectorCollapsed(false);
      setDetailLoading(true);
      try {
        const det = await fetchBucketDetail({
          symbol: sym,
          resolution: res,
          bucket_time: bucket.time,
          bvc_buy_fraction: bucket.bvc_buy_fraction,
          z_score: bucket.z_score,
          baseline_oex_pct: bucket.baseline_oex_pct,
          oex_pct: bucket.oex_pct,
          oex_volume: bucket.oex_volume,
          volume: bucket.volume,
          close: bucket.close,
          signal: ctrl.signal,
          ...cfg,
        });
        if (ctrl.signal.aborted || detailSeq !== detailSeqRef.current || activeSymbolRef.current !== sym) return;
        setBucketDetail(det);
        const st = await fetchStatus(sym, ctrl.signal);
        if (!ctrl.signal.aborted && detailSeq === detailSeqRef.current && activeSymbolRef.current === sym) {
          setStatusInfo(st);
        }
      } catch (err) {
        if (isAbortErr(err)) return;
        if (detailSeq === detailSeqRef.current) {
          setStatusNote({ text: `Bucket detail error: ${(err as Error).message}`, tone: 'err' });
        }
      } finally {
        if (detailSeq === detailSeqRef.current && !ctrl.signal.aborted) {
          setDetailLoading(false);
        }
      }
    },
    [symbol, resolution, settings]
  );

  const loadDataRef = useRef<
    (opts?: {
      sym?: string;
      res?: Resolution;
      cfg?: DetectionSettings;
      quiet?: boolean;
      autoFetch?: boolean;
      syncIntel?: boolean;
    }) => Promise<void>
  >(async () => {});

  const schedulePoll = useCallback(
    (targetSym: string, res: Resolution, cfg: DetectionSettings) => {
      stopPolling();
      let ticks = 0;
      const startedAt = Date.now();
      let errors = 0;
      let recoveryAttempted = false;
      let forceRecoveryAttempted = false;

      const tick = async () => {
        if (activeSymbolRef.current !== targetSym) return;
        try {
          const st = await fetchStatus(targetSym);
          if (activeSymbolRef.current !== targetSym) return;
          errors = 0;
          setStatusInfo(st);
          ticks += 1;
          const elapsedMs = Date.now() - startedAt;
          const elapsedSec = Math.round(elapsedMs / 1000);

          if (st.fetch_in_progress) {
            if (elapsedMs >= DP_OPTIMAL_TIMEOUT_MS) {
              await loadDataRef.current({ sym: targetSym, res, cfg, quiet: true, autoFetch: false });
              if (activeSymbolRef.current !== targetSym) return;
              if (elapsedMs >= DP_RECOVERY_TIMEOUT_MS && !forceRecoveryAttempted) {
                forceRecoveryAttempted = true;
                setBannerMsg(`Auto-checker (${elapsedSec}s): dark pool trades delayed — forcing recovery retry…`);
                try {
                  await triggerBackfill(targetSym, 1, true);
                } catch {
                  // Next watchdog poll inspects status
                }
              } else {
                setBannerMsg(`${st.fetch_message || `Streaming ${targetSym} SIP trades…`} (${elapsedSec}s)`);
              }
            } else {
              setBannerMsg(st.fetch_message || `Streaming ${targetSym} SIP trades…`);
              if (ticks % 2 === 0) {
                await loadDataRef.current({ sym: targetSym, res, cfg, quiet: true, autoFetch: false });
              }
            }
            if (activeSymbolRef.current === targetSym) {
              pollTimerRef.current = window.setTimeout(tick, DP_POLL_MS);
            }
            return;
          }

          await loadDataRef.current({ sym: targetSym, res, cfg, quiet: true, autoFetch: false, syncIntel: true });
          if (activeSymbolRef.current !== targetSym) return;

          if (st.fetch_message && st.fetch_message.startsWith('Fetch error')) {
            setBannerMsg(null);
            setStatusNote({ text: st.fetch_message, tone: 'err' });
            stopPolling();
            return;
          }

          if (
            st.mode === 'live_delayed_sip' &&
            st.oex_prints_count === 0 &&
            !st.last_fetched_at &&
            !recoveryAttempted &&
            elapsedMs >= 2000
          ) {
            recoveryAttempted = true;
            setBannerMsg(`Auto-checker (${elapsedSec}s): dark pool trades missing — triggering recovery fetch…`);
            try {
              await triggerBackfill(targetSym, 1, elapsedMs >= DP_OPTIMAL_TIMEOUT_MS);
              if (activeSymbolRef.current === targetSym) {
                pollTimerRef.current = window.setTimeout(tick, DP_POLL_MS);
              }
              return;
            } catch (recErr) {
              setStatusNote({ text: `Recovery failed: ${(recErr as Error).message}`, tone: 'err' });
            }
          }

          setBannerMsg(null);
          stopPolling();
        } catch (err) {
          if (activeSymbolRef.current !== targetSym) return;
          errors += 1;
          if (errors <= DP_MAX_POLL_ERRORS) {
            setBannerMsg(`Reconnecting to ${targetSym} stream (${errors}/${DP_MAX_POLL_ERRORS})…`);
            pollTimerRef.current = window.setTimeout(tick, DP_POLL_MS * errors);
          } else {
            setBannerMsg(null);
            setStatusNote({ text: `Stream check paused: ${(err as Error).message}`, tone: 'err' });
            stopPolling();
          }
        }
      };

      const startHttpFallback = () => {
        if (activeSymbolRef.current !== targetSym) return;
        pollTimerRef.current = window.setTimeout(tick, DP_POLL_MS);
      };

      let sseUpdates = 0;
      sseCleanupRef.current = subscribeStatusStream(targetSym, {
        onStatus: (st) => {
          if (activeSymbolRef.current !== targetSym) return;
          sseUpdates += 1;
          setStatusInfo(st);
          const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
          if (st.fetch_in_progress) {
            setBannerMsg(
              elapsedSec >= DP_OPTIMAL_TIMEOUT_MS / 1000
                ? `${st.fetch_message || `Streaming ${targetSym} SIP trades…`} (${elapsedSec}s)`
                : st.fetch_message || `Streaming ${targetSym} SIP trades…`
            );
            if (sseUpdates % 2 === 0) {
              void loadDataRef.current({ sym: targetSym, res, cfg, quiet: true, autoFetch: false });
            }
          }
        },
        onComplete: async (st) => {
          if (activeSymbolRef.current !== targetSym) return;
          sseCleanupRef.current = null;
          setStatusInfo(st);
          await loadDataRef.current({ sym: targetSym, res, cfg, quiet: true, autoFetch: false, syncIntel: true });
          if (activeSymbolRef.current !== targetSym) return;
          if (st.fetch_message && st.fetch_message.toLowerCase().includes('error')) {
            setBannerMsg(null);
            setStatusNote({ text: st.fetch_message, tone: 'err' });
            return;
          }
          if (st.mode === 'live_delayed_sip' && st.oex_prints_count === 0 && !st.last_fetched_at) {
            startHttpFallback();
            return;
          }
          setBannerMsg(null);
        },
        onError: () => {
          sseCleanupRef.current = null;
          startHttpFallback();
        },
      });
    },
    [stopPolling]
  );

  const loadData = useCallback(
    async ({
      sym = symbol,
      res = resolution,
      cfg = settings,
      quiet = false,
      autoFetch = true,
      syncIntel = false,
    }: {
      sym?: string;
      res?: Resolution;
      cfg?: DetectionSettings;
      quiet?: boolean;
      autoFetch?: boolean;
      syncIntel?: boolean;
    } = {}) => {
      if (!quiet) {
        candlesAbortRef.current?.abort();
        stopPolling();
        setBannerMsg(`Loading ${sym} (${res})…`);
      }
      const ctrl = new AbortController();
      if (!quiet) {
        candlesAbortRef.current = ctrl;
      }
      const reqId = ++reqSeqRef.current;

      try {
        const data = await fetchCandles({
          symbol: sym,
          resolution: res,
          auto_fetch: autoFetch,
          signal: ctrl.signal,
          ...cfg,
        });
        if (ctrl.signal.aborted || reqId !== reqSeqRef.current) return;

        // Fetch ticker intelligence after /api/candles seeds daily_bars so Technicals, Beta & Footprint never race empty
        if (!quiet || syncIntel) {
          void loadIntel(sym);
        }

        const list = data.candles || [];
        setCandles(list);
        setEffNotional(data.effective_min_notional ?? 200_000);
        setEffStaleMs(data.effective_stale_ms ?? 500);
        setBaselineMode(data.baseline_mode || 'rolling_20');

        const isDemo = data.mode === 'demo_sample';
        setModeLabel(isDemo ? 'DEMO SAMPLE' : data.feed.toUpperCase());
        setModeState(data.mode === 'live_delayed_sip' ? 'live' : 'demo');
        if (data.warning) {
          setStatusNote({ text: data.warning, tone: 'warn' });
        } else {
          setStatusNote({ text: 'Lee-Ready + EMO + BVC active (zero ML)', tone: 'muted' });
        }

        if (!quiet || (syncIntel && !selectedBucketRef.current)) {
          const flagged = list.filter((c) => c.flagged);
          const tickBars = list.filter((c) => c.has_tick_data);
          const target = flagged.length
            ? flagged[flagged.length - 1]
            : tickBars.length
              ? tickBars[tickBars.length - 1]
              : null;
          if (target) {
            void openBucketDetail(target, sym, res, cfg);
          } else if (!quiet) {
            setSelectedBucket(null);
            setBucketDetail(null);
          }
        }

        const st = await fetchStatus(sym, ctrl.signal);
        if (ctrl.signal.aborted || reqId !== reqSeqRef.current) return;
        setStatusInfo(st);

        const hasTicks = list.some((c) => c.has_tick_data);
        const needsWatchdog =
          st.fetch_in_progress ||
          Boolean(data.warning && data.warning.includes('Refreshing')) ||
          (data.mode === 'live_delayed_sip' && !hasTicks);

        if (st.fetch_in_progress) {
          setBannerMsg(st.fetch_message || `Streaming ${sym} SIP trades…`);
          if (!quiet) schedulePoll(sym, res, cfg);
        } else if (!quiet && needsWatchdog) {
          setBannerMsg(`Verifying ${sym} dark pool trades…`);
          schedulePoll(sym, res, cfg);
        } else if (!quiet) {
          setBannerMsg(null);
        }
      } catch (err) {
        if (isAbortErr(err) || ctrl.signal.aborted || reqId !== reqSeqRef.current) return;
        const msg = (err as Error).message || 'Connection failed';
        if (isTransientError(err)) {
          setModeLabel('WAKING API');
          setModeState('connecting');
          setBannerMsg(`Backend waking or busy (${msg}) — retrying automatically…`);
          setStatusNote({ text: `Reconnecting to API: ${msg}`, tone: 'warn' });
          try {
            await wakeBackend({
              maxWaitMs: 90_000,
              signal: ctrl.signal,
              onProgress: (sec) => {
                if (reqId === reqSeqRef.current && !ctrl.signal.aborted) {
                  setBannerMsg(`Waiting for API server recovery (${sec}s)…`);
                }
              },
            });
            if (ctrl.signal.aborted || reqId !== reqSeqRef.current) return;
            void loadDataRef.current({ sym, res, cfg, quiet: false, autoFetch });
            return;
          } catch (wakeErr) {
            if (isAbortErr(wakeErr) || ctrl.signal.aborted || reqId !== reqSeqRef.current) return;
            setModeLabel('ERROR');
            setModeState('error');
            setStatusNote({ text: `Failed to load ${sym}: ${(wakeErr as Error).message}`, tone: 'err' });
            setBannerMsg(`Server unreachable: ${(wakeErr as Error).message}`);
            return;
          }
        }
        setModeLabel('ERROR');
        setModeState('error');
        setStatusNote({ text: `Failed to load ${sym}: ${msg}`, tone: 'err' });
        setBannerMsg(null);
      }
    },
    [symbol, resolution, settings, stopPolling, loadIntel, openBucketDetail, schedulePoll]
  );

  loadDataRef.current = loadData;

  const handleSelectSymbol = useCallback(
    (nextSym: string) => {
      const clean = sanitizeSymbol(nextSym);
      if (!clean) return;
      userSelectedSymRef.current = true;
      bootAbortRef.current?.abort();
      candlesAbortRef.current?.abort();
      intelAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      detailSeqRef.current += 1;
      activeSymbolRef.current = clean;
      selectedBucketRef.current = null;
      setSymbol(clean);
      setCandles([]);
      setIntel(null);
      setSelectedBucket(null);
      setBucketDetail(null);
      setDetailLoading(false);
      setTickers((prev) => (prev.includes(clean) ? prev : [clean, ...prev.slice(0, 8)]));
      void loadData({ sym: clean, res: resolution, cfg: settings });
    },
    [resolution, settings, loadData]
  );

  const handleSelectResolution = useCallback(
    (nextRes: Resolution) => {
      detailAbortRef.current?.abort();
      detailSeqRef.current += 1;
      setResolution(nextRes);
      setCandles([]);
      setSelectedBucket(null);
      setBucketDetail(null);
      setDetailLoading(false);
      void loadData({ sym: symbol, res: nextRes, cfg: settings });
    },
    [symbol, settings, loadData]
  );

  const runBackfill = useCallback(
    async (days: number) => {
      setBackfillBusy(true);
      setBannerMsg(`Starting ${days}d SIP stream for ${symbol}…`);
      try {
        const res = await triggerBackfill(symbol, days, false);
        setStatusNote({ text: res.message, tone: 'ok' });
        schedulePoll(symbol, resolution, settings);
      } catch (err) {
        setStatusNote({ text: `Backfill error: ${(err as Error).message}`, tone: 'err' });
        setBannerMsg(null);
      } finally {
        setBackfillBusy(false);
      }
    },
    [symbol, resolution, settings, schedulePoll]
  );

  const refreshMacro = useCallback(async (signal?: AbortSignal) => {
    try {
      const m = await fetchMacro(signal);
      if (signal?.aborted) return;
      setMacroItems(m.items || []);
      setMacroSource(m.source || 'unavailable');
    } catch (err) {
      if (isAbortErr(err)) return;
      setMacroSource('unavailable');
    }
  }, []);

  const connectAndHydrate = useCallback(async () => {
    bootAbortRef.current?.abort();
    const ctrl = new AbortController();
    bootAbortRef.current = ctrl;

    setModeState('connecting');
    setModeLabel(IS_REMOTE_API ? 'WAKING API' : 'CONNECTING');
    setBannerMsg(
      IS_REMOTE_API
        ? 'Connecting to Stratum API server (Render free tier wakes in ~30–60s after sleep)…'
        : 'Connecting to Stratum API…'
    );
    setStatusNote({ text: 'Establishing backend connection…', tone: 'muted' });

    try {
      await wakeBackend({
        maxWaitMs: 120_000,
        signal: ctrl.signal,
        onProgress: (sec) => {
          if (ctrl.signal.aborted) return;
          setModeState('connecting');
          setModeLabel('WAKING API');
          setBannerMsg(
            IS_REMOTE_API
              ? `Waking Render backend server (${sec}s)… Cold start typically takes 30–60s`
              : `Waiting for local API server (${sec}s)…`
          );
        },
      });
      if (ctrl.signal.aborted) return;

      void refreshMacro(ctrl.signal);
      let initSym = activeSymbolRef.current || 'NVDA';
      try {
        const defs = await fetchDefaults(ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (Array.isArray(defs.tickers) && defs.tickers.length) {
          setTickers(defs.tickers);
          if (!userSelectedSymRef.current) {
            initSym = defs.tickers.includes('NVDA') ? 'NVDA' : defs.tickers[0];
            activeSymbolRef.current = initSym;
            setSymbol(initSym);
          }
        }
      } catch {
        // Proceed with fallback default watchlist if /api/defaults temporarily fails
      }

      if (!ctrl.signal.aborted) {
        void loadDataRef.current({ sym: initSym, res: resolution, cfg: settings });
      }
    } catch (err) {
      if (ctrl.signal.aborted || isAbortErr(err)) return;
      const msg = (err as Error).message || 'Backend unreachable';
      setModeState('error');
      setModeLabel('ERROR');
      setBannerMsg(`Could not reach backend server: ${msg}`);
      setStatusNote({ text: `Connection failed: ${msg}`, tone: 'err' });
    }
  }, [refreshMacro, resolution, settings]);

  // Initial wake + Macro polling
  useEffect(() => {
    void connectAndHydrate();

    const macroId = window.setInterval(() => {
      if (!document.hidden) void refreshMacro();
    }, 60_000);

    const intelId = window.setInterval(() => {
      if (!document.hidden && activeSymbolRef.current) {
        void loadIntel(activeSymbolRef.current);
      }
    }, 60_000);

    return () => {
      bootAbortRef.current?.abort();
      candlesAbortRef.current?.abort();
      intelAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      stopPolling();
      window.clearInterval(macroId);
      window.clearInterval(intelId);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const levels = useMemo(
    () => deriveDarkPoolLevels(intel?.darkpool_footprint?.top_levels, candles),
    [intel, candles]
  );

  const spotPrice = intel?.spot_price ?? (candles.length ? candles[candles.length - 1].close : null);
  const changePct =
    intel?.change_pct ??
    (candles.length && candles[0].open > 0
      ? ((candles[candles.length - 1].close - candles[0].open) / candles[0].open) * 100
      : null);

  const cacheText = useMemo(() => {
    if (!statusInfo) return 'Cache: —';
    const age = statusInfo.last_fetched_at
      ? `${Math.max(1, Math.floor((Date.now() / 1000 - statusInfo.last_fetched_at) / 60))}m ago`
      : 'none';
    return `Cache: ${statusInfo.symbol} · ${(statusInfo.cached_dates || []).length}d ticks (${age}) · ${statusInfo.oex_prints_count.toLocaleString()} OEX prints`;
  }, [statusInfo]);

  return (
    <div className="flex min-h-screen flex-col bg-[#070b11] text-slate-100">
      <Navbar
        symbol={symbol}
        tickers={tickers}
        resolution={resolution}
        activeView={activeView}
        modeLabel={modeLabel}
        modeState={modeState}
        backfillBusy={backfillBusy}
        onSelectSymbol={handleSelectSymbol}
        onSelectResolution={handleSelectResolution}
        onSelectView={setActiveView}
        onBackfill={() => void runBackfill(5)}
        onOpenSettings={() => setSettingsOpen(true)}
        onRetryConnection={() => void connectAndHydrate()}
      />

      <MacroStrip
        items={macroItems}
        source={macroSource}
        activeSymbol={symbol}
        onSelectProxy={handleSelectSymbol}
      />

      {bannerMsg && (
        <div
          className={
            modeState === 'error'
              ? 'flex flex-wrap items-center justify-center gap-3 border-b border-rose-900/60 bg-rose-950/35 px-4 py-1.5 text-center font-mono text-[11px] text-rose-200'
              : 'flex flex-wrap items-center justify-center gap-3 border-b border-sky-500/20 bg-[#0d1522]/95 px-4 py-1.5 text-center font-mono text-[11px] text-amber-300'
          }
        >
          <span>{bannerMsg}</span>
          {modeState === 'error' ? (
            <button
              type="button"
              onClick={() => void connectAndHydrate()}
              className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-rose-100 hover:bg-rose-500/25"
            >
              Retry Connection
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setBannerMsg(null)}
              className="rounded border border-slate-700/80 px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-slate-200"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      <main className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col border-x border-slate-800/70 min-h-0">
        {activeView === 'terminal' && (
          <div className="flex flex-1 flex-col">
            <div className="flex flex-col lg:flex-row min-h-0">
              <div className="flex flex-1 flex-col min-w-0">
                <DualChartPane
                  symbol={symbol}
                  resolution={resolution}
                  candles={candles}
                  levels={levels}
                  selectedTime={selectedBucket?.time ?? null}
                  spotPrice={spotPrice}
                  changePct={changePct}
                  modeLabel={modeLabel}
                  effectiveNotional={effNotional}
                  effectiveStaleMs={effStaleMs}
                  baselineMode={baselineMode}
                  showExtendedHours={showExtHours}
                  onToggleExtendedHours={() => setShowExtHours((v) => !v)}
                  onSelectBucket={(b) => void openBucketDetail(b)}
                />

                <FlowGrid
                  symbol={symbol}
                  resolution={resolution}
                  candles={candles}
                  selectedTime={selectedBucket?.time ?? null}
                  onSelectBucket={(b) => void openBucketDetail(b)}
                />
              </div>

              <PrintInspector
                symbol={symbol}
                resolution={resolution}
                bucket={selectedBucket}
                detail={bucketDetail}
                loading={detailLoading}
                collapsed={inspectorCollapsed}
                onCollapse={() => setInspectorCollapsed(true)}
              />
            </div>

            {/* All 8 Institutional Intelligence Sections directly below Chart & Flow */}
            <IntelligenceHub symbol={symbol} intel={intel} candles={candles} embedded />
          </div>
        )}

        {activeView === 'scanner' && (
          <ScannerView
            activeSymbol={symbol}
            tickers={tickers}
            resolution={resolution}
            settings={settings}
            onSelectSymbol={(sym) => {
              setActiveView('terminal');
              handleSelectSymbol(sym);
            }}
          />
        )}

        {activeView === 'charts' && (
          <MultiChartsGrid
            activeSymbol={symbol}
            tickers={tickers}
            resolution={resolution}
            settings={settings}
            onSelectSymbol={(sym) => {
              setActiveView('terminal');
              handleSelectSymbol(sym);
            }}
          />
        )}

        {activeView === 'intelligence' && (
          <IntelligenceHub symbol={symbol} intel={intel} candles={candles} />
        )}

        {activeView === 'overview' && (
          <OverviewShowcase
            symbol={symbol}
            intel={intel}
            candles={candles}
            levels={levels}
            macroItems={macroItems}
            statusInfo={statusInfo}
            tickers={tickers}
            onNavigate={(view) => setActiveView(view)}
            onSelectSymbol={(sym) => {
              handleSelectSymbol(sym);
              setActiveView('terminal');
            }}
          />
        )}
      </main>

      <footer className="flex flex-wrap items-center gap-3 border-t border-slate-800/80 bg-[#070b11] px-4 py-2 font-mono text-[11px] text-slate-500">
        <span className="font-semibold text-slate-200">STRATUM · ASKROVANE PVT LTD</span>
        <span className="text-slate-700">|</span>
        <span>{cacheText}</span>
        <span className="text-slate-700">|</span>
        <span>
          API: {statusInfo?.api_calls_used_last_min ?? 0} / {statusInfo?.api_calls_limit_rpm ?? 180} req/min
        </span>
        <span className="text-slate-700">|</span>
        <span
          className={
            statusNote.tone === 'err'
              ? 'text-rose-400'
              : statusNote.tone === 'warn'
                ? 'text-amber-400'
                : statusNote.tone === 'ok'
                  ? 'text-emerald-400'
                  : 'text-slate-500'
          }
        >
          {statusNote.text}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {activeView !== 'overview' && (
            <button
              type="button"
              onClick={() => setActiveView('overview')}
              className="rounded-md border border-slate-800 bg-[#0b111b] px-2.5 py-0.5 text-[10px] text-slate-300 transition-colors hover:border-sky-500/35 hover:text-sky-200"
            >
              Capabilities
            </button>
          )}
          {activeView === 'terminal' && inspectorCollapsed && (
            <button
              type="button"
              onClick={() => setInspectorCollapsed(false)}
              className="rounded-md border border-sky-500/30 bg-[#0e1726] px-2.5 py-0.5 text-[10px] text-sky-200 transition-colors hover:border-sky-400/50"
            >
              Show Inspector
            </button>
          )}
        </div>
      </footer>

      <SettingsDrawer
        open={settingsOpen}
        value={settings}
        onClose={() => setSettingsOpen(false)}
        onApply={(next) => {
          detailAbortRef.current?.abort();
          detailSeqRef.current += 1;
          setSettings(next);
          setSelectedBucket(null);
          setBucketDetail(null);
          setDetailLoading(false);
          void loadData({ sym: symbol, res: resolution, cfg: next });
        }}
        onBackfill10d={() => void runBackfill(10)}
      />
    </div>
  );
}
