// ============================================================================
// WonderTech BI — Shared Domain Types (API, Web & Future Mobile)
// ============================================================================

export type UserRole = 'admin' | 'editor' | 'viewer';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export interface BrandingSettings {
  appName: string;
  tagline: string;
  logoText: string;
  logoUrl?: string;
  primaryColor: string;
  accentColor: string;
  defaultTheme: 'dark' | 'light';
  freelancerName: string;
  freelancerWebsite?: string;
  footerText: string;
}

export type AIProviderId =
  | 'deterministic'
  | 'groq'
  | 'nvidia'
  | 'openrouter'
  | 'gemini'
  | 'openai'
  | 'ollama'
  | 'custom';

export interface AISettings {
  provider: AIProviderId;
  baseUrl: string;
  model: string;
  apiKey?: string;
  hasApiKey?: boolean;
  temperature: number;
  /** Provider tried automatically when the primary fails (rate limit, quota, outage). 'none' disables it. */
  fallbackProvider?: AIProviderId | 'none';
  /** Saved key / model per provider, so switching primary <-> fallback never loses a key. Keys are never sent to the browser. */
  profiles?: Partial<Record<AIProviderId, AIProviderProfile>>;
}

export interface AIProviderProfile {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  hasApiKey?: boolean;
}

export interface AIProviderPreset {
  id: AIProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  requiresKey: boolean;
  freeTierNote: string;
}

export const AI_PROVIDER_PRESETS: AIProviderPreset[] = [
  {
    id: 'deterministic',
    label: 'Built-In Smart Auto-Analyst (Offline / No Key)',
    baseUrl: '',
    defaultModel: 'wondertech-local-heuristics',
    suggestedModels: ['wondertech-local-heuristics'],
    requiresKey: false,
    freeTierNote: '100% offline DuckDB + TypeScript intelligence — zero API cost.'
  },
  {
    id: 'groq',
    label: 'Groq (Ultra-Fast Free Tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    suggestedModels: [
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3.8-27b'
    ],
    requiresKey: true,
    freeTierNote: 'Free API key at console.groq.com — fastest inference for SQL & insights.'
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM (Free Developer Credits)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    suggestedModels: [
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'nvidia/nemotron-3-super-120b-a12b',
      'nvidia/nemotron-3-ultra-550b-a55b',
      'meta/llama-3.3-70b-instruct',
      'qwen/qwen2.5-coder-32b-instruct',
      'deepseek-ai/deepseek-r1'
    ],
    requiresKey: true,
    freeTierNote: 'Free API key at build.nvidia.com — great for coding & SQL reasoning.'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (Free & Paid Models)',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    suggestedModels: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen-2.5-coder-32b-instruct:free',
      'deepseek/deepseek-r1:free',
      'google/gemini-2.0-flash-exp:free'
    ],
    requiresKey: true,
    freeTierNote: 'Use any :free model on openrouter.ai with your API key.'
  },
  {
    id: 'gemini',
    label: 'Google Gemini (OpenAI Compatible)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    requiresKey: true,
    freeTierNote: 'Free tier via Google AI Studio (aistudio.google.com).'
  },
  {
    id: 'ollama',
    label: 'Local Ollama (100% Private on Laptop)',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
    suggestedModels: ['qwen2.5-coder:7b', 'llama3.2', 'deepseek-r1:8b'],
    requiresKey: false,
    freeTierNote: 'Runs completely locally on your Windows machine.'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'o3-mini'],
    requiresKey: true,
    freeTierNote: 'Standard OpenAI API.'
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible Endpoint',
    baseUrl: 'http://localhost:8000/v1',
    defaultModel: 'custom-model',
    suggestedModels: [],
    requiresKey: false,
    freeTierNote: 'Point to any LM Studio, vLLM, Together, or self-hosted OpenAI-compatible API.'
  }
];

export type WebSearchProviderId = 'tavily' | 'brave' | 'exa' | 'you';

export interface WebSearchSettings {
  enabled: boolean;
  primaryProvider: WebSearchProviderId;
  keys: Partial<Record<WebSearchProviderId, string>>;
  configured?: Partial<Record<WebSearchProviderId, boolean>>;
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedDate?: string;
}

export interface WebSearchResponse {
  query: string;
  providerUsed: WebSearchProviderId;
  answer?: string;
  results: WebSearchResultItem[];
  latencyMs: number;
}

// ============================================================================
// Client Workspaces & Data Sources
// ============================================================================

export interface Workspace {
  id: string;
  name: string;
  clientName: string;
  description: string;
  industry?: string;
  brandColor?: string;
  createdAt: string;
  updatedAt: string;
  ownerId?: string;
  problemStatement?: string;
  tableCount?: number;
  dashboardCount?: number;
  questionCount?: number;
  chatSessionCount?: number;
  seniorReportCount?: number;
}

export type ExternalDbType = 'postgres' | 'mysql' | 'sqlite';

export interface ExternalConnection {
  id: string;
  workspaceId: string;
  name: string;
  type: ExternalDbType;
  host?: string;
  port?: number;
  database: string;
  username?: string;
  password?: string;
  ssl?: boolean;
  createdAt: string;
}

export interface ColumnProfile {
  name: string;
  type: string;
  semanticType: 'numeric' | 'date' | 'categorical' | 'id' | 'boolean' | 'text';
  nullCount: number;
  nullPercent: number;
  distinctCount: number;
  min?: string | number | null;
  max?: string | number | null;
  mean?: number | null;
  sampleValues: unknown[];
  hasDirtyCurrency?: boolean;
  hasDirtyWhitespace?: boolean;
  /** True when the column is a real additive business measure (revenue, price, qty) — never lat/lng/zip/id codes. */
  isMeasure?: boolean;
}

export interface TableSchema {
  name: string;
  rowCount: number;
  columns: ColumnProfile[];
  sourceLabel?: string;
}

export type RelationshipCardinality = 'many-to-one' | 'one-to-many' | 'one-to-one' | 'many-to-many';
export type JoinType = 'LEFT' | 'INNER' | 'FULL';

export interface TableRelationship {
  id: string;
  workspaceId: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  cardinality: RelationshipCardinality;
  joinType: JoinType;
  overlapPercent?: number;
  isAutoDetected?: boolean;
  active: boolean;
  /** Set by validation: false when the target key is not unique (join would duplicate / inflate totals). */
  valid?: boolean;
  warning?: string;
}

export interface CalculatedMeasure {
  id: string;
  workspaceId: string;
  name: string;
  tableName: string;
  expression: string; // DuckDB SQL aggregation expression e.g. SUM(revenue - cost) / NULLIF(SUM(revenue), 0)
  format: NumberFormatType;
  description?: string;
  verified?: boolean;
  createdAt: string;
}

export interface GlossaryTerm {
  id: string;
  workspaceId: string;
  term: string;
  synonyms: string[];
  definition: string;
  formulaHint?: string;
  createdAt: string;
}

export interface TableNodePosition {
  tableName: string;
  x: number;
  y: number;
}

// ============================================================================
// Visual Query Builder AST (MBQL-inspired, Multi-Table Relationship Aware)
// ============================================================================

export type AggregationFn = 'SUM' | 'AVG' | 'COUNT' | 'COUNT_DISTINCT' | 'MIN' | 'MAX';
export type FilterOperator = '=' | '!=' | '>' | '>=' | '<' | '<=' | 'CONTAINS' | 'IN' | 'IS_NULL' | 'NOT_NULL';
export type DateBucket = 'none' | 'day' | 'week' | 'month' | 'quarter' | 'year';
export type TimeIntelligenceMode =
  | 'none'
  | 'yoy_pct'
  | 'mom_pct'
  | 'running_total'
  | 'rolling_7'
  | 'rolling_30'
  | 'pct_of_total'
  | 'rank';

export interface QueryDimension {
  table: string;
  column: string;
  alias?: string;
  dateBucket?: DateBucket;
}

export interface QueryMetric {
  id: string;
  table: string;
  column: string;
  aggregation: AggregationFn;
  alias: string;
  customExpression?: string;
  timeIntelligence?: TimeIntelligenceMode;
}

export interface QueryFilter {
  id: string;
  table: string;
  column: string;
  operator: FilterOperator;
  value?: string | number | string[];
}

export interface QueryOrder {
  field: string;
  direction: 'ASC' | 'DESC';
}

export interface VisualQueryAST {
  baseTable: string;
  dimensions: QueryDimension[];
  metrics: QueryMetric[];
  filters: QueryFilter[];
  orderBy: QueryOrder[];
  limit?: number;
  offset?: number;
  topN?: {
    enabled: boolean;
    n: number;
    groupOthers: boolean;
    orderByMetric?: string;
  };
}

export interface QueryResult {
  sql: string;
  columns: { name: string; type: string }[];
  rows: Record<string, unknown>[];
  rowCount: number;
  totalSourceRows?: number;
  executionMs: number;
  warnings?: string[];
}

// ============================================================================
// Power BI & Tableau Grade Visual Configurations
// ============================================================================

export type ChartType =
  | 'kpi'
  | 'gauge'
  | 'bullet'
  | 'bar'
  | 'bar_horizontal'
  | 'bar_stacked'
  | 'bar_stacked_100'
  | 'line'
  | 'area'
  | 'area_stacked'
  | 'combo'
  | 'waterfall'
  | 'donut'
  | 'pie'
  | 'treemap'
  | 'sunburst'
  | 'funnel'
  | 'scatter'
  | 'heatmap'
  | 'boxplot'
  | 'radar'
  | 'sankey'
  | 'table'
  | 'pivot'
  /** Row of KPI tiles from one result row (e.g. Total Votes | EVM Votes | Postal Votes | Candidates). */
  | 'multi_kpi'
  /** One card per row: compact strip (party + seats) or large record cards (winner / runner-up). */
  | 'cards'
  /** Filled (choropleth) map: one region per row, coloured by value or category (e.g. majority alliance). */
  | 'map'
  /** Power BI Decomposition Tree: interactive root-to-leaf breakdown across dimensions. */
  | 'decomp_tree'
  /** Power BI Key Influencers: statistical driver analysis showing what increases/decreases a metric. */
  | 'key_influencers'
  /** Tableau Small Multiples (Trellis): synchronized mini-charts split by a facet dimension. */
  | 'small_multiples'
  /** Auto Cohort Retention Matrix: Month 0 -> Month N retention heatmap table. */
  | 'cohort';

export type ColorPaletteId =
  | 'metabase'
  | 'powerbi'
  | 'tableau'
  | 'emerald'
  | 'midnight'
  | 'sunset'
  | 'corporate';

export type NumberFormatType = 'number' | 'currency' | 'percent' | 'compact' | 'integer';

export interface AnalyticsOverlayConfig {
  showTrendline?: boolean;
  forecastPeriods?: number; // 0, 3, 6, 12
  detectAnomalies?: boolean;
  showPareto?: boolean;
  showAverageLine?: boolean;
  showMedianLine?: boolean;
  targetLineValue?: number;
  targetLineLabel?: string;
}

export interface ChartConfig {
  chartType: ChartType;
  title?: string;
  subtitle?: string;
  xField?: string;
  yFields: string[];
  secondaryYField?: string; // For Combo dual-axis or Bubble size
  seriesField?: string; // Legend / color grouping / Pivot columns
  sizeField?: string; // Scatter bubble size
  targetField?: string; // Bullet/Gauge target value
  targetValue?: number;
  palette: ColorPaletteId;
  numberFormat: NumberFormatType;
  /** Per-field number formats (e.g. revenue=currency, orders=integer, margin_pct=percent). */
  fieldFormats?: Record<string, NumberFormatType>;
  currencySymbol?: string;
  showLabels?: boolean;
  showLegend?: boolean;
  showDataZoom?: boolean;
  smoothLine?: boolean;
  conditionalFormatting?: boolean;
  inCellDataBars?: boolean;
  kpiComparisonText?: string;
  kpiDeltaPercent?: number;
  kpiSparkline?: boolean;
  drillHierarchy?: string[]; // e.g., ['region', 'state', 'city']
  /** Map visual: id of the map pack in /geo/manifest.json (e.g. 'india_states', 'world_countries'). */
  geoMap?: string;
  /** Map visual style: 'filled' choropleth (default) or 'bubble' proportional circles over regions. */
  mapStyle?: 'filled' | 'bubble';
  /** Cards visual: 'strip' (small tiles, many rows) or 'record' (large detail cards, few rows). */
  cardStyle?: 'strip' | 'record';
  /** Column whose value picks each card/tile accent colour (e.g. party_alliance). */
  colorField?: string;
  /** Fixed colours per category value, e.g. { NDA: '#F97316', 'I.N.D.I.A.': '#2563EB' }. */
  categoryColors?: Record<string, string>;
  /** Power BI Format Visual overrides (card background, border, accent, axis bounds, facet field). */
  format?: {
    bgColor?: string;
    borderColor?: string;
    accentColor?: string;
    yMin?: number;
    yMax?: number;
    smallMultipleField?: string;
  };
  analytics?: AnalyticsOverlayConfig;
}

export interface SavedQuestion {
  id: string;
  workspaceId: string;
  collectionName: string;
  name: string;
  description?: string;
  mode: 'visual' | 'sql';
  visualQuery?: VisualQueryAST;
  sql: string;
  chartConfig: ChartConfig;
  aiInsight?: string;
  /** Calculation lineage for certified metrics ("why is this number displayed?"). */
  calculation?: CalculationAudit;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// Multi-Page Interactive Dashboards, Slicers & What-If Sliders
// ============================================================================

export interface QueryFilterInput {
  table?: string;
  column: string;
  values: string[];
}

export interface DashboardSlicer {
  id: string;
  label: string;
  table: string;
  column: string;
  type: 'dropdown' | 'pills' | 'date_range' | 'search';
  defaultValue?: string | string[];
  /** Pre-select the first available value (single-entity pages such as "select a state"). */
  defaultFirst?: boolean;
}

export interface WhatIfParameter {
  id: string;
  label: string;
  variableName: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: '%' | '$' | 'x' | '';
  affectsField?: string; // Client-side live multiplier preview
}

export interface DashboardCard {
  id: string;
  kind: 'question' | 'text' | 'kpi_inline' | 'ai_summary';
  questionId?: string;
  title?: string;
  markdown?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  overrideChartConfig?: Partial<ChartConfig>;
  /** "View details" action (Power BI bookmark / drill-through): open the details page filtered to this value. */
  drillFilter?: { column: string; value: string; table?: string };
}

export interface DashboardPage {
  id: string;
  name: string;
  icon?: string;
  /** landing = navigation hub, details = drill-through grid target, report = normal page. */
  kind?: 'landing' | 'report' | 'details';
  description?: string;
  slicers: DashboardSlicer[];
  whatIfParams: WhatIfParameter[];
  cards: DashboardCard[];
}

export interface DashboardBookmark {
  id: string;
  name: string;
  pageIndex: number;
  filters: Record<string, string>;
  crossFilter?: { col: string; val: string } | null;
  whatIfPct?: number;
  createdAt: string;
}

export interface Dashboard {
  id: string;
  workspaceId: string;
  collectionName: string;
  name: string;
  description?: string;
  clientSubtitle?: string;
  palette: ColorPaletteId;
  bookmarks?: DashboardBookmark[];
  pages: DashboardPage[];
  executiveSummary?: string;
  recommendations?: string[];
  /** Certified headline metrics the executive summary was written from (identical to the KPI cards). */
  metricSnapshot?: {
    computedAt: string;
    datasetFingerprint: string;
    ok: boolean;
    metrics: { id: string; name: string; value: number | null; formatted: string; status: 'validated' | 'warning' | 'failed'; definitionVersion: string }[];
    validations: { id: string; description: string; ok: boolean; detail?: string }[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface ShareLink {
  id: string;
  token: string;
  workspaceId: string;
  dashboardId: string;
  kind?: 'dashboard' | 'query';
  questionId?: string;
  title: string;
  hasPassword: boolean;
  expiresAt?: string;
  allowExport: boolean;
  createdAt: string;
}

// ============================================================================
// 5-Stage Agentic Senior Analyst (Human-in-the-Loop) & Ask Anything AI
// ============================================================================

export type AnomalyCategory =
  | 'duplicates'
  | 'missing'
  | 'outliers'
  | 'type_format'
  | 'text_consistency'
  | 'temporal'
  | 'integrity'
  | 'schema';

export interface QualityDimensionScores {
  completeness: number;
  uniqueness: number;
  validity: number;
  consistency: number;
  accuracy: number;
  integrity: number;
}

export interface PrepFixOption {
  label: string;
  description: string;
  autoSafe: boolean;
  op: Record<string, unknown>;
}

export interface AnomalyFinding {
  id: string;
  tableName: string;
  /** True when counts were estimated from a random sample of a very large table. */
  estimated?: boolean;
  columnName?: string;
  category: AnomalyCategory;
  detector: string;
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  affectedRows: number;
  affectedPct: number;
  autoSafe: boolean;
  sampleValues?: string[];
  recommendedAction: string;
  recommendedOp?: Record<string, unknown>;
  sql?: string;
  alternativeFixes?: PrepFixOption[];
}

export interface TableHealthReport {
  tableName: string;
  rowCount: number;
  columnCount: number;
  isView?: boolean;
  /** Rows in the random sample the detectors ran on (very large tables only). */
  sampledRows?: number;
  healthScore: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  dimensions: QualityDimensionScores;
  findings: AnomalyFinding[];
  summary: {
    totalFindings: number;
    high: number;
    medium: number;
    low: number;
    autoSafeCount: number;
    reviewCount: number;
  };
  auditedAt: string;
}

export interface WorkspaceHealthAudit {
  workspaceId: string;
  overallScore: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  totalTables: number;
  totalRows: number;
  totalFindings: number;
  autoSafeCount: number;
  reviewCount: number;
  tables: TableHealthReport[];
  auditedAt: string;
  durationMs: number;
}

export interface FindingInspectResult {
  ok: boolean;
  tableName: string;
  columnName?: string;
  detector: string;
  totalAffected: number;
  rows: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  highlightColumn?: string;
  inspectSql: string;
  note?: string;
}

export type EnrichmentCategory =
  | 'date_intelligence'
  | 'calculated_column'
  | 'measure_kpi'
  | 'derived_table'
  | 'reshaping';

export interface EnrichmentSuggestion {
  id: string;
  category: EnrichmentCategory;
  kind: string;
  tableName: string;
  targetName: string;
  title: string;
  rationale: string;
  formulaPreview: string;
  impactBadge: string;
  autoRecommended: boolean;
  op?: Record<string, unknown>;
  measureDef?: {
    name: string;
    tableName: string;
    expression: string;
    format: NumberFormatType;
    description: string;
  };
  applied?: boolean;
  approved?: boolean;
}

export interface WorkspaceEnrichmentReport {
  workspaceId: string;
  totalSuggestions: number;
  byCategory: Record<EnrichmentCategory, number>;
  suggestions: EnrichmentSuggestion[];
  scannedTables: number;
  durationMs: number;
}

export interface DryRunPreviewResult {
  ok: boolean;
  tableName: string;
  label: string;
  whatItWillDo?: string;
  sql: string;
  rowsBefore: number;
  rowsAfter: number;
  rowDelta: number;
  columnsBefore: number;
  columnsAfter: number;
  affectedRowsEstimate?: number;
  newNullsIntroduced?: { column: string; count: number }[];
  warnings: string[];
  sampleBefore: Record<string, unknown>[];
  sampleAfter: Record<string, unknown>[];
  removedSample?: Record<string, unknown>[];
  columns: { name: string; type: string }[];
  executionMs: number;
}

export interface CleaningSuggestion {
  id: string;
  tableName: string;
  columnName?: string;
  category?: AnomalyCategory;
  detector?: string;
  issue: string;
  severity: 'high' | 'medium' | 'low';
  actionDescription: string;
  sql: string;
  approved: boolean;
  applied?: boolean;
  autoSafe?: boolean;
  affectedRows?: number;
  affectedPct?: number;
  recommendedOp?: Record<string, unknown>;
}

/** Why a number is displayed: the certified metric, its definition, filters, SQL and validation outcome. */
export interface CalculationAudit {
  metricId: string;
  metricName: string;
  definitionVersion: string;
  engineVersion: string;
  formula: string;
  sourceTables: string[];
  sourceColumns: string[];
  mandatoryFilters: string[];
  appliedFilters: string[];
  unappliedFilters: string[];
  grain: string;
  /** Canonical SQL saved with the visual (slicers push their filters into it). */
  sql: string;
  /** SQL actually executed for this computation. */
  executedSql?: string;
  status: 'validated' | 'warning' | 'failed';
  validations: { id: string; ok: boolean; detail?: string }[];
  durationMs: number;
  computedAt: string;
  datasetFingerprint: string;
}

export interface AgentPlanItem {
  id: string;
  title: string;
  businessQuestion: string;
  sql: string;
  chartType: ChartType;
  chartConfig: ChartConfig;
  pageName: string;
  /** Optional "View details" drill-through filter for KPI / card items. */
  drillFilter?: { column: string; value: string; table?: string };
  verified: boolean;
  verificationNote?: string;
  rowCount?: number;
  previewRows?: Record<string, unknown>[];
  columns?: { name: string; type: string }[];
  insight?: string;
  approved: boolean;
  /** Present when the visual is a certified semantic metric (or was corrected by the metric guards). */
  calculation?: CalculationAudit;
  /** Guard notes: mandatory filters applied, fan-out detected, ... */
  accuracyNotes?: string[];
}

export interface AgentSession {
  id: string;
  workspaceId: string;
  clientBrief: string;
  stage: 1 | 2 | 3 | 4 | 5;
  cleaningPlan: CleaningSuggestion[];
  enrichmentPlan?: EnrichmentSuggestion[];
  proposedRelationships: TableRelationship[];
  proposedMeasures: CalculatedMeasure[];
  analysisItems: AgentPlanItem[];
  /** Page layout planned from the brief (order, kind, page-level slicers). */
  pagePlan?: {
    name: string;
    kind?: 'landing' | 'report' | 'details';
    description?: string;
    slicers?: { table: string; column: string; label?: string; defaultFirst?: boolean }[];
  }[];
  executiveSummary?: string;
  recommendations?: string[];
  createdDashboardId?: string;
  providerUsed: string;
  /** Warnings surfaced to the analyst (e.g. AI provider failed, fell back to offline planner). */
  notes?: string[];
  createdAt: string;
}

export interface AskAIRequest {
  workspaceId: string;
  question: string;
  activeTable?: string;
  currentSql?: string;
  currentChartConfig?: ChartConfig;
  history?: { role: 'user' | 'assistant'; content: string; sql?: string; chartType?: ChartType }[];
}

export interface AskAIResponse {
  answer: string;
  thinkingSteps?: string[];
  sql: string;
  repaired?: boolean;
  chartOnlyChange?: boolean;
  matchedExistingQuestion?: { id: string; name: string; type: 'question' | 'dashboard' };
  result: QueryResult;
  chartConfig: ChartConfig;
  followUpSuggestions: string[];
  providerUsed: string;
  wonderPrepAudit?: WorkspaceHealthAudit;
  wonderPrepEnrichments?: WorkspaceEnrichmentReport;
}

export interface SqlDebugResponse {
  explanation: string;
  fixedSql: string;
  removedSnippet?: string;
  addedSnippet?: string;
  providerUsed: string;
}

export interface AISummaryResponse {
  headline: string;
  bullets: string[];
  providerUsed: string;
}

export interface PrepStep {
  id: string;
  workspaceId: string;
  tableName?: string;
  label: string;
  op: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  lastRunAt?: string;
  lastStatus?: 'ok' | 'error';
  lastError?: string;
}

export interface AlertRule {
  id: string;
  workspaceId: string;
  name: string;
  sql: string;
  operator: '>' | '<' | '>=' | '<=' | '=';
  threshold: number;
  schedule: 'manual' | 'hourly' | 'daily' | 'weekly';
  webhookUrl?: string;
  emailTo?: string;
  enabled: boolean;
  createdAt: string;
  lastCheckedAt?: string;
  lastValue?: number | null;
  lastTriggeredAt?: string;
  status?: 'ok' | 'triggered' | 'error';
  lastMessage?: string;
}

export interface AlertEvent {
  id: string;
  workspaceId: string;
  ruleId: string;
  ruleName: string;
  value: number | null;
  threshold: number;
  operator: string;
  triggered: boolean;
  message: string;
  createdAt: string;
}

export interface RlsRule {
  id: string;
  workspaceId: string;
  name: string;
  tableName: string;
  columnName: string;
  values: string[];
  appliesToRoles: UserRole[];
  appliesToEmails: string[];
  active: boolean;
  createdAt: string;
}

export type CloudConnectorKind = 'google_sheets' | 'rest_json' | 'csv_url' | 's3_parquet';

export interface CloudConnectorSource {
  id: string;
  workspaceId: string;
  name: string;
  kind: CloudConnectorKind;
  url: string;
  tableName: string;
  authHeader?: string;
  lastSyncedAt?: string;
  rowCount?: number;
  createdAt: string;
}

export interface SemanticSearchHit {
  id: string;
  kind: 'dashboard' | 'question' | 'table' | 'measure' | 'glossary';
  title: string;
  subtitle: string;
  score: number;
  sql?: string;
  chartConfig?: ChartConfig;
}

export type AIAuditSource = 'chat' | 'sql_gen' | 'sql_fix' | 'summary' | 'autopilot' | 'mcp';

export interface AIAuditLogEntry {
  id: string;
  workspaceId: string;
  userEmail: string;
  source: AIAuditSource;
  prompt: string;
  sql?: string;
  provider: string;
  tokensEstimate: number;
  latencyMs: number;
  status: 'ok' | 'repaired' | 'error';
  createdAt: string;
}

export interface AIGovernanceSettings {
  scopedAccess: boolean;
  curatedOnlyMode: boolean;
  dailyTokenLimit: number;
  enableMcpServer: boolean;
  auditLoggingEnabled: boolean;
}

export interface AgentApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  workspaceId: string;
  scopes: ('read_schema' | 'run_sql' | 'manage_content')[];
  createdAt: string;
  lastUsedAt?: string;
}

// ============================================================================
// Account-Scoped Chat Sessions & Senior Analyst Deep Intelligence Reports
// ============================================================================

export interface ChatSessionMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  sql?: string;
  chartTitle?: string;
  timestamp: string;
}

export interface ChatSessionRecord {
  id: string;
  workspaceId: string;
  ownerId?: string;
  title: string;
  messages: ChatSessionMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface SeniorAnalystForecast {
  metric: string;
  currentValue: string;
  projectedNextPeriod: string;
  growthRatePct: number;
  conservative: string;
  baseCase: string;
  optimistic: string;
  confidence: 'High' | 'Medium' | 'Directional';
  methodology: string;
  commentary: string;
}

export interface SeniorAnalystReport {
  id: string;
  workspaceId: string;
  dashboardId?: string;
  title: string;
  problemStatement?: string;
  executiveOverview: string;
  keyFindings: { headline: string; detail: string; metricHighlight?: string; impact: 'High' | 'Medium' }[];
  risksAndAnomalies: { title: string; detail: string; severity: 'High' | 'Medium' | 'Low' }[];
  predictions: SeniorAnalystForecast[];
  strategicRoadmap: {
    horizon: '0–30 Days' | '30–90 Days' | '90+ Days';
    action: string;
    expectedImpact: string;
    kpiToTrack: string;
  }[];
  dataCoverageSummary: string;
  providerUsed: string;
  createdAt: string;
}

// ============================================================================
// Color Palettes Shared Between Web App & Offline Exported HTML
// ============================================================================

export const COLOR_PALETTES: Record<ColorPaletteId, string[]> = {
  metabase: ['#88BF4D', '#509EE3', '#F9CF48', '#A989C5', '#EF8C8C', '#7172AD', '#58B6C0', '#F2A86F', '#98D9D9', '#64748B'],
  powerbi: ['#118DFF', '#12239E', '#E66C37', '#6B007B', '#E044A7', '#744EC2', '#D9B300', '#D64550', '#197278', '#1AAB40'],
  tableau: ['#4E79A7', '#F28E2B', '#E15759', '#76B7B2', '#59A14F', '#EDC948', '#B07AA1', '#FF9DA7', '#9C755F', '#BAB0AC'],
  emerald: ['#10B981', '#0EA5E9', '#6366F1', '#F59E0B', '#EC4899', '#14B8A6', '#8B5CF6', '#F43F5E', '#84CC16', '#06B6D4'],
  midnight: ['#38BDF8', '#818CF8', '#34D399', '#FB923C', '#F472B6', '#A78BFA', '#FBBF24', '#2DD4BF', '#FB7185', '#60A5FA'],
  sunset: ['#F97316', '#EC4899', '#8B5CF6', '#EAB308', '#EF4444', '#06B6D4', '#10B981', '#6366F1', '#F43F5E', '#14B8A6'],
  corporate: ['#1E3A8A', '#2563EB', '#0284C7', '#0D9488', '#475569', '#D97706', '#DC2626', '#7C3AED', '#059669', '#64748B']
};

// ============================================================================
// Phase 2: Deep Profiling & User-Defined Validation Rules
// ============================================================================

export type ProfileComputationMode = 'exact' | 'sampled' | 'estimated';

export interface HistogramBin {
  binIndex: number;
  lowerBound: number;
  upperBound: number;
  count: number;
  pct: number;
}

export interface FrequencyItem {
  value: string;
  count: number;
  pct: number;
}

export type PiiCategory = 'email' | 'phone' | 'ssn_national_id' | 'credit_card' | 'ip_address' | 'iban';

export interface PiiDetection {
  type: PiiCategory;
  label: string;
  matchCount: number;
  matchPct: number;
  confidence: 'high' | 'medium';
  maskedSamples: string[];
}

export interface DateGapSample {
  from: string;
  to: string;
  missingPeriods: number;
}

export interface DateCoverageProfile {
  minDate: string | null;
  maxDate: string | null;
  spanDays: number;
  distinctDates: number;
  inferredPeriodicity: 'daily' | 'weekly' | 'monthly' | 'irregular' | 'single';
  missingGapCount: number;
  sampleGaps: DateGapSample[];
  futureDateCount: number;
}

export interface NumericDistributionProfile {
  min: number;
  max: number;
  mean: number;
  median: number;
  p05: number;
  p25: number;
  p75: number;
  p95: number;
  iqr: number;
  stddev: number;
  variance: number;
  zeroCount: number;
  negativeCount: number;
  positiveCount: number;
  outlierCount: number;
  lowerFence: number;
  upperFence: number;
  histogram: HistogramBin[];
}

export interface TextLengthProfile {
  minLength: number;
  maxLength: number;
  avgLength: number;
  emptyStringCount: number;
  whitespaceOnlyCount: number;
  leadingTrailingSpaceCount: number;
}

export interface ColumnDeepProfile {
  name: string;
  type: string;
  semanticType: ColumnProfile['semanticType'];
  mode: ProfileComputationMode;
  totalRows: number;
  evaluatedRows: number;
  nullCount: number;
  nullPercent: number;
  distinctCount: number;
  distinctPercent: number;
  isUnique: boolean;
  isConstant: boolean;
  numeric?: NumericDistributionProfile;
  topValues?: FrequencyItem[];
  textLength?: TextLengthProfile;
  dateCoverage?: DateCoverageProfile;
  pii?: PiiDetection[];
  sampleValues: string[];
}

export interface TableDeepProfile {
  workspaceId: string;
  tableName: string;
  totalRows: number;
  columnCount: number;
  mode: ProfileComputationMode;
  sampleSize: number | null;
  samplingReason?: string;
  completenessPct: number;
  duplicateRowCount: number;
  duplicateRowMode: ProfileComputationMode;
  columns: ColumnDeepProfile[];
  piiColumns: { column: string; types: PiiCategory[] }[];
  generatedAt: string;
  durationMs: number;
}

export type ValidationRuleType =
  | 'not_null'
  | 'unique'
  | 'range'
  | 'allowed_values'
  | 'regex'
  | 'cross_column'
  | 'row_expression'
  | 'referential_integrity';

export type ValidationRuleSeverity = 'error' | 'warning';

export interface ValidationRuleConfig {
  min?: number;
  max?: number;
  allowedValues?: string[];
  pattern?: string;
  compareColumn?: string;
  operator?: '=' | '!=' | '>' | '>=' | '<' | '<=';
  expression?: string;
  refTable?: string;
  refColumn?: string;
}

export interface ValidationRule {
  id: string;
  workspaceId: string;
  name: string;
  description?: string;
  tableName: string;
  columnName?: string;
  ruleType: ValidationRuleType;
  severity: ValidationRuleSeverity;
  enabled: boolean;
  config: ValidationRuleConfig;
  createdAt: string;
  updatedAt: string;
}

export interface ValidationRuleResult {
  ruleId: string;
  ruleName: string;
  tableName: string;
  columnName?: string;
  ruleType: ValidationRuleType;
  severity: ValidationRuleSeverity;
  status: 'passed' | 'failed' | 'error';
  totalRows: number;
  failedRows: number;
  passedRows: number;
  passRatePct: number;
  errorMessage?: string;
  sampleFailedRows: Record<string, unknown>[];
  executedSql?: string;
  durationMs: number;
}

export interface ValidationRunReport {
  id: string;
  workspaceId: string;
  tableName?: string;
  executedAt: string;
  durationMs: number;
  totalRules: number;
  passedRules: number;
  failedErrorRules: number;
  failedWarningRules: number;
  erroredRules: number;
  overallStatus: 'passed' | 'warning' | 'failed';
  results: ValidationRuleResult[];
}
