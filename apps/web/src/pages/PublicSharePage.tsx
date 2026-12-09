import React, { useEffect, useState } from 'react';
import { Lock, Printer, FilterX, Sun, Moon, Download, Code2, Sparkles, Table2 } from 'lucide-react';
import type { BrandingSettings, Dashboard, SavedQuestion, QueryResult } from '@wondertech/shared';
import { VisualRenderer } from '../visuals/VisualRenderer';
import { ExecutiveBriefPanel } from '../components/executive/ExecutiveIntelligence';
import { briefForDashboard } from '../components/executive/richText';

interface PublicSharePageProps {
  token: string;
}

export const PublicSharePage: React.FC<PublicSharePageProps> = ({ token }) => {
  const [darkMode, setDarkMode] = useState(true);
  const [password, setPassword] = useState('');
  const [requiresPassword, setRequiresPassword] = useState(false);
  const [error, setError] = useState('');
  const [branding, setBranding] = useState<BrandingSettings | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [queryReport, setQueryReport] = useState<{ question: SavedQuestion; result: QueryResult } | null>(null);
  const [shareMeta, setShareMeta] = useState<{ title: string; allowExport: boolean } | null>(null);
  const [tableSearch, setTableSearch] = useState('');
  const [cardResults, setCardResults] = useState<Record<string, { question: SavedQuestion; result: QueryResult }>>({});
  const [slicerValues, setSlicerValues] = useState<Record<string, string[]>>({});
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [filters, setFilters] = useState<Record<string, string>>({});

  const loadShare = async (pw?: string, activeF?: Record<string, string>) => {
    setError('');
    const fArr = Object.entries(activeF || filters)
      .filter(([, v]) => v && v !== 'ALL')
      .map(([column, v]) => ({ column, values: [v] }));

    const resp = await fetch(`/api/v1/public/share/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pw ?? password, filters: fArr })
    });
    const data = await resp.json();
    if (resp.status === 401 && data.requiresPassword) {
      setRequiresPassword(true);
      setBranding(data.branding || null);
      if (data.error) setError(data.error);
      return;
    }
    if (!resp.ok) {
      setError(data.error || 'Unable to load shared report');
      return;
    }
    setRequiresPassword(false);
    setBranding(data.branding);
    setShareMeta(data.share || null);
    if (data.kind === 'query' && data.queryReport) {
      setQueryReport(data.queryReport);
      setDashboard(null);
    } else {
      setQueryReport(null);
      setDashboard(data.dashboard);
      setCardResults(data.cardResults);
      setSlicerValues(data.slicerValues || {});
    }
  };

  useEffect(() => {
    loadShare();
  }, [token]);

  // Keep <html> in sync so native controls and the adaptive light-theme layer match
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    document.documentElement.style.colorScheme = darkMode ? 'dark' : 'light';
  }, [darkMode]);

  if (requiresPassword) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-6">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadShare(password);
          }}
          className="w-full max-w-sm rounded-2xl bg-slate-900 border border-slate-800 p-6 space-y-4 text-center"
        >
          <Lock className="w-8 h-8 text-blue-400 mx-auto" />
          <h2 className="text-lg font-bold">{branding?.appName || 'WonderTech BI'} Client Portal</h2>
          <p className="text-xs text-slate-400">Enter the report password to view this live interactive dashboard.</p>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Report password"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-sm"
          />
          {error && <p className="text-xs text-rose-400">{error}</p>}
          <button type="submit" className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-sm font-bold cursor-pointer">
            Unlock Live Report
          </button>
        </form>
      </div>
    );
  }

  if (error) {
    return <div className="min-h-screen bg-slate-950 text-rose-400 flex items-center justify-center p-6 text-sm">{error}</div>;
  }

  if (queryReport) {
    const q = queryReport.question;
    const res = queryReport.result;
    const steps = (q.description || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const filteredRows = tableSearch.trim()
      ? res.rows.filter((r) => Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(tableSearch.trim().toLowerCase())))
      : res.rows;

    const downloadCsv = () => {
      const cols = res.columns.map((c) => c.name);
      const lines = [cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')];
      for (const r of res.rows) {
        lines.push(cols.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(','));
      }
      const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(q.name || 'report').toLowerCase().replace(/[^a-z0-9]+/g, '_')}.csv`;
      a.click();
    };

    return (
      <div className={darkMode ? 'dark' : ''}>
        <div className="min-h-screen bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
          <header className="sticky top-0 z-20 bg-white/90 dark:bg-slate-900/90 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-6 py-3 flex flex-wrap items-center justify-between gap-3 no-print">
            <div className="flex items-center gap-3">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center font-black text-white text-sm"
                style={{ background: `linear-gradient(135deg, ${branding?.primaryColor || '#2563EB'}, ${branding?.accentColor || '#0EA5E9'})` }}
              >
                {branding?.logoText || 'WT'}
              </div>
              <div>
                <h1 className="text-base font-extrabold">{shareMeta?.title || q.name}</h1>
                <p className="text-xs text-slate-400">
                  Live DuckDB Report · {res.rowCount.toLocaleString()} row(s) · {res.executionMs}ms · {branding?.appName || 'WonderTech BI'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {shareMeta?.allowExport !== false && (
                <>
                  <button
                    onClick={downloadCsv}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Download className="w-3.5 h-3.5" /> CSV
                  </button>
                  <button
                    onClick={() => window.print()}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print / PDF
                  </button>
                </>
              )}
              <button
                onClick={() => setDarkMode(!darkMode)}
                className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
              >
                {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </header>

          <main className="max-w-6xl mx-auto p-6 space-y-5">
            {/* Executive Insight & Methodology Card */}
            {(q.aiInsight || steps.length > 0) && (
              <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-2.5">
                <div className="text-xs font-extrabold uppercase tracking-wider text-blue-500 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4" /> Executive Insight &amp; Detailed Summary
                </div>
                {q.aiInsight && (
                  <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-line">
                    {q.aiInsight.replace(/\*\*/g, '')}
                  </p>
                )}
                {steps.length > 0 && (
                  <ul className="list-disc pl-5 text-xs text-slate-500 dark:text-slate-400 space-y-1 pt-1">
                    {steps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* Live Visual Card */}
            <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-400 mb-3">
                Live Visual ({q.chartConfig.chartType.toUpperCase()})
              </div>
              <VisualRenderer config={q.chartConfig} rows={res.rows} columns={res.columns} darkMode={darkMode} height={380} />
            </section>

            {/* Full Verified Data Table */}
            <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Table2 className="w-4 h-4" /> Verified Data Table ({filteredRows.length.toLocaleString()} rows)
                </div>
                <input
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  placeholder="Filter rows..."
                  className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs no-print"
                />
              </div>
              <div className="overflow-auto max-h-96 rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 dark:bg-slate-950 sticky top-0">
                    <tr>
                      {res.columns.map((c) => (
                        <th key={c.name} className="px-3 py-2 font-mono font-bold whitespace-nowrap">{c.name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredRows.slice(0, 300).map((r, ri) => (
                      <tr key={ri}>
                        {res.columns.map((c) => (
                          <td key={c.name} className="px-3 py-1.5 whitespace-nowrap max-w-[260px] truncate">
                            {r[c.name] === null || r[c.name] === undefined ? '—' : String(r[c.name])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Verified SQL */}
            <details className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 text-xs">
              <summary className="cursor-pointer font-bold text-blue-500 inline-flex items-center gap-1.5">
                <Code2 className="w-4 h-4" /> Verified DuckDB SQL Query
              </summary>
              <pre className="mt-2 p-3 rounded-xl bg-slate-950 text-sky-300 font-mono text-[11px] overflow-auto">
                {q.sql}
              </pre>
            </details>
          </main>
        </div>
      </div>
    );
  }

  if (!dashboard) {
    return <div className="min-h-screen bg-slate-950 text-slate-400 flex items-center justify-center p-6 text-sm">Loading live client report...</div>;
  }

  const page = dashboard.pages[activePageIdx] || dashboard.pages[0];

  return (
    <div className={darkMode ? 'dark' : ''}>
      <div className="min-h-screen bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
        <header className="sticky top-0 z-20 bg-white/90 dark:bg-slate-900/90 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-6 py-3 flex items-center justify-between no-print">
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center font-black text-white text-sm"
              style={{ background: `linear-gradient(135deg, ${branding?.primaryColor || '#2563EB'}, ${branding?.accentColor || '#0EA5E9'})` }}
            >
              {branding?.logoText || 'WT'}
            </div>
            <div>
              <h1 className="text-base font-extrabold">{dashboard.name}</h1>
              <p className="text-xs text-slate-400">{dashboard.clientSubtitle || branding?.appName}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setDarkMode(!darkMode)}
              className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              onClick={() => window.print()}
              className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Save PDF
            </button>
          </div>
        </header>

        <main className="max-w-[1440px] mx-auto p-6 space-y-4">
          <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-2 no-print">
            {dashboard.pages.map((p, idx) => (
              <button
                key={p.id}
                onClick={() => setActivePageIdx(idx)}
                className={`px-4 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  idx === activePageIdx ? 'bg-blue-600 text-white' : 'text-slate-400'
                }`}
              >
                {p.name}
              </button>
            ))}
          </div>

          {(() => {
            const sharedBrief = briefForDashboard(dashboard);
            if (!sharedBrief || (activePageIdx !== 0 && page.kind !== 'landing')) return null;
            return (
              <ExecutiveBriefPanel
                brief={sharedBrief}
                reportTitle={dashboard.name}
                subtitle={dashboard.clientSubtitle}
              />
            );
          })()}

          {page.slicers.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-wrap items-center gap-4 no-print">
              {page.slicers.map((sl) => (
                <div key={sl.id} className="flex items-center gap-2 text-xs">
                  <span className="font-bold text-slate-400">{sl.label}:</span>
                  <select
                    value={filters[sl.column] || 'ALL'}
                    onChange={(e) => {
                      const next = { ...filters, [sl.column]: e.target.value };
                      setFilters(next);
                      loadShare(password, next);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                  >
                    <option value="ALL">All</option>
                    {(slicerValues[sl.column] || []).map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </div>
              ))}
              {Object.values(filters).some((v) => v && v !== 'ALL') && (
                <button
                  onClick={() => {
                    setFilters({});
                    loadShare(password, {});
                  }}
                  className="text-xs text-amber-400 inline-flex items-center gap-1 cursor-pointer"
                >
                  <FilterX className="w-3.5 h-3.5" /> Reset
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-12 gap-4">
            {page.cards.map((card) => {
              const entry = cardResults[card.id];
              if (!entry) return null;
              const colSpan =
                card.w <= 3 ? 'col-span-12 sm:col-span-6 lg:col-span-3' : card.w <= 6 ? 'col-span-12 lg:col-span-6' : 'col-span-12 lg:col-span-8';
              const isCompact = entry.question.chartConfig.chartType === 'kpi' || entry.question.chartConfig.chartType === 'gauge';
              return (
                <div key={card.id} className={`${colSpan} rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 print-card`}>
                  <h3 className="text-sm font-bold mb-2">{card.title || entry.question.name}</h3>
                  <VisualRenderer
                    config={entry.question.chartConfig}
                    rows={entry.result.rows}
                    columns={entry.result.columns}
                    darkMode={darkMode}
                    height="auto"
                  />
                </div>
              );
            })}
          </div>
        </main>
        <footer className="text-center text-xs text-slate-500 py-6 border-t border-slate-200 dark:border-slate-800">
          {branding?.footerText || 'Delivered with WonderTech BI'}
        </footer>
      </div>
    </div>
  );
};
