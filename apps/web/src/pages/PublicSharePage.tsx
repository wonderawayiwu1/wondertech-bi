import React, { useEffect, useState } from 'react';
import { Lock, Printer, FilterX, Sun, Moon } from 'lucide-react';
import type { BrandingSettings, Dashboard, SavedQuestion, QueryResult } from '@wondertech/shared';
import { VisualRenderer } from '../visuals/VisualRenderer';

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
    setDashboard(data.dashboard);
    setCardResults(data.cardResults);
    setSlicerValues(data.slicerValues || {});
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

          {dashboard.executiveSummary && (
            <div className="rounded-2xl border border-blue-500/30 bg-blue-600/10 p-4 text-sm">
              <div className="text-xs font-bold uppercase text-cyan-400 mb-1">Executive Summary</div>
              <p>{dashboard.executiveSummary}</p>
            </div>
          )}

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
