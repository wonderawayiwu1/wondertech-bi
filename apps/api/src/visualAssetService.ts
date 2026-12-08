import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  VisualAssetRecord,
  VisualAssetType,
  VisualIndustryDomain,
  VisualRole
} from '@wondertech/shared';
import { assertValidWorkspaceId, getDataDir, newId, store } from './store.js';

// ============================================================================
// WonderTech BI — Centralized Visual Asset Registry, Curated Industry Library,
// License Manifest & Secure Workspace Asset Upload Service
// ============================================================================

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const VISUAL_LIB_ROOT = path.join(REPO_ROOT, 'apps/api/assets/visual-library');
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

interface BuiltInAssetBlueprint {
  id: string;
  name: string;
  type: VisualAssetType;
  category: VisualIndustryDomain;
  subcategory: string;
  tags: string[];
  description: string;
  visualRoles: VisualRole[];
  supportedThemes: ('light' | 'dark')[];
  altText: string;
  width: number;
  height: number;
  svg: string;
}

function makeCoverSvg(
  bg1: string,
  bg2: string,
  accent1: string,
  accent2: string,
  motifs: string
): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 320" width="1200" height="320" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg1}"/>
      <stop offset="100%" stop-color="${bg2}"/>
    </linearGradient>
    <radialGradient id="glow" cx="82%" cy="35%" r="55%">
      <stop offset="0%" stop-color="${accent1}" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="${accent1}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="320" fill="url(#bg)"/>
  <rect width="1200" height="320" fill="url(#glow)"/>
  <g opacity="0.16" stroke="${accent2}" stroke-width="1" fill="none">
    <path d="M0 80 H1200 M0 160 H1200 M0 240 H1200 M200 0 V320 M400 0 V320 M600 0 V320 M800 0 V320 M1000 0 V320"/>
  </g>
  ${motifs}
</svg>`;
}

const BUILT_IN_BLUEPRINTS: BuiltInAssetBlueprint[] = [
  {
    id: 'cover-transportation-road-safety',
    name: 'Transportation & Road Safety Telemetry',
    type: 'illustration',
    category: 'transportation',
    subcategory: 'road-safety',
    tags: ['car', 'vehicle', 'road', 'highway', 'traffic', 'accident', 'safety', 'fleet', 'transport'],
    description: 'High-contrast highway corridor, vehicle telemetry silhouettes, and road-safety arc overlay.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['dark', 'light'],
    altText: 'Stylized highway lanes and vehicle safety telemetry graphics',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#0F172A',
      '#1E293B',
      '#F59E0B',
      '#06B6D4',
      `<path d="M720 320 L860 40 L940 40 L1140 320 Z" fill="#0B1120" opacity="0.72"/>
       <line x1="900" y1="55" x2="930" y2="310" stroke="#F59E0B" stroke-width="5" stroke-dasharray="22 18" opacity="0.85"/>
       <path d="M50 265 Q 300 180 560 220 T 1150 130" stroke="#06B6D4" stroke-width="3" fill="none" opacity="0.65"/>
       <g transform="translate(815,155)" fill="none" stroke="#F59E0B" stroke-width="3" opacity="0.9">
         <rect x="0" y="24" width="110" height="36" rx="10"/>
         <path d="M18 24 L34 4 H78 L94 24"/>
         <circle cx="26" cy="64" r="10" fill="#0F172A"/><circle cx="86" cy="64" r="10" fill="#0F172A"/>
       </g>
       <circle cx="1055" cy="95" r="28" fill="none" stroke="#EF4444" stroke-width="3" opacity="0.75"/>
       <path d="M1055 81 V97 M1055 105 V107" stroke="#EF4444" stroke-width="3.5" stroke-linecap="round"/>`
    )
  },
  {
    id: 'cover-finance-banking',
    name: 'Financial Markets & Banking Intelligence',
    type: 'illustration',
    category: 'finance',
    subcategory: 'banking',
    tags: ['bank', 'finance', 'revenue', 'profit', 'investment', 'markets', 'credit', 'loans', 'currency'],
    description: 'Institutional financial trend curves, candlestick bars, and emerald yield geometry.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['dark', 'light'],
    altText: 'Financial trend lines and institutional banking chart geometry',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#09131F',
      '#13253B',
      '#10B981',
      '#38BDF8',
      `<path d="M0 270 L180 235 L340 250 L520 175 L700 190 L890 110 L1080 125 L1200 65 L1200 320 L0 320 Z" fill="#10B981" opacity="0.16"/>
       <path d="M0 270 L180 235 L340 250 L520 175 L700 190 L890 110 L1080 125 L1200 65" stroke="#10B981" stroke-width="3.5" fill="none"/>
       <g fill="#38BDF8" opacity="0.4">
         <rect x="760" y="190" width="18" height="90" rx="3"/><rect x="795" y="160" width="18" height="120" rx="3"/>
         <rect x="830" y="175" width="18" height="105" rx="3"/><rect x="865" y="130" width="18" height="150" rx="3"/>
         <rect x="900" y="145" width="18" height="135" rx="3"/><rect x="935" y="105" width="18" height="175" rx="3"/>
       </g>`
    )
  },
  {
    id: 'cover-healthcare-clinical',
    name: 'Healthcare & Clinical Outcomes',
    type: 'illustration',
    category: 'healthcare',
    subcategory: 'clinical',
    tags: ['hospital', 'health', 'healthcare', 'patient', 'doctor', 'medical', 'clinical', 'clinic'],
    description: 'Calm clinical teal canvas with ECG pulse telemetry and medical cross geometry.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['light', 'dark'],
    altText: 'Clinical healthcare ECG pulse line and geometric medical cross',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#0F4C5C',
      '#0D9488',
      '#5EEAD4',
      '#CCFBF1',
      `<path d="M0 185 H650 L685 110 L725 255 L765 140 L795 185 H1200" stroke="#99F6E4" stroke-width="3.5" fill="none" opacity="0.85"/>
       <g transform="translate(970,90)" fill="#CCFBF1" opacity="0.24">
         <rect x="42" y="0" width="36" height="120" rx="8"/><rect x="0" y="42" width="120" height="36" rx="8"/>
       </g>`
    )
  },
  {
    id: 'cover-agriculture-crops',
    name: 'Agriculture, Crops & Agronomy',
    type: 'illustration',
    category: 'agriculture',
    subcategory: 'crops',
    tags: ['agriculture', 'farm', 'crop', 'yield', 'harvest', 'irrigation', 'livestock', 'food'],
    description: 'Terraced agricultural contour waves and golden harvest curves.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['light', 'dark'],
    altText: 'Stylized agricultural field contours and crop yield curves',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#14532D',
      '#166534',
      '#EAB308',
      '#86EFAC',
      `<path d="M0 240 Q 300 170 600 230 T 1200 185 L1200 320 L0 320 Z" fill="#22C55E" opacity="0.22"/>
       <path d="M0 275 Q 350 215 700 265 T 1200 225 L1200 320 L0 320 Z" fill="#EAB308" opacity="0.18"/>
       <circle cx="1040" cy="88" r="42" fill="#FDE047" opacity="0.28"/>`
    )
  },
  {
    id: 'cover-education-academic',
    name: 'Education & Academic Performance',
    type: 'illustration',
    category: 'education',
    subcategory: 'academic',
    tags: ['education', 'school', 'university', 'student', 'teacher', 'enrollment', 'academic', 'graduation'],
    description: 'Structured cobalt academic banner with institutional progression arcs.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['light', 'dark'],
    altText: 'Academic institutions and educational growth curves',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#1E3A8A',
      '#2563EB',
      '#93C5FD',
      '#DBEAFE',
      `<g transform="translate(910,75)" fill="none" stroke="#DBEAFE" stroke-width="3" opacity="0.6">
         <polygon points="90,10 180,55 90,100 0,55"/>
         <path d="M35,72 V120 C65,140 115,140 145,120 V72"/>
       </g>`
    )
  },
  {
    id: 'cover-government-civic',
    name: 'Government & National Statistics',
    type: 'illustration',
    category: 'government',
    subcategory: 'public-sector',
    tags: ['government', 'public', 'census', 'population', 'demographics', 'ministry', 'national', 'civic', 'budget'],
    description: 'Formal institutional navy banner with architectural colonnade geometry.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['light', 'dark'],
    altText: 'Formal civic architecture and demographic statistics grid',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#172554',
      '#1E3A8A',
      '#38BDF8',
      '#BFDBFE',
      `<g transform="translate(860,65)" fill="#BFDBFE" opacity="0.22">
         <polygon points="120,0 240,52 0,52"/>
         <rect x="18" y="64" width="22" height="115" rx="2"/><rect x="68" y="64" width="22" height="115" rx="2"/>
         <rect x="118" y="64" width="22" height="115" rx="2"/><rect x="168" y="64" width="22" height="115" rx="2"/>
         <rect x="0" y="185" width="240" height="16" rx="2"/>
       </g>`
    )
  },
  {
    id: 'cover-retail-commerce',
    name: 'Retail & E-Commerce Growth',
    type: 'illustration',
    category: 'retail',
    subcategory: 'commerce',
    tags: ['retail', 'ecommerce', 'sales', 'orders', 'products', 'customers', 'store', 'merchandising'],
    description: 'Clean indigo-and-cyan commerce growth ribbon and basket distribution geometry.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['light', 'dark'],
    altText: 'Retail sales velocity and e-commerce performance waves',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#1E1B4B',
      '#312E81',
      '#38BDF8',
      '#A5B4FC',
      `<path d="M0 245 C 260 210 420 110 740 165 C 950 200 1070 95 1200 75" stroke="#38BDF8" stroke-width="4" fill="none" opacity="0.75"/>
       <circle cx="740" cy="165" r="8" fill="#34D399"/><circle cx="1040" cy="112" r="8" fill="#FBBF24"/>`
    )
  },
  {
    id: 'cover-manufacturing-industrial',
    name: 'Manufacturing & Industrial Operations',
    type: 'illustration',
    category: 'manufacturing',
    subcategory: 'industrial',
    tags: ['manufacturing', 'factory', 'production', 'plant', 'industrial', 'quality', 'machine'],
    description: 'Precision steel-slate industrial banner with throughput geometry.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['dark', 'light'],
    altText: 'Industrial manufacturing telemetry and precision grid',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#18181B',
      '#27272A',
      '#F97316',
      '#A1A1AA',
      `<circle cx="980" cy="160" r="82" fill="none" stroke="#F97316" stroke-width="10" stroke-dasharray="18 14" opacity="0.45"/>
       <circle cx="980" cy="160" r="38" fill="none" stroke="#E4E4E7" stroke-width="3" opacity="0.5"/>`
    )
  },
  {
    id: 'cover-energy-grid',
    name: 'Energy, Utilities & Power Grid',
    type: 'illustration',
    category: 'energy',
    subcategory: 'utilities',
    tags: ['energy', 'power', 'electricity', 'oil', 'gas', 'solar', 'grid', 'utilities', 'renewable'],
    description: 'Dynamic dark-amber and cyan energy transmission wave geometry.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['dark', 'light'],
    altText: 'Energy transmission wave and renewable grid telemetry',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#0C192C',
      '#162B47',
      '#FACC15',
      '#38BDF8',
      `<path d="M0 200 Q 150 90 300 200 T 600 200 T 900 200 T 1200 200" stroke="#FACC15" stroke-width="3" fill="none" opacity="0.65"/>
       <polygon points="990,65 935,170 985,170 965,255 1045,140 995,140" fill="#FACC15" opacity="0.32"/>`
    )
  },
  {
    id: 'cover-logistics-supply',
    name: 'Logistics & Global Supply Chain',
    type: 'illustration',
    category: 'logistics',
    subcategory: 'supply-chain',
    tags: ['logistics', 'freight', 'shipping', 'warehouse', 'supply', 'delivery', 'transit'],
    description: 'Connected freight corridor arcs and supply-node network.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['dark', 'light'],
    altText: 'Supply chain corridor routes and logistics network nodes',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#0F172A',
      '#1E293B',
      '#06B6D4',
      '#38BDF8',
      `<path d="M680 250 Q 840 70 1080 130" stroke="#06B6D4" stroke-width="3" stroke-dasharray="10 8" fill="none"/>
       <circle cx="680" cy="250" r="9" fill="#06B6D4"/><circle cx="890" cy="140" r="7" fill="#34D399"/><circle cx="1080" cy="130" r="10" fill="#F59E0B"/>`
    )
  },
  {
    id: 'cover-telecom-network',
    name: 'Telecommunications & Network Analytics',
    type: 'illustration',
    category: 'telecommunications',
    subcategory: 'network',
    tags: ['telecom', 'network', 'signal', 'wireless', 'bandwidth', '5g', 'subscriber'],
    description: 'Concentric signal propagation waves and high-speed network nodes.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['dark', 'light'],
    altText: 'Telecommunications signal propagation rings',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#0F172A',
      '#1E1B4B',
      '#818CF8',
      '#38BDF8',
      `<g transform="translate(990,160)" fill="none" stroke="#818CF8" stroke-width="2.5">
         <circle r="35" opacity="0.8"/><circle r="72" opacity="0.55"/><circle r="112" opacity="0.32"/><circle r="155" opacity="0.18"/>
       </g>`
    )
  },
  {
    id: 'cover-research-academic',
    name: 'Statistical Research & Science',
    type: 'illustration',
    category: 'research',
    subcategory: 'statistics',
    tags: ['research', 'science', 'statistics', 'survey', 'regression', 'distribution', 'academic', 'data'],
    description: 'Clean probability density bell curve and statistical scatter grid.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['light', 'dark'],
    altText: 'Normal distribution bell curve and scientific coordinate grid',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#0F2942',
      '#164E63',
      '#38BDF8',
      '#BAE6FD',
      `<path d="M580 275 C 720 275 780 75 880 75 C 980 75 1040 275 1180 275" stroke="#38BDF8" stroke-width="3.5" fill="#38BDF8" fill-opacity="0.18"/>
       <line x1="880" y1="75" x2="880" y2="275" stroke="#F8FAFC" stroke-dasharray="6 6" opacity="0.6"/>`
    )
  },
  {
    id: 'cover-general-executive',
    name: 'Executive Enterprise Geometry',
    type: 'illustration',
    category: 'general',
    subcategory: 'executive',
    tags: ['executive', 'corporate', 'business', 'general', 'dashboard', 'analytics', 'report'],
    description: 'Refined architectural slate-and-cobalt planes for universal enterprise dashboards.',
    visualRoles: ['dashboard-cover', 'section-header', 'report-cover'],
    supportedThemes: ['dark', 'light'],
    altText: 'Minimal executive geometric backdrop',
    width: 1200,
    height: 320,
    svg: makeCoverSvg(
      '#0F172A',
      '#1E293B',
      '#38BDF8',
      '#818CF8',
      `<polygon points="780,320 960,40 1200,40 1200,320" fill="#38BDF8" opacity="0.1"/>
       <polygon points="880,320 1050,90 1200,90 1200,320" fill="#818CF8" opacity="0.12"/>`
    )
  },
  // Subtle Tileable Background Patterns
  {
    id: 'pattern-grid-subtle',
    name: 'Subtle Architectural Grid',
    type: 'pattern',
    category: 'general',
    subcategory: 'patterns',
    tags: ['pattern', 'grid', 'minimal', 'background', 'clean'],
    description: 'Fine 24px technical grid background pattern.',
    visualRoles: ['background', 'pattern'],
    supportedThemes: ['light', 'dark'],
    altText: 'Subtle architectural grid pattern',
    width: 48,
    height: 48,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><path d="M 48 0 L 0 0 0 48" fill="none" stroke="#94A3B8" stroke-opacity="0.16" stroke-width="1"/></svg>`
  },
  {
    id: 'pattern-dots-subtle',
    name: 'Subtle Precision Dot Matrix',
    type: 'pattern',
    category: 'general',
    subcategory: 'patterns',
    tags: ['pattern', 'dots', 'minimal', 'background', 'clean'],
    description: 'Minimal dot-matrix background texture.',
    visualRoles: ['background', 'pattern'],
    supportedThemes: ['light', 'dark'],
    altText: 'Subtle dot matrix background pattern',
    width: 24,
    height: 24,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="2" cy="2" r="1.2" fill="#94A3B8" fill-opacity="0.22"/></svg>`
  },
  {
    id: 'pattern-diagonal-lines',
    name: 'Subtle Diagonal Hatch',
    type: 'pattern',
    category: 'general',
    subcategory: 'patterns',
    tags: ['pattern', 'diagonal', 'lines', 'texture', 'background'],
    description: 'Subtle 45-degree diagonal lines for technical and financial reports.',
    visualRoles: ['background', 'pattern'],
    supportedThemes: ['dark', 'light'],
    altText: 'Subtle diagonal line texture',
    width: 32,
    height: 32,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M-8,8 l16,-16 M0,32 l32,-32 M24,40 l16,-16" stroke="#94A3B8" stroke-opacity="0.14" stroke-width="1"/></svg>`
  }
];

let initializedPlatformAssets: VisualAssetRecord[] | null = null;

/**
 * Materialize curated built-in original SVG assets & manifests locally so the entire
 * visual library works 100% offline with recorded MIT licensing and zero external URLs.
 */
export function ensureVisualAssetLibrary(): VisualAssetRecord[] {
  if (initializedPlatformAssets) return initializedPlatformAssets;

  const manifestDir = path.join(VISUAL_LIB_ROOT, 'manifest');
  fs.mkdirSync(manifestDir, { recursive: true });

  const records: VisualAssetRecord[] = [];
  const createdAt = '2026-12-08T00:00:00.000Z';

  for (const bp of BUILT_IN_BLUEPRINTS) {
    const folder = bp.type === 'pattern' ? 'patterns' : `images/${bp.category}`;
    const dir = path.join(VISUAL_LIB_ROOT, folder);
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${bp.id}.svg`;
    const absPath = path.join(dir, filename);
    if (!fs.existsSync(absPath)) {
      fs.writeFileSync(absPath, bp.svg, 'utf-8');
    }
    const stat = fs.statSync(absPath);
    records.push({
      id: bp.id,
      name: bp.name,
      type: bp.type,
      scope: 'platform',
      category: bp.category,
      subcategory: bp.subcategory,
      tags: bp.tags,
      description: bp.description,
      filename,
      relativePath: `${folder}/${filename}`,
      mimeType: 'image/svg+xml',
      format: 'svg',
      width: bp.width,
      height: bp.height,
      bytes: stat.size,
      license: 'MIT (Original WonderTech BI Asset)',
      source: 'WonderTech BI Studio Original',
      creator: 'WonderTech BI Visual Team',
      attributionRequired: false,
      visualRoles: bp.visualRoles,
      supportedThemes: bp.supportedThemes,
      altText: bp.altText,
      createdAt
    });
  }

  fs.writeFileSync(path.join(manifestDir, 'assets.json'), JSON.stringify(records, null, 2), 'utf-8');
  fs.writeFileSync(
    path.join(manifestDir, 'licenses.json'),
    JSON.stringify(
      records.map((r) => ({ id: r.id, filename: r.filename, license: r.license, source: r.source, attributionRequired: r.attributionRequired })),
      null,
      2
    ),
    'utf-8'
  );
  const licenseMd = `# WonderTech BI — Visual Asset Licenses\n\nAll built-in vector covers, illustrations, and patterns in this directory are original works created for WonderTech BI and distributed under the **MIT License** (no external attribution required, 100% offline-safe).\n\n| Asset ID | Category | Format | License |\n|---|---|---|---|\n${records
    .map((r) => `| \`${r.id}\` | ${r.category} | ${r.format} | ${r.license} |`)
    .join('\n')}\n`;
  fs.writeFileSync(path.join(VISUAL_LIB_ROOT, 'LICENSES.md'), licenseMd, 'utf-8');

  initializedPlatformAssets = records;
  return records;
}

export function listAllVisualAssets(workspaceId?: string): VisualAssetRecord[] {
  const platform = ensureVisualAssetLibrary();
  if (!workspaceId) return platform;
  const custom = (store.data.customVisualAssets || []).filter((a) => a.workspaceId === workspaceId);
  return [...custom, ...platform];
}

export function getVisualAssetById(assetId: string, workspaceId?: string): VisualAssetRecord | undefined {
  return listAllVisualAssets(workspaceId).find((a) => a.id === assetId);
}

export function searchVisualAssets(params: {
  workspaceId?: string;
  category?: VisualIndustryDomain;
  type?: VisualAssetType;
  role?: VisualRole;
  themeMode?: 'light' | 'dark';
  query?: string;
}): VisualAssetRecord[] {
  let list = listAllVisualAssets(params.workspaceId);
  if (params.category) list = list.filter((a) => a.category === params.category);
  if (params.type) list = list.filter((a) => a.type === params.type);
  if (params.role) list = list.filter((a) => a.visualRoles.includes(params.role!));
  if (params.themeMode) list = list.filter((a) => a.supportedThemes.includes(params.themeMode!));
  if (params.query?.trim()) {
    const q = params.query.trim().toLowerCase();
    list = list.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.tags.some((t) => t.toLowerCase().includes(q))
    );
  }
  return list;
}

function resolveAssetDiskPath(asset: VisualAssetRecord): string {
  if (asset.scope === 'platform') {
    const abs = path.resolve(VISUAL_LIB_ROOT, asset.relativePath);
    if (!abs.startsWith(VISUAL_LIB_ROOT + path.sep)) {
      throw new Error('Asset path escaped visual library directory.');
    }
    return abs;
  }
  if (!asset.workspaceId) throw new Error('Custom asset missing workspaceId.');
  const validWs = assertValidWorkspaceId(asset.workspaceId);
  const wsDir = path.resolve(getDataDir(), 'workspace_assets', validWs);
  const abs = path.resolve(wsDir, asset.filename);
  if (!abs.startsWith(wsDir + path.sep)) {
    throw new Error('Custom asset path escaped workspace directory.');
  }
  return abs;
}

export function readVisualAssetBuffer(assetId: string, workspaceId?: string): { asset: VisualAssetRecord; buffer: Buffer } | null {
  const asset = getVisualAssetById(assetId, workspaceId);
  if (!asset) return null;
  const abs = resolveAssetDiskPath(asset);
  if (!fs.existsSync(abs)) return null;
  return { asset, buffer: fs.readFileSync(abs) };
}

/** Resolve a registered asset ID to a self-contained base64 data URI for offline exports. */
export function getAssetDataUri(assetId: string, workspaceId?: string): string | null {
  const loaded = readVisualAssetBuffer(assetId, workspaceId);
  if (!loaded) return null;
  return `data:${loaded.asset.mimeType};base64,${loaded.buffer.toString('base64')}`;
}

// ----------------------------------------------------------------------------
// Secure Custom Workspace Image Upload (Magic Bytes + SVG Sanitization)
// ----------------------------------------------------------------------------

// Allowlist SVG sanitizer. The previous version was a chain of single-pass regex replacements, which nested
// tags (<scr<script></script>ipt>), slash-separated handlers (<svg/onload=...>), entity-encoded protocols
// (java&#x73;cript:) and <style>/<animate>/<set> all bypassed. This version tokenizes the markup and rebuilds it
// from allowlisted elements and attributes only, so nothing outside the allowlist can survive in any form.
const SVG_ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text',
  'tspan', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern', 'symbol', 'use', 'marker',
  'filter', 'fegaussianblur', 'feoffset', 'feblend', 'fecolormatrix', 'femerge', 'femergenode', 'feflood',
  'fecomposite', 'fedropshadow'
]);
const SVG_ALLOWED_ATTRIBUTES = new Set([
  'xmlns', 'xmlns:xlink', 'version', 'viewbox', 'preserveaspectratio', 'width', 'height', 'x', 'y', 'x1', 'x2', 'y1',
  'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'd', 'points', 'transform', 'fill', 'fill-opacity', 'fill-rule',
  'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-miterlimit', 'opacity', 'offset', 'stop-color', 'stop-opacity', 'gradientunits',
  'gradienttransform', 'spreadmethod', 'patternunits', 'patterncontentunits', 'patterntransform', 'clip-path',
  'clip-rule', 'clippathunits', 'mask', 'maskunits', 'maskcontentunits', 'filter', 'filterunits',
  'primitiveunits', 'stddeviation', 'dx', 'dy', 'in', 'in2', 'result', 'mode', 'values', 'type', 'flood-color',
  'flood-opacity', 'operator', 'k1', 'k2', 'k3', 'k4', 'font-family', 'font-size', 'font-weight', 'font-style',
  'text-anchor', 'dominant-baseline', 'letter-spacing', 'id', 'class', 'href', 'xlink:href', 'markerwidth',
  'markerheight', 'refx', 'refy', 'orient', 'markerunits', 'visibility', 'display', 'style', 'role', 'aria-label',
  'aria-hidden', 'focusable', 'vector-effect', 'shape-rendering', 'color'
]);
/** Attributes whose value may reference paint/geometry, which must only point inside the same document. */
const SVG_URL_ATTRIBUTES = new Set(['fill', 'stroke', 'clip-path', 'mask', 'filter', 'style']);

function decodeSvgEntities(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
const escapeSvgAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function isSafeSvgAttributeValue(name: string, value: string): boolean {
  const v = decodeSvgEntities(value).replace(/[\u0000-\u001F\u007F\s]+/g, '').toLowerCase();
  if (/(javascript|vbscript|data|file|blob):/.test(v) || v.includes('expression(') || v.includes('@import') || v.includes('\\')) return false;
  if (name === 'href' || name === 'xlink:href') return v.startsWith('#');
  if (SVG_URL_ATTRIBUTES.has(name)) {
    const urls = v.match(/url\(([^)]*)\)/g) || [];
    return urls.every((u) => /^url\(['"]?#/.test(u));
  }
  return true;
}

export function sanitizeSvgMarkup(raw: string): string {
  if (/<!doctype|<!entity/i.test(raw)) throw new Error('SVG must not contain DOCTYPE or ENTITY declarations.');
  const src = raw
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const tagRe = /<\s*(\/?)\s*([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)\s*>/y;
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let out = '';
  let i = 0;
  let skipDepth = 0; // >0 while inside a dropped element (its whole subtree is discarded)
  const stack: string[] = [];
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const text = lt === -1 ? src.slice(i) : src.slice(i, lt);
    if (text && skipDepth === 0) out += text.replace(/>/g, '&gt;');
    if (lt === -1) break;
    tagRe.lastIndex = lt;
    const m = tagRe.exec(src);
    if (!m) {
      // Not a well-formed tag: keep it as inert text.
      if (skipDepth === 0) out += '&lt;';
      i = lt + 1;
      continue;
    }
    i = tagRe.lastIndex;
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    const selfClosing = m[4] === '/';
    const allowed = SVG_ALLOWED_ELEMENTS.has(name);
    if (closing) {
      if (skipDepth > 0) {
        if (stack[stack.length - 1] === `!${name}`) {
          stack.pop();
          skipDepth--;
        }
        continue;
      }
      if (allowed && stack[stack.length - 1] === name) {
        stack.pop();
        out += `</${m[2]}>`;
      }
      continue;
    }
    if (skipDepth > 0 || !allowed) {
      if (!selfClosing) {
        stack.push(`!${name}`);
        skipDepth++;
      }
      continue;
    }
    let attrs = '';
    attrRe.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(m[3] || ''))) {
      const attrName = a[1].toLowerCase();
      const value = a[2] ?? a[3] ?? a[4] ?? '';
      if (attrName.startsWith('on') || !SVG_ALLOWED_ATTRIBUTES.has(attrName)) continue;
      if (!isSafeSvgAttributeValue(attrName, value)) continue;
      attrs += ` ${a[1]}="${escapeSvgAttr(decodeSvgEntities(value))}"`;
    }
    out += `<${m[2]}${attrs}${selfClosing ? ' /' : ''}>`;
    if (!selfClosing) stack.push(name);
  }
  // Close anything left open so the result is well-formed.
  while (stack.length) {
    const top = stack.pop()!;
    if (!top.startsWith('!')) out += `</${top}>`;
  }
  const trimmed = out.trim();
  if (!/^<svg[\s>]/i.test(trimmed)) throw new Error('Uploaded SVG failed safety validation (root element must be <svg>).');
  return trimmed;
}

const MAX_IMAGE_PIXELS = 40_000_000; // e.g. 8000 x 5000; guards against decompression bombs

/** Real pixel dimensions from the file header (PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X, SVG width/height/viewBox). */
function readImageDimensions(buf: Buffer, format: 'png' | 'jpeg' | 'webp' | 'svg'): { width: number; height: number } | null {
  try {
    if (format === 'png' && buf.length >= 24) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (format === 'jpeg') {
      let o = 2;
      while (o + 9 < buf.length) {
        if (buf[o] !== 0xff) return null;
        const marker = buf[o + 1];
        const len = buf.readUInt16BE(o + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { height: buf.readUInt16BE(o + 5), width: buf.readUInt16BE(o + 7) };
        }
        o += 2 + len;
      }
      return null;
    }
    if (format === 'webp' && buf.length >= 30) {
      const chunk = buf.slice(12, 16).toString('ascii');
      if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      return null;
    }
    if (format === 'svg') {
      const head = buf.slice(0, 4096).toString('utf-8');
      const tag = head.match(/<svg[^>]*>/i)?.[0] || '';
      const num = (re: RegExp) => Number(tag.match(re)?.[1]);
      const vb = tag.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
      const w = num(/\swidth\s*=\s*["']?([\d.]+)/i) || (vb ? Number(vb[1]) : NaN);
      const h = num(/\sheight\s*=\s*["']?([\d.]+)/i) || (vb ? Number(vb[2]) : NaN);
      return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { width: Math.round(w), height: Math.round(h) } : null;
    }
  } catch {
    return null;
  }
  return null;
}

function detectImageSignature(buf: Buffer): { format: 'png' | 'jpeg' | 'webp' | 'svg'; mimeType: string } | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { format: 'png', mimeType: 'image/png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { format: 'jpeg', mimeType: 'image/jpeg' };
  }
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    return { format: 'webp', mimeType: 'image/webp' };
  }
  const head = buf.slice(0, 512).toString('utf-8').trim();
  if (/^<\?xml/i.test(head) && /<svg[\s>]/i.test(head)) {
    return { format: 'svg', mimeType: 'image/svg+xml' };
  }
  if (/^<svg[\s>]/i.test(head)) {
    return { format: 'svg', mimeType: 'image/svg+xml' };
  }
  return null;
}

export function uploadCustomWorkspaceAsset(
  workspaceId: string,
  input: {
    name: string;
    originalFilename: string;
    buffer: Buffer;
    category?: VisualIndustryDomain;
    visualRoles?: VisualRole[];
    altText?: string;
    tags?: string[];
  }
): VisualAssetRecord {
  const validWs = assertValidWorkspaceId(workspaceId);
  if (!input.buffer || input.buffer.length === 0) throw new Error('Uploaded file is empty.');
  if (input.buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`Uploaded image exceeds maximum size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`);
  }

  const sig = detectImageSignature(input.buffer);
  if (!sig) {
    throw new Error('Unsupported or invalid image signature. Allowed formats: PNG, JPEG, WebP, and sanitized SVG.');
  }

  let finalBuf = input.buffer;
  if (sig.format === 'svg') {
    const clean = sanitizeSvgMarkup(input.buffer.toString('utf-8'));
    finalBuf = Buffer.from(clean, 'utf-8');
  }
  const dims = readImageDimensions(finalBuf, sig.format);
  if (sig.format !== 'svg' && !dims) throw new Error('Could not read the image dimensions; the file may be corrupt.');
  if (dims && (dims.width <= 0 || dims.height <= 0 || dims.width * dims.height > MAX_IMAGE_PIXELS)) {
    throw new Error(`Image is ${dims?.width}x${dims?.height}; the maximum is ${MAX_IMAGE_PIXELS.toLocaleString()} pixels.`);
  }

  const wsDir = path.resolve(getDataDir(), 'workspace_assets', validWs);
  fs.mkdirSync(wsDir, { recursive: true });
  const id = newId('vasset');
  const safeExt = sig.format === 'jpeg' ? 'jpg' : sig.format;
  const filename = `${id}.${safeExt}`;
  const absPath = path.resolve(wsDir, filename);
  if (!absPath.startsWith(wsDir + path.sep)) throw new Error('Invalid asset storage path.');
  fs.writeFileSync(absPath, finalBuf);

  const record: VisualAssetRecord = {
    id,
    name: (input.name || input.originalFilename || 'Custom Asset').trim().slice(0, 80),
    type: input.visualRoles?.includes('logo') ? 'logo' : 'image',
    scope: 'workspace',
    workspaceId: validWs,
    category: input.category || 'general',
    subcategory: 'custom',
    tags: input.tags || ['custom', 'uploaded'],
    description: `Workspace-uploaded ${sig.format.toUpperCase()} asset`,
    filename,
    relativePath: `workspace_assets/${validWs}/${filename}`,
    mimeType: sig.mimeType,
    format: sig.format,
    width: dims?.width ?? 0,
    height: dims?.height ?? 0,
    bytes: finalBuf.length,
    license: 'Workspace Proprietary / User-Uploaded',
    source: 'User Upload',
    attributionRequired: false,
    visualRoles: input.visualRoles && input.visualRoles.length > 0 ? input.visualRoles : ['dashboard-cover', 'section-header', 'logo'],
    supportedThemes: ['light', 'dark'],
    altText: (input.altText || input.name || 'Workspace custom visual').trim(),
    createdAt: new Date().toISOString()
  };

  if (!Array.isArray(store.data.customVisualAssets)) store.data.customVisualAssets = [];
  store.data.customVisualAssets.unshift(record);
  store.save();
  return record;
}

export function deleteCustomWorkspaceAsset(workspaceId: string, assetId: string): boolean {
  const validWs = assertValidWorkspaceId(workspaceId);
  const idx = (store.data.customVisualAssets || []).findIndex(
    (a) => a.workspaceId === validWs && a.id === assetId
  );
  if (idx === -1) return false;
  const [removed] = store.data.customVisualAssets.splice(idx, 1);
  try {
    const abs = resolveAssetDiskPath(removed);
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch {
    // ignore
  }
  store.save();
  return true;
}
