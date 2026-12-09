/**
 * Embeds the app's own Executive Brief (React component + CSS + fonts, built by apps/web `vite.brief.config.ts`)
 * into offline exports, so the exported brief is identical to the in-app brief.
 *
 * The bundle is read from apps/web/dist-standalone/wt-brief.js. If it is missing (web not built), exports fall
 * back to the static HTML renderer. The static HTML is also placed inside the mount element as light-DOM content:
 * it shows only if scripts are blocked, and is hidden as soon as the component mounts into its shadow root.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Dashboard } from '@wondertech/shared';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
let cached: { mtimeMs: number; js: string } | null = null;

export function loadBriefBundle(): string | null {
  const file = path.join(REPO_ROOT, 'apps/web/dist-standalone/wt-brief.js');
  try {
    const st = fs.statSync(file);
    if (!cached || cached.mtimeMs !== st.mtimeMs) cached = { mtimeMs: st.mtimeMs, js: fs.readFileSync(file, 'utf-8') };
    return cached.js;
  } catch {
    return null;
  }
}

/** <script> with the bundle, safe to inline (no premature </script>). Empty when the bundle is not built. */
export function briefBundleScriptTag(): string {
  const js = loadBriefBundle();
  return js ? `<script data-wt-brief-bundle="1">${js.replace(/<\/script/gi, '<\\/script')}</script>` : '';
}

type BriefSource = Pick<Dashboard, 'name' | 'clientSubtitle' | 'executiveBrief' | 'executiveSummary' | 'recommendations' | 'metricSnapshot' | 'updatedAt'>;

/** The dashboard fields the brief needs (and nothing else). */
export function briefMountData(d: BriefSource): BriefSource {
  return {
    name: d.name,
    clientSubtitle: d.clientSubtitle,
    executiveBrief: d.executiveBrief,
    executiveSummary: d.executiveSummary,
    recommendations: d.recommendations,
    metricSnapshot: d.metricSnapshot,
    updatedAt: d.updatedAt
  };
}

export { scriptJson } from './briefScriptJson.js';
import { scriptJson } from './briefScriptJson.js';

/**
 * Mount point + inline mount call. Requires briefBundleScriptTag() earlier in the document.
 * Returns the static fallback alone when the bundle is not available.
 */
export function briefMountHtml(d: BriefSource, fallbackHtml: string, opts: { id?: string; dark?: boolean } = {}): string {
  if (!loadBriefBundle()) return fallbackHtml;
  if (!d.executiveBrief && !d.executiveSummary && !(d.recommendations || []).length) return fallbackHtml;
  const id = opts.id || 'wt-brief-mount';
  return `<div id="${id}" class="wt-brief-mount" style="margin:0 0 20px;">${fallbackHtml}</div>
<script>(function(){var el=document.getElementById(${scriptJson(id)});if(window.WTBrief&&el){window.WTBrief.mount(el,${scriptJson(briefMountData(d))},${scriptJson({ dark: Boolean(opts.dark) })});}})();</script>`;
}
