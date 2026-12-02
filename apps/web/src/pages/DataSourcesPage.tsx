import React, { useEffect, useState } from 'react';
import {
  UploadCloud,
  Database,
  Sparkles,
  Trash2,
  CheckCircle2,
  Wand2,
  Layers,
  Zap,
  Table as TableIcon,
  Plus,
  RefreshCw,
  Merge,
  Cloud,
  Play
} from 'lucide-react';
import type { TableSchema, CleaningSuggestion, QueryResult, PrepStep, CloudConnectorSource, CloudConnectorKind } from '@wondertech/shared';
import { apiFetch } from '../api';

interface DataSourcesPageProps {
  workspaceId: string;
}

export const DataSourcesPage: React.FC<DataSourcesPageProps> = ({ workspaceId }) => {
  const [tables, setTables] = useState<TableSchema[]>([]);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [preview, setPreview] = useState<QueryResult | null>(null);
  const [suggestions, setSuggestions] = useState<CleaningSuggestion[]>([]);
  const [uploadMode, setUploadMode] = useState<'separate' | 'append'>('separate');
  const [appendTargetName, setAppendTargetName] = useState('merged_dataset');
  const [uploading, setUploading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [tab, setTab] = useState<'files' | 'prep' | 'cloud' | 'external' | 'benchmark'>('files');
  const [prepSteps, setPrepSteps] = useState<PrepStep[]>([]);
  const [cloudSources, setCloudSources] = useState<CloudConnectorSource[]>([]);
  const [cloudForm, setCloudForm] = useState({
    name: 'Monthly Google Sheet',
    kind: 'google_sheets' as CloudConnectorKind,
    url: '',
    tableName: 'cloud_sheet',
    authHeader: ''
  });
  const [cloudBusy, setCloudBusy] = useState(false);

  // External DB form
  const [extForm, setExtForm] = useState({
    name: 'Client Postgres',
    type: 'postgres' as 'postgres' | 'mysql' | 'sqlite',
    host: 'localhost',
    port: 5432,
    database: '',
    username: '',
    password: ''
  });
  const [extTables, setExtTables] = useState<string[]>([]);
  const [selectedExtTables, setSelectedExtTables] = useState<string[]>([]);

  // Power Query Merge / Calculated Column
  const [calcCol, setCalcCol] = useState({ newColumn: 'profit_margin_pct', expression: 'ROUND(100.0 * profit / NULLIF(revenue, 0), 2)' });
  const [mergeCfg, setMergeCfg] = useState({ leftTable: '', rightTable: '', leftKey: '', rightKey: '', joinType: 'LEFT' as 'LEFT' | 'INNER' | 'FULL', outputTable: 'joined_master' });
  const [appendTables, setAppendTables] = useState<string[]>([]);
  const [appendOutputName, setAppendOutputName] = useState('appended_master');
  const [customPrepSql, setCustomPrepSql] = useState('');
  const [benchRows, setBenchRows] = useState(1000000);
  const [benchBusy, setBenchBusy] = useState(false);

  const loadAll = async () => {
    const t = await apiFetch<TableSchema[]>(`/api/v1/workspaces/${workspaceId}/tables`);
    setTables(t);
    if (t.length > 0 && (!selectedTable || !t.some((x) => x.name === selectedTable))) {
      setSelectedTable(t[0].name);
    }
    const sug = await apiFetch<CleaningSuggestion[]>(`/api/v1/workspaces/${workspaceId}/cleaning-suggestions`);
    setSuggestions(sug);
    apiFetch<PrepStep[]>(`/api/v1/workspaces/${workspaceId}/prep/steps`).then(setPrepSteps).catch(() => {});
    apiFetch<CloudConnectorSource[]>(`/api/v1/workspaces/${workspaceId}/cloud-sources`).then(setCloudSources).catch(() => {});
  };

  useEffect(() => {
    setTables([]);
    setSelectedTable('');
    setStatusMsg('Profiling tables in DuckDB…');
    loadAll()
      .then(() => setStatusMsg(''))
      .catch((err) => setStatusMsg(`Could not load tables: ${err instanceof Error ? err.message : String(err)}`));
  }, [workspaceId]);

  useEffect(() => {
    if (!selectedTable) {
      setPreview(null);
      return;
    }
    apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(selectedTable)}/preview?limit=60`)
      .then(setPreview)
      .catch((err) => {
        setPreview(null);
        setStatusMsg(`Preview failed: ${err instanceof Error ? err.message : String(err)}`);
      });
  }, [workspaceId, selectedTable, tables.length]);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setStatusMsg(`Ingesting ${fileList.length} file(s) with DuckDB parallel reader...`);
    try {
      const fd = new FormData();
      fd.append('mode', uploadMode);
      if (uploadMode === 'append') fd.append('targetTable', appendTargetName);
      for (const f of Array.from(fileList)) {
        fd.append('files', f);
      }
      const res = await apiFetch<{ tablesCreated: TableSchema[] }>(
        `/api/v1/workspaces/${workspaceId}/upload?mode=${uploadMode}${uploadMode === 'append' ? `&targetTable=${encodeURIComponent(appendTargetName)}` : ''}`,
        { method: 'POST', body: fd }
      );
      setStatusMsg(
        `Loaded ${res.tablesCreated.length} table(s) (${res.tablesCreated.reduce((a, b) => a + b.rowCount, 0).toLocaleString()} total rows) into DuckDB!`
      );
      await loadAll();
      if (res.tablesCreated[0]) setSelectedTable(res.tablesCreated[0].name);
    } catch (err) {
      setStatusMsg(`Upload error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploading(false);
    }
  };

  const applyPrep = async (payload: Record<string, unknown>, label: string) => {
    setStatusMsg(`Running ${label}...`);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/prep`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setStatusMsg(`Applied: ${label}`);
      await loadAll();
    } catch (err) {
      setStatusMsg(`Transform failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runAutoCleanAll = async () => {
    let ok = 0;
    const failed: string[] = [];
    for (const s of suggestions) {
      setStatusMsg(`Cleaning ${ok + failed.length + 1}/${suggestions.length}: ${s.actionDescription}…`);
      try {
        await apiFetch(`/api/v1/workspaces/${workspaceId}/prep`, {
          method: 'POST',
          body: JSON.stringify({ type: 'custom_sql', sql: s.sql })
        });
        ok++;
      } catch (err) {
        failed.push(`${s.actionDescription}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setStatusMsg(
      failed.length
        ? `Cleaned ${ok} issue(s); ${failed.length} failed — ${failed.join(' | ')}`
        : `Auto-cleaned ${ok} data quality issue(s)!`
    );
    await loadAll().catch(() => undefined);
  };

  const testExtDb = async () => {
    setStatusMsg('Testing external database connection...');
    try {
      const res = await apiFetch<{ ok: boolean; tables: string[]; message: string }>(
        `/api/v1/workspaces/${workspaceId}/connections/test`,
        { method: 'POST', body: JSON.stringify(extForm) }
      );
      setExtTables(res.tables);
      setSelectedExtTables(res.tables.slice(0, 5));
      setStatusMsg(res.message);
    } catch (err) {
      setStatusMsg(`Connection failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const importExtDb = async () => {
    setStatusMsg(`Importing ${selectedExtTables.length} table(s) into DuckDB...`);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/connections`, {
        method: 'POST',
        body: JSON.stringify({ ...extForm, importTables: selectedExtTables })
      });
      setStatusMsg(`Imported ${selectedExtTables.length} external table(s) into DuckDB!`);
      await loadAll();
    } catch (err) {
      setStatusMsg(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runMillionRowBenchmark = async () => {
    setBenchBusy(true);
    setStatusMsg(`Generating ${benchRows.toLocaleString()} synthetic columnar rows in DuckDB...`);
    try {
      const res = await apiFetch<{ elapsedMs: number; table: TableSchema }>(
        `/api/v1/workspaces/${workspaceId}/generate-benchmark`,
        { method: 'POST', body: JSON.stringify({ rows: benchRows, tableName: `scale_${Math.round(benchRows / 1000)}k` }) }
      );
      setStatusMsg(`Generated ${res.table.rowCount.toLocaleString()} rows in ${res.elapsedMs}ms inside DuckDB! Ready to query in milliseconds.`);
      await loadAll();
      setSelectedTable(res.table.name);
    } catch (err) {
      setStatusMsg(`Benchmark error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBenchBusy(false);
    }
  };

  const activeSchema = tables.find((t) => t.name === selectedTable);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight">Data Hub &amp; Power Query Prep</h1>
          <p className="text-xs text-slate-400">
            Upload &amp; merge 10+ CSV/Excel/Parquet/JSON files, connect live SQL databases, or clean datasets in DuckDB (10M+ row capable).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(['files', 'prep', 'cloud', 'external', 'benchmark'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                tab === t
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300/70 dark:hover:bg-slate-700'
              }`}
            >
              {t === 'files' && 'Multi-File Upload'}
              {t === 'prep' && `Power Query Prep${prepSteps.length > 0 ? ` (${prepSteps.length})` : ''}`}
              {t === 'cloud' && 'Cloud & SaaS Sync'}
              {t === 'external' && 'Live SQL DBs'}
              {t === 'benchmark' && '10M-Row Engine Test'}
            </button>
          ))}
        </div>
      </div>

      {statusMsg && (
        <div className="px-4 py-2.5 rounded-xl bg-blue-500/10 border border-blue-500/30 text-xs text-blue-300 flex items-center justify-between">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg('')} className="text-slate-400 hover:text-white ml-4 cursor-pointer">✕</button>
        </div>
      )}

      {/* Top Action Panel by Tab */}
      {tab === 'files' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setUploadMode('separate')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  uploadMode === 'separate'
                    ? 'bg-blue-600/20 border-blue-500 text-blue-400'
                    : 'border-slate-700 text-slate-400'
                }`}
              >
                <Layers className="w-3.5 h-3.5 inline mr-1.5" />
                Load Each File as Separate Table (for Relationships)
              </button>
              <button
                onClick={() => setUploadMode('append')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer ${
                  uploadMode === 'append'
                    ? 'bg-emerald-600/20 border-emerald-500 text-emerald-400'
                    : 'border-slate-700 text-slate-400'
                }`}
              >
                <Merge className="w-3.5 h-3.5 inline mr-1.5" />
                Append / Stack 10+ Files into 1 Master Table
              </button>
            </div>
            {uploadMode === 'append' && (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-400">Master Table Name:</span>
                <input
                  value={appendTargetName}
                  onChange={(e) => setAppendTargetName(e.target.value)}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
              </div>
            )}
          </div>

          <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 rounded-xl p-8 cursor-pointer transition bg-slate-50/50 dark:bg-slate-950/40">
            <UploadCloud className="w-10 h-10 text-blue-500 mb-2" />
            <span className="text-sm font-bold">
              {uploading ? 'Ingesting with DuckDB C++ engine...' : 'Drop up to 25 files here — CSV, Excel (.xlsx), Parquet, or JSON'}
            </span>
            <span className="text-xs text-slate-400 mt-1">
              Supports multi-file client deliverables (e.g., 10 monthly spreadsheets) &amp; multi-million row CSV/Parquet files.
            </span>
            <input
              type="file"
              multiple
              accept=".csv,.tsv,.xlsx,.xls,.parquet,.json,.ndjson,.jsonl"
              className="hidden"
              onChange={(e) => handleFiles(e.target.files)}
            />
          </label>
        </div>
      )}

      {tab === 'prep' && (
        <div className="grid md:grid-cols-2 gap-4">
          {/* 1-Click Auto-Clean Audit */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <Wand2 className="w-4 h-4 text-cyan-400" /> Deep Auto Data Quality Audit ({suggestions.length})
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => loadAll().then(() => setStatusMsg('Re-scanned all tables for data quality issues.'))}
                  className="px-2.5 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 hover:border-[#509EE3] text-xs font-semibold cursor-pointer"
                >
                  Re-Scan
                </button>
                {suggestions.length > 0 && (
                  <button
                    type="button"
                    onClick={runAutoCleanAll}
                    className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    Auto-Clean All ({suggestions.length})
                  </button>
                )}
              </div>
            </div>
            {suggestions.length === 0 ? (
              <div className="text-xs text-emerald-500 flex items-center gap-2 py-4">
                <CheckCircle2 className="w-4 h-4" /> All workspace tables passed deep audit (duplicates, NULLs, placeholders, whitespace, currency, dates, messy headers).
              </div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-auto">
                {suggestions.map((s) => (
                  <div key={s.id} className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase ${
                            s.severity === 'high'
                              ? 'bg-rose-500/15 text-rose-500'
                              : s.severity === 'medium'
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                : 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                          }`}
                        >
                          {s.severity}
                        </span>
                        <span>{s.tableName}: {s.issue}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{s.actionDescription}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyPrep({ type: 'custom_sql', sql: s.sql }, s.actionDescription)}
                      className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shrink-0 cursor-pointer"
                    >
                      Fix
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Append / Union Multiple Tables */}
            <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <h4 className="text-xs font-extrabold uppercase text-slate-400">Append / Union Tables (UNION ALL BY NAME)</h4>
              <div className="flex flex-wrap gap-1.5">
                {tables.map((t) => {
                  const checked = appendTables.includes(t.name);
                  return (
                    <label
                      key={t.name}
                      className={`px-2 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5 ${
                        checked
                          ? 'bg-[#EEF6FC] dark:bg-sky-500/15 border-[#509EE3] text-[#2C6FA8] dark:text-sky-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-500'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setAppendTables((prev) =>
                            e.target.checked ? [...prev, t.name] : prev.filter((x) => x !== t.name)
                          )
                        }
                        className="accent-[#509EE3]"
                      />
                      {t.name}
                    </label>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <input
                  value={appendOutputName}
                  onChange={(e) => setAppendOutputName(e.target.value)}
                  placeholder="Output table name"
                  className="flex-1 px-2.5 py-1.5 rounded-lg text-xs bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
                <button
                  type="button"
                  disabled={appendTables.length < 2 || !appendOutputName.trim()}
                  onClick={() =>
                    applyPrep(
                      { type: 'append_tables', tables: appendTables, outputTable: appendOutputName.trim() },
                      `Append ${appendTables.length} tables into ${appendOutputName}`
                    )
                  }
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Append Tables
                </button>
              </div>
            </div>
          </div>

          {/* Calculated Column, Merge Tables & Custom SQL Transform */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold mb-2">Add Calculated Column to &quot;{selectedTable}&quot;</h3>
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={calcCol.newColumn}
                  onChange={(e) => setCalcCol({ ...calcCol, newColumn: e.target.value })}
                  placeholder="Column name"
                  className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
                <input
                  value={calcCol.expression}
                  onChange={(e) => setCalcCol({ ...calcCol, expression: e.target.value })}
                  placeholder="SQL expression"
                  className="col-span-2 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
              </div>
              <button
                type="button"
                disabled={!selectedTable}
                onClick={() => applyPrep({ type: 'calculated_column', table: selectedTable, ...calcCol }, `Add column ${calcCol.newColumn}`)}
                className="mt-2 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 inline mr-1" /> Add Calculated Column
              </button>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-bold mb-2">Merge / Join Two Tables into New Clean Table</h3>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-2 text-xs">
                <select
                  value={mergeCfg.leftTable}
                  onChange={(e) => setMergeCfg({ ...mergeCfg, leftTable: e.target.value })}
                  className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                >
                  <option value="">Left Table...</option>
                  {tables.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
                </select>
                <input
                  value={mergeCfg.leftKey}
                  onChange={(e) => setMergeCfg({ ...mergeCfg, leftKey: e.target.value })}
                  placeholder="Left Key (e.g. customer_id)"
                  className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
                <select
                  value={mergeCfg.joinType}
                  onChange={(e) => setMergeCfg({ ...mergeCfg, joinType: e.target.value as 'LEFT' | 'INNER' | 'FULL' })}
                  className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                >
                  <option value="LEFT">LEFT JOIN</option>
                  <option value="INNER">INNER JOIN</option>
                  <option value="FULL">FULL JOIN</option>
                </select>
                <select
                  value={mergeCfg.rightTable}
                  onChange={(e) => setMergeCfg({ ...mergeCfg, rightTable: e.target.value })}
                  className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                >
                  <option value="">Right Table...</option>
                  {tables.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
                </select>
                <input
                  value={mergeCfg.rightKey}
                  onChange={(e) => setMergeCfg({ ...mergeCfg, rightKey: e.target.value })}
                  placeholder="Right Key"
                  className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
                <input
                  value={mergeCfg.outputTable}
                  onChange={(e) => setMergeCfg({ ...mergeCfg, outputTable: e.target.value })}
                  placeholder="Output Table Name"
                  className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
              </div>
              <button
                type="button"
                disabled={!mergeCfg.leftTable || !mergeCfg.rightTable || !mergeCfg.leftKey || !mergeCfg.rightKey}
                onClick={() => applyPrep({ type: 'merge_tables', ...mergeCfg }, `Merge into ${mergeCfg.outputTable}`)}
                className="mt-2 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
              >
                Materialize Merged Table
              </button>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <h3 className="text-sm font-bold">Custom SQL Transform</h3>
              <textarea
                rows={2}
                value={customPrepSql}
                onChange={(e) => setCustomPrepSql(e.target.value)}
                placeholder={`e.g. CREATE OR REPLACE TABLE "${selectedTable || 'my_table'}" AS SELECT DISTINCT * FROM "${selectedTable || 'my_table'}"`}
                className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <button
                type="button"
                disabled={!customPrepSql.trim()}
                onClick={() => applyPrep({ type: 'custom_sql', sql: customPrepSql.trim() }, 'Custom SQL Transform')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
              >
                Run Custom SQL Transform
              </button>
            </div>
          </div>

          {/* #1. Replayable Power Query Applied Steps Pipeline */}
          <div className="md:col-span-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <Play className="w-4 h-4 text-emerald-500" /> Replayable Applied Steps Pipeline ({prepSteps.length})
                </h3>
                <p className="text-[11px] text-slate-400">
                  Every Power Query transform is saved here. When a client sends next month&apos;s raw CSV/Excel, upload it and click <strong>Replay All Steps</strong> to re-apply all cleaning automatically.
                </p>
              </div>
              {prepSteps.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    setStatusMsg('Replaying all enabled Applied Steps in DuckDB...');
                    const res = await apiFetch<{ total: number; succeeded: number; failed: number }>(
                      `/api/v1/workspaces/${workspaceId}/prep/steps/replay`,
                      { method: 'POST' }
                    );
                    await loadAll();
                    setStatusMsg(`Replayed ${res.succeeded}/${res.total} Applied Steps (${res.failed} failed).`);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Replay All Steps
                </button>
              )}
            </div>
            {prepSteps.length === 0 ? (
              <div className="text-xs text-slate-400 py-2">
                No Applied Steps recorded yet. Run any Rename, Trim, Dedupe, Fill NULL, Calculated Column, or Merge transform above to build your replayable pipeline.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-auto">
                {prepSteps.map((st, idx) => (
                  <div
                    key={st.id}
                    className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs"
                  >
                    <label className="flex items-center gap-2 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={st.enabled}
                        onChange={async (e) => {
                          await apiFetch(`/api/v1/workspaces/${workspaceId}/prep/steps/${st.id}`, {
                            method: 'PUT',
                            body: JSON.stringify({ enabled: e.target.checked })
                          });
                          await loadAll();
                        }}
                        className="accent-blue-600"
                      />
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-500 font-bold">
                        #{idx + 1}
                      </span>
                      <span className={`font-semibold truncate ${st.enabled ? '' : 'line-through opacity-50'}`}>
                        {st.label}
                      </span>
                      {st.lastStatus && (
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
                            st.lastStatus === 'ok'
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : 'bg-rose-500/15 text-rose-500'
                          }`}
                        >
                          {st.lastStatus}
                        </span>
                      )}
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/v1/workspaces/${workspaceId}/prep/steps/${st.id}`, { method: 'DELETE' });
                        await loadAll();
                      }}
                      className="text-slate-400 hover:text-rose-500 cursor-pointer shrink-0"
                      title="Delete step"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* #8. Cloud & SaaS Zero-ETL Connectors */}
      {tab === 'cloud' && (
        <div className="grid md:grid-cols-2 gap-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setCloudBusy(true);
              setStatusMsg(`Syncing ${cloudForm.name} into DuckDB...`);
              try {
                const res = await apiFetch<{ synced: { tableName: string; rowCount: number } }>(
                  `/api/v1/workspaces/${workspaceId}/cloud-sources`,
                  { method: 'POST', body: JSON.stringify(cloudForm) }
                );
                setStatusMsg(`Synced "${res.synced.tableName}" (${res.synced.rowCount.toLocaleString()} rows) into DuckDB!`);
                setCloudForm({ ...cloudForm, url: '' });
                await loadAll();
              } catch (err) {
                setStatusMsg(`Cloud sync failed: ${err instanceof Error ? err.message : String(err)}`);
              } finally {
                setCloudBusy(false);
              }
            }}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Cloud className="w-4 h-4 text-sky-500" /> Connect Cloud / SaaS Data Source (Zero-ETL)
            </h3>
            <p className="text-[11px] text-slate-400">
              Sync live Google Sheets (public or share link), REST API JSON endpoints, hosted CSV URLs, or S3 / Cloudflare R2 Parquet files straight into DuckDB.
            </p>
            <div className="grid sm:grid-cols-2 gap-2">
              <select
                value={cloudForm.kind}
                onChange={(e) => setCloudForm({ ...cloudForm, kind: e.target.value as CloudConnectorKind })}
                className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="google_sheets">Google Sheets URL</option>
                <option value="rest_json">REST API / JSON URL</option>
                <option value="csv_url">Hosted CSV URL</option>
                <option value="s3_parquet">S3 / R2 Parquet URL</option>
              </select>
              <input
                required
                value={cloudForm.tableName}
                onChange={(e) => setCloudForm({ ...cloudForm, tableName: e.target.value })}
                placeholder="Target DuckDB table name"
                className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <input
                required
                value={cloudForm.name}
                onChange={(e) => setCloudForm({ ...cloudForm, name: e.target.value })}
                placeholder="Connection label"
                className="sm:col-span-2 px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              />
              <input
                required
                value={cloudForm.url}
                onChange={(e) => setCloudForm({ ...cloudForm, url: e.target.value })}
                placeholder="https://docs.google.com/spreadsheets/d/... or https://api.example.com/v1/sales"
                className="sm:col-span-2 px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
              />
              <input
                type="password"
                value={cloudForm.authHeader}
                onChange={(e) => setCloudForm({ ...cloudForm, authHeader: e.target.value })}
                placeholder="Optional Authorization header (e.g. Bearer sk_...)"
                className="sm:col-span-2 px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={cloudBusy}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Cloud className="w-4 h-4" /> {cloudBusy ? 'Syncing...' : 'Connect & Sync Now'}
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold">Saved Cloud Sources ({cloudSources.length})</h3>
            {cloudSources.length === 0 ? (
              <div className="text-slate-400 py-6 text-center">No cloud sources connected yet.</div>
            ) : (
              <div className="space-y-2">
                {cloudSources.map((src) => (
                  <div
                    key={src.id}
                    className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-bold truncate">
                        {src.name}{' '}
                        <span className="ml-1 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-500 text-[10px] uppercase">
                          {src.kind.replace('_', ' ')}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        Table: <strong>{src.tableName}</strong> · {(src.rowCount ?? 0).toLocaleString()} rows
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          setStatusMsg(`Re-syncing "${src.name}"...`);
                          const res = await apiFetch<{ synced: { rowCount: number } }>(
                            `/api/v1/workspaces/${workspaceId}/cloud-sources/${src.id}/sync`,
                            { method: 'POST' }
                          );
                          await loadAll();
                          setStatusMsg(`Re-synced "${src.name}" (${res.synced.rowCount.toLocaleString()} rows).`);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer inline-flex items-center gap-1"
                      >
                        <RefreshCw className="w-3 h-3" /> Sync
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/v1/workspaces/${workspaceId}/cloud-sources/${src.id}`, { method: 'DELETE' });
                          await loadAll();
                        }}
                        className="p-1 text-slate-400 hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'external' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-4">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Database className="w-4 h-4 text-blue-400" /> Connect Live External Database (PostgreSQL / MySQL / SQLite)
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <input
              value={extForm.name}
              onChange={(e) => setExtForm({ ...extForm, name: e.target.value })}
              placeholder="Connection Name"
              className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            />
            <select
              value={extForm.type}
              onChange={(e) => setExtForm({ ...extForm, type: e.target.value as 'postgres' | 'mysql' | 'sqlite', port: e.target.value === 'mysql' ? 3306 : 5432 })}
              className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            >
              <option value="postgres">PostgreSQL</option>
              <option value="mysql">MySQL / MariaDB</option>
              <option value="sqlite">Local SQLite File (.db)</option>
            </select>
            {extForm.type !== 'sqlite' && (
              <>
                <input
                  value={extForm.host}
                  onChange={(e) => setExtForm({ ...extForm, host: e.target.value })}
                  placeholder="Host (localhost)"
                  className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
                <input
                  type="number"
                  value={extForm.port}
                  onChange={(e) => setExtForm({ ...extForm, port: Number(e.target.value) })}
                  placeholder="Port"
                  className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
              </>
            )}
            <input
              value={extForm.database}
              onChange={(e) => setExtForm({ ...extForm, database: e.target.value })}
              placeholder={extForm.type === 'sqlite' ? 'C:\\path\\to\\file.db' : 'Database Name'}
              className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            />
            {extForm.type !== 'sqlite' && (
              <>
                <input
                  value={extForm.username}
                  onChange={(e) => setExtForm({ ...extForm, username: e.target.value })}
                  placeholder="Username"
                  className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
                <input
                  type="password"
                  value={extForm.password}
                  onChange={(e) => setExtForm({ ...extForm, password: e.target.value })}
                  placeholder="Password"
                  className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                />
              </>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button onClick={testExtDb} className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer">
              Test Connection &amp; List Tables
            </button>
            {extTables.length > 0 && (
              <button onClick={importExtDb} className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer">
                Sync {selectedExtTables.length} Selected Table(s) into DuckDB
              </button>
            )}
          </div>
          {extTables.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {extTables.map((t) => {
                const active = selectedExtTables.includes(t);
                return (
                  <button
                    key={t}
                    onClick={() =>
                      setSelectedExtTables(active ? selectedExtTables.filter((x) => x !== t) : [...selectedExtTables, t])
                    }
                    className={`px-2.5 py-1 rounded-full text-xs border cursor-pointer ${
                      active ? 'bg-blue-600 text-white border-blue-500' : 'border-slate-700 text-slate-400'
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'benchmark' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" /> DuckDB Multi-Million Row Engine Stress Test
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Generate 1M, 5M, or 10M synthetic columnar rows directly on your Windows laptop to verify millisecond aggregations!
            </p>
          </div>
          <div className="flex items-center gap-3">
            <select
              value={benchRows}
              onChange={(e) => setBenchRows(Number(e.target.value))}
              className="px-3 py-2 rounded-lg text-xs bg-slate-100 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            >
              <option value={100000}>100,000 rows</option>
              <option value={1000000}>1,000,000 rows (1M)</option>
              <option value={5000000}>5,000,000 rows (5M)</option>
              <option value={10000000}>10,000,000 rows (10M)</option>
            </select>
            <button
              disabled={benchBusy}
              onClick={runMillionRowBenchmark}
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50"
            >
              {benchBusy ? 'Generating in DuckDB...' : 'Generate Benchmark Table'}
            </button>
          </div>
        </div>
      )}

      {/* Workspace Tables & Column Profiler + Preview */}
      <div className="grid lg:grid-cols-12 gap-5">
        <div className="lg:col-span-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              DuckDB Tables ({tables.length})
            </h3>
            <button onClick={loadAll} className="text-slate-400 hover:text-blue-400 cursor-pointer">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-1.5">
            {tables.map((t) => (
              <div
                key={t.name}
                onClick={() => setSelectedTable(t.name)}
                className={`p-2.5 rounded-xl border cursor-pointer transition flex items-center justify-between ${
                  selectedTable === t.name
                    ? 'bg-blue-600/15 border-blue-500/60 text-blue-300'
                    : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate flex items-center gap-1.5">
                    <TableIcon className="w-3.5 h-3.5 text-blue-400 shrink-0" /> {t.name}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {t.rowCount.toLocaleString()} rows • {t.columns.length} cols
                  </div>
                </div>
                <button
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (!confirm(`Delete table "${t.name}"?`)) return;
                    await apiFetch(`/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(t.name)}`, { method: 'DELETE' });
                    await loadAll();
                  }}
                  className="text-slate-500 hover:text-rose-400 p-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-9 space-y-4">
          {activeSchema ? (
            <>
              {/* Column Statistical Profiles */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-blue-400" />
                    Schema &amp; Quality Profile: <span className="text-blue-400">{activeSchema.name}</span>
                    <span className="text-xs font-normal text-slate-400">({activeSchema.rowCount.toLocaleString()} rows)</span>
                  </h3>
                  <button
                    onClick={() => applyPrep({ type: 'dedupe', table: activeSchema.name }, `Deduplicate ${activeSchema.name}`)}
                    className="text-xs px-2.5 py-1 rounded-lg border border-[#D8E0EA] dark:border-slate-700 hover:border-[#509EE3] text-[#4C5773] dark:text-slate-300 cursor-pointer"
                  >
                    Remove Duplicates
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2 pr-3">Column</th>
                        <th className="py-2 pr-3">DuckDB Type</th>
                        <th className="py-2 pr-3">Semantic</th>
                        <th className="py-2 pr-3">Distinct</th>
                        <th className="py-2 pr-3">Null %</th>
                        <th className="py-2 pr-3">Min / Max</th>
                        <th className="py-2">Quick Prep</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                      {activeSchema.columns.map((c) => (
                        <tr key={c.name}>
                          <td className="py-2 pr-3 font-mono font-semibold">{c.name}</td>
                          <td className="py-2 pr-3 text-slate-400">{c.type}</td>
                          <td className="py-2 pr-3">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EEF6FC] dark:bg-slate-800 text-[#509EE3] dark:text-cyan-300">
                              {c.isMeasure ? 'measure' : c.semanticType}
                            </span>
                          </td>
                          <td className="py-2 pr-3">{c.distinctCount.toLocaleString()}</td>
                          <td className="py-2 pr-3">{c.nullPercent}%</td>
                          <td className="py-2 pr-3 text-slate-400 max-w-[180px] truncate">
                            {c.min !== null && c.min !== undefined ? `${c.min} → ${c.max}` : '—'}
                          </td>
                          <td className="py-2 space-x-1 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                const newName = prompt(`Rename column "${c.name}" to:`, c.name);
                                if (newName && newName.trim() && newName.trim() !== c.name) {
                                  applyPrep({ type: 'rename_column', table: activeSchema.name, column: c.name, newName: newName.trim() }, `Rename ${c.name} → ${newName.trim()}`);
                                }
                              }}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-[#509EE3] hover:text-white text-[10px] cursor-pointer"
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const fillValue = prompt(`Replace NULLs in "${c.name}" with:`, c.isMeasure ? '0' : 'Unknown');
                                if (fillValue !== null) {
                                  applyPrep({ type: 'fill_null', table: activeSchema.name, column: c.name, fillValue }, `Fill NULLs in ${c.name}`);
                                }
                              }}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-[#509EE3] hover:text-white text-[10px] cursor-pointer"
                            >
                              Fill NULL
                            </button>
                            <button
                              type="button"
                              onClick={() => applyPrep({ type: 'cast_numeric', table: activeSchema.name, column: c.name }, `Cast ${c.name} to number`)}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-[#509EE3] hover:text-white text-[10px] cursor-pointer"
                            >
                              → Num
                            </button>
                            <button
                              type="button"
                              onClick={() => applyPrep({ type: 'cast_date', table: activeSchema.name, column: c.name }, `Cast ${c.name} to date`)}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-[#509EE3] hover:text-white text-[10px] cursor-pointer"
                            >
                              → Date
                            </button>
                            <button
                              type="button"
                              onClick={() => applyPrep({ type: 'trim', table: activeSchema.name, column: c.name }, `Trim ${c.name}`)}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-[#509EE3] hover:text-white text-[10px] cursor-pointer"
                            >
                              Trim
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (confirm(`Drop column "${c.name}" from "${activeSchema.name}"?`)) {
                                  applyPrep({ type: 'drop_column', table: activeSchema.name, column: c.name }, `Drop ${c.name}`);
                                }
                              }}
                              className="px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400 hover:bg-rose-500 hover:text-white text-[10px] cursor-pointer"
                            >
                              Drop
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Live Row Preview */}
              {preview && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-4">
                  <div className="text-xs font-bold text-slate-400 mb-2">
                    Live Data Preview (first {preview.rowCount} rows • {preview.executionMs}ms)
                  </div>
                  <div className="overflow-auto max-h-64 rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-100 dark:bg-slate-800 sticky top-0">
                        <tr>
                          {preview.columns.map((col) => (
                            <th key={col.name} className="px-3 py-2 font-semibold whitespace-nowrap">{col.name}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/50">
                        {preview.rows.map((r, i) => (
                          <tr key={i}>
                            {preview.columns.map((col) => (
                              <td key={col.name} className="px-3 py-1.5 whitespace-nowrap">
                                {String(r[col.name] ?? '—')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-700 p-12 text-center text-sm text-slate-400">
              Upload one or more CSV / Excel / Parquet files above to inspect their schema and preview rows.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
