import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  collectMetadataSecretFields,
  encryptStateSecretsInPlace,
  isEncryptedSecret,
  migrateMetadataFileSecrets,
  validateEncryptionConfig
} from './secrets.js';
import type {
  User,
  BrandingSettings,
  AISettings,
  Workspace,
  ExternalConnection,
  TableRelationship,
  CalculatedMeasure,
  TableNodePosition,
  SavedQuestion,
  Dashboard,
  ShareLink,
  AgentSession,
  GlossaryTerm,
  AIAuditLogEntry,
  AIGovernanceSettings,
  AgentApiKey,
  WebSearchSettings,
  PrepStep,
  AlertRule,
  AlertEvent,
  RlsRule,
  CloudConnectorSource,
  ChatSessionRecord,
  SeniorAnalystReport,
  ValidationRule,
  ValidationRunReport,
  PipelineDefinition,
  PipelineVersionRecord,
  PipelineExecutionRun,
  DatasetLineageRecord,
  AutopilotPolicy,
  AutopilotPlan,
  AutopilotPlanVersion,
  AutopilotApproval,
  AutopilotExecution,
  VisualThemeDefinition,
  VisualAssetRecord,
  StandardizationDictionary,
  SavedChatInsight
} from '@wondertech/shared';

export interface StoredUser extends User {
  passwordHash: string;
}

export interface StoredShareLink extends ShareLink {
  passwordHash?: string;
}

export interface StoredAgentApiKey extends AgentApiKey {
  secretHash: string;
  rawTokenPreview?: string;
}

export interface MetadataState {
  bootstrapCompleted?: boolean;
  users: StoredUser[];
  branding: BrandingSettings;
  aiSettings: AISettings;
  webSearchSettings: WebSearchSettings;
  aiGovernance: AIGovernanceSettings;
  aiAuditLogs: AIAuditLogEntry[];
  agentApiKeys: StoredAgentApiKey[];
  workspaces: Workspace[];
  externalConnections: ExternalConnection[];
  relationships: TableRelationship[];
  measures: CalculatedMeasure[];
  glossary: GlossaryTerm[];
  nodePositions: Record<string, TableNodePosition[]>; // workspaceId -> positions
  questions: SavedQuestion[];
  dashboards: Dashboard[];
  shareLinks: StoredShareLink[];
  agentSessions: AgentSession[];
  prepSteps: PrepStep[];
  prepHistory?: Record<
    string,
    {
      cursor: number;
      entries: {
        id: string;
        table: string;
        label: string;
        snapName: string;
        sql?: string;
        rowCount?: number;
        timestamp: string;
        renamedFrom?: string;
        created?: boolean;
        dropped?: boolean;
        /** True when the step only rewrote its own table from itself, so it can be re-executed to rebuild state. */
        replayable?: boolean;
        /** Snapshot was not kept (table too large or pruned); state is rebuilt by replaying from an earlier base. */
        snapshotSkipped?: boolean;
        user?: string;
        rowsBefore?: number;
        columnsBefore?: string[];
        columnsAfter?: string[];
      }[];
    }
  >;
  /** Immutable originals per workspace/table (Parquet copy, or the source file reference for zero-copy views). */
  sourceVault?: Record<
    string,
    Record<
      string,
      {
        kind: 'parquet' | 'view';
        file?: string;
        viewSql?: string;
        rowCount: number;
        columns: string[];
        columnTypes?: Record<string, string>;
        bytes?: number;
        checksum?: string;
        version?: number;
        preservedAt: string;
        origin: string;
      }
    >
  >;
  alertRules: AlertRule[];
  alertEvents: AlertEvent[];
  rlsRules: RlsRule[];
  cloudSources: CloudConnectorSource[];
  chatSessions: ChatSessionRecord[];
  seniorReports: SeniorAnalystReport[];
  validationRules: ValidationRule[];
  validationRuns: ValidationRunReport[];
  pipelines: PipelineDefinition[];
  pipelineVersions: PipelineVersionRecord[];
  pipelineRuns: PipelineExecutionRun[];
  datasetLineage: DatasetLineageRecord[];
  autopilotPolicies: AutopilotPolicy[];
  autopilotPlans: AutopilotPlan[];
  autopilotPlanVersions: AutopilotPlanVersion[];
  autopilotApprovals: AutopilotApproval[];
  autopilotExecutions: AutopilotExecution[];
  customThemes: VisualThemeDefinition[];
  customVisualAssets: VisualAssetRecord[];
  standardizationDictionaries: StandardizationDictionary[];
  savedChatInsights: SavedChatInsight[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(REPO_ROOT, 'data'));
const STORE_PATH = path.join(DATA_DIR, 'metadata.json');

export function getDataDir(): string {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return DATA_DIR;
}

export function getStorePath(): string {
  return STORE_PATH;
}

const VALID_WORKSPACE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

/** Strictly validate a workspace ID before resolving any filesystem or DuckDB path. */
export function assertValidWorkspaceId(workspaceId: string): string {
  if (typeof workspaceId !== 'string' || !VALID_WORKSPACE_ID_RE.test(workspaceId)) {
    throw new Error('Invalid workspace identifier.');
  }
  return workspaceId;
}

export function getWorkspaceDbPath(workspaceId: string): string {
  const validId = assertValidWorkspaceId(workspaceId);
  const dir = path.resolve(getDataDir(), 'workspaces');
  fs.mkdirSync(dir, { recursive: true });
  const resolved = path.resolve(dir, `${validId}.duckdb`);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error('Workspace database path escaped allowed directory.');
  }
  return resolved;
}

export function getUploadsDir(): string {
  const dir = path.join(getDataDir(), 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function newId(prefix = ''): string {
  const raw = crypto.randomBytes(8).toString('hex');
  return prefix ? `${prefix}_${raw}` : raw;
}

function buildInitialUsers(now: string): { users: StoredUser[]; bootstrapCompleted: boolean } {
  const isProd = process.env.NODE_ENV === 'production';
  const envEmail = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim();
  const envPass = (process.env.BOOTSTRAP_ADMIN_PASSWORD || '').trim();

  if (envEmail && envPass) {
    if (envPass.length < 12 || envPass === 'admin123') {
      throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters and must not be the default password.');
    }
    return {
      users: [
        {
          id: 'usr_admin',
          email: envEmail,
          name: 'WonderTech Admin',
          role: 'admin',
          passwordHash: bcrypt.hashSync(envPass, 10),
          createdAt: now
        }
      ],
      bootstrapCompleted: true
    };
  }

  if (isProd) {
    // Production never seeds a known default password. Use BOOTSTRAP_ADMIN_EMAIL/PASSWORD or POST /api/v1/auth/bootstrap.
    return { users: [], bootstrapCompleted: false };
  }

  return {
    users: [
      {
        id: 'usr_admin',
        email: 'admin@wondertech.bi',
        name: 'WonderTech Admin',
        role: 'admin',
        passwordHash: bcrypt.hashSync('admin123', 10),
        createdAt: now
      }
    ],
    bootstrapCompleted: false
  };
}

function createInitialState(): MetadataState {
  const now = new Date().toISOString();
  const demoWsId = 'ws_demo_retail';
  const { users: initialUsers, bootstrapCompleted } = buildInitialUsers(now);

  const qRevTrendId = 'q_rev_trend';
  const qRevRegionId = 'q_rev_region';
  const qCatTreemapId = 'q_cat_treemap';
  const qKpiRevId = 'q_kpi_rev';
  const qKpiProfitId = 'q_kpi_profit';
  const qKpiOrdersId = 'q_kpi_orders';
  const qKpiMarginId = 'q_kpi_margin';
  const qWaterfallId = 'q_waterfall';
  const qFunnelId = 'q_funnel';
  const qTopProductsId = 'q_top_products';
  const qSegmentDonutId = 'q_segment_donut';
  const qHeatmapId = 'q_heatmap';

  const questions: SavedQuestion[] = [
    {
      id: qKpiRevId,
      workspaceId: demoWsId,
      collectionName: 'Executive KPIs',
      name: 'Total Revenue',
      description: 'Total gross revenue across all orders',
      mode: 'sql',
      sql: `SELECT ROUND(SUM(revenue), 2) AS total_revenue, COUNT(*) AS orders FROM orders`,
      chartConfig: {
        chartType: 'kpi',
        title: 'Total Revenue',
        subtitle: 'All completed & shipped orders',
        yFields: ['total_revenue'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$',
        kpiDeltaPercent: 18.4,
        kpiComparisonText: 'vs prior year',
        kpiSparkline: true
      },
      aiInsight: 'Total revenue reached $4.12M with strong Q4 seasonal acceleration (+18.4% YoY).',
      createdAt: now,
      updatedAt: now
    },
    {
      id: qKpiProfitId,
      workspaceId: demoWsId,
      collectionName: 'Executive KPIs',
      name: 'Net Profit',
      description: 'Total net profit after COGS and discounts',
      mode: 'sql',
      sql: `SELECT ROUND(SUM(profit), 2) AS total_profit FROM orders`,
      chartConfig: {
        chartType: 'kpi',
        title: 'Net Profit',
        subtitle: 'After COGS & discounts',
        yFields: ['total_profit'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$',
        kpiDeltaPercent: 14.2,
        kpiComparisonText: 'vs prior year',
        kpiSparkline: true
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qKpiOrdersId,
      workspaceId: demoWsId,
      collectionName: 'Executive KPIs',
      name: 'Total Orders',
      description: 'Order volume',
      mode: 'sql',
      sql: `SELECT COUNT(*) AS total_orders FROM orders`,
      chartConfig: {
        chartType: 'kpi',
        title: 'Total Orders',
        subtitle: 'Across 4 regions',
        yFields: ['total_orders'],
        palette: 'powerbi',
        numberFormat: 'compact',
        kpiDeltaPercent: 11.7,
        kpiComparisonText: 'vs prior year'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qKpiMarginId,
      workspaceId: demoWsId,
      collectionName: 'Executive KPIs',
      name: 'Gross Margin %',
      description: 'Overall profit margin percentage',
      mode: 'sql',
      sql: `SELECT ROUND(100.0 * SUM(profit) / NULLIF(SUM(revenue), 0), 1) AS margin_pct FROM orders`,
      chartConfig: {
        chartType: 'gauge',
        title: 'Gross Margin %',
        subtitle: 'Target: 32%',
        yFields: ['margin_pct'],
        targetValue: 32,
        palette: 'powerbi',
        numberFormat: 'percent'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qRevTrendId,
      workspaceId: demoWsId,
      collectionName: 'Sales Performance',
      name: 'Monthly Revenue & Profit Margin Trend',
      description: 'Combo dual-axis view with trendline, forecast, and anomaly detection',
      mode: 'sql',
      sql: `SELECT strftime(order_date, '%Y-%m') AS month, ROUND(SUM(revenue), 2) AS revenue, ROUND(SUM(profit), 2) AS profit, COUNT(*) AS orders FROM orders GROUP BY 1 ORDER BY 1`,
      chartConfig: {
        chartType: 'combo',
        title: 'Monthly Revenue & Profit Trend',
        subtitle: 'Bars = Revenue | Line = Profit (includes 3-month forecast & anomaly markers)',
        xField: 'month',
        yFields: ['revenue'],
        secondaryYField: 'profit',
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$',
        showLegend: true,
        showDataZoom: true,
        smoothLine: true,
        analytics: {
          showTrendline: true,
          forecastPeriods: 3,
          detectAnomalies: true,
          showAverageLine: true
        }
      },
      aiInsight: 'Revenue shows steady upward momentum with clear November–December holiday peaks and an exceptional surge in Q4.',
      createdAt: now,
      updatedAt: now
    },
    {
      id: qRevRegionId,
      workspaceId: demoWsId,
      collectionName: 'Sales Performance',
      name: 'Revenue vs Target by Region',
      description: 'Joined orders + customers + monthly_targets comparison',
      mode: 'sql',
      sql: `SELECT c.region AS region, ROUND(SUM(o.revenue), 2) AS revenue, ROUND(SUM(o.profit), 2) AS profit FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id GROUP BY 1 ORDER BY 2 DESC`,
      chartConfig: {
        chartType: 'bar',
        title: 'Revenue & Profit by Region',
        subtitle: 'Click any bar to cross-filter the dashboard',
        xField: 'region',
        yFields: ['revenue', 'profit'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$',
        showLabels: true,
        showLegend: true,
        analytics: {
          showPareto: false
        }
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qCatTreemapId,
      workspaceId: demoWsId,
      collectionName: 'Product Insights',
      name: 'Category & Sub-Category Revenue Treemap',
      description: 'Proportional product hierarchy view',
      mode: 'sql',
      sql: `SELECT p.category AS category, p.sub_category AS sub_category, ROUND(SUM(o.revenue), 2) AS revenue, ROUND(SUM(o.profit), 2) AS profit FROM orders o LEFT JOIN products p ON o.product_id = p.product_id GROUP BY 1, 2 ORDER BY 3 DESC`,
      chartConfig: {
        chartType: 'treemap',
        title: 'Revenue Hierarchy by Category',
        subtitle: 'Proportional Tableau-style treemap',
        xField: 'sub_category',
        seriesField: 'category',
        yFields: ['revenue'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qWaterfallId,
      workspaceId: demoWsId,
      collectionName: 'Financial Bridge',
      name: 'Profit Contribution Waterfall by Category',
      description: 'Power BI financial bridge showing profit contribution per category',
      mode: 'sql',
      sql: `SELECT p.category AS category, ROUND(SUM(o.profit), 2) AS profit FROM orders o LEFT JOIN products p ON o.product_id = p.product_id GROUP BY 1 ORDER BY 2 DESC`,
      chartConfig: {
        chartType: 'waterfall',
        title: 'Profit Contribution Bridge',
        subtitle: 'Category contribution to total net profit',
        xField: 'category',
        yFields: ['profit'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qSegmentDonutId,
      workspaceId: demoWsId,
      collectionName: 'Customer Insights',
      name: 'Revenue Share by Customer Segment',
      description: 'Donut breakdown with center KPI total',
      mode: 'sql',
      sql: `SELECT c.segment AS segment, ROUND(SUM(o.revenue), 2) AS revenue FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id GROUP BY 1 ORDER BY 2 DESC`,
      chartConfig: {
        chartType: 'donut',
        title: 'Revenue by Customer Segment',
        subtitle: 'Enterprise, Mid-Market & Consumer mix',
        xField: 'segment',
        yFields: ['revenue'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$',
        showLegend: true
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qFunnelId,
      workspaceId: demoWsId,
      collectionName: 'Operations',
      name: 'Order Fulfillment Funnel',
      description: 'Conversion across order lifecycle stages',
      mode: 'sql',
      sql: `SELECT channel AS stage, COUNT(*) AS orders, ROUND(SUM(revenue), 2) AS revenue FROM orders GROUP BY 1 ORDER BY 2 DESC`,
      chartConfig: {
        chartType: 'funnel',
        title: 'Orders by Acquisition Channel',
        subtitle: 'Channel volume breakdown',
        xField: 'stage',
        yFields: ['orders'],
        palette: 'powerbi',
        numberFormat: 'integer'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qHeatmapId,
      workspaceId: demoWsId,
      collectionName: 'Product Insights',
      name: 'Region × Category Performance Heatmap',
      description: 'Tableau highlight table showing hotspots',
      mode: 'sql',
      sql: `SELECT c.region AS region, p.category AS category, ROUND(SUM(o.revenue), 2) AS revenue FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id LEFT JOIN products p ON o.product_id = p.product_id GROUP BY 1, 2`,
      chartConfig: {
        chartType: 'heatmap',
        title: 'Region × Category Revenue Heatmap',
        subtitle: 'Color intensity highlights strongest regional-category pockets',
        xField: 'region',
        seriesField: 'category',
        yFields: ['revenue'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$'
      },
      createdAt: now,
      updatedAt: now
    },
    {
      id: qTopProductsId,
      workspaceId: demoWsId,
      collectionName: 'Product Insights',
      name: 'Top Products Performance Matrix',
      description: 'Sortable grid with in-cell data bars and conditional profit formatting',
      mode: 'sql',
      sql: `SELECT p.product_name AS product, p.category AS category, COUNT(*) AS orders, SUM(o.quantity) AS units, ROUND(SUM(o.revenue), 2) AS revenue, ROUND(SUM(o.profit), 2) AS profit, ROUND(100.0 * SUM(o.profit) / NULLIF(SUM(o.revenue), 0), 1) AS margin_pct FROM orders o LEFT JOIN products p ON o.product_id = p.product_id GROUP BY 1, 2 ORDER BY 5 DESC LIMIT 20`,
      chartConfig: {
        chartType: 'table',
        title: 'Top Products Performance Matrix',
        subtitle: 'Includes in-cell data bars & conditional margin color scales',
        xField: 'product',
        yFields: ['revenue', 'profit', 'margin_pct'],
        palette: 'powerbi',
        numberFormat: 'currency',
        currencySymbol: '$',
        conditionalFormatting: true,
        inCellDataBars: true
      },
      createdAt: now,
      updatedAt: now
    }
  ];

  const dashboards: Dashboard[] = [
    {
      id: 'dash_demo_exec',
      workspaceId: demoWsId,
      collectionName: 'Client Deliverables',
      name: 'Executive Revenue & Margin Intelligence',
      description: 'Multi-page Power BI & Tableau-grade client dashboard powered by 4 joined tables in DuckDB.',
      clientSubtitle: 'Prepared for Northstar Retail Group — FY 2024–2025',
      palette: 'powerbi',
      executiveSummary:
        'Revenue grew +18.4% YoY driven by Enterprise technology accounts in North America and Europe. Cloud & Hardware categories generate 62% of total gross profit, while high discounting in Furniture compressed regional margins by 4.1 pts in Q3.',
      recommendations: [
        'Cap discretionary discounts in Furniture & Office Accessories at 15% to recover ~$185K in annual net margin.',
        'Expand Enterprise B2B bundle campaigns in Europe & APAC where Average Order Value leads by 24%.',
        'Pre-position Q4 top-10 SKU inventory 45 days ahead of November seasonal demand surge.'
      ],
      pages: [
        {
          id: 'page_overview',
          name: 'Executive Overview',
          slicers: [
            { id: 'sl_region', label: 'Region', table: 'customers', column: 'region', type: 'pills' },
            { id: 'sl_category', label: 'Category', table: 'products', column: 'category', type: 'dropdown' },
            { id: 'sl_segment', label: 'Segment', table: 'customers', column: 'segment', type: 'dropdown' }
          ],
          whatIfParams: [
            {
              id: 'wi_price',
              label: 'Price Adjustment',
              variableName: 'price_delta',
              min: -20,
              max: 30,
              step: 1,
              defaultValue: 0,
              unit: '%',
              affectsField: 'revenue'
            }
          ],
          cards: [
            { id: 'c_kpi1', kind: 'question', questionId: qKpiRevId, x: 0, y: 0, w: 3, h: 3 },
            { id: 'c_kpi2', kind: 'question', questionId: qKpiProfitId, x: 3, y: 0, w: 3, h: 3 },
            { id: 'c_kpi3', kind: 'question', questionId: qKpiOrdersId, x: 6, y: 0, w: 3, h: 3 },
            { id: 'c_kpi4', kind: 'question', questionId: qKpiMarginId, x: 9, y: 0, w: 3, h: 3 },
            { id: 'c_trend', kind: 'question', questionId: qRevTrendId, x: 0, y: 3, w: 8, h: 6 },
            { id: 'c_seg', kind: 'question', questionId: qSegmentDonutId, x: 8, y: 3, w: 4, h: 6 },
            { id: 'c_reg', kind: 'question', questionId: qRevRegionId, x: 0, y: 9, w: 6, h: 6 },
            { id: 'c_wf', kind: 'question', questionId: qWaterfallId, x: 6, y: 9, w: 6, h: 6 }
          ]
        },
        {
          id: 'page_products',
          name: 'Product & Channel Deep-Dive',
          slicers: [
            { id: 'sl_region2', label: 'Region', table: 'customers', column: 'region', type: 'pills' },
            { id: 'sl_category2', label: 'Category', table: 'products', column: 'category', type: 'dropdown' }
          ],
          whatIfParams: [],
          cards: [
            { id: 'c_tree', kind: 'question', questionId: qCatTreemapId, x: 0, y: 0, w: 6, h: 6 },
            { id: 'c_heat', kind: 'question', questionId: qHeatmapId, x: 6, y: 0, w: 6, h: 6 },
            { id: 'c_fun', kind: 'question', questionId: qFunnelId, x: 0, y: 6, w: 4, h: 6 },
            { id: 'c_tbl', kind: 'question', questionId: qTopProductsId, x: 4, y: 6, w: 8, h: 6 }
          ]
        }
      ],
      createdAt: now,
      updatedAt: now
    }
  ];

  return {
    bootstrapCompleted,
    users: initialUsers,
    branding: {
      appName: 'WonderTech BI',
      tagline: 'Explore your data with AI & Interactive Analytics',
      logoText: 'WT',
      primaryColor: '#509EE3',
      accentColor: '#88BF4D',
      defaultTheme: 'light',
      freelancerName: 'WonderTech Analytics',
      freelancerWebsite: 'https://wondertech.bi',
      footerText: 'Delivered with WonderTech BI — Interactive Executive Intelligence'
    },
    aiSettings: {
      provider: (process.env.AI_PROVIDER as AISettings['provider']) || 'nvidia',
      baseUrl: process.env.AI_BASE_URL || 'https://integrate.api.nvidia.com/v1',
      model: process.env.AI_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      apiKey: process.env.AI_API_KEY || '',
      temperature: 0.1,
      fallbackProvider: 'groq'
    },
    webSearchSettings: {
      enabled: true,
      primaryProvider: 'tavily',
      keys: {
        tavily: process.env.TAVILY_API_KEY || '',
        brave: process.env.BRAVE_API_KEY || '',
        exa: process.env.EXA_API_KEY || '',
        you: process.env.YOU_API_KEY || ''
      }
    },
    aiGovernance: {
      scopedAccess: true,
      curatedOnlyMode: false,
      dailyTokenLimit: 500000,
      enableMcpServer: true,
      auditLoggingEnabled: true
    },
    aiAuditLogs: [
      {
        id: 'audit_seed_1',
        workspaceId: demoWsId,
        userEmail: 'admin@wondertech.bi',
        source: 'chat',
        prompt: 'Show me revenue by customer segment',
        sql: 'SELECT segment, SUM(revenue) FROM orders JOIN customers USING (customer_id) GROUP BY 1',
        provider: 'WonderBot Semantic Engine',
        tokensEstimate: 420,
        latencyMs: 38,
        status: 'ok',
        createdAt: new Date(Date.now() - 86400000 * 3).toISOString()
      },
      {
        id: 'audit_seed_2',
        workspaceId: demoWsId,
        userEmail: 'admin@wondertech.bi',
        source: 'sql_gen',
        prompt: 'Monthly revenue and order count trend',
        sql: "SELECT strftime(order_date, '%Y-%m') AS month, SUM(revenue), COUNT(*) FROM orders GROUP BY 1",
        provider: 'WonderBot Semantic Engine',
        tokensEstimate: 510,
        latencyMs: 52,
        status: 'ok',
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString()
      },
      {
        id: 'audit_seed_3',
        workspaceId: demoWsId,
        userEmail: 'admin@wondertech.bi',
        source: 'summary',
        prompt: 'One-click AI summary on Executive Revenue Dashboard',
        provider: 'WonderBot Semantic Engine',
        tokensEstimate: 380,
        latencyMs: 29,
        status: 'ok',
        createdAt: new Date(Date.now() - 86400000).toISOString()
      },
      {
        id: 'audit_seed_4',
        workspaceId: demoWsId,
        userEmail: 'admin@wondertech.bi',
        source: 'mcp',
        prompt: 'MCP tool call: query_workspace (Top products by profit)',
        provider: 'MCP Server',
        tokensEstimate: 290,
        latencyMs: 19,
        status: 'ok',
        createdAt: now
      }
    ],
    agentApiKeys: [],
    workspaces: [
      {
        id: demoWsId,
        name: 'Northstar Retail Analytics (Demo)',
        clientName: 'Northstar Retail Group',
        description: 'Sample freelance engagement with 4 connected tables (Orders, Customers, Products, Targets) and 5,000 transactions.',
        industry: 'Retail & E-Commerce',
        brandColor: '#2563EB',
        createdAt: now,
        updatedAt: now
      }
    ],
    externalConnections: [],
    relationships: [
      {
        id: 'rel_orders_customers',
        workspaceId: demoWsId,
        fromTable: 'orders',
        fromColumn: 'customer_id',
        toTable: 'customers',
        toColumn: 'customer_id',
        cardinality: 'many-to-one',
        joinType: 'LEFT',
        overlapPercent: 100,
        isAutoDetected: true,
        active: true
      },
      {
        id: 'rel_orders_products',
        workspaceId: demoWsId,
        fromTable: 'orders',
        fromColumn: 'product_id',
        toTable: 'products',
        toColumn: 'product_id',
        cardinality: 'many-to-one',
        joinType: 'LEFT',
        overlapPercent: 100,
        isAutoDetected: true,
        active: true
      }
    ],
    measures: [
      {
        id: 'm_gross_margin',
        workspaceId: demoWsId,
        name: 'Gross Margin %',
        tableName: 'orders',
        expression: 'ROUND(100.0 * SUM(orders.profit) / NULLIF(SUM(orders.revenue), 0), 2)',
        format: 'percent',
        description: 'Total profit divided by total revenue',
        createdAt: now
      },
      {
        id: 'm_aov',
        workspaceId: demoWsId,
        name: 'Average Order Value',
        tableName: 'orders',
        expression: 'ROUND(SUM(orders.revenue) / NULLIF(COUNT(*), 0), 2)',
        format: 'currency',
        description: 'Revenue per transaction',
        createdAt: now
      }
    ],
    glossary: [
      {
        id: 'gl_gmv',
        workspaceId: demoWsId,
        term: 'GMV / Gross Revenue',
        synonyms: ['earnings', 'sales', 'topline', 'turnover'],
        definition: 'Total gross value of orders placed before cost of goods sold.',
        formulaHint: 'SUM(orders.revenue)',
        createdAt: now
      },
      {
        id: 'gl_margin',
        workspaceId: demoWsId,
        term: 'Gross Margin %',
        synonyms: ['profitability', 'margin rate'],
        definition: 'Net profit divided by total revenue, expressed as a percentage.',
        formulaHint: '100.0 * SUM(orders.profit) / NULLIF(SUM(orders.revenue), 0)',
        createdAt: now
      },
      {
        id: 'gl_aov',
        workspaceId: demoWsId,
        term: 'AOV',
        synonyms: ['average order value', 'basket size', 'ticket size'],
        definition: 'Average dollar revenue generated per order.',
        formulaHint: 'SUM(orders.revenue) / NULLIF(COUNT(DISTINCT orders.order_id), 0)',
        createdAt: now
      }
    ],
    nodePositions: {
      [demoWsId]: [
        { tableName: 'orders', x: 360, y: 120 },
        { tableName: 'customers', x: 40, y: 60 },
        { tableName: 'products', x: 700, y: 60 },
        { tableName: 'monthly_targets', x: 360, y: 420 }
      ]
    },
    questions,
    dashboards,
    shareLinks: [],
    agentSessions: [],
    prepSteps: [],
    alertRules: [],
    alertEvents: [],
    rlsRules: [],
    cloudSources: [],
    chatSessions: [],
    seniorReports: [],
    validationRules: [],
    validationRuns: [],
    pipelines: [],
    pipelineVersions: [],
    pipelineRuns: [],
    datasetLineage: [],
    autopilotPolicies: [],
    autopilotPlans: [],
    autopilotPlanVersions: [],
    autopilotApprovals: [],
    autopilotExecutions: [],
    customThemes: [],
    customVisualAssets: [],
    standardizationDictionaries: [],
    savedChatInsights: []
  };
}

class MetadataStore {
  private state: MetadataState;

  constructor() {
    getDataDir();
    if (fs.existsSync(STORE_PATH)) {
      // Automatically and atomically migrate legacy plaintext secrets when SECRETS_ENCRYPTION_KEY is configured
      if (validateEncryptionConfig().configured) {
        try {
          const mig = migrateMetadataFileSecrets(STORE_PATH);
          if (mig.migratedCount > 0) {
            console.log(`🔐 Migrated ${mig.migratedCount} plaintext credential(s) in metadata.json to AES-256-GCM (backup: ${mig.backupPath}).`);
          }
        } catch (err) {
          console.error(`⚠  Credential migration failed (original metadata preserved): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      try {
        const raw = fs.readFileSync(STORE_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<MetadataState>;
        // Fill any keys missing from older metadata files so routes never crash on undefined arrays
        const defaults = createInitialState();
        this.state = {
          ...defaults,
          ...parsed,
          branding: { ...defaults.branding, ...(parsed.branding || {}) },
          aiSettings: { ...defaults.aiSettings, ...(parsed.aiSettings || {}) },
          webSearchSettings: {
            ...defaults.webSearchSettings,
            ...(parsed.webSearchSettings || {}),
            keys: { ...defaults.webSearchSettings.keys, ...(parsed.webSearchSettings?.keys || {}) }
          },
          aiGovernance: { ...defaults.aiGovernance, ...(parsed.aiGovernance || {}) },
          nodePositions: parsed.nodePositions || {}
        } as MetadataState;
        for (const key of [
          'users',
          'workspaces',
          'externalConnections',
          'relationships',
          'measures',
          'glossary',
          'aiAuditLogs',
          'agentApiKeys',
          'questions',
          'dashboards',
          'shareLinks',
          'agentSessions',
          'prepSteps',
          'alertRules',
          'alertEvents',
          'rlsRules',
          'cloudSources',
          'chatSessions',
          'seniorReports',
          'validationRules',
          'validationRuns',
          'pipelines',
          'pipelineVersions',
          'pipelineRuns',
          'datasetLineage',
          'autopilotPolicies',
          'autopilotPlans',
          'autopilotPlanVersions',
          'autopilotApprovals',
          'autopilotExecutions',
          'customThemes',
          'customVisualAssets',
          'standardizationDictionaries',
          'savedChatInsights'
        ] as const) {
          if (!Array.isArray(this.state[key])) (this.state as unknown as Record<string, unknown[]>)[key] = [];
        }
        if (this.state.users.length === 0 && !this.state.bootstrapCompleted && process.env.NODE_ENV !== 'production') {
          this.state.users = defaults.users;
        }
        // Visuals pinned onto a landing ("Home") page were saved but never shown (landing pages only render
        // navigation tiles). Move them to the dashboard's first visible page, or a new "Pinned Visuals" page.
        let rescued = 0;
        for (const dash of this.state.dashboards) {
          for (const page of dash.pages || []) {
            if (page.kind !== 'landing' || !(page.cards || []).length) continue;
            let target = dash.pages.find((p) => p.kind !== 'landing');
            if (!target) {
              target = { id: newId('page'), name: 'Pinned Visuals', kind: 'report', slicers: [], whatIfParams: [], cards: [] };
              dash.pages.push(target);
            }
            const bottom = (target.cards || []).reduce((m, c) => Math.max(m, (c.y || 0) + (c.h || 4)), 0);
            target.cards = [...(target.cards || []), ...page.cards.map((c, i) => ({ ...c, x: 0, y: bottom + i * (c.h || 4) }))];
            rescued += page.cards.length;
            page.cards = [];
          }
        }
        if (rescued > 0) {
          console.log(`Moved ${rescued} pinned visual(s) from dashboard Home pages to a visible page.`);
          this.save();
        }
        // Warn if plaintext credentials remain on disk without SECRETS_ENCRYPTION_KEY
        const plaintextCount = collectMetadataSecretFields(this.state as unknown as Record<string, unknown>).filter(
          (f) => {
            const v = f.get();
            return Boolean(v && v.trim() && !isEncryptedSecret(v));
          }
        ).length;
        if (plaintextCount > 0 && !validateEncryptionConfig().configured) {
          console.warn(
            `⚠  ${plaintextCount} unencrypted credential(s) detected in metadata.json. Set SECRETS_ENCRYPTION_KEY to encrypt them at rest.`
          );
        }
        if (this.state.aiAuditLogs.length === 0) this.state.aiAuditLogs = defaults.aiAuditLogs;
        if (this.state.glossary.length === 0) this.state.glossary = defaults.glossary;
        // Migrate untouched legacy dark branding to crisp Metabase light-first theme
        if (this.state.branding.primaryColor === '#2563EB' && this.state.branding.defaultTheme === 'dark') {
          this.state.branding.primaryColor = '#509EE3';
          this.state.branding.accentColor = '#88BF4D';
          this.state.branding.defaultTheme = 'light';
        }
        // Repair known many-to-many join cycles from earlier auto-detection runs
        this.state.relationships = this.state.relationships
          .map((r) => {
            if (r.fromTable === 'olist_customers_dataset' && r.toTable === 'olist_orders_dataset' && r.fromColumn === 'customer_id') {
              return { ...r, fromTable: 'olist_orders_dataset', toTable: 'olist_customers_dataset', cardinality: 'many-to-one' as const, valid: true };
            }
            return r;
          })
          .filter((r) => {
            const badManyToMany =
              (r.fromTable === 'olist_order_items_dataset' && r.toTable === 'olist_order_payments_dataset') ||
              (r.fromTable === 'olist_order_items_dataset' && r.toTable === 'olist_order_reviews_dataset') ||
              (r.fromTable === 'olist_order_payments_dataset' && r.toTable === 'olist_order_reviews_dataset') ||
              (r.fromTable === 'olist_orders_dataset' && r.toTable === 'olist_order_reviews_dataset');
            return !badManyToMany;
          });
      } catch (err) {
        // Never silently destroy a user's work: keep the corrupt file for recovery
        const backup = `${STORE_PATH}.corrupt-${Date.now()}`;
        try {
          fs.copyFileSync(STORE_PATH, backup);
        } catch {
          // ignore
        }
        console.error(`metadata.json could not be parsed (${err instanceof Error ? err.message : err}). A backup was saved to ${backup}.`);
        this.state = createInitialState();
        this.save();
      }
    } else {
      this.state = createInitialState();
      this.save();
    }
  }

  get data(): MetadataState {
    return this.state;
  }

  save(): void {
    getDataDir();
    // Defense-in-depth: whenever SECRETS_ENCRYPTION_KEY is configured, guarantee no
    // plaintext credential can ever be written to disk by any code path.
    if (validateEncryptionConfig().configured) {
      encryptStateSecretsInPlace(this.state as unknown as Record<string, unknown>);
    }
    const tmp = `${STORE_PATH}.tmp`;
    const json = JSON.stringify(this.state, null, 2);
    fs.writeFileSync(tmp, json, 'utf-8');
    try {
      fs.renameSync(tmp, STORE_PATH);
    } catch {
      // Windows: antivirus / indexer can briefly lock the target — fall back to a direct write
      fs.writeFileSync(STORE_PATH, json, 'utf-8');
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
  }
}

export const store = new MetadataStore();
