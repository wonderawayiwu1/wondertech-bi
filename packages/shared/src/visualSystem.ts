// ============================================================================
// WonderTech BI — Centralized Visual Intelligence, Design Tokens, Themes,
// Semantic Icon Registry & Dashboard Design Contracts (Shared Web + API + Export)
// ============================================================================

export type VisualIndustryDomain =
  | 'transportation'
  | 'finance'
  | 'healthcare'
  | 'agriculture'
  | 'education'
  | 'government'
  | 'retail'
  | 'manufacturing'
  | 'energy'
  | 'logistics'
  | 'telecommunications'
  | 'hr'
  | 'research'
  | 'general';

export type VisualAssetType = 'image' | 'illustration' | 'background' | 'pattern' | 'logo';
export type VisualAssetScope = 'platform' | 'organization' | 'workspace' | 'user';
export type VisualRole =
  | 'dashboard-cover'
  | 'section-header'
  | 'background'
  | 'pattern'
  | 'decorative-card'
  | 'report-cover'
  | 'logo';

export interface VisualAssetRecord {
  id: string;
  name: string;
  type: VisualAssetType;
  scope: VisualAssetScope;
  workspaceId?: string;
  category: VisualIndustryDomain;
  subcategory: string;
  tags: string[];
  description: string;
  filename: string;
  relativePath: string;
  mimeType: string;
  format: 'svg' | 'webp' | 'png' | 'jpeg';
  width: number;
  height: number;
  bytes: number;
  license: string;
  source: string;
  creator?: string;
  attributionRequired: boolean;
  visualRoles: VisualRole[];
  supportedThemes: ('light' | 'dark')[];
  altText: string;
  createdAt: string;
}

export interface VisualThemeDefinition {
  id: string;
  name: string;
  mode: 'light' | 'dark';
  category: VisualIndustryDomain;
  description: string;
  isCustom?: boolean;
  workspaceId?: string;
  colors: {
    primary: string;
    secondary: string;
    accent: string;
    background: string;
    surface: string;
    cardBg: string;
    textPrimary: string;
    textSecondary: string;
    border: string;
    success: string;
    warning: string;
    danger: string;
  };
  chartPalette: string[];
  typography: {
    fontFamily: string;
    headingFont: string;
    baseSizePx: number;
  };
  radius: {
    card: string;
    button: string;
  };
  shadow: string;
  coverAssetId?: string;
  backgroundPatternId?: string;
  backgroundOverlayOpacity?: number;
}

export type ReportTemplateStyle =
  | 'executive'
  | 'financial'
  | 'government'
  | 'research'
  | 'healthcare'
  | 'transportation'
  | 'operational';

export interface DashboardDesignConfig {
  themeId: string;
  templateId?: string;
  reportStyle: ReportTemplateStyle;
  coverAssetId?: string;
  coverOpacity?: number;
  coverHeightPx?: number;
  backgroundMode: 'solid' | 'gradient' | 'pattern' | 'image';
  backgroundAssetId?: string;
  backgroundOverlayOpacity?: number;
  showCoverHeader: boolean;
  showDecorativeImagery: boolean;
  cardIconOverrides?: Record<string, string>; // cardId -> semanticIconId
  kpiCardStyle?: 'minimal' | 'accent-top' | 'glass' | 'bordered';
  customColors?: Partial<VisualThemeDefinition['colors']>;
  organizationBranding?: {
    orgName?: string;
    logoAssetId?: string;
    reportFooter?: string;
  };
  responsive?: {
    desktopCols: number;
    tabletCols: number;
    mobileCols: number;
  };
  aiRecommendation?: {
    domain: VisualIndustryDomain;
    confidence: number;
    rationale: string;
    appliedAt: string;
  };
  version?: number;
  updatedAt?: string;
}

export interface VisualRecommendation {
  domain: VisualIndustryDomain;
  subdomain: string;
  confidence: number;
  matchedSignals: string[];
  recommendedThemeId: string;
  recommendedTemplateId: string;
  recommendedReportStyle: ReportTemplateStyle;
  coverAsset: VisualAssetRecord | null;
  backgroundPattern: VisualAssetRecord | null;
  sectionAssets: VisualAssetRecord[];
  metricIcons: Record<string, string>; // columnName or metricName -> semanticIconId
  rationale: string;
  suggestedDesignConfig: DashboardDesignConfig;
}

export interface SemanticIconDefinition {
  id: string;
  label: string;
  lucideName: string;
  category: VisualIndustryDomain;
  keywords: string[];
  /** Clean 24x24 stroke-based SVG inner elements for zero-dependency offline exports */
  svgInner: string;
}

export interface DashboardTemplateDefinition {
  id: string;
  name: string;
  category: VisualIndustryDomain;
  description: string;
  themeId: string;
  reportStyle: ReportTemplateStyle;
  coverAssetId: string;
  backgroundPatternId: string;
  kpiCardStyle: DashboardDesignConfig['kpiCardStyle'];
  desktopCols: number;
  tabletCols: number;
  mobileCols: number;
}

// ============================================================================
// 8 Built-In Enterprise Themes
// ============================================================================

export const BUILT_IN_THEMES: VisualThemeDefinition[] = [
  {
    id: 'executive-dark',
    name: 'Executive Dark',
    mode: 'dark',
    category: 'general',
    description: 'High-contrast dark boardroom theme for executive leadership and strategic KPI reviews.',
    colors: {
      primary: '#38BDF8',
      secondary: '#818CF8',
      accent: '#34D399',
      background: '#0B1120',
      surface: '#111827',
      cardBg: '#162033',
      textPrimary: '#F8FAFC',
      textSecondary: '#94A3B8',
      border: '#1E293B',
      success: '#10B981',
      warning: '#F59E0B',
      danger: '#EF4444'
    },
    chartPalette: ['#38BDF8', '#818CF8', '#34D399', '#FBBF24', '#FB7185', '#A78BFA', '#2DD4BF', '#FB923C'],
    typography: {
      fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      headingFont: '"Plus Jakarta Sans", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '14px', button: '10px' },
    shadow: '0 8px 24px rgba(2, 6, 23, 0.45)',
    coverAssetId: 'cover-general-executive',
    backgroundPatternId: 'pattern-grid-subtle',
    backgroundOverlayOpacity: 0.72
  },
  {
    id: 'corporate-light',
    name: 'Corporate Light',
    mode: 'light',
    category: 'general',
    description: 'Clean, airy enterprise theme designed for daily business operations and presentations.',
    colors: {
      primary: '#2563EB',
      secondary: '#0EA5E9',
      accent: '#10B981',
      background: '#F8FAFC',
      surface: '#FFFFFF',
      cardBg: '#FFFFFF',
      textPrimary: '#0F172A',
      textSecondary: '#475569',
      border: '#E2E8F0',
      success: '#059669',
      warning: '#D97706',
      danger: '#DC2626'
    },
    chartPalette: ['#2563EB', '#0EA5E9', '#10B981', '#F59E0B', '#6366F1', '#EC4899', '#14B8A6', '#64748B'],
    typography: {
      fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      headingFont: '"Plus Jakarta Sans", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '12px', button: '8px' },
    shadow: '0 2px 10px rgba(15, 23, 42, 0.06)',
    coverAssetId: 'cover-general-executive',
    backgroundPatternId: 'pattern-dots-subtle',
    backgroundOverlayOpacity: 0.14
  },
  {
    id: 'financial-intelligence',
    name: 'Financial Intelligence',
    mode: 'dark',
    category: 'finance',
    description: 'Institutional banking & capital-markets palette with slate navy surfaces and emerald/gold accents.',
    colors: {
      primary: '#10B981',
      secondary: '#3B82F6',
      accent: '#D97706',
      background: '#09131F',
      surface: '#0F1D2E',
      cardBg: '#13253B',
      textPrimary: '#F1F5F9',
      textSecondary: '#94A3B8',
      border: '#1E3A5F',
      success: '#10B981',
      warning: '#F59E0B',
      danger: '#EF4444'
    },
    chartPalette: ['#10B981', '#38BDF8', '#F59E0B', '#6366F1', '#14B8A6', '#F43F5E', '#A855F7', '#94A3B8'],
    typography: {
      fontFamily: '"IBM Plex Sans", "Inter", -apple-system, sans-serif',
      headingFont: '"IBM Plex Sans", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '10px', button: '8px' },
    shadow: '0 6px 20px rgba(2, 12, 27, 0.45)',
    coverAssetId: 'cover-finance-banking',
    backgroundPatternId: 'pattern-diagonal-lines',
    backgroundOverlayOpacity: 0.78
  },
  {
    id: 'public-sector',
    name: 'Public Sector & Statistics',
    mode: 'light',
    category: 'government',
    description: 'Restrained, formal institutional palette built for ministries, census bureaus, and public transparency.',
    colors: {
      primary: '#1E3A8A',
      secondary: '#0F766E',
      accent: '#B45309',
      background: '#F4F6F9',
      surface: '#FFFFFF',
      cardBg: '#FFFFFF',
      textPrimary: '#111827',
      textSecondary: '#4B5563',
      border: '#D1D5DB',
      success: '#047857',
      warning: '#B45309',
      danger: '#B91C1C'
    },
    chartPalette: ['#1E3A8A', '#0F766E', '#B45309', '#4338CA', '#0369A1', '#BE123C', '#4D7C0F', '#4B5563'],
    typography: {
      fontFamily: '"Source Sans 3", "Inter", -apple-system, sans-serif',
      headingFont: '"Source Sans 3", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '8px', button: '6px' },
    shadow: '0 1px 4px rgba(17, 24, 39, 0.08)',
    coverAssetId: 'cover-government-civic',
    backgroundPatternId: 'pattern-grid-subtle',
    backgroundOverlayOpacity: 0.1
  },
  {
    id: 'healthcare-analytics',
    name: 'Healthcare Analytics',
    mode: 'light',
    category: 'healthcare',
    description: 'Calm clinical teal-and-cobalt theme for hospitals, epidemiology, and patient outcomes.',
    colors: {
      primary: '#0D9488',
      secondary: '#0284C7',
      accent: '#6366F1',
      background: '#F2FAF9',
      surface: '#FFFFFF',
      cardBg: '#FFFFFF',
      textPrimary: '#0F172A',
      textSecondary: '#475569',
      border: '#CCFBF1',
      success: '#059669',
      warning: '#D97706',
      danger: '#E11D48'
    },
    chartPalette: ['#0D9488', '#0284C7', '#6366F1', '#F59E0B', '#E11D48', '#14B8A6', '#8B5CF6', '#64748B'],
    typography: {
      fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, sans-serif',
      headingFont: '"Plus Jakarta Sans", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '12px', button: '8px' },
    shadow: '0 2px 10px rgba(13, 148, 136, 0.08)',
    coverAssetId: 'cover-healthcare-clinical',
    backgroundPatternId: 'pattern-dots-subtle',
    backgroundOverlayOpacity: 0.12
  },
  {
    id: 'transportation-intelligence',
    name: 'Transportation & Road Safety',
    mode: 'dark',
    category: 'transportation',
    description: 'High-visibility asphalt-slate & amber/cyan safety telemetry theme for traffic, fleet, and accident analytics.',
    colors: {
      primary: '#F59E0B',
      secondary: '#06B6D4',
      accent: '#EF4444',
      background: '#0F141E',
      surface: '#171E2C',
      cardBg: '#1C2536',
      textPrimary: '#F8FAFC',
      textSecondary: '#94A3B8',
      border: '#2B364B',
      success: '#22C55E',
      warning: '#F59E0B',
      danger: '#EF4444'
    },
    chartPalette: ['#F59E0B', '#06B6D4', '#EF4444', '#22C55E', '#A855F7', '#3B82F6', '#EC4899', '#94A3B8'],
    typography: {
      fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, sans-serif',
      headingFont: '"Plus Jakarta Sans", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '12px', button: '8px' },
    shadow: '0 8px 22px rgba(0, 0, 0, 0.42)',
    coverAssetId: 'cover-transportation-road-safety',
    backgroundPatternId: 'pattern-diagonal-lines',
    backgroundOverlayOpacity: 0.72
  },
  {
    id: 'research-academic',
    name: 'Research & Academic',
    mode: 'light',
    category: 'research',
    description: 'Publication-grade neutral theme with colorblind-safe Okabe-Ito-inspired chart palette for scientific reports.',
    colors: {
      primary: '#0072B2',
      secondary: '#009E73',
      accent: '#D55E00',
      background: '#FAFAFA',
      surface: '#FFFFFF',
      cardBg: '#FFFFFF',
      textPrimary: '#18181B',
      textSecondary: '#52525B',
      border: '#E4E4E7',
      success: '#009E73',
      warning: '#E69F00',
      danger: '#D55E00'
    },
    chartPalette: ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#332288', '#666666'],
    typography: {
      fontFamily: '"IBM Plex Sans", "Inter", -apple-system, sans-serif',
      headingFont: '"IBM Plex Sans", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '8px', button: '6px' },
    shadow: '0 1px 3px rgba(0, 0, 0, 0.06)',
    coverAssetId: 'cover-research-academic',
    backgroundPatternId: 'pattern-grid-subtle',
    backgroundOverlayOpacity: 0.08
  },
  {
    id: 'agriculture-earth',
    name: 'Agriculture & Sustainability',
    mode: 'light',
    category: 'agriculture',
    description: 'Natural emerald-and-terracotta palette tailored for agronomy, crop yield, water, and climate analytics.',
    colors: {
      primary: '#15803D',
      secondary: '#0284C7',
      accent: '#CA8A04',
      background: '#F6FAF5',
      surface: '#FFFFFF',
      cardBg: '#FFFFFF',
      textPrimary: '#14261C',
      textSecondary: '#4B6355',
      border: '#D6E8D8',
      success: '#15803D',
      warning: '#CA8A04',
      danger: '#DC2626'
    },
    chartPalette: ['#15803D', '#CA8A04', '#0284C7', '#EA580C', '#0D9488', '#7C3AED', '#65A30D', '#64748B'],
    typography: {
      fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, sans-serif',
      headingFont: '"Plus Jakarta Sans", "Inter", sans-serif',
      baseSizePx: 14
    },
    radius: { card: '12px', button: '8px' },
    shadow: '0 2px 10px rgba(21, 128, 61, 0.07)',
    coverAssetId: 'cover-agriculture-crops',
    backgroundPatternId: 'pattern-dots-subtle',
    backgroundOverlayOpacity: 0.12
  }
];

// ============================================================================
// Semantic Icon Registry (Lucide React + Zero-Dependency Inline Export SVG)
// ============================================================================

export const SEMANTIC_ICON_REGISTRY: SemanticIconDefinition[] = [
  // Finance & Banking
  { id: 'revenue', label: 'Revenue & Sales', lucideName: 'DollarSign', category: 'finance', keywords: ['revenue', 'sales', 'income', 'gmv', 'turnover', 'gross'], svgInner: '<line x1="12" y1="2" x2="12" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>' },
  { id: 'profit', label: 'Profit & Growth', lucideName: 'TrendingUp', category: 'finance', keywords: ['profit', 'margin', 'ebitda', 'growth', 'roi', 'dividend', 'net'], svgInner: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>' },
  { id: 'expenses', label: 'Expenses & Cost', lucideName: 'TrendingDown', category: 'finance', keywords: ['expense', 'cost', 'spend', 'loss', 'burn', 'outflow'], svgInner: '<polyline points="22 17 13.5 8.5 8.5 13.5 2 7"/><polyline points="16 17 22 17 22 11"/>' },
  { id: 'transactions', label: 'Transactions & Payments', lucideName: 'CreditCard', category: 'finance', keywords: ['transaction', 'payment', 'card', 'transfer', 'debit', 'credit'], svgInner: '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/>' },
  { id: 'loans', label: 'Banking & Loans', lucideName: 'Landmark', category: 'finance', keywords: ['bank', 'loan', 'mortgage', 'deposit', 'branch', 'interest', 'asset'], svgInner: '<line x1="3" y1="22" x2="21" y2="22"/><line x1="6" y1="18" x2="6" y2="11"/><line x1="10" y1="18" x2="10" y2="11"/><line x1="14" y1="18" x2="14" y2="11"/><line x1="18" y1="18" x2="18" y2="11"/><polygon points="12 2 20 7 4 7"/>' },
  { id: 'risk', label: 'Risk & Compliance', lucideName: 'ShieldAlert', category: 'finance', keywords: ['risk', 'default', 'fraud', 'npl', 'exposure', 'compliance'], svgInner: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>' },

  // Transportation & Road Safety
  { id: 'accidents', label: 'Accidents & Collisions', lucideName: 'AlertTriangle', category: 'transportation', keywords: ['accident', 'crash', 'collision', 'incident', 'hazard', 'severity'], svgInner: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>' },
  { id: 'fatalities', label: 'Fatalities & Casualties', lucideName: 'HeartPulse', category: 'transportation', keywords: ['fatal', 'casualty', 'injury', 'death', 'mortality', 'emergency'], svgInner: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>' },
  { id: 'vehicles', label: 'Vehicles & Cars', lucideName: 'Car', category: 'transportation', keywords: ['car', 'vehicle', 'auto', 'fleet', 'motor', 'driver', 'bus'], svgInner: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/>' },
  { id: 'traffic', label: 'Traffic & Speed', lucideName: 'Gauge', category: 'transportation', keywords: ['traffic', 'speed', 'highway', 'road', 'congestion', 'mileage'], svgInner: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>' },
  { id: 'logistics', label: 'Trucks & Logistics', lucideName: 'Truck', category: 'logistics', keywords: ['truck', 'freight', 'shipment', 'delivery', 'cargo', 'transit', 'supply'], svgInner: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>' },

  // Healthcare
  { id: 'patients', label: 'Patients & Cases', lucideName: 'Activity', category: 'healthcare', keywords: ['patient', 'case', 'diagnosis', 'visit', 'symptom', 'clinical'], svgInner: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>' },
  { id: 'hospitals', label: 'Hospitals & Clinics', lucideName: 'Building2', category: 'healthcare', keywords: ['hospital', 'clinic', 'ward', 'facility', 'icu', 'bed', 'admission'], svgInner: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/>' },
  { id: 'doctors', label: 'Medical Staff', lucideName: 'Stethoscope', category: 'healthcare', keywords: ['doctor', 'nurse', 'physician', 'clinician', 'medical', 'health'], svgInner: '<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/>' },

  // Agriculture
  { id: 'crops', label: 'Crops & Harvest', lucideName: 'Sprout', category: 'agriculture', keywords: ['crop', 'harvest', 'yield', 'grain', 'maize', 'wheat', 'farm', 'agri'], svgInner: '<path d="M7 20h10"/><path d="M10 20c5.5-2.5.8-6.4 3-10"/><path d="M9.5 9.4c1.1.8 1.8 2.2 2.3 3.7-2 .4-3.5.4-4.8-.3-1.2-.6-2.3-1.9-3-4.2 2.8-.5 4.4 0 5.5.8z"/><path d="M14.1 6a7 7 0 0 0-1.1 4c1.9-.1 3.3-.6 4.3-1.4 1-1 1.6-2.3 1.7-4.6-2.7.1-4 1-4.9 2z"/>' },
  { id: 'irrigation', label: 'Water & Irrigation', lucideName: 'Droplets', category: 'agriculture', keywords: ['water', 'irrigation', 'rainfall', 'moisture', 'hydro'], svgInner: '<path d="M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z"/>' },

  // Education
  { id: 'students', label: 'Students & Enrollment', lucideName: 'GraduationCap', category: 'education', keywords: ['student', 'pupil', 'enrollment', 'graduation', 'school', 'university', 'grade', 'exam', 'gpa'], svgInner: '<path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/>' },
  { id: 'teachers', label: 'Faculty & Curriculum', lucideName: 'BookOpen', category: 'education', keywords: ['teacher', 'faculty', 'course', 'class', 'library', 'curriculum', 'research'], svgInner: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>' },

  // Government & Demographics
  { id: 'population', label: 'Population & Citizens', lucideName: 'Users', category: 'government', keywords: ['population', 'citizen', 'census', 'demographic', 'household', 'customer', 'user', 'employee', 'headcount'], svgInner: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>' },
  { id: 'regions', label: 'Geography & Regions', lucideName: 'MapPin', category: 'government', keywords: ['region', 'country', 'state', 'city', 'district', 'province', 'location', 'geo'], svgInner: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>' },
  { id: 'budget', label: 'Public Budget & Allocation', lucideName: 'Wallet', category: 'government', keywords: ['budget', 'allocation', 'grant', 'tax', 'fiscal', 'gdp', 'inflation'], svgInner: '<path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/>' },

  // Retail, Energy, Manufacturing, Telecom, General
  { id: 'orders', label: 'Orders & Commerce', lucideName: 'ShoppingCart', category: 'retail', keywords: ['order', 'cart', 'checkout', 'purchase', 'retail', 'store', 'ecommerce'], svgInner: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>' },
  { id: 'products', label: 'Products & Inventory', lucideName: 'Package', category: 'retail', keywords: ['product', 'sku', 'inventory', 'stock', 'unit', 'item', 'catalog'], svgInner: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/>' },
  { id: 'energy', label: 'Energy & Power', lucideName: 'Zap', category: 'energy', keywords: ['energy', 'power', 'electricity', 'kwh', 'mwh', 'grid', 'solar', 'fuel', 'oil', 'gas'], svgInner: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>' },
  { id: 'manufacturing', label: 'Manufacturing & Output', lucideName: 'Factory', category: 'manufacturing', keywords: ['factory', 'plant', 'manufactur', 'production', 'machine', 'downtime', 'defect'], svgInner: '<path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/>' },
  { id: 'telecom', label: 'Telecom & Network', lucideName: 'Radio', category: 'telecommunications', keywords: ['telecom', 'network', 'bandwidth', 'signal', 'subscriber', 'latency', 'tower'], svgInner: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>' },
  { id: 'kpi_default', label: 'Analytical Metric', lucideName: 'BarChart3', category: 'general', keywords: ['metric', 'kpi', 'count', 'total', 'average', 'rate', 'score'], svgInner: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>' }
];

export function resolveSemanticIconId(text: string, fallbackDomain?: VisualIndustryDomain): string {
  const lower = (text || '').toLowerCase();
  for (const icon of SEMANTIC_ICON_REGISTRY) {
    if (icon.keywords.some((kw) => lower.includes(kw))) return icon.id;
  }
  if (fallbackDomain) {
    const domainIcon = SEMANTIC_ICON_REGISTRY.find((i) => i.category === fallbackDomain);
    if (domainIcon) return domainIcon.id;
  }
  return 'kpi_default';
}

export function renderInlineIconSvg(iconId: string, color = 'currentColor', size = 18): string {
  const icon = SEMANTIC_ICON_REGISTRY.find((i) => i.id === iconId) || SEMANTIC_ICON_REGISTRY[SEMANTIC_ICON_REGISTRY.length - 1];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon.svgInner}</svg>`;
}

// ============================================================================
// 12 Professional Industry Dashboard Templates (Zero Fabricated Data)
// ============================================================================

export const DASHBOARD_TEMPLATES: DashboardTemplateDefinition[] = [
  { id: 'executive-overview', name: 'Executive Overview', category: 'general', description: 'Board-ready dark executive command center with KPI strip and strategic trends.', themeId: 'executive-dark', reportStyle: 'executive', coverAssetId: 'cover-general-executive', backgroundPatternId: 'pattern-grid-subtle', kpiCardStyle: 'accent-top', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'sales-performance', name: 'Sales & Revenue Performance', category: 'retail', description: 'Clean corporate layout highlighting revenue, conversion, AOV, and regional mix.', themeId: 'corporate-light', reportStyle: 'executive', coverAssetId: 'cover-retail-commerce', backgroundPatternId: 'pattern-dots-subtle', kpiCardStyle: 'bordered', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'financial-analysis', name: 'Financial Intelligence & P&L', category: 'finance', description: 'Institutional financial reporting layout for margins, cash flow, and variance.', themeId: 'financial-intelligence', reportStyle: 'financial', coverAssetId: 'cover-finance-banking', backgroundPatternId: 'pattern-diagonal-lines', kpiCardStyle: 'glass', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'banking-performance', name: 'Banking & Credit Risk', category: 'finance', description: 'Dark banking telemetry for loan portfolios, liquidity ratios, and NPL risk.', themeId: 'financial-intelligence', reportStyle: 'financial', coverAssetId: 'cover-finance-banking', backgroundPatternId: 'pattern-grid-subtle', kpiCardStyle: 'accent-top', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'road-safety', name: 'Road Safety & Traffic Accidents', category: 'transportation', description: 'High-contrast transportation safety dashboard for incidents, severity, vehicles, and hotspots.', themeId: 'transportation-intelligence', reportStyle: 'transportation', coverAssetId: 'cover-transportation-road-safety', backgroundPatternId: 'pattern-diagonal-lines', kpiCardStyle: 'accent-top', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'healthcare-performance', name: 'Healthcare & Clinical Operations', category: 'healthcare', description: 'Clinical teal layout for patient volume, admissions, outcomes, and facility capacity.', themeId: 'healthcare-analytics', reportStyle: 'healthcare', coverAssetId: 'cover-healthcare-clinical', backgroundPatternId: 'pattern-dots-subtle', kpiCardStyle: 'bordered', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'education-performance', name: 'Education & Academic Outcomes', category: 'education', description: 'Structured layout for enrollment, graduation rates, assessments, and institutional performance.', themeId: 'corporate-light', reportStyle: 'research', coverAssetId: 'cover-education-academic', backgroundPatternId: 'pattern-dots-subtle', kpiCardStyle: 'bordered', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'population-census', name: 'Government & National Statistics', category: 'government', description: 'Formal public-sector report template for census, demographics, and fiscal indicators.', themeId: 'public-sector', reportStyle: 'government', coverAssetId: 'cover-government-civic', backgroundPatternId: 'pattern-grid-subtle', kpiCardStyle: 'minimal', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'agriculture-yield', name: 'Agriculture & Crop Production', category: 'agriculture', description: 'Agronomy & supply-chain template for harvest yields, irrigation, and regional farms.', themeId: 'agriculture-earth', reportStyle: 'operational', coverAssetId: 'cover-agriculture-crops', backgroundPatternId: 'pattern-dots-subtle', kpiCardStyle: 'bordered', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'operations-logistics', name: 'Operations, Fleet & Logistics', category: 'logistics', description: 'Operational command view for shipments, on-time SLA, fleet utilization, and warehouses.', themeId: 'transportation-intelligence', reportStyle: 'operational', coverAssetId: 'cover-logistics-supply', backgroundPatternId: 'pattern-grid-subtle', kpiCardStyle: 'accent-top', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'energy-utilities', name: 'Energy & Utilities Telemetry', category: 'energy', description: 'Power generation, grid load, renewable share, and consumption monitoring.', themeId: 'executive-dark', reportStyle: 'operational', coverAssetId: 'cover-energy-grid', backgroundPatternId: 'pattern-diagonal-lines', kpiCardStyle: 'glass', desktopCols: 12, tabletCols: 6, mobileCols: 1 },
  { id: 'research-statistics', name: 'Research & Statistical Analysis', category: 'research', description: 'Colorblind-safe publication layout for survey analysis, hypothesis tests, and models.', themeId: 'research-academic', reportStyle: 'research', coverAssetId: 'cover-research-academic', backgroundPatternId: 'pattern-grid-subtle', kpiCardStyle: 'minimal', desktopCols: 12, tabletCols: 6, mobileCols: 1 }
];
