# WonderTech BI — Visual Intelligence & Unified Export Architecture

**Date:** 2026-12-08

---

## 1. Shared Visual Source of Truth (`packages/shared/src/visualSystem.ts`)
- **Design Tokens & 8 Built-In Enterprise Themes (`BUILT_IN_THEMES`):** `executive-dark`, `corporate-light`, `financial-intelligence`, `public-sector`, `healthcare-analytics`, `transportation-intelligence`, `research-academic`, `agriculture-earth`, plus custom user-saved workspace themes (`store.data.customThemes`).
- **Semantic Icon Registry (`SEMANTIC_ICON_REGISTRY`):** Maps 27+ analytical concepts (`revenue`, `profit`, `expenses`, `transactions`, `loans`, `risk`, `vehicles`, `accidents`, `fatalities`, `traffic`, `logistics`, `patients`, `hospitals`, `doctors`, `crops`, `irrigation`, `students`, `teachers`, `population`, `regions`, `budget`, `orders`, `products`, `energy`, `manufacturing`, `telecom`, `kpi_default`) to selective `lucide-react` components in React (`MetricIcon.tsx`) and inline 24×24 `<svg>` paths (`renderInlineIconSvg`) in offline exports.
- **12 Industry Dashboard Templates (`DASHBOARD_TEMPLATES`):** Define layout, theme, cover asset, pattern, KPI card style, and responsive column spans with zero fabricated data.

## 2. Centralized Asset Library & Secure Workspace Uploads (`apps/api/src/visualAssetService.ts`)
- Materializes 16 original MIT-licensed SVG cover illustrations and subtle tileable patterns under `apps/api/assets/visual-library/` alongside `manifest/assets.json`, `manifest/licenses.json`, and `LICENSES.md`.
- Custom workspace uploads validate magic-byte signatures (PNG, JPEG, WebP, SVG), enforce 5 MB size cap, strip `<script>` / `on*=` / `javascript:` / external `href` from SVGs, store strictly inside `data/workspace_assets/<workspaceId>/`, and enforce workspace isolation.
- Exposes `getAssetDataUri(assetId, workspaceId)` for zero-dependency offline exports; never accepts arbitrary filesystem paths.

## 3. AI Contextual Visual Intelligence (`apps/api/src/visualIntelligenceEngine.ts`)
- Inspects real DuckDB table schemas, column names, types, and categorical sample values across 14 domains (never filename-only).
- Recommends verified themes, local cover/pattern assets, report template styles, and per-metric icons, and supports natural-language styling prompts (`applyVisualDesignPrompt`) without altering SQL or analytical values.

## 4. Dashboard Design Studio & Unified Offline Export Engine
- **Frontend (`DashboardDesignStudio.tsx` mounted in `DashboardPage.tsx`):** 3-panel visual editor (Themes/Templates/Assets + Uploader | Desktop 1440px / Tablet 768px / Mobile 375px Live Canvas | Properties Inspector, Branding, Version Restore & Unified Exports).
- **Backend Exports (`visualExportEngine.ts`):** Consumes `Dashboard.designConfig` to produce:
  1. Single-file self-contained offline HTML (embedded base64 cover/pattern, inline SVG icons, local `echarts.min.js`, zero CDNs).
  2. Standard PKZIP multi-file offline package (`wondertech-report/index.html`, `css/report.css`, `js/echarts.min.js`, `assets/images/...`, `README.txt`).
  3. Print/PDF report mode (`@page` portrait/landscape rules, cover header, methodology footer).
  4. Styled multi-sheet Excel workbook (`Executive Summary` + Data sheets preserving native numeric values).
