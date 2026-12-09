/**
 * Embeds the app's own dashboard (React DashboardPage + visuals + CSS + fonts, built by apps/web
 * `vite.dashboard.config.ts`) into the offline interactive HTML export, so the exported dashboard looks and
 * behaves like the dashboard in the app. When the bundle is not built, the export keeps its legacy renderer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
let cached: { mtimeMs: number; js: string } | null = null;

export function loadDashboardBundle(): string | null {
  const file = path.join(REPO_ROOT, 'apps/web/dist-standalone-dashboard/wt-dashboard.js');
  try {
    const st = fs.statSync(file);
    if (!cached || cached.mtimeMs !== st.mtimeMs) cached = { mtimeMs: st.mtimeMs, js: fs.readFileSync(file, 'utf-8') };
    return cached.js;
  } catch {
    return null;
  }
}

/** Inline <script> with the dashboard bundle (empty when not built). */
export function dashboardBundleScriptTag(): string {
  const js = loadDashboardBundle();
  return js ? `<script data-wt-dashboard-bundle="1">${js.replace(/<\/script/gi, '<\/script')}</script>` : '';
}

/** Manifest entries (id, file, regions) for the map packs embedded in an export, so the visuals can find them. */
export function geoManifestFor(ids: string[]): { id: string; file: string; regions: string[] }[] {
  if (ids.length === 0) return [];
  for (const dir of [path.join(REPO_ROOT, 'apps/web/public/geo'), path.join(REPO_ROOT, 'apps/web/dist/geo')]) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { maps?: { id: string; file: string; regions: string[] }[] };
      return (m.maps || []).filter((p) => ids.includes(p.id));
    } catch {
      // try next location
    }
  }
  return [];
}
