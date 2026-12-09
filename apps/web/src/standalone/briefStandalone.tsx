/**
 * Standalone Executive Brief for offline exports (single-file HTML, ZIP, Print / PDF).
 *
 * Renders the exact same <ExecutiveBriefPanel> React component and the same legacy-brief conversion
 * (briefForDashboard) as the app, with the same CSS and self-hosted fonts, so the exported brief looks and
 * behaves identically: tabs, expandable steps, copy, animations, colours, light/dark.
 *
 * Mounted inside a Shadow DOM so the export page's own CSS and this stylesheet never affect each other.
 */
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Dashboard } from '@wondertech/shared';
import { ExecutiveBriefPanel } from '../components/executive/ExecutiveIntelligence';
import { briefForDashboard } from '../components/executive/richText';
import css from './brief.css?inline';

export type BriefDashboard = Pick<Dashboard, 'name' | 'clientSubtitle' | 'executiveBrief' | 'executiveSummary' | 'recommendations' | 'metricSnapshot' | 'updatedAt'>;

/** @font-face and @property are ignored inside shadow roots: register them on the page once. */
function registerDocumentLevelRules(): void {
  if (document.getElementById('wt-brief-doc-rules')) return;
  const blocks: string[] = [];
  const re = /@(font-face|property)\b[^{]*\{[^}]*\}/g;
  for (const m of css.matchAll(re)) blocks.push(m[0]);
  const style = document.createElement('style');
  style.id = 'wt-brief-doc-rules';
  style.textContent = blocks.join('\n');
  document.head.appendChild(style);
}

function pageIsDark(fallback: boolean): boolean {
  const html = document.documentElement;
  const theme = html.getAttribute('data-theme');
  if (theme === 'dark' || html.classList.contains('dark') || document.body?.classList.contains('dark')) return true;
  if (theme === 'light') return false;
  return fallback;
}

/** opts.dark: default theme when the page itself declares none (e.g. a dark design theme in a themed export). */
export function mount(host: HTMLElement, dashboard: BriefDashboard, opts: { dark?: boolean } = {}): boolean {
  const brief = briefForDashboard(dashboard as Dashboard);
  if (!host || !brief) return false;
  registerDocumentLevelRules();
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '';
  const style = document.createElement('style');
  style.textContent = css;
  shadow.appendChild(style);
  const wrap = document.createElement('div');
  wrap.className = 'wt-brief-host';
  shadow.appendChild(wrap);
  const syncTheme = () => wrap.classList.toggle('dark', pageIsDark(Boolean(opts.dark)));
  syncTheme();
  new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  const root = createRoot(wrap);
  // Synchronous first render: print/PDF exports call window.print() right after load.
  flushSync(() => root.render(<ExecutiveBriefPanel brief={brief} reportTitle={dashboard.name} subtitle={dashboard.clientSubtitle} />));
  return true;
}

(window as unknown as { WTBrief: { mount: typeof mount; version: string } }).WTBrief = { mount, version: '1' };
