import type { AISummaryAction, Dashboard, ExecutiveBrief, ExecutiveFinding, ExecutiveKpi } from '@wondertech/shared';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanText(s: string): string {
  return String(s || '')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function highlightNumbersHtml(text: string): string {
  const safe = esc(cleanText(text));
  return safe.replace(
    /(\(?[+-]?(?:(?:GHS|USD|EUR|GBP|NGN|KES|ZAR)\s+|[$€£₹]\s?)?\d[\d,]*(?:\.\d+)?%?(?:\s?(?:million|billion|thousand|orders|units|customers))?\)?)/gi,
    '<span class="eb-num">$1</span>'
  );
}

const PILLAR_META: Record<string, { label: string; color: string; bg: string; border: string }> = {
  scale: { label: 'Scale & Revenue Performance', color: '#4f46e5', bg: 'rgba(99,102,241,0.10)', border: 'rgba(99,102,241,0.28)' },
  profitability: { label: 'Profitability & Margin Health', color: '#059669', bg: 'rgba(16,185,129,0.10)', border: 'rgba(16,185,129,0.28)' },
  drivers: { label: 'Top Drivers & Concentration', color: '#7c3aed', bg: 'rgba(139,92,246,0.10)', border: 'rgba(139,92,246,0.28)' },
  risk: { label: 'Risk, Returns & Margin Leakage', color: '#d97706', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.32)' }
};

const PRIORITY_META: Record<string, { label: string; color: string; bg: string; border: string }> = {
  Critical: { label: 'P1 · Critical', color: '#be123c', bg: 'rgba(244,63,94,0.10)', border: 'rgba(244,63,94,0.28)' },
  High: { label: 'P2 · High Impact', color: '#b45309', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.32)' },
  Medium: { label: 'P3 · Strategic', color: '#047857', bg: 'rgba(16,185,129,0.10)', border: 'rgba(16,185,129,0.28)' },
  Strategic: { label: 'P3 · Strategic', color: '#6d28d9', bg: 'rgba(139,92,246,0.10)', border: 'rgba(139,92,246,0.28)' },
  Monitor: { label: 'P4 · Monitor', color: '#0369a1', bg: 'rgba(14,165,233,0.10)', border: 'rgba(14,165,233,0.28)' }
};

export function resolveExportBrief(dashboard: Pick<Dashboard, 'name' | 'clientSubtitle' | 'executiveBrief' | 'executiveSummary' | 'recommendations' | 'metricSnapshot'>): {
  headline: string;
  verdict: string;
  kpis: ExecutiveKpi[];
  findings: ExecutiveFinding[];
  actions: AISummaryAction[];
  providerUsed: string;
  verified: boolean;
  generatedAt?: string;
} | null {
  const b: ExecutiveBrief | undefined = dashboard.executiveBrief;
  if (b && (b.verdict || b.findings?.length || b.actions?.length || b.kpis?.length)) {
    return {
      headline: b.headline || 'Key Findings & Strategic Takeaways',
      verdict: b.verdict || dashboard.executiveSummary || '',
      kpis: b.kpis || [],
      findings: b.findings || [],
      actions: b.actions || [],
      providerUsed: b.providerUsed || 'WonderBot Decision Engine',
      verified: b.verified !== false,
      generatedAt: b.generatedAt
    };
  }
  if (!dashboard.executiveSummary && !(dashboard.recommendations?.length)) return null;

  const kpis: ExecutiveKpi[] = (dashboard.metricSnapshot?.metrics || [])
    .filter((m) => m.value != null && !m.id.startsWith('orders_status_') && m.id !== 'total_order_rows')
    .slice(0, 10)
    .map((m) => ({ label: m.name, value: m.formatted, kind: 'other' }));

  const actions: AISummaryAction[] = (dashboard.recommendations || []).map((r, i) => ({
    title: `Strategic Priority ${i + 1}`,
    priority: i === 0 ? 'Critical' : i === 1 ? 'High' : 'Strategic',
    action: r,
    rationale: ''
  }));

  return {
    headline: 'Key Findings & Strategic Takeaways',
    verdict: dashboard.executiveSummary || '',
    kpis,
    findings: [],
    actions,
    providerUsed: 'WonderTech BI Certified Summary',
    verified: Boolean(dashboard.metricSnapshot?.ok ?? true),
    generatedAt: dashboard.metricSnapshot?.computedAt
  };
}

export const EXECUTIVE_BRIEF_EXPORT_CSS = `
.eb-panel{position:relative;overflow:hidden;border-radius:20px;border:1px solid rgba(148,163,184,0.28);background:var(--card,var(--surface,#ffffff));color:var(--text,#0f172a);margin-bottom:20px;box-shadow:0 8px 30px -14px rgba(15,23,42,0.12);}
.eb-hero{position:relative;overflow:hidden;padding:22px 26px;border-bottom:1px solid rgba(148,163,184,0.2);background:linear-gradient(135deg,rgba(16,185,129,0.08),transparent 48%,rgba(245,158,11,0.09));}
.eb-hero-top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:12px;}
.eb-eyebrow{font-size:10.5px;font-weight:800;letter-spacing:0.14em;text-transform:uppercase;color:#059669;}
.eb-title{font-size:20px;font-weight:800;margin:3px 0 0;letter-spacing:-0.015em;}
.eb-sub{font-size:12px;opacity:0.7;margin-top:3px;}
.eb-badges{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
.eb-badge{display:inline-flex;align-items:center;gap:5px;padding:4px 11px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(16,185,129,0.12);color:#047857;border:1px solid rgba(16,185,129,0.28);}
.eb-verdict{margin:14px 0 0;font-size:14px;line-height:1.7;opacity:0.92;}
.eb-meta{margin-top:10px;font-size:11px;opacity:0.6;display:flex;flex-wrap:wrap;gap:14px;}
.eb-num{font-weight:800;font-variant-numeric:tabular-nums;background:rgba(79,70,229,0.09);padding:1px 6px;border-radius:6px;}
.eb-tabs{display:flex;gap:6px;padding:0 22px;border-bottom:1px solid rgba(148,163,184,0.2);overflow-x:auto;}
.eb-tab{border:none;background:none;padding:12px 14px;font-size:12.5px;font-weight:700;cursor:pointer;color:inherit;opacity:0.65;border-bottom:2px solid transparent;transition:all 0.2s ease;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;}
.eb-tab:hover{opacity:1;}
.eb-tab.active{opacity:1;color:#059669;border-bottom-color:#10b981;}
.eb-count{font-size:10.5px;padding:1px 7px;border-radius:999px;background:rgba(16,185,129,0.12);color:#047857;}
.eb-body{padding:20px 24px;}
.eb-pane{display:none;}
.eb-pane.active{display:block;}
.eb-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:12px;}
.eb-kpi{position:relative;overflow:hidden;border-radius:16px;border:1px solid rgba(148,163,184,0.25);padding:16px 14px;text-align:center;background:var(--card,var(--surface,#ffffff));transition:transform 0.28s ease,box-shadow 0.28s ease,border-color 0.28s ease;}
.eb-kpi:hover{transform:translateY(-4px);box-shadow:0 14px 28px -12px rgba(16,185,129,0.25);border-color:rgba(16,185,129,0.45);}
.eb-kpi-lbl{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;opacity:0.65;margin-bottom:6px;}
.eb-kpi-val{font-size:18px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap;}
.eb-pillar-hdr{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.08em;margin:12px 0 10px;}
.eb-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:14px;}
.eb-card{position:relative;overflow:hidden;border-radius:16px;border:1px solid rgba(148,163,184,0.25);padding:16px 18px;background:var(--card,var(--surface,#ffffff));transition:transform 0.28s ease,box-shadow 0.28s ease,border-color 0.28s ease;}
.eb-card:hover{transform:translateY(-4px);box-shadow:0 16px 32px -14px rgba(15,23,42,0.18);border-color:rgba(16,185,129,0.4);}
.eb-card-title{font-size:14px;font-weight:800;margin:0 0 6px;}
.eb-card-text{font-size:12.5px;line-height:1.65;margin:0;opacity:0.88;}
.eb-pills{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;}
.eb-pill{font-size:10.5px;font-weight:700;padding:3px 9px;border-radius:999px;border:1px solid transparent;}
.eb-scope{display:inline-block;font-size:11px;font-weight:700;padding:4px 10px;border-radius:8px;background:rgba(79,70,229,0.08);color:#4f46e5;margin-bottom:8px;}
.eb-steps{margin:10px 0;font-size:12px;}
.eb-steps summary{cursor:pointer;font-weight:700;opacity:0.8;user-select:none;}
.eb-steps ol{margin:8px 0 0 18px;padding:0;line-height:1.6;}
.eb-ev{margin-top:10px;padding:10px 12px;border-radius:12px;background:rgba(148,163,184,0.09);font-size:12px;line-height:1.55;}
.eb-ev-lbl{font-size:9.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.1em;opacity:0.65;margin-bottom:3px;}
.eb-foot2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;}
.eb-impact{padding:8px 10px;border-radius:10px;background:rgba(16,185,129,0.10);color:#047857;font-size:11.5px;line-height:1.45;}
.eb-track{padding:8px 10px;border-radius:10px;background:rgba(14,165,233,0.10);color:#0369a1;font-size:11.5px;line-height:1.45;}
.eb-print-h{display:none;font-size:13px;font-weight:800;margin:14px 0 8px;text-transform:uppercase;letter-spacing:0.08em;color:#059669;}
@media print{
  .eb-tabs{display:none !important;}
  .eb-pane{display:block !important;margin-bottom:14px;}
  .eb-print-h{display:block !important;}
  .eb-steps[open], .eb-steps{display:block;}
  .eb-card,.eb-kpi{break-inside:avoid;box-shadow:none !important;transform:none !important;}
}
`;

export function renderExecutiveBriefExportHtml(
  dashboard: Pick<Dashboard, 'name' | 'clientSubtitle' | 'executiveBrief' | 'executiveSummary' | 'recommendations' | 'metricSnapshot'>
): string {
  const brief = resolveExportBrief(dashboard);
  if (!brief) return '';

  const kpisHtml = brief.kpis.length
    ? `<div class="eb-kpis">${brief.kpis
        .map(
          (k) => `<div class="eb-kpi"><div class="eb-kpi-lbl">${esc(cleanText(k.label))}</div><div class="eb-kpi-val">${esc(cleanText(k.value))}</div></div>`
        )
        .join('')}</div>`
    : '<p class="eb-card-text">Verified headline KPIs are displayed in the dashboard cards below.</p>';

  const pillarOrder = ['scale', 'profitability', 'drivers', 'risk'];
  const findingsHtml = brief.findings.length
    ? pillarOrder
        .map((pid) => {
          const items = brief.findings.filter((f) => (f.pillar || 'drivers') === pid);
          if (!items.length) return '';
          const pm = PILLAR_META[pid] || PILLAR_META.drivers;
          return `<div><div class="eb-pillar-hdr" style="color:${pm.color};background:${pm.bg};border:1px solid ${pm.border};">${esc(pm.label)}</div><div class="eb-grid2">${items
            .map(
              (f) => `<article class="eb-card">${f.title ? `<h4 class="eb-card-title">${esc(cleanText(f.title))}</h4>` : ''}<p class="eb-card-text">${highlightNumbersHtml(f.text)}</p></article>`
            )
            .join('')}</div></div>`;
        })
        .join('')
    : '<p class="eb-card-text">No structured pillar findings recorded yet.</p>';

  const actionsHtml = brief.actions.length
    ? `<div class="eb-grid2">${brief.actions
        .map((a, idx) => {
          const pm = PRIORITY_META[a.priority] || PRIORITY_META.Strategic;
          const stepsHtml =
            a.steps && a.steps.length
              ? `<details class="eb-steps"${idx === 0 ? ' open' : ''}><summary>Execution steps (${a.steps.length})</summary><ol>${a.steps.map((s) => `<li>${highlightNumbersHtml(s)}</li>`).join('')}</ol></details>`
              : '';
          const evHtml = a.rationale
            ? `<div class="eb-ev"><div class="eb-ev-lbl">Data Evidence</div>${highlightNumbersHtml(a.rationale)}</div>`
            : '';
          const footHtml =
            a.expectedImpact || a.kpi
              ? `<div class="eb-foot2">${a.expectedImpact ? `<div class="eb-impact"><strong>Expected impact:</strong> ${esc(cleanText(a.expectedImpact))}</div>` : ''}${a.kpi ? `<div class="eb-track"><strong>KPI to track:</strong> ${esc(cleanText(a.kpi))}</div>` : ''}</div>`
              : '';
          return `<article class="eb-card">
            <div class="eb-pills">
              <span class="eb-pill" style="color:${pm.color};background:${pm.bg};border-color:${pm.border};">${esc(pm.label)}</span>
              ${a.owner ? `<span class="eb-pill" style="background:rgba(148,163,184,0.12);border-color:rgba(148,163,184,0.25);">${esc(cleanText(a.owner))}</span>` : ''}
            </div>
            <h4 class="eb-card-title">${esc(cleanText(a.title))}</h4>
            ${a.scope ? `<div class="eb-scope">${esc(cleanText(a.scope))}</div>` : ''}
            <p class="eb-card-text">${highlightNumbersHtml(a.action)}</p>
            ${stepsHtml}
            ${evHtml}
            ${footHtml}
          </article>`;
        })
        .join('')}</div>`
    : '<p class="eb-card-text">No decision playbook actions recorded yet.</p>';

  const genStr = brief.generatedAt ? new Date(brief.generatedAt).toLocaleString() : '';

  return `<section class="eb-panel" data-eb-root="1">
    <div class="eb-hero">
      <div class="eb-hero-top">
        <div>
          <div class="eb-eyebrow">Executive Intelligence Brief</div>
          <h2 class="eb-title">${esc(cleanText(brief.headline))}</h2>
          ${dashboard.clientSubtitle ? `<div class="eb-sub">${esc(cleanText(dashboard.clientSubtitle))}</div>` : ''}
        </div>
        <div class="eb-badges">
          ${brief.verified ? '<span class="eb-badge">✓ Verified in DuckDB</span>' : ''}
        </div>
      </div>
      ${brief.verdict ? `<p class="eb-verdict">${highlightNumbersHtml(brief.verdict)}</p>` : ''}
      <div class="eb-meta">
        <span>Source: ${esc(cleanText(brief.providerUsed))}</span>
        ${genStr ? `<span>Generated ${esc(genStr)}</span>` : ''}
      </div>
    </div>
    <div class="eb-tabs" role="tablist">
      <button type="button" class="eb-tab active" data-eb-tab="overview">Overview &amp; KPIs ${brief.kpis.length ? `<span class="eb-count">${brief.kpis.length}</span>` : ''}</button>
      <button type="button" class="eb-tab" data-eb-tab="findings">Deep Findings ${brief.findings.length ? `<span class="eb-count">${brief.findings.length}</span>` : ''}</button>
      <button type="button" class="eb-tab" data-eb-tab="playbook">Decision Playbook ${brief.actions.length ? `<span class="eb-count">${brief.actions.length}</span>` : ''}</button>
    </div>
    <div class="eb-body">
      <div class="eb-pane active" data-eb-pane="overview"><div class="eb-print-h">Overview &amp; Headline KPIs</div>${kpisHtml}</div>
      <div class="eb-pane" data-eb-pane="findings"><div class="eb-print-h">Deep Findings</div>${findingsHtml}</div>
      <div class="eb-pane" data-eb-pane="playbook"><div class="eb-print-h">Prioritised Decision Playbook</div>${actionsHtml}</div>
    </div>
  </section>`;
}

export const EXECUTIVE_BRIEF_EXPORT_JS = `
(function(){
  document.querySelectorAll('[data-eb-root]').forEach(function(root){
    var tabs = root.querySelectorAll('[data-eb-tab]');
    var panes = root.querySelectorAll('[data-eb-pane]');
    tabs.forEach(function(btn){
      btn.addEventListener('click', function(){
        var target = btn.getAttribute('data-eb-tab');
        tabs.forEach(function(b){ b.classList.toggle('active', b === btn); });
        panes.forEach(function(p){ p.classList.toggle('active', p.getAttribute('data-eb-pane') === target); });
      });
    });
  });
})();
`;
