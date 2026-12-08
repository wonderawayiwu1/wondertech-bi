# WonderTech BI — Visual Intelligence Baseline Audit

**Date:** 2026-12-08  
**Repository:** `c:\Ai_Data_Analysis` (`packages/shared`, `apps/api`, `apps/web`)

---

## 1. Existing Visual & Export Capabilities (Reused)
- **Icons:** `lucide-react ^0.475.0` already installed in `apps/web`.
- **Charts & Maps:** `echarts ^5.6.0` installed in both `apps/api` and `apps/web`, with `VisualRenderer.tsx` (2,499 lines) and local GeoJSON map packs in `apps/web/public/geo/`.
- **Styling:** Tailwind CSS 4 (`@tailwindcss/vite ^4.0.9`) with dark-mode class support and `apps/web/src/index.css` custom variables (`--wt-primary`, `--wt-accent`).
- **Existing Exports (`apps/api/src/exporters.ts`):**
  - Single-file offline HTML dashboard & individual query exports with inline `echarts.min.js` (`getInlineEchartsJs()`) and inline GeoJSON maps (`collectInlineGeoMaps()`).
  - Print-mode PDF HTML view (`printMode: true`) and Excel workbook export (`xlsx`).
  - Live shareable URLs (`PublicSharePage.tsx`) and branding settings (`BrandingSettings` in `store.ts`).

## 2. Identified Gaps to Implement
1. **No Centralized Visual Asset Library:** No registered local industry images, dashboard cover headers, background patterns, license manifest (`LICENSES.md`), or workspace custom asset upload service with signature/SVG sanitization.
2. **No Semantic Icon Mapping Registry:** Icons are hardcoded ad-hoc across components; no shared `MetricIcon` registry mapping analytical concepts (`revenue`, `vehicle-accidents`, `patients`, `crops`, `population`, etc.) to both React Lucide components and export-safe inline SVGs.
3. **No Unified Enterprise Theme Engine:** Only `COLOR_PALETTES` (7 chart palettes) and basic `BrandingSettings` exist; no full 8-theme design token engine (`executive-dark`, `corporate-light`, `financial-intelligence`, `public-sector`, `healthcare-analytics`, `transportation-intelligence`, `research-academic`, + custom saved themes).
4. **No AI Contextual Visual Intelligence Engine:** No schema/data-driven domain recognition selecting appropriate themes, cover imagery, background patterns, report styles, and contextual icons automatically with user override.
5. **No Integrated Dashboard Design Studio & Asset Manager:** No 3-panel visual studio (Asset/Theme Browser + Responsive Desktop/Tablet/Mobile Live Canvas + Properties Inspector) or workspace asset browser/uploader.
6. **No Theme/Asset-Unified Export Pipeline or Offline ZIP Package:** Existing HTML/PDF/Excel exports do not yet embed visual theme tokens, contextual cover imagery (base64 data URIs), inline SVG `MetricIcon`s, report cover templates, or downloadable multi-file offline ZIP packages (`index.html`, `assets/`, `css/`, `js/`).
