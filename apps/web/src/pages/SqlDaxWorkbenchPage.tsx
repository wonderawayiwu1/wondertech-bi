import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Terminal,
  Calculator,
  Database,
  ChevronRight,
  ChevronDown,
  Sparkles,
  Wrench,
  Save,
  History,
  Table2,
  BarChart3,
  Copy,
  Check,
  PanelLeftClose,
  PanelLeftOpen,
  Code2,
  Trash2
} from 'lucide-react';
import type {
  CalculatedMeasure,
  ChartType,
  QueryResult,
  TableSchema
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalPrompt, swalToast } from '../lib/swal';
import { VisualRenderer } from '../visuals/VisualRenderer';
import { QueryExportShareBar } from '../components/QueryExportShareBar';
import { FullName } from '../components/FullName';
import { isPlainEnter } from '../lib/chatKeyboard';

interface SqlDaxWorkbenchPageProps {
  workspaceId: string;
  darkMode: boolean;
}

interface HistoryEntry {
  id: string;
  mode: 'sql' | 'dax';
  code: string;
  compiledSql?: string;
  rowCount: number;
  executionMs: number;
  timestamp: string;
}

interface DaxApiResp {
  dax: string;
  compiledSql: string;
  engine: 'deterministic' | 'ai-transpiled';
  result: QueryResult;
}

const CHART_TYPES: ChartType[] = [
  'table',
  'kpi',
  'bar',
  'bar_horizontal',
  'donut',
  'line',
  'area',
  'treemap',
  'map'
];

export const SqlDaxWorkbenchPage: React.FC<SqlDaxWorkbenchPageProps> = ({
  workspaceId,
  darkMode
}) => {
  const [mode, setMode] = useState<'sql' | 'dax'>('sql');
  const [tables, setTables] = useState<TableSchema[]>([]);
  const [measures, setMeasures] = useState<CalculatedMeasure[]>([]);
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [schemaOpen, setSchemaOpen] = useState(true);

  const [sqlCode, setSqlCode] = useState<string>(
    () => localStorage.getItem(`wtbi_workbench_sql_${workspaceId}`) || ''
  );
  const [daxCode, setDaxCode] = useState<string>(
    () => localStorage.getItem(`wtbi_workbench_dax_${workspaceId}`) || ''
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [compiledSql, setCompiledSql] = useState('');
  const [daxEngine, setDaxEngine] = useState<'deterministic' | 'ai-transpiled' | ''>('');
  const [resultTab, setResultTab] = useState<'grid' | 'chart' | 'history'>('grid');
  const [chartType, setChartType] = useState<ChartType>('bar');
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const [history, setHistory] = useState<HistoryEntry[]>(() => {
    try {
      const saved = localStorage.getItem(`wtbi_workbench_hist_${workspaceId}`);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setSqlCode(localStorage.getItem(`wtbi_workbench_sql_${workspaceId}`) || '');
    setDaxCode(localStorage.getItem(`wtbi_workbench_dax_${workspaceId}`) || '');
    try {
      const saved = localStorage.getItem(`wtbi_workbench_hist_${workspaceId}`);
      setHistory(saved ? JSON.parse(saved) : []);
    } catch {
      setHistory([]);
    }
    setResult(null);
    setError('');
    setCompiledSql('');

    apiFetch<{ tables: TableSchema[]; measures: CalculatedMeasure[] }>(
      `/api/v1/workspaces/${workspaceId}/model`
    )
      .then((res) => {
        setTables(res.tables || []);
        setMeasures(res.measures || []);
        if (res.tables?.[0]) {
          setExpandedTables({ [res.tables[0].name]: true });
          const first = res.tables[0];
          if (!localStorage.getItem(`wtbi_workbench_sql_${workspaceId}`)) {
            setSqlCode(`SELECT *\nFROM "${first.name}"\nLIMIT 50;`);
          }
          if (!localStorage.getItem(`wtbi_workbench_dax_${workspaceId}`)) {
            const numCol = first.columns.find((c) => c.isMeasure || c.semanticType === 'numeric');
            const catCol = first.columns.find((c) => c.semanticType === 'categorical' || c.semanticType === 'text');
            if (catCol && numCol) {
              setDaxCode(
                `EVALUATE\nSUMMARIZE(\n  ${first.name},\n  ${first.name}[${catCol.name}],\n  "Total ${numCol.name}", SUM(${first.name}[${numCol.name}])\n)\nORDER BY [Total ${numCol.name}] DESC`
              );
            } else {
              setDaxCode(`EVALUATE\n${first.name}`);
            }
          }
        }
      })
      .catch(() => {});
  }, [workspaceId]);

  useEffect(() => {
    localStorage.setItem(`wtbi_workbench_sql_${workspaceId}`, sqlCode);
  }, [workspaceId, sqlCode]);

  useEffect(() => {
    localStorage.setItem(`wtbi_workbench_dax_${workspaceId}`, daxCode);
  }, [workspaceId, daxCode]);

  const pushHistory = (entry: HistoryEntry) => {
    setHistory((prev) => {
      const next = [entry, ...prev].slice(0, 30);
      try {
        localStorage.setItem(`wtbi_workbench_hist_${workspaceId}`, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const activeCode = mode === 'sql' ? sqlCode : daxCode;
  const setActiveCode = (v: string) => (mode === 'sql' ? setSqlCode(v) : setDaxCode(v));

  const insertAtCursor = (snippet: string) => {
    const el = editorRef.current;
    if (!el) {
      setActiveCode(`${activeCode}${snippet}`);
      return;
    }
    const start = el.selectionStart ?? activeCode.length;
    const end = el.selectionEnd ?? activeCode.length;
    const next = activeCode.slice(0, start) + snippet + activeCode.slice(end);
    setActiveCode(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + snippet.length, start + snippet.length);
    });
  };

  const runActiveQuery = async (overrideCode?: string) => {
    const code = (overrideCode ?? activeCode).trim();
    if (!code) return;
    setBusy(true);
    setError('');
    setStatusMsg('');
    try {
      if (mode === 'sql') {
        const res = await apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/query/sql`, {
          method: 'POST',
          body: JSON.stringify({ sql: code })
        });
        setResult(res);
        setCompiledSql('');
        setDaxEngine('');
        setResultTab('grid');
        pushHistory({
          id: `h_${Date.now()}`,
          mode: 'sql',
          code,
          rowCount: res.rowCount,
          executionMs: res.executionMs,
          timestamp: new Date().toLocaleTimeString()
        });
      } else {
        const res = await apiFetch<DaxApiResp>(`/api/v1/workspaces/${workspaceId}/query/dax`, {
          method: 'POST',
          body: JSON.stringify({ dax: code })
        });
        setResult(res.result);
        setCompiledSql(res.compiledSql);
        setDaxEngine(res.engine);
        setResultTab('grid');
        pushHistory({
          id: `h_${Date.now()}`,
          mode: 'dax',
          code,
          compiledSql: res.compiledSql,
          rowCount: res.result.rowCount,
          executionMs: res.result.executionMs,
          timestamp: new Date().toLocaleTimeString()
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const generateWithAI = async () => {
    if (!aiPrompt.trim()) return;
    setAiBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ sql: string }>('/api/v1/ai/sql-generate', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, prompt: aiPrompt.trim() })
      });
      setMode('sql');
      setSqlCode(res.sql);
      setAiPrompt('');
      setStatusMsg('Generated DuckDB SQL from your prompt — press Run (Ctrl+Enter) to verify.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiBusy(false);
    }
  };

  const debugSqlWithAI = async () => {
    if (!error || mode !== 'sql') return;
    setAiBusy(true);
    try {
      const res = await apiFetch<{ fixedSql: string; explanation: string }>('/api/v1/ai/sql-debug', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, sql: sqlCode, error })
      });
      setSqlCode(res.fixedSql);
      setError('');
      setStatusMsg(`WonderBot fixed SQL: ${res.explanation}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiBusy(false);
    }
  };

  const saveResultAsQuestion = async () => {
    if (!result) return;
    const finalSql = mode === 'sql' ? sqlCode.trim() : compiledSql;
    if (!finalSql) return;
    const name = await swalPrompt('Save Verified Query', {
      defaultValue: mode === 'dax' ? 'DAX Verified Query' : 'SQL Verified Query',
      confirmText: 'Save Question'
    });
    if (!name?.trim()) return;
    await apiFetch(`/api/v1/workspaces/${workspaceId}/questions`, {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        description: mode === 'dax' ? `DAX: ${daxCode.slice(0, 200)}` : 'Verified in SQL Workbench',
        collectionName: 'SQL & DAX Studio',
        mode: 'sql',
        sql: finalSql,
        chartConfig: {
          chartType: resultTab === 'chart' ? chartType : 'table',
          title: name.trim(),
          yFields: [],
          palette: 'powerbi',
          numberFormat: 'number'
        }
      })
    });
    setStatusMsg(`Saved "${name.trim()}" to your Questions library!`);
  };

  // Dynamic 1-click templates built from the workspace's real tables & columns
  const templates = useMemo(() => {
    const t = tables[0];
    if (!t) return [];
    const numCol = t.columns.find((c) => c.isMeasure || c.semanticType === 'numeric')?.name || t.columns[0]?.name || 'id';
    const catCol = t.columns.find((c) => c.semanticType === 'categorical' || c.semanticType === 'text')?.name || t.columns[0]?.name || 'name';
    const sampleVal = String(t.columns.find((c) => c.name === catCol)?.sampleValues?.[0] ?? 'Value');

    if (mode === 'sql') {
      return [
        { label: 'Preview 50 Rows', code: `SELECT *\nFROM "${t.name}"\nLIMIT 50;` },
        {
          label: 'Group By + Totals',
          code: `SELECT "${catCol}",\n       COUNT(*) AS row_count,\n       ROUND(SUM("${numCol}"), 2) AS total_${numCol}\nFROM "${t.name}"\nGROUP BY 1\nORDER BY 3 DESC\nLIMIT 25;`
        },
        {
          label: 'Row Count & Null Check',
          code: `SELECT COUNT(*) AS total_rows,\n       COUNT("${catCol}") AS non_null_${catCol},\n       COUNT(*) - COUNT("${catCol}") AS null_${catCol}\nFROM "${t.name}";`
        }
      ];
    }

    return [
      { label: 'SUM Measure', code: `Total ${numCol} = SUM(${t.name}[${numCol}])` },
      {
        label: 'CALCULATE + Filter',
        code: `Filtered ${numCol} = CALCULATE(\n  SUM(${t.name}[${numCol}]),\n  ${t.name}[${catCol}] = "${sampleVal}"\n)`
      },
      {
        label: 'DIVIDE % Share',
        code: `Share % = ROUND(\n  DIVIDE(\n    CALCULATE(SUM(${t.name}[${numCol}]), ${t.name}[${catCol}] = "${sampleVal}"),\n    SUM(${t.name}[${numCol}]),\n    0\n  ) * 100,\n  2\n)`
      },
      {
        label: 'EVALUATE SUMMARIZE',
        code: `EVALUATE\nSUMMARIZE(\n  ${t.name},\n  ${t.name}[${catCol}],\n  "Total ${numCol}", SUM(${t.name}[${numCol}]),\n  "Row Count", COUNTROWS(${t.name})\n)\nORDER BY [Total ${numCol}] DESC`
      },
      {
        label: 'EVALUATE TOPN(10)',
        code: `EVALUATE\nTOPN(\n  10,\n  SUMMARIZE(${t.name}, ${t.name}[${catCol}], "Total", SUM(${t.name}[${numCol}])),\n  [Total],\n  DESC\n)`
      }
    ];
  }, [tables, mode]);

  return (
    <div className="space-y-4">
      {/* Top Studio Header */}
      <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-4 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setSchemaOpen((v) => !v)}
            title={schemaOpen ? 'Hide Schema Explorer' : 'Show Schema Explorer'}
            className="p-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 hover:border-[#509EE3] text-[#4C5773] dark:text-slate-300 cursor-pointer"
          >
            {schemaOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
          </button>
          <div>
            <h1 className="text-base md:text-lg font-extrabold tracking-tight flex items-center gap-2 text-[#22242B] dark:text-white">
              <Terminal className="w-5 h-5 text-[#509EE3]" /> SQL &amp; DAX Query Workbench
            </h1>
            <p className="text-xs text-[#696E7B] dark:text-slate-400">
              Write, test, and verify exact DuckDB SQL (SSMS-style) and Power BI DAX queries/measures side-by-side against your live workspace data.
            </p>
          </div>
        </div>

        {/* SQL vs DAX Segmented Mode Switch */}
        <div className="inline-flex rounded-xl p-1 bg-[#F0F4F8] dark:bg-slate-950 border border-[#E2E8F0] dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              setMode('sql');
              setError('');
            }}
            className={`px-4 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition cursor-pointer ${
              mode === 'sql'
                ? 'bg-[#509EE3] text-white shadow-2xs'
                : 'text-[#696E7B] dark:text-slate-400 hover:text-[#22242B] dark:hover:text-white'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" /> SQL Server / DuckDB
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('dax');
              setError('');
            }}
            className={`px-4 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition cursor-pointer ${
              mode === 'dax'
                ? 'bg-[#F59E0B] text-white shadow-2xs'
                : 'text-[#696E7B] dark:text-slate-400 hover:text-[#22242B] dark:hover:text-white'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" /> Power BI DAX
          </button>
        </div>
      </div>

      {/* Main Split Workbench */}
      <div className="flex flex-col lg:flex-row gap-4 items-start">
        {/* Left Schema Explorer Tree */}
        {schemaOpen && (
          <aside className="w-full lg:w-68 shrink-0 rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 max-h-[760px] overflow-y-auto shadow-2xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#696E7B] flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-[#509EE3]" /> Tables ({tables.length})
              </span>
              <span className="text-[10px] text-slate-400">Click to insert</span>
            </div>

            {tables.length === 0 ? (
              <div className="text-xs text-slate-400 py-4">Upload CSV/Excel files in Data Hub first.</div>
            ) : (
              <div className="space-y-1.5">
                {tables.map((t) => {
                  const open = Boolean(expandedTables[t.name]);
                  return (
                    <div key={t.name} className="rounded-xl border border-[#F0F3F6] dark:border-slate-800 overflow-hidden">
                      <div className="flex items-center justify-between px-2.5 py-2 bg-[#F9FBFC] dark:bg-slate-950/70">
                        <button
                          type="button"
                          onClick={() => setExpandedTables((prev) => ({ ...prev, [t.name]: !open }))}
                          className="flex items-start gap-1.5 text-xs font-bold text-[#22242B] dark:text-slate-100 cursor-pointer flex-1 min-w-0 text-left leading-snug"
                        >
                          {open ? <ChevronDown className="w-3.5 h-3.5 shrink-0 text-[#509EE3]" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-400" />}
                          <FullName name={t.name} />
                        </button>
                        <button
                          type="button"
                          title={`Preview ${t.name}`}
                          onClick={() => {
                            const q = mode === 'sql' ? `SELECT * FROM "${t.name}" LIMIT 50;` : `EVALUATE\n${t.name}`;
                            setActiveCode(q);
                            runActiveQuery(q);
                          }}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3] font-bold hover:bg-[#509EE3] hover:text-white cursor-pointer shrink-0 ml-1"
                        >
                          {t.rowCount.toLocaleString()}
                        </button>
                      </div>
                      {open && (
                        <div className="px-2 py-1.5 space-y-0.5 bg-white dark:bg-slate-900">
                          {t.columns.map((c) => (
                            <button
                              key={c.name}
                              type="button"
                              onClick={() =>
                                insertAtCursor(mode === 'sql' ? `"${c.name}"` : `${t.name}[${c.name}]`)
                              }
                              className="w-full px-2 py-1 rounded-lg hover:bg-[#EEF6FC] dark:hover:bg-slate-800 flex items-start justify-between gap-1 text-[11px] cursor-pointer text-left"
                            >
                              <FullName name={c.name} className="font-mono text-[#22242B] dark:text-slate-200" />
                              <span className="text-[9.5px] text-slate-400 uppercase shrink-0 ml-1">{c.type.slice(0, 7)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {measures.length > 0 && (
              <div className="pt-3 border-t border-[#E8EDF3] dark:border-slate-800 space-y-1.5">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#696E7B] flex items-center gap-1.5">
                  <Calculator className="w-3.5 h-3.5 text-[#88BF4D]" /> Saved Measures ({measures.length})
                </div>
                {measures.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => insertAtCursor(m.expression)}
                    title={m.expression}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 hover:border-[#509EE3] text-[11px] cursor-pointer"
                  >
                    <div className="font-bold text-[#22242B] dark:text-emerald-400 truncate">{m.name}</div>
                    <div className="font-mono text-[10px] text-slate-400 truncate">{m.expression}</div>
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}

        {/* Right Editor + Results Stack */}
        <div className="flex-1 min-w-0 space-y-4">
          {/* Code Editor Card */}
          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 shadow-2xs">
            {/* Templates & AI SQL Helper */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-[#696E7B] mr-1">
                  {mode === 'sql' ? 'SQL Templates:' : 'DAX Templates:'}
                </span>
                {templates.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => setActiveCode(tpl.code)}
                    className="px-2.5 py-1 rounded-lg bg-[#F5F7FA] dark:bg-slate-800 hover:bg-[#EEF6FC] dark:hover:bg-sky-500/20 text-[11px] font-semibold text-[#4C5773] dark:text-slate-200 hover:text-[#509EE3] cursor-pointer transition"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                {result && (
                  <button
                    type="button"
                    onClick={saveResultAsQuestion}
                    className="px-3 py-1.5 rounded-xl border border-[#D8E0EA] dark:border-slate-700 hover:border-[#509EE3] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5 text-[#509EE3]" /> Save Query
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => runActiveQuery()}
                  disabled={busy || !activeCode.trim()}
                  className={`px-4 py-1.5 rounded-xl text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-45 ${
                    mode === 'sql' ? 'bg-[#509EE3] hover:bg-[#3d8bd0]' : 'bg-[#F59E0B] hover:bg-[#d97706]'
                  }`}
                >
                  <Play className="w-3.5 h-3.5 fill-current" /> {busy ? 'Running...' : `Run ${mode.toUpperCase()} (Ctrl+Enter)`}
                </button>
              </div>
            </div>

            {/* Plain-English AI SQL Generator Bar (in SQL mode) */}
            {mode === 'sql' && (
              <div className="flex items-center gap-2">
                <input
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  onKeyDown={(e) => isPlainEnter(e) && !aiBusy && aiPrompt.trim() && generateWithAI()}
                  placeholder="Describe a query in plain English to generate DuckDB SQL (e.g. 'Top 10 states by total seats won')..."
                  className="flex-1 px-3 py-1.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-xs focus:outline-none focus:border-[#509EE3]"
                />
                <button
                  type="button"
                  disabled={aiBusy || !aiPrompt.trim()}
                  onClick={generateWithAI}
                  className="px-3 py-1.5 rounded-xl bg-[#88BF4D] hover:bg-[#76ad3c] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  <Sparkles className="w-3.5 h-3.5" /> {aiBusy ? 'Writing...' : 'Generate SQL'}
                </button>
              </div>
            )}

            {/* Spacious Monospace Code Editor */}
            <textarea
              ref={editorRef}
              value={activeCode}
              onChange={(e) => setActiveCode(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  runActiveQuery();
                }
              }}
              spellCheck={false}
              rows={9}
              placeholder={
                mode === 'sql'
                  ? 'Write any DuckDB / ANSI SQL SELECT query here (Ctrl+Enter to run)...'
                  : 'Write any Power BI DAX query (EVALUATE SUMMARIZE(...), EVALUATE TOPN(...), EVALUATE FILTER(...)) or DAX Measure (SUM, CALCULATE, DIVIDE, COUNTROWS, DISTINCTCOUNT)...'
              }
              className="w-full min-h-[210px] p-4 rounded-xl bg-[#0F172A] text-[#E2E8F0] font-mono text-[13px] leading-relaxed border border-slate-700 focus:outline-none focus:border-[#509EE3] resize-y"
            />

            {/* Compiled DuckDB SQL verification strip for DAX mode */}
            {mode === 'dax' && compiledSql && (
              <div className="rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-[#509EE3] inline-flex items-center gap-1.5">
                    <Code2 className="w-3.5 h-3.5" /> Compiled DuckDB SQL ({daxEngine === 'deterministic' ? 'Native DAX Engine' : 'AI DAX Compiler'})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(compiledSql);
                      setCopiedSql(true);
                      setTimeout(() => setCopiedSql(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 text-slate-400 hover:text-[#509EE3] cursor-pointer"
                  >
                    {copiedSql ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedSql ? 'Copied' : 'Copy SQL'}
                  </button>
                </div>
                <pre className="text-[11.5px] font-mono text-[#334155] dark:text-sky-300 overflow-x-auto whitespace-pre-wrap">
                  {compiledSql}
                </pre>
              </div>
            )}

            {statusMsg && (
              <div className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
                {statusMsg}
              </div>
            )}

            {error && (
              <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-600 dark:text-rose-300 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono break-all">{error}</span>
                {mode === 'sql' && (
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={debugSqlWithAI}
                    className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" /> Fix SQL with WonderBot
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Spacious Output / Results Pane */}
          <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F0F3F6] dark:border-slate-800 pb-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setResultTab('grid')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                    resultTab === 'grid'
                      ? 'bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                      : 'text-[#696E7B] dark:text-slate-400'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" /> Results Grid {result ? `(${result.rowCount.toLocaleString()})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setResultTab('chart')}
                  disabled={!result}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 ${
                    resultTab === 'chart'
                      ? 'bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                      : 'text-[#696E7B] dark:text-slate-400'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" /> Visual Preview
                </button>
                <button
                  type="button"
                  onClick={() => setResultTab('history')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                    resultTab === 'history'
                      ? 'bg-[#EEF6FC] dark:bg-sky-500/15 text-[#509EE3]'
                      : 'text-[#696E7B] dark:text-slate-400'
                  }`}
                >
                  <History className="w-3.5 h-3.5" /> Query History ({history.length})
                </button>
              </div>

              <div className="flex items-center gap-2 text-xs text-[#696E7B] dark:text-slate-400">
                {resultTab === 'chart' && result && (
                  <select
                    value={chartType}
                    onChange={(e) => setChartType(e.target.value as ChartType)}
                    className="px-2 py-1 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700 text-xs text-[#22242B] dark:text-white"
                  >
                    {CHART_TYPES.map((ct) => (
                      <option key={ct} value={ct}>
                        {ct}
                      </option>
                    ))}
                  </select>
                )}
                {result && (
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                    ✓ {result.rowCount.toLocaleString()} rows · {result.executionMs}ms
                  </span>
                )}
              </div>
            </div>

            {resultTab === 'history' ? (
              history.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">No queries executed yet.</div>
              ) : (
                <div className="space-y-2 max-h-96 overflow-y-auto">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setHistory([]);
                        localStorage.removeItem(`wtbi_workbench_hist_${workspaceId}`);
                      }}
                      className="text-[11px] text-rose-500 hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" /> Clear History
                    </button>
                  </div>
                  {history.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => {
                        setMode(h.mode);
                        if (h.mode === 'sql') setSqlCode(h.code);
                        else setDaxCode(h.code);
                      }}
                      className="w-full text-left p-3 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 hover:border-[#509EE3] space-y-1 cursor-pointer"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          className={`px-2 py-0.5 rounded-full font-extrabold uppercase text-[9.5px] ${
                            h.mode === 'dax'
                              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                              : 'bg-sky-500/15 text-[#509EE3]'
                          }`}
                        >
                          {h.mode}
                        </span>
                        <span className="text-slate-400">
                          {h.rowCount} rows · {h.executionMs}ms · {h.timestamp}
                        </span>
                      </div>
                      <pre className="text-[11.5px] font-mono text-[#22242B] dark:text-slate-200 truncate">{h.code}</pre>
                    </button>
                  ))}
                </div>
              )
            ) : !result ? (
              <div className="py-12 text-center text-xs text-slate-400">
                Write a {mode.toUpperCase()} query above (or pick a 1-click template) and press <strong>Run (Ctrl+Enter)</strong> to verify exact results.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400 font-semibold">
                    {result.rowCount.toLocaleString()} row(s) · {result.executionMs}ms
                  </span>
                  <QueryExportShareBar
                    workspaceId={workspaceId}
                    title={mode === 'dax' ? 'DAX Query Report' : 'SQL Query Report'}
                    sql={result.sql || sqlCode}
                    tableSql={mode === 'dax' ? compiledSql || result.sql || '' : sqlCode}
                    onTableSaved={(name) => {
                      apiFetch<{ tables: TableSchema[]; measures: CalculatedMeasure[] }>(`/api/v1/workspaces/${workspaceId}/model`)
                        .then((res) => {
                          setTables(res.tables || []);
                          setMeasures(res.measures || []);
                          setExpandedTables((prev) => ({ ...prev, [name]: true }));
                        })
                        .catch(() => undefined);
                    }}
                    result={result}
                    chartConfig={{
                      chartType: resultTab === 'grid' ? 'table' : chartType,
                      title: mode === 'dax' ? 'DAX Verification Result' : 'SQL Verification Result',
                      yFields: [],
                      palette: 'powerbi',
                      numberFormat: 'number',
                      inCellDataBars: true
                    }}
                  />
                </div>
                <VisualRenderer
                  config={{
                    chartType: resultTab === 'grid' ? 'table' : chartType,
                    title: mode === 'dax' ? 'DAX Verification Result' : 'SQL Verification Result',
                    yFields: [],
                    palette: 'powerbi',
                    numberFormat: 'number',
                    inCellDataBars: true
                  }}
                  rows={result.rows}
                  columns={result.columns}
                  darkMode={darkMode}
                  height="auto"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
