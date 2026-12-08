/**
 * Validation for user-controlled visual configuration (custom themes, dashboard design configs).
 *
 * These values are interpolated into CSS and HTML of exported reports that are opened outside the app
 * (emailed to clients, opened from disk). Before this module they were stored as submitted, so a "color" like
 * `red}</style><script>...` executed in every exported report. Every field is now checked against a strict
 * grammar; on save invalid input is rejected, and at render time anything unsafe falls back to a safe default.
 */
import type { DashboardDesignConfig, VisualThemeDefinition } from '@wondertech/shared';

const COLOR_RE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\(\s*[\d.\s,%/+-]{1,60}\)|[a-z]{3,25})$/i;
const FONT_RE = /^[A-Za-z0-9 ,'"_.-]{1,160}$/;
const LENGTH_RE = /^\d{1,4}(\.\d{1,3})?(px|rem|em|%)?$/;
const SHADOW_RE = /^[0-9a-z.,()#%\s/-]{0,200}$/i;
const ID_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
const SLUG_RE = /^[a-z][a-z0-9-]{1,40}$/;

export const isSafeCssColor = (v: unknown): v is string => typeof v === 'string' && COLOR_RE.test(v.trim()) && !/expression|url/i.test(v);
export const isSafeFont = (v: unknown): v is string => typeof v === 'string' && FONT_RE.test(v) && !/[<>{};]|\/\*|expression|url/i.test(v);
export const isSafeLength = (v: unknown): v is string => typeof v === 'string' && LENGTH_RE.test(v.trim());
export const isSafeShadow = (v: unknown): v is string => typeof v === 'string' && SHADOW_RE.test(v) && !/url|expression/i.test(v);
export const isSafeId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);

const COLOR_KEYS: (keyof VisualThemeDefinition['colors'])[] = [
  'primary', 'secondary', 'accent', 'background', 'surface', 'cardBg', 'textPrimary', 'textSecondary', 'border', 'success', 'warning', 'danger'
];

class VisualValidationError extends Error {
  statusCode = 400;
}
const fail = (msg: string): never => {
  throw new VisualValidationError(msg);
};
const num = (v: unknown, min: number, max: number, label: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) fail(`${label} must be a number between ${min} and ${max}.`);
  return n;
};
const text = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

/** Strictly validate a custom theme submitted by a user. Throws a 400 error describing the first problem. */
export function validateThemeInput(
  input: Partial<VisualThemeDefinition>,
  base: VisualThemeDefinition
): Omit<VisualThemeDefinition, 'id' | 'isCustom' | 'workspaceId'> {
  if (!input || typeof input !== 'object') fail('Theme must be an object.');
  const name = text(input.name, 60);
  if (!name) fail('Theme name is required.');
  const mode = input.mode ?? base.mode;
  if (mode !== 'light' && mode !== 'dark') fail('Theme mode must be "light" or "dark".');
  const category = (input.category ?? base.category) as string;
  if (!SLUG_RE.test(category)) fail('Theme category is invalid.');
  const colors = { ...base.colors };
  for (const k of COLOR_KEYS) {
    const v = input.colors?.[k];
    if (v === undefined) continue;
    if (!isSafeCssColor(v)) fail(`Color "${k}" must be a hex, rgb(), hsl() or named CSS color.`);
    colors[k] = v.trim();
  }
  const palette = input.chartPalette ?? base.chartPalette;
  if (!Array.isArray(palette) || palette.length < 1 || palette.length > 24 || !palette.every(isSafeCssColor)) {
    fail('chartPalette must be 1-24 CSS colors.');
  }
  const fontFamily = input.typography?.fontFamily ?? base.typography.fontFamily;
  const headingFont = input.typography?.headingFont ?? base.typography.headingFont;
  if (!isSafeFont(fontFamily) || !isSafeFont(headingFont)) fail('Font families may only contain letters, digits, spaces, commas, quotes and hyphens.');
  const baseSizePx = num(input.typography?.baseSizePx ?? base.typography.baseSizePx, 8, 32, 'Base font size');
  const card = input.radius?.card ?? base.radius.card;
  const button = input.radius?.button ?? base.radius.button;
  if (!isSafeLength(card) || !isSafeLength(button)) fail('Radius values must be lengths such as 12px or 0.5rem.');
  const shadow = input.shadow ?? base.shadow;
  if (!isSafeShadow(shadow)) fail('Shadow contains unsupported characters.');
  const out: Omit<VisualThemeDefinition, 'id' | 'isCustom' | 'workspaceId'> = {
    name,
    mode,
    category: category as VisualThemeDefinition['category'],
    description: text(input.description, 300),
    colors,
    chartPalette: (palette as string[]).map((c) => c.trim()),
    typography: { fontFamily, headingFont, baseSizePx },
    radius: { card, button },
    shadow
  };
  if (input.coverAssetId !== undefined) {
    if (!isSafeId(input.coverAssetId)) fail('coverAssetId is invalid.');
    out.coverAssetId = input.coverAssetId;
  }
  if (input.backgroundPatternId !== undefined) {
    if (!isSafeId(input.backgroundPatternId)) fail('backgroundPatternId is invalid.');
    out.backgroundPatternId = input.backgroundPatternId;
  }
  if (input.backgroundOverlayOpacity !== undefined) out.backgroundOverlayOpacity = num(input.backgroundOverlayOpacity, 0, 1, 'Overlay opacity');
  return out;
}

const BACKGROUND_MODES = new Set(['solid', 'gradient', 'pattern', 'image']);
const KPI_STYLES = new Set(['minimal', 'accent-top', 'glass', 'bordered']);
const REPORT_STYLES = new Set(['executive', 'financial', 'government', 'research', 'healthcare', 'transportation', 'operational']);

/** Validate a dashboard design config before it is saved. Throws a 400 error describing the first problem. */
export function validateDesignConfig(cfg: DashboardDesignConfig): DashboardDesignConfig {
  if (!cfg || typeof cfg !== 'object') fail('designConfig must be an object.');
  if (!isSafeId(cfg.themeId)) fail('themeId is invalid.');
  if (cfg.templateId !== undefined && !isSafeId(cfg.templateId)) fail('templateId is invalid.');
  if (!REPORT_STYLES.has(String(cfg.reportStyle || ''))) fail(`reportStyle must be one of: ${[...REPORT_STYLES].join(', ')}.`);
  if (!BACKGROUND_MODES.has(cfg.backgroundMode)) fail('backgroundMode must be solid, gradient, pattern or image.');
  for (const key of ['coverAssetId', 'backgroundAssetId'] as const) {
    if (cfg[key] !== undefined && cfg[key] !== '' && !isSafeId(cfg[key])) fail(`${key} is invalid.`);
  }
  const out: DashboardDesignConfig = {
    ...cfg,
    showCoverHeader: Boolean(cfg.showCoverHeader),
    showDecorativeImagery: Boolean(cfg.showDecorativeImagery)
  };
  if (cfg.coverOpacity !== undefined) out.coverOpacity = num(cfg.coverOpacity, 0, 1, 'coverOpacity');
  if (cfg.coverHeightPx !== undefined) out.coverHeightPx = num(cfg.coverHeightPx, 40, 800, 'coverHeightPx');
  if (cfg.backgroundOverlayOpacity !== undefined) out.backgroundOverlayOpacity = num(cfg.backgroundOverlayOpacity, 0, 1, 'backgroundOverlayOpacity');
  if (cfg.kpiCardStyle !== undefined && !KPI_STYLES.has(cfg.kpiCardStyle)) fail('kpiCardStyle is invalid.');
  if (cfg.cardIconOverrides !== undefined) {
    if (typeof cfg.cardIconOverrides !== 'object' || Array.isArray(cfg.cardIconOverrides)) fail('cardIconOverrides must be an object.');
    for (const [k, v] of Object.entries(cfg.cardIconOverrides)) {
      if (!isSafeId(k) || !isSafeId(v)) fail('cardIconOverrides contains an invalid card or icon id.');
    }
  }
  if (cfg.customColors !== undefined) {
    if (typeof cfg.customColors !== 'object' || Array.isArray(cfg.customColors)) fail('customColors must be an object.');
    for (const [k, v] of Object.entries(cfg.customColors)) {
      if (!COLOR_KEYS.includes(k as (typeof COLOR_KEYS)[number])) fail(`Unknown color "${k}".`);
      if (!isSafeCssColor(v)) fail(`customColors.${k} must be a hex, rgb(), hsl() or named CSS color.`);
    }
  }
  if (cfg.organizationBranding !== undefined) {
    const b = cfg.organizationBranding;
    if (b.logoAssetId !== undefined && b.logoAssetId !== '' && !isSafeId(b.logoAssetId)) fail('logoAssetId is invalid.');
    out.organizationBranding = { ...b, orgName: b.orgName !== undefined ? text(b.orgName, 120) : undefined, reportFooter: b.reportFooter !== undefined ? text(b.reportFooter, 300) : undefined };
  }
  if (cfg.responsive !== undefined) {
    out.responsive = {
      desktopCols: Math.round(num(cfg.responsive.desktopCols, 1, 12, 'desktopCols')),
      tabletCols: Math.round(num(cfg.responsive.tabletCols, 1, 12, 'tabletCols')),
      mobileCols: Math.round(num(cfg.responsive.mobileCols, 1, 12, 'mobileCols'))
    };
  }
  if (cfg.aiRecommendation !== undefined) {
    const r = cfg.aiRecommendation;
    if (!r || typeof r !== 'object' || !SLUG_RE.test(String(r.domain || ''))) fail('aiRecommendation is invalid.');
    out.aiRecommendation = {
      domain: r.domain,
      confidence: num(r.confidence, 0, 1, 'aiRecommendation.confidence'),
      rationale: text(r.rationale, 1000),
      appliedAt: text(r.appliedAt, 40)
    };
  }
  return out;
}

/**
 * Render-time guard for themes already stored before validation existed: every unsafe value is replaced by the
 * built-in base theme's value, so a legacy malicious theme can never reach exported CSS/HTML.
 */
export function safeThemeForRender(theme: VisualThemeDefinition, base: VisualThemeDefinition): VisualThemeDefinition {
  const colors = { ...base.colors };
  for (const k of COLOR_KEYS) if (isSafeCssColor(theme.colors?.[k])) colors[k] = theme.colors[k];
  const palette = Array.isArray(theme.chartPalette) ? theme.chartPalette.filter(isSafeCssColor) : [];
  return {
    ...theme,
    colors,
    chartPalette: palette.length > 0 ? palette : base.chartPalette,
    typography: {
      fontFamily: isSafeFont(theme.typography?.fontFamily) ? theme.typography.fontFamily : base.typography.fontFamily,
      headingFont: isSafeFont(theme.typography?.headingFont) ? theme.typography.headingFont : base.typography.headingFont,
      baseSizePx: Number.isFinite(Number(theme.typography?.baseSizePx)) && theme.typography.baseSizePx >= 8 && theme.typography.baseSizePx <= 32 ? theme.typography.baseSizePx : base.typography.baseSizePx
    },
    radius: {
      card: isSafeLength(theme.radius?.card) ? theme.radius.card : base.radius.card,
      button: isSafeLength(theme.radius?.button) ? theme.radius.button : base.radius.button
    },
    shadow: isSafeShadow(theme.shadow) ? theme.shadow : base.shadow
  };
}

/** Numbers interpolated into CSS: always finite and clamped. */
export const clampNumber = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
