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
import { PrintInspector } from './components/PrintInspector';
import { ScannerView } from './components/ScannerView';
import { DEFAULT_SETTINGS, SettingsDrawer } from './components/SettingsDrawer';
import { deriveDarkPoolLevels } from './lib/format';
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
    const targetSym = sym.toUpperCase().trim();
    const seq = ++intelSeqRef.current;
    try {
      const data = await fetchTickerIntel(targetSym);
      if (seq !== intelSeqRef.current || activeSymbolRef.current !== targetSym) return;
      setIntel(data);
    } catch {
      // Optional enrichment; chart & flow remain fully operational
    }
  }, []);

  const openBucketDetail = useCallback(
    async (bucket: CandleBucket, symOverride?: string, resOverride?: Resolution, cfgOverride?: DetectionSettings) => {
      const sym = symOverride ?? symbol;
      const res = resOverride ?? resolution;
      const cfg = cfgOverride ?? settings;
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
          ...cfg,
        });
        if (detailSeq !== detailSeqRef.current || activeSymbolRef.current !== sym) return;
        setBucketDetail(det);
        const st = await fetchStatus(sym);
        if (detailSeq === detailSeqRef.current && activeSymbolRef.current === sym) setStatusInfo(st);
      } catch (err) {
        if (detailSeq === detailSeqRef.current) {
          setStatusNote({ text: `Bucket detail error: ${(err as Error).message}`, tone: 'err' });
        }
      } finally {
        if (detailSeq === detailSeqRef.current) {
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
                } catch {}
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
            // Let watchdog tick inspect missing prints cleanly on unseeded tickers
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
      const reqId = ++reqSeqRef.current;
      if (!quiet) {
        stopPolling();
        setBannerMsg(`Loading ${sym} (${res})…`);
      }

      try {
        const data = await fetchCandles({ symbol: sym, resolution: res, auto_fetch: autoFetch, ...cfg });
        if (reqId !== reqSeqRef.current) return;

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

        const st = await fetchStatus(sym);
        if (reqId !== reqSeqRef.current) return;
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
        if (reqId !== reqSeqRef.current) return;
        const msg = (err as Error).message || 'Connection failed';
        if (isTransientError(err)) {
          setModeLabel('WAKING API');
          setModeState('connecting');
          setBannerMsg(`Backend waking or busy (${msg}) — retrying automatically…`);
          setStatusNote({ text: `Reconnecting to API: ${msg}`, tone: 'warn' });
          try {
            await wakeBackend({
              maxWaitMs: 90_000,
              onProgress: (sec) => {
                if (reqId === reqSeqRef.current) {
                  setBannerMsg(`Waiting for API server recovery (${sec}s)…`);
                }
              },
            });
            if (reqId !== reqSeqRef.current) return;
            void loadDataRef.current({ sym, res, cfg, quiet: false, autoFetch });
            return;
          } catch (wakeErr) {
            if (reqId !== reqSeqRef.current) return;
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
      const clean = nextSym.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
      if (!clean) return;
      userSelectedSymRef.current = true;
      bootAbortRef.current?.abort();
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

  const refreshMacro = useCallback(async () => {
    try {
      const m = await fetchMacro();
      setMacroItems(m.items || []);
      setMacroSource(m.source || 'unavailable');
    } catch {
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

      void refreshMacro();
      let initSym = activeSymbolRef.current || 'NVDA';
      try {
        const defs = await fetchDefaults();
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
      if (ctrl.signal.aborted) return;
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
    <div className="flex min-h-screen flex-col bg-zinc-950 text-zinc-100">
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
              ? 'flex flex-wrap items-center justify-center gap-3 border-b border-red-900/60 bg-red-950/30 px-4 py-1.5 text-center font-mono text-[11px] text-red-300'
              : 'flex flex-wrap items-center justify-center gap-3 border-b border-zinc-800 bg-zinc-900/90 px-4 py-1.5 text-center font-mono text-[11px] text-amber-300'
          }
        >
          <span>{bannerMsg}</span>
          {modeState === 'error' && (
            <button
              type="button"
              onClick={() => void connectAndHydrate()}
              className="rounded border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-200 hover:bg-red-500/25"
            >
              Retry Connection
            </button>
          )}
        </div>
      )}

      <main className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col border-x border-zinc-900 min-h-0">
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
      </main>

      <footer className="flex flex-wrap items-center gap-3 border-t border-zinc-800 bg-zinc-950 px-4 py-1.5 font-mono text-[11px] text-zinc-500">
        <span className="font-semibold text-zinc-300">STRATUM · ASKROVANE PVT LTD</span>
        <span className="text-zinc-800">|</span>
        <span>{cacheText}</span>
        <span className="text-zinc-800">|</span>
        <span>
          API: {statusInfo?.api_calls_used_last_min ?? 0} / {statusInfo?.api_calls_limit_rpm ?? 180} req/min
        </span>
        <span className="text-zinc-800">|</span>
        <span
          className={
            statusNote.tone === 'err'
              ? 'text-red-400'
              : statusNote.tone === 'warn'
                ? 'text-amber-400'
                : statusNote.tone === 'ok'
                  ? 'text-emerald-400'
                  : 'text-zinc-500'
          }
        >
          {statusNote.text}
        </span>
        {activeView === 'terminal' && inspectorCollapsed && (
          <button
            type="button"
            onClick={() => setInspectorCollapsed(false)}
            className="ml-auto rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-200 hover:border-zinc-700"
          >
            Show Inspector
          </button>
        )}
      </footer>

      <SettingsDrawer
        open={settingsOpen}
        value={settings}
        onClose={() => setSettingsOpen(false)}
        onApply={(next) => {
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
