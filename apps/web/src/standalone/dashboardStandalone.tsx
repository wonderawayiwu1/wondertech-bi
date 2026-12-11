/**
 * Standalone dashboard for offline exports (interactive HTML, Print / PDF).
 *
 * Renders the app's own <DashboardPage> in read-only mode, with the app's full stylesheet and fonts, inside a
 * Shadow DOM. Data calls are answered from the data embedded in the export (see src/offline/offlineApi.ts, which
 * replaces src/api.ts in this bundle), so the exported report looks and behaves like the dashboard in the app.
 */
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Moon, Printer, RotateCcw, Sun } from 'lucide-react';
import { DashboardPage } from '../pages/DashboardPage';
import { configureOfflineBundle, offlineHasEdits, resetOfflineEdits } from '../offline/offlineApi';
import type { OfflineDashboardBundle } from '../offline/offlineEngine';
import css from './dashboard.css?inline';

/** @font-face and @property are ignored inside shadow roots: register them on the page once. */
function registerDocumentLevelRules(): void {
  if (document.getElementById('wt-dash-doc-rules')) return;
  const blocks = [...css.matchAll(/@(font-face|property)\b[^{]*\{[^}]*\}/g)].map((m) => m[0]);
  const style = document.createElement('style');
  style.id = 'wt-dash-doc-rules';
  style.textContent = blocks.join('\n');
  document.head.appendChild(style);
}

/** Map geometry is embedded in the export: answer the visuals' /geo/* requests from it. */
function installGeoShim(b: OfflineDashboardBundle): void {
  const manifest = b.geoManifest || [];
  const realFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    if (url.startsWith('/geo/')) {
      const file = url.slice('/geo/'.length);
      const body =
        file === 'manifest.json'
          ? { maps: manifest }
          : file === 'cities.json'
            ? b.geoCities
            : b.geoMaps?.[manifest.find((p) => p.file === file)?.id || ''];
      if (body) return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
      return Promise.resolve(new Response('{}', { status: 404 }));
    }
    return realFetch(input, init);
  };
}

const OfflineReport: React.FC<{ bundle: OfflineDashboardBundle; initialDark: boolean; onTheme: (dark: boolean) => void }> = ({ bundle, initialDark, onTheme }) => {
  const [dark, setDark] = useState(initialDark);
  useEffect(() => onTheme(dark), [dark, onTheme]);
  // Local edits (chart type, colours, sizes…) are remembered for this file; offer a way back to the export.
  const [edited, setEdited] = useState(() => offlineHasEdits());
  useEffect(() => {
    const on = () => setEdited(true);
    window.addEventListener('wt-offline-edited', on);
    return () => window.removeEventListener('wt-offline-edited', on);
  }, []);
  const d = bundle.dashboard;
  const brand = String(bundle.branding?.appName || 'WonderTech BI');
  const primary = String((bundle.branding as { primaryColor?: string })?.primaryColor || '#509EE3');
  const exported = new Date(bundle.exportedAt);

  const toolbar = (
    <>
      {edited && (
        <button
          type="button"
          title="Undo every change made to this report on this computer and show it exactly as exported"
          onClick={() => {
            resetOfflineEdits();
            window.location.reload();
          }}
          className="px-3 py-1.5 rounded-xl border border-amber-300/80 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 hover:bg-amber-100 dark:hover:bg-amber-500/20 text-[12px] font-semibold text-amber-800 dark:text-amber-200 inline-flex items-center gap-1.5 cursor-pointer transition-all"
        >
          <RotateCcw className="w-3.5 h-3.5" /> Reset changes
        </button>
      )}
      <button
        type="button"
        onClick={() => setDark((v) => !v)}
        className="px-3 py-1.5 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800 text-[12px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer transition-all"
      >
        {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />} {dark ? 'Light' : 'Dark'}
      </button>
      <button
        type="button"
        onClick={() => window.print()}
        className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-indigo-500/25 hover:shadow-md hover:shadow-indigo-500/30 cursor-pointer transition-all"
      >
        <Printer className="w-3.5 h-3.5" /> Print / Save PDF
      </button>
    </>
  );

  return (
    <div className={`wt-app-host ${dark ? 'dark' : ''}`}>
      <div className="min-h-screen bg-[#F9FBFC] dark:bg-slate-950 text-[#22242B] dark:text-slate-100 antialiased">
        <header className="h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200/80 dark:border-slate-800 px-3 sm:px-4 flex items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-2 min-w-0">
            <div className="grid grid-cols-3 gap-[2.5px] p-1">
              {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((dot) => (
                <span key={dot} className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: [0, 2, 4, 6, 8, 3, 5].includes(dot) ? primary : '#CBD5E1' }} />
              ))}
            </div>
            <span className="font-display text-sm font-extrabold tracking-tight text-slate-900 dark:text-white">{brand}</span>
          </div>
          <span className="truncate px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">
            Offline report · {Number(bundle.totalSourceRows || 0).toLocaleString()} source rows · exported {Number.isNaN(exported.getTime()) ? '' : exported.toLocaleDateString()}
          </span>
        </header>
        <main className="min-w-0 p-3 sm:p-5 lg:p-6">
          <DashboardPage workspaceId={d.workspaceId} darkMode={dark} initialDashboardId={d.id} readOnly offlineToolbar={toolbar} />
        </main>
      </div>
    </div>
  );
};

function pageIsDark(b: OfflineDashboardBundle): boolean {
  const html = document.documentElement;
  const theme = html.getAttribute('data-theme');
  if (theme) return theme === 'dark';
  return html.classList.contains('dark') || b.branding?.defaultTheme === 'dark';
}

export function mount(host: HTMLElement, bundle: OfflineDashboardBundle): boolean {
  if (!host || !bundle?.dashboard) return false;
  configureOfflineBundle(bundle);
  installGeoShim(bundle);
  registerDocumentLevelRules();
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '';
  const style = document.createElement('style');
  // Custom properties declared on :root must also reach the shadow tree.
  style.textContent = css.replace(/:root(?!\s*,\s*:host)/g, ':root, :host');
  shadow.appendChild(style);
  const wrap = document.createElement('div');
  shadow.appendChild(wrap);
  const onTheme = (dark: boolean) => {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark', dark);
    document.body.style.background = dark ? '#020617' : '#F9FBFC';
  };
  document.body.style.margin = '0';
  createRoot(wrap).render(<OfflineReport bundle={bundle} initialDark={pageIsDark(bundle)} onTheme={onTheme} />);
  return true;
}

(window as unknown as { WTDashboard: { mount: typeof mount; version: string } }).WTDashboard = { mount, version: '1' };
