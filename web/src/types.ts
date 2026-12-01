export type Resolution = '1m' | '1h' | '1d' | '1w' | '1M' | '1Y';
export type SizeMode = 'or' | 'and';
export type FlowSide = 'BUY' | 'SELL' | 'MIXED' | 'UNKNOWN';
export type ViewTab = 'terminal' | 'charts' | 'intelligence';

export interface CandleBucket {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oex_volume: number;
  oex_pct: number;
  large_prints: number;
  notional: number;
  z_score: number | null;
  baseline_oex_pct: number | null;
  flagged: boolean;
  auction_window: boolean;
  side: FlowSide | null;
  buy_pct: number;
  sell_pct: number;
  unk_pct: number;
  stale_count: number;
  bvc_buy_fraction: number | null;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  programs: number;
  has_tick_data: boolean;
  session: 'PRE' | 'REG' | 'POST';
}

export interface ClassifiedPrint {
  ts: string;
  ts_ms: number;
  price: number;
  size: number;
  notional: number;
  exchange: string;
  tape: string;
  conditions: string[];
  lr_side: string;
  emo_side: string;
  final_side: string;
  conf: number;
  bid: number | null;
  ask: number | null;
  quote_age_ms: number | null;
  stale: boolean;
  iso: boolean;
  late_report: boolean;
  retail_subpenny: boolean;
  reason: string;
  cluster_id: number | null;
}

export interface ClusterProgram {
  cluster_id: number;
  side: string;
  print_count: number;
  total_shares: number;
  total_notional: number;
  start_ts: string;
  end_ts: string;
}

export interface BucketDetail {
  symbol: string;
  resolution: string;
  bucket_time: number;
  bucket_end_time: number;
  side: string | null;
  buy_pct: number;
  sell_pct: number;
  unk_pct: number;
  stale_count: number;
  late_count: number;
  retail_count: number;
  effective_stale_ms: number;
  bvc_buy_fraction: number | null;
  confidence: string | null;
  bvc_agrees: boolean | null;
  oex_volume: number;
  total_volume: number;
  oex_pct: number;
  baseline_oex_pct: number | null;
  z_score: number | null;
  large_prints: number;
  total_notional: number;
  auction_window: boolean;
  programs: ClusterProgram[];
  trades: ClassifiedPrint[];
  quotes_enriched: number;
  api_calls_used: number;
}

export interface CandlesResponse {
  symbol: string;
  resolution: string;
  mode: 'live_delayed_sip' | 'cached_only' | 'demo_sample';
  feed: string;
  tick_days_cached: string[];
  candles: CandleBucket[];
  api_calls_remaining_rpm: number;
  effective_min_notional: number;
  adv_dollars_20d: number;
  effective_stale_ms: number;
  baseline_mode: string;
  warning: string | null;
}

export interface StatusResponse {
  symbol: string;
  alpaca_configured: boolean;
  mode: 'live_delayed_sip' | 'demo_sample';
  feed: string;
  cached_dates: string[];
  minute_buckets_count: number;
  oex_prints_count: number;
  quotes_count: number;
  daily_bars_count: number;
  last_fetched_at: number | null;
  api_calls_used_last_min: number;
  api_calls_limit_rpm: number;
  fetch_in_progress: boolean;
  fetch_message: string;
}

export interface MacroQuote {
  id: string;
  label: string;
  symbol: string;
  proxy_symbol: string;
  price: number | null;
  prev_close: number | null;
  change: number | null;
  change_pct: number | null;
  unit: string;
  as_of: number | null;
}

export interface MacroResponse {
  items: MacroQuote[];
  source: 'live' | 'cached' | 'unavailable';
  updated_at: number;
}

export interface DarkPoolLevel {
  price: number;
  oex_volume: number;
  notional: number;
  prints_count?: number;
  share_pct: number;
  side: FlowSide;
}

export interface SearchResult {
  symbol: string;
  name: string;
  exchange: string;
}

export interface DetectionSettings {
  z_threshold: number;
  min_size: number;
  min_notional: number;
  size_mode: SizeMode;
  lookback_days: number;
  stale_ms: number;
  auto_stale: boolean;
  auto_adv: boolean;
  exclude_retail_subpenny: boolean;
  suppress_auction: boolean;
}

export interface PivotSet {
  s3?: number | null;
  s2?: number | null;
  s1?: number | null;
  pivot?: number | null;
  r1?: number | null;
  r2?: number | null;
  r3?: number | null;
}

export interface AnalystRow {
  analyst_name: string;
  firm: string;
  stars: number;
  action: string;
  rating: string;
  price_target: number;
  date: string;
}

export interface OscillatorRow {
  name: string;
  period: string;
  value: number;
  signal: string;
  interpretation: string;
}

export interface MovingAverageRow {
  type: string;
  period: number;
  value: number;
  distance: number;
  distance_pct: number;
  signal: string;
}

export interface EarningsQuarterRow {
  fiscal_quarter: string;
  report_date: string;
  eps_est: number | null;
  eps_actual: number | null;
  eps_surprise?: number | null;
  eps_surprise_pct?: number | null;
  no_of_estimates?: string;
}

export interface TickerIntel {
  symbol: string;
  name?: string;
  exchange?: string;
  sector?: string;
  industry?: string;
  spot_price?: number | null;
  prev_close?: number | null;
  change?: number | null;
  change_pct?: number | null;
  source?: string;
  updated_at?: number;
  key_facts?: Array<{
    tag: string;
    type: string;
    headline: string;
    detail: string;
  }>;
  key_stats?: {
    valuation?: Record<string, number | null>;
    profitability?: Record<string, number | null>;
    share_structure?: Record<string, number | null>;
    trading_liquidity?: Record<string, number | null>;
  };
  analyst_ratings?: {
    consensus_rating?: string;
    consensus_score?: number;
    price_target_avg?: number;
    price_target_high?: number;
    price_target_low?: number;
    buy_count?: number;
    hold_count?: number;
    sell_count?: number;
    total_analysts?: number;
    analysts_table?: AnalystRow[];
    source?: string;
  };
  darkpool_footprint?: {
    oex_pct_session?: number | null;
    oex_volume_session?: number;
    total_volume_session?: number;
    adv_dollars_20d?: number | null;
    buy_pct?: number;
    sell_pct?: number;
    unknown_pct?: number;
    net_side?: FlowSide;
    top_levels?: DarkPoolLevel[];
  };
  technicals?: {
    summary_rating?: string;
    summary_score?: number;
    oscillators_rating?: string;
    oscillators_counts?: { buy?: number; neutral?: number; sell?: number };
    moving_averages_rating?: string;
    moving_averages_counts?: { buy?: number; sell?: number };
    oscillators?: OscillatorRow[];
    moving_averages?: MovingAverageRow[];
    pivots?: Record<string, PivotSet>;
  };
  earnings?: {
    date?: string;
    consensus_eps_estimate?: number | null;
    consensus_revenue_estimate?: number | null;
  };
  earnings_history?: EarningsQuarterRow[];
  financials?: {
    total_revenue?: number | null;
    gross_profit?: number | null;
    operating_income?: number | null;
    net_income?: number | null;
    gross_margin_pct?: number | null;
    operating_margin_pct?: number | null;
    net_margin_pct?: number | null;
  };
  company_profile?: {
    sector?: string;
    industry?: string;
    ceo?: string;
    employees?: string | number;
    website?: string;
    headquarters?: string;
    description?: string;
    market_cap?: number;
  };
  news?: Array<{
    title: string;
    publisher?: string;
    link?: string;
    published_at?: number | null;
  }>;
}
