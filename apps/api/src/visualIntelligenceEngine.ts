import type {
  DashboardDesignConfig,
  ReportTemplateStyle,
  VisualIndustryDomain,
  VisualRecommendation,
  VisualThemeDefinition
} from '@wondertech/shared';
import {
  BUILT_IN_THEMES,
  DASHBOARD_TEMPLATES,
  resolveSemanticIconId
} from '@wondertech/shared';
import { getAllTableSchemas } from './duckdb.js';
import { newId, store } from './store.js';
import { getVisualAssetById, searchVisualAssets } from './visualAssetService.js';
import { safeThemeForRender, validateThemeInput } from './visualValidation.js';

// ============================================================================
// WonderTech BI — Visual Intelligence Engine, Context Detection & Theme Service
// ============================================================================

export function listThemes(workspaceId?: string): VisualThemeDefinition[] {
  const custom = workspaceId
    ? (store.data.customThemes || []).filter((t) => t.workspaceId === workspaceId)
    : [];
  return [...custom, ...BUILT_IN_THEMES];
}

export function getThemeById(themeId: string, workspaceId?: string): VisualThemeDefinition {
  const found = listThemes(workspaceId).find((t) => t.id === themeId);
  return found || BUILT_IN_THEMES[0];
}

export function saveCustomTheme(
  workspaceId: string,
  input: Omit<VisualThemeDefinition, 'id' | 'isCustom' | 'workspaceId'> & { id?: string }
): VisualThemeDefinition {
  if (!Array.isArray(store.data.customThemes)) store.data.customThemes = [];
  const existing = input?.id
    ? store.data.customThemes.find((t) => t.workspaceId === workspaceId && t.id === input.id)
    : undefined;
  // Every field is validated against a strict grammar (colors, fonts, lengths, shadow, ids) because themes are
  // interpolated into exported HTML/CSS. Missing fields inherit from the theme being edited or the base theme.
  const validated = validateThemeInput(input, existing ? safeThemeForRender(existing, BUILT_IN_THEMES[0]) : BUILT_IN_THEMES[0]);

  if (existing) {
    const updated: VisualThemeDefinition = { ...validated, id: existing.id, isCustom: true, workspaceId };
    const idx = store.data.customThemes.indexOf(existing);
    store.data.customThemes[idx] = updated;
    store.save();
    return updated;
  }

  const theme: VisualThemeDefinition = {
    ...validated,
    id: newId('theme'),
    isCustom: true,
    workspaceId
  };
  store.data.customThemes.unshift(theme);
  store.save();
  return theme;
}

// ----------------------------------------------------------------------------
// Deterministic Schema + Data Value Context Detection (14 Domains)
// ----------------------------------------------------------------------------

interface DomainRule {
  domain: VisualIndustryDomain;
  subdomain: string;
  themeId: string;
  templateId: string;
  reportStyle: ReportTemplateStyle;
  coverAssetId: string;
  patternId: string;
  keywords: RegExp[];
}

const DOMAIN_RULES: DomainRule[] = [
  {
    domain: 'transportation',
    subdomain: 'Road Safety, Traffic & Fleet Telemetry',
    themeId: 'transportation-intelligence',
    templateId: 'road-safety',
    reportStyle: 'transportation',
    coverAssetId: 'cover-transportation-road-safety',
    patternId: 'pattern-diagonal-lines',
    keywords: [
      /\b(accident|crash|collision|casualt|fatalit|road_surface|speed_limit|traffic|highway|vehicle|car_type|motor|driver|license_plate|road_safety|junction|ambulance)\b/i
    ]
  },
  {
    domain: 'finance',
    subdomain: 'Banking, Credit & Financial Performance',
    themeId: 'financial-intelligence',
    templateId: 'financial-analysis',
    reportStyle: 'financial',
    coverAssetId: 'cover-finance-banking',
    patternId: 'pattern-diagonal-lines',
    keywords: [
      /\b(bank|loan|mortgage|credit_score|npl|interest_rate|deposit|debit|ledger|portfolio|ebitda|balance_sheet|cash_flow|liquidity|branch_id|iban|account_balance|investment)\b/i
    ]
  },
  {
    domain: 'healthcare',
    subdomain: 'Clinical Operations & Public Health',
    themeId: 'healthcare-analytics',
    templateId: 'healthcare-performance',
    reportStyle: 'healthcare',
    coverAssetId: 'cover-healthcare-clinical',
    patternId: 'pattern-dots-subtle',
    keywords: [
      /\b(patient|hospital|clinic|diagnosis|icd|admission|discharge|ward|icu|doctor|nurse|physician|medication|prescription|mortality|symptom|vaccine|triage|bmi)\b/i
    ]
  },
  {
    domain: 'agriculture',
    subdomain: 'Agronomy, Crop Yield & Supply',
    themeId: 'agriculture-earth',
    templateId: 'agriculture-yield',
    reportStyle: 'operational',
    coverAssetId: 'cover-agriculture-crops',
    patternId: 'pattern-dots-subtle',
    keywords: [
      /\b(crop|harvest|yield|hectare|acre|irrigation|fertilizer|soil|rainfall|livestock|cattle|farm|maize|wheat|rice|cocoa|agronomy|planting)\b/i
    ]
  },
  {
    domain: 'education',
    subdomain: 'Academic & Institutional Performance',
    themeId: 'corporate-light',
    templateId: 'education-performance',
    reportStyle: 'research',
    coverAssetId: 'cover-education-academic',
    patternId: 'pattern-dots-subtle',
    keywords: [
      /\b(student|pupil|school|university|college|enrollment|graduation|gpa|exam_score|grade_level|teacher|faculty|curriculum|tuition|classroom|attendance_rate)\b/i
    ]
  },
  {
    domain: 'government',
    subdomain: 'Public Sector, Census & National Statistics',
    themeId: 'public-sector',
    templateId: 'population-census',
    reportStyle: 'government',
    coverAssetId: 'cover-government-civic',
    patternId: 'pattern-grid-subtle',
    keywords: [
      /\b(census|population|constituency|ministry|municipality|fiscal|gdp|inflation|unemployment|literacy|voter|election|public_budget|civic|household_income|national_stat)\b/i
    ]
  },
  {
    domain: 'energy',
    subdomain: 'Power Grid, Utilities & Renewables',
    themeId: 'executive-dark',
    templateId: 'energy-utilities',
    reportStyle: 'operational',
    coverAssetId: 'cover-energy-grid',
    patternId: 'pattern-diagonal-lines',
    keywords: [
      /\b(kwh|mwh|megawatt|electricity|substation|voltage|solar|wind|turbine|power_plant|grid_load|utility|fuel|barrel|crude|oil_gas|renewable)\b/i
    ]
  },
  {
    domain: 'logistics',
    subdomain: 'Freight, Fleet & Supply Chain',
    themeId: 'transportation-intelligence',
    templateId: 'operations-logistics',
    reportStyle: 'operational',
    coverAssetId: 'cover-logistics-supply',
    patternId: 'pattern-grid-subtle',
    keywords: [
      /\b(shipment|freight|carrier|warehouse|transit_days|tracking_no|container|supply_chain|dispatch|consignment|delivery_sla|logistics)\b/i
    ]
  },
  {
    domain: 'manufacturing',
    subdomain: 'Industrial Production & Quality',
    themeId: 'executive-dark',
    templateId: 'operations-logistics',
    reportStyle: 'operational',
    coverAssetId: 'cover-manufacturing-industrial',
    patternId: 'pattern-grid-subtle',
    keywords: [
      /\b(factory|plant_id|machine_id|downtime|defect_rate|batch_no|assembly|production_units|scrap|oee|manufacturing|shift_id)\b/i
    ]
  },
  {
    domain: 'telecommunications',
    subdomain: 'Network Telemetry & Subscribers',
    themeId: 'executive-dark',
    templateId: 'executive-overview',
    reportStyle: 'operational',
    coverAssetId: 'cover-telecom-network',
    patternId: 'pattern-grid-subtle',
    keywords: [
      /\b(telecom|subscriber|arpu|tower_id|bandwidth|latency_ms|call_duration|data_usage_gb|sim_card|roaming|network_drop)\b/i
    ]
  },
  {
    domain: 'research',
    subdomain: 'Statistical & Scientific Research',
    themeId: 'research-academic',
    templateId: 'research-statistics',
    reportStyle: 'research',
    coverAssetId: 'cover-research-academic',
    patternId: 'pattern-grid-subtle',
    keywords: [
      /\b(respondent|survey|treatment_group|control_group|p_value|hypothesis|likert|experiment|cohort_study|sample_weight|clinical_trial)\b/i
    ]
  },
  {
    domain: 'retail',
    subdomain: 'Retail, Sales & E-Commerce',
    themeId: 'corporate-light',
    templateId: 'sales-performance',
    reportStyle: 'executive',
    coverAssetId: 'cover-retail-commerce',
    patternId: 'pattern-dots-subtle',
    keywords: [
      /\b(order_id|sku|product_name|cart|checkout|aov|store_id|unit_price|quantity|ecommerce|retail|customer_id|net_sales|revenue|discount)\b/i
    ]
  }
];

export async function recommendVisualDesignForWorkspace(
  workspaceId: string,
  options: { objective?: string; tableNames?: string[]; preferredMode?: 'light' | 'dark' } = {}
): Promise<VisualRecommendation> {
  const allSchemas = await getAllTableSchemas(workspaceId);
  const schemas =
    options.tableNames && options.tableNames.length > 0
      ? allSchemas.filter((t) => options.tableNames!.includes(t.name))
      : allSchemas;

  // Build signal corpus from schema names, column names, and sample categorical values (NOT filename alone!)
  const signalTokens: string[] = [];
  if (options.objective) signalTokens.push(options.objective);
  for (const t of schemas) {
    signalTokens.push(t.name.replace(/[_-]+/g, ' '));
    for (const c of t.columns) {
      signalTokens.push(c.name.replace(/[_-]+/g, ' '));
      // Include non-sensitive sample categorical values for context disambiguation
      if (c.semanticType === 'categorical' && Array.isArray(c.sampleValues)) {
        signalTokens.push(...c.sampleValues.slice(0, 4).map((v) => String(v)));
      }
    }
  }
  const corpus = signalTokens.join(' ');

  let bestRule: DomainRule | null = null;
  let bestScore = 0;
  let bestMatches: string[] = [];

  for (const rule of DOMAIN_RULES) {
    const matches = new Set<string>();
    for (const re of rule.keywords) {
      const globalRe = new RegExp(re.source, 'gi');
      let m: RegExpExecArray | null;
      while ((m = globalRe.exec(corpus)) !== null) {
        matches.add(m[0].toLowerCase());
      }
    }
    const score = matches.size;
    if (score > bestScore) {
      bestScore = score;
      bestRule = rule;
      bestMatches = Array.from(matches);
    }
  }

  const domain: VisualIndustryDomain = bestRule && bestScore >= 1 ? bestRule.domain : 'general';
  const subdomain = bestRule && bestScore >= 1 ? bestRule.subdomain : 'Executive Business Intelligence';
  const confidence = bestRule && bestScore >= 1 ? Math.min(0.98, Math.round((0.55 + Math.min(bestScore, 8) * 0.055) * 100) / 100) : 0.6;

  let recommendedThemeId = bestRule ? bestRule.themeId : options.preferredMode === 'light' ? 'corporate-light' : 'executive-dark';
  if (options.preferredMode === 'light' && getThemeById(recommendedThemeId, workspaceId).mode === 'dark') {
    recommendedThemeId = domain === 'government' ? 'public-sector' : domain === 'healthcare' ? 'healthcare-analytics' : 'corporate-light';
  } else if (options.preferredMode === 'dark' && getThemeById(recommendedThemeId, workspaceId).mode === 'light') {
    recommendedThemeId = domain === 'finance' ? 'financial-intelligence' : domain === 'transportation' ? 'transportation-intelligence' : 'executive-dark';
  }

  const recommendedTemplateId = bestRule ? bestRule.templateId : 'executive-overview';
  const recommendedReportStyle: ReportTemplateStyle = bestRule ? bestRule.reportStyle : 'executive';

  const coverAsset =
    getVisualAssetById(bestRule?.coverAssetId || 'cover-general-executive', workspaceId) ||
    searchVisualAssets({ workspaceId, category: domain, role: 'dashboard-cover' })[0] ||
    getVisualAssetById('cover-general-executive', workspaceId) ||
    null;

  const backgroundPattern =
    getVisualAssetById(bestRule?.patternId || 'pattern-grid-subtle', workspaceId) ||
    null;

  const sectionAssets = searchVisualAssets({ workspaceId, category: domain, role: 'section-header' }).slice(0, 3);

  // Map every measure/numeric/key column to a semantic icon ID
  const metricIcons: Record<string, string> = {};
  for (const t of schemas) {
    for (const c of t.columns) {
      if (c.isMeasure || c.semanticType === 'numeric') {
        metricIcons[c.name] = resolveSemanticIconId(c.name, domain);
      }
    }
  }

  const rationale =
    bestRule && bestMatches.length > 0
      ? `Detected "${domain}" domain (${subdomain}) with ${Math.round(confidence * 100)}% confidence from schema/data signals: ${bestMatches.slice(0, 6).join(', ')}. Selected "${getThemeById(recommendedThemeId, workspaceId).name}" theme and verified local cover asset "${coverAsset?.id || 'none'}".`
      : `No specialized industry signals matched strongly; defaulted to clean enterprise "${getThemeById(recommendedThemeId, workspaceId).name}" visual system.`;

  const tpl = DASHBOARD_TEMPLATES.find((t) => t.id === recommendedTemplateId);

  const suggestedDesignConfig: DashboardDesignConfig = {
    themeId: recommendedThemeId,
    templateId: recommendedTemplateId,
    reportStyle: recommendedReportStyle,
    coverAssetId: coverAsset?.id,
    coverOpacity: 0.92,
    coverHeightPx: 148,
    backgroundMode: backgroundPattern ? 'pattern' : 'solid',
    backgroundAssetId: backgroundPattern?.id,
    backgroundOverlayOpacity: getThemeById(recommendedThemeId, workspaceId).backgroundOverlayOpacity ?? 0.14,
    showCoverHeader: true,
    showDecorativeImagery: true,
    kpiCardStyle: tpl?.kpiCardStyle || 'accent-top',
    responsive: {
      desktopCols: tpl?.desktopCols ?? 12,
      tabletCols: tpl?.tabletCols ?? 6,
      mobileCols: tpl?.mobileCols ?? 1
    },
    aiRecommendation: {
      domain,
      confidence,
      rationale,
      appliedAt: new Date().toISOString()
    },
    version: 1,
    updatedAt: new Date().toISOString()
  };

  return {
    domain,
    subdomain,
    confidence,
    matchedSignals: bestMatches,
    recommendedThemeId,
    recommendedTemplateId,
    recommendedReportStyle,
    coverAsset,
    backgroundPattern,
    sectionAssets,
    metricIcons,
    rationale,
    suggestedDesignConfig
  };
}

/**
 * Deterministic natural-language visual design modifier:
 * Translates user visual instructions ("use a transportation theme", "clean white background",
 * "suitable for printing", "reduce decorative imagery") into validated DashboardDesignConfig updates
 * without ever touching underlying SQL or analytical data.
 */
export function applyVisualDesignPrompt(
  workspaceId: string,
  current: DashboardDesignConfig,
  instruction: string
): { config: DashboardDesignConfig; changes: string[] } {
  const lower = (instruction || '').toLowerCase();
  const next: DashboardDesignConfig = structuredClone(current);
  const changes: string[] = [];

  if (/\b(transport|road|traffic|accident|fleet)\b/.test(lower)) {
    next.themeId = 'transportation-intelligence';
    next.coverAssetId = 'cover-transportation-road-safety';
    next.reportStyle = 'transportation';
    changes.push('Applied Transportation & Road Safety theme and cover asset.');
  } else if (/\b(financ|bank|invest|credit|capital)\b/.test(lower)) {
    next.themeId = 'financial-intelligence';
    next.coverAssetId = 'cover-finance-banking';
    next.reportStyle = 'financial';
    changes.push('Applied Financial Intelligence theme and banking cover asset.');
  } else if (/\b(health|hospital|clinical|medical)\b/.test(lower)) {
    next.themeId = 'healthcare-analytics';
    next.coverAssetId = 'cover-healthcare-clinical';
    next.reportStyle = 'healthcare';
    changes.push('Applied Healthcare Analytics theme and clinical cover asset.');
  } else if (/\b(government|public|census|ministry|official)\b/.test(lower)) {
    next.themeId = 'public-sector';
    next.coverAssetId = 'cover-government-civic';
    next.reportStyle = 'government';
    changes.push('Applied Public Sector & Statistics institutional theme.');
  } else if (/\b(agricultur|farm|crop)\b/.test(lower)) {
    next.themeId = 'agriculture-earth';
    next.coverAssetId = 'cover-agriculture-crops';
    changes.push('Applied Agriculture & Sustainability theme.');
  } else if (/\b(research|academic|scientific|survey)\b/.test(lower)) {
    next.themeId = 'research-academic';
    next.coverAssetId = 'cover-research-academic';
    next.reportStyle = 'research';
    changes.push('Applied Research & Academic colorblind-safe theme.');
  } else if (/\b(dark|executive dark|boardroom|night)\b/.test(lower)) {
    next.themeId = 'executive-dark';
    changes.push('Switched to Executive Dark theme.');
  } else if (/\b(white|light|clean white|corporate light)\b/.test(lower)) {
    next.themeId = 'corporate-light';
    next.backgroundMode = 'solid';
    changes.push('Switched to Corporate Light theme with clean solid background.');
  }

  if (/\b(print|printing|pdf|paper|minimal)\b/.test(lower)) {
    next.themeId = 'corporate-light';
    next.backgroundMode = 'solid';
    next.showDecorativeImagery = false;
    next.kpiCardStyle = 'bordered';
    changes.push('Optimized visual styling for clean print/PDF output.');
  }
  if (/\b(reduce decorative|no decorative|hide cover|less visual|minimal)\b/.test(lower)) {
    next.showDecorativeImagery = false;
    next.showCoverHeader = false;
    changes.push('Disabled decorative imagery and cover header.');
  }
  if (/\b(more visual|add.*image|show cover)\b/.test(lower)) {
    next.showDecorativeImagery = true;
    next.showCoverHeader = true;
    changes.push('Enabled contextual cover imagery and visual accents.');
  }

  // Validate asset IDs strictly against registry
  if (next.coverAssetId && !getVisualAssetById(next.coverAssetId, workspaceId)) {
    next.coverAssetId = 'cover-general-executive';
  }
  if (next.backgroundAssetId && !getVisualAssetById(next.backgroundAssetId, workspaceId)) {
    next.backgroundAssetId = 'pattern-grid-subtle';
  }

  next.version = (next.version ?? 1) + 1;
  next.updatedAt = new Date().toISOString();

  if (changes.length === 0) {
    changes.push('Validated current visual design configuration (no theme overrides detected in prompt).');
  }
  return { config: next, changes };
}
