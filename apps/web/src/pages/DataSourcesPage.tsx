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
  Play,
  ArrowUpDown,
  Filter,
  Copy,
  Calculator,
  Edit3,
  FileText,
  ChevronDown,
  X,
  Scissors,
  Replace,
  Undo2,
  Redo2,
  History,
  Bot,
  GitBranch
} from 'lucide-react';
import type { TableSchema, CleaningSuggestion, QueryResult, PrepStep, CloudConnectorSource, CloudConnectorKind } from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalConfirm, swalPrompt, swalDualPrompt, swalToast } from '../lib/swal';
import { WonderPrepStudio } from '../components/WonderPrepStudio';

interface DataSourcesPageProps {
  workspaceId: string;
}

export const DataSourcesPage: React.FC<DataSourcesPageProps> = ({ workspaceId }) => {
  const [tables, setTables] = useState<TableSchema[]>([]);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [preview, setPreview] = useState<QueryResult | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const [previewPageSize, setPreviewPageSize] = useState(50);
  const [previewJump, setPreviewJump] = useState('');
  const [suggestions, setSuggestions] = useState<CleaningSuggestion[]>([]);
  const [uploadMode, setUploadMode] = useState<'separate' | 'append'>('separate');
  const [appendTargetName, setAppendTargetName] = useState('merged_dataset');
  const [uploading, setUploading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [tab, setTab] = useState<'files' | 'wonderprep' | 'prep' | 'cloud' | 'external' | 'benchmark'>('files');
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

  // Power Query Merge / Calculated Column / Power BI Ribbon & Enter Data
  const [calcCol, setCalcCol] = useState({ newColumn: 'profit_margin_pct', expression: 'ROUND(100.0 * profit / NULLIF(revenue, 0), 2)' });
  const [mergeCfg, setMergeCfg] = useState({ leftTable: '', rightTable: '', leftKey: '', rightKey: '', joinType: 'LEFT' as 'LEFT' | 'INNER' | 'FULL', outputTable: 'joined_master' });
  const [appendTables, setAppendTables] = useState<string[]>([]);
  const [appendOutputName, setAppendOutputName] = useState('appended_master');
  const [customPrepSql, setCustomPrepSql] = useState('');
  const [benchRows, setBenchRows] = useState(1000000);
  const [benchBusy, setBenchBusy] = useState(false);

  // Power BI Enter Data (Paste Table), Column Selection, Column Filter Popover, Group By & Measures
  const [enterDataOpen, setEnterDataOpen] = useState(false);
  const [enterTableName, setEnterTableName] = useState('custom_table');
  const [enterContent, setEnterContent] = useState('region,category,revenue,profit\nNorth America,Technology,125000,42000\nEurope,Furniture,88000,26500\nAsia Pacific,Services,143000,61000');
  const [enterBusy, setEnterBusy] = useState(false);

  const [selectedCol, setSelectedCol] = useState<string>('');
  const [colMenuOpen, setColMenuOpen] = useState<string | null>(null);
  const [colMenuSearch, setColMenuSearch] = useState('');
  const [colMenuSelectedVals, setColMenuSelectedVals] = useState<string[]>([]);

  const [groupByOpen, setGroupByOpen] = useState(false);
  const [groupByCfg, setGroupByCfg] = useState({
    groupCol: '',
    aggCol: '',
    aggFunc: 'SUM' as 'SUM' | 'AVG' | 'COUNT' | 'MIN' | 'MAX' | 'COUNT_DISTINCT',
    outputCol: 'total_metric',
    outputTable: ''
  });

  const [measureOpen, setMeasureOpen] = useState(false);
  const [measureForm, setMeasureForm] = useState({
    name: 'Total Revenue',
    expression: 'SUM(revenue)',
    format: 'number' as 'number' | 'currency' | 'percent',
    description: ''
  });

  // Power BI Multi-Tab Ribbon, Time-Travel Undo/Redo History & AI Automate
  const [ribbonTab, setRibbonTab] = useState<'home' | 'transform' | 'add_column' | 'view' | 'ai'>('home');
  const [showColQuality, setShowColQuality] = useState(true);
  const [monoPreview, setMonoPreview] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);
  const [historyState, setHistoryState] = useState<{
    cursor: number;
    canUndo: boolean;
    canRedo: boolean;
    entries: { id: string; table: string; label: string; timestamp: string }[];
  }>({ cursor: -1, canUndo: false, canRedo: false, entries: [] });
  const [aiSuggestions, setAiSuggestions] = useState<
    { id: string; category: string; table: string; column?: string; title: string; description: string; payload: Record<string, unknown> }[]
  >([]);
  const [aiTransformPrompt, setAiTransformPrompt] = useState('');
  const [aiTransformBusy, setAiTransformBusy] = useState(false);

  // 200M+ Row Zero-Copy Local / Partitioned File Attach (Parquet / CSV / Glob)
  const [bigDataOpen, setBigDataOpen] = useState(false);
  const [bigDataPath, setBigDataPath] = useState('');
  const [bigDataTableName, setBigDataTableName] = useState('');
  const [bigDataMode, setBigDataMode] = useState<'view' | 'materialize'>('view');
  const [bigDataBusy, setBigDataBusy] = useState(false);

  const submitBigDataAttach = async () => {
    if (!bigDataPath.trim()) return;
    setBigDataBusy(true);
    try {
      const res = await apiFetch<{ table: TableSchema; mode: string; elapsedMs: number }>(
        `/api/v1/workspaces/${workspaceId}/data/attach-path`,
        {
          method: 'POST',
          body: JSON.stringify({
            filePath: bigDataPath.trim(),
            tableName: bigDataTableName.trim() || undefined,
            mode: bigDataMode
          })
        }
      );
      setBigDataOpen(false);
      setBigDataPath('');
      setBigDataTableName('');
      await loadAll();
      setSelectedTable(res.table.name);
      const msg = `Attached "${res.table.name}" (${res.table.rowCount.toLocaleString()} rows · ${res.mode === 'view' ? 'Zero-Copy View' : 'DuckDB Table'}) in ${res.elapsedMs}ms`;
      setStatusMsg(msg);
      swalToast(msg, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not attach file path';
      setStatusMsg(msg);
      swalToast(msg, 'error');
    } finally {
      setBigDataBusy(false);
    }
  };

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
    apiFetch<typeof historyState>(`/api/v1/workspaces/${workspaceId}/prep/history`).then(setHistoryState).catch(() => {});
    apiFetch<typeof aiSuggestions>(`/api/v1/workspaces/${workspaceId}/prep/ai-suggestions`).then(setAiSuggestions).catch(() => {});
  };

  const refreshPreviewNow = (tblName: string, page = previewPage, size = previewPageSize) => {
    if (!tblName) return;
    const off = Math.max(0, (page - 1) * size);
    apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(tblName)}/preview?limit=${size}&offset=${off}`)
      .then(setPreview)
      .catch(() => {});
  };

  const handleUndo = async () => {
    try {
      const res = await apiFetch<{ restored: { table: string; label: string }; history: typeof historyState }>(
        `/api/v1/workspaces/${workspaceId}/prep/undo`,
        { method: 'POST' }
      );
      setHistoryState(res.history);
      setStatusMsg(`Undid back to: ${res.restored.label}`);
      swalToast(`Restored: ${res.restored.label}`, 'info');
      await loadAll();
      refreshPreviewNow(res.restored.table || selectedTable);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Nothing to undo', 'warning');
    }
  };

  const handleRedo = async () => {
    try {
      const res = await apiFetch<{ restored: { table: string; label: string }; history: typeof historyState }>(
        `/api/v1/workspaces/${workspaceId}/prep/redo`,
        { method: 'POST' }
      );
      setHistoryState(res.history);
      setStatusMsg(`Redid forward to: ${res.restored.label}`);
      swalToast(`Moved forward to: ${res.restored.label}`, 'info');
      await loadAll();
      refreshPreviewNow(res.restored.table || selectedTable);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Nothing to redo', 'warning');
    }
  };

  const handleRestoreStep = async (index: number) => {
    try {
      const res = await apiFetch<{ restored: { table: string; label: string }; history: typeof historyState }>(
        `/api/v1/workspaces/${workspaceId}/prep/restore`,
        { method: 'POST', body: JSON.stringify({ index }) }
      );
      setHistoryState(res.history);
      setStatusMsg(`Time-traveled to step #${index + 1}: ${res.restored.label}`);
      swalToast(`Restored step: ${res.restored.label}`, 'success');
      await loadAll();
      refreshPreviewNow(res.restored.table || selectedTable);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Restore failed', 'error');
    }
  };

  const runAiTransform = async (overridePrompt?: string) => {
    const p = (overridePrompt ?? aiTransformPrompt).trim();
    if (!p || aiTransformBusy) return;
    setAiTransformBusy(true);
    setStatusMsg(`AI Power Query executing: "${p}"...`);
    try {
      const res = await apiFetch<{ explanation: string; table?: string; history: typeof historyState }>(
        `/api/v1/workspaces/${workspaceId}/prep/ai-transform`,
        { method: 'POST', body: JSON.stringify({ prompt: p, table: selectedTable }) }
      );
      setHistoryState(res.history);
      setAiTransformPrompt('');
      setStatusMsg(res.explanation);
      swalToast(res.explanation, 'success');
      await loadAll();
      if (res.table) setSelectedTable(res.table);
      refreshPreviewNow(res.table || selectedTable);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMsg(`AI Transform error: ${msg}`);
      swalToast(msg, 'error');
    } finally {
      setAiTransformBusy(false);
    }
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
    setPreviewPage(1);
  }, [workspaceId, selectedTable]);

  useEffect(() => {
    if (!selectedTable) {
      setPreview(null);
      return;
    }
    const off = Math.max(0, (previewPage - 1) * previewPageSize);
    apiFetch<QueryResult>(
      `/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(selectedTable)}/preview?limit=${previewPageSize}&offset=${off}`
    )
      .then(setPreview)
      .catch((err) => {
        setPreview(null);
        setStatusMsg(`Preview failed: ${err instanceof Error ? err.message : String(err)}`);
      });
  }, [workspaceId, selectedTable, tables.length, previewPage, previewPageSize]);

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
        body: JSON.stringify({ ...payload, _label: label })
      });
      setStatusMsg(`Applied: ${label}`);
      await loadAll();
      const targetTbl =
        payload.type === 'rename_table' && typeof payload.newName === 'string'
          ? payload.newName
          : selectedTable;
      if (payload.type === 'rename_table' && typeof payload.newName === 'string') {
        setSelectedTable(payload.newName);
      }
      if (targetTbl && payload.type !== 'drop_table') {
        apiFetch<QueryResult>(`/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(targetTbl)}/preview?limit=100`)
          .then(setPreview)
          .catch(() => {});
      }
    } catch (err) {
      setStatusMsg(`Transform failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const submitEnterData = async () => {
    if (!enterContent.trim()) return;
    setEnterBusy(true);
    setStatusMsg(`Creating table "${enterTableName || 'custom_table'}" from pasted data...`);
    try {
      const res = await apiFetch<{ tablesCreated: TableSchema[] }>(
        `/api/v1/workspaces/${workspaceId}/data/enter`,
        {
          method: 'POST',
          body: JSON.stringify({ tableName: enterTableName.trim() || 'custom_table', content: enterContent })
        }
      );
      setStatusMsg(
        `Created table "${res.tablesCreated[0]?.name || enterTableName}" (${res.tablesCreated[0]?.rowCount?.toLocaleString() || 0} rows) in DuckDB!`
      );
      setEnterDataOpen(false);
      await loadAll();
      if (res.tablesCreated[0]?.name) setSelectedTable(res.tablesCreated[0].name);
    } catch (err) {
      setStatusMsg(`Enter Data error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEnterBusy(false);
    }
  };

  const createSemanticMeasure = async () => {
    if (!measureForm.name.trim() || !measureForm.expression.trim()) return;
    setStatusMsg(`Saving semantic measure "${measureForm.name}"...`);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/measures`, {
        method: 'POST',
        body: JSON.stringify({
          name: measureForm.name.trim(),
          expression: measureForm.expression.trim(),
          table: selectedTable || undefined,
          format: measureForm.format,
          description: measureForm.description.trim() || `Custom measure on ${selectedTable}`
        })
      });
      setStatusMsg(`Saved Measure "${measureForm.name}" to workspace Semantic Model!`);
      setMeasureOpen(false);
      setMeasureForm({ name: '', expression: '', format: 'number', description: '' });
    } catch (err) {
      setStatusMsg(`Measure error: ${err instanceof Error ? err.message : String(err)}`);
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
          {(['files', 'wonderprep', 'prep', 'cloud', 'external', 'benchmark'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                tab === t
                  ? t === 'wonderprep'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-blue-600 text-white'
                  : 'bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-300/70 dark:hover:bg-slate-700'
              }`}
            >
              {t === 'files' && 'Multi-File Upload'}
              {t === 'wonderprep' && `WonderPrep Engine${suggestions.length > 0 ? ` (${suggestions.length})` : ''}`}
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
      {tab === 'wonderprep' && (
        <WonderPrepStudio
          workspaceId={workspaceId}
          tables={tables}
          selectedTable={selectedTable}
          onSelectTable={setSelectedTable}
          historyState={historyState}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onRestoreStep={handleRestoreStep}
          onDataChanged={async () => {
            await loadAll();
            if (selectedTable) refreshPreviewNow(selectedTable);
          }}
        />
      )}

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

          <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-indigo-500 rounded-xl p-7 cursor-pointer transition bg-slate-50/60 dark:bg-slate-950/40">
            <UploadCloud className="w-10 h-10 text-indigo-600 dark:text-indigo-400 mb-2" />
            <span className="font-display text-sm font-bold text-slate-900 dark:text-white text-center">
              {uploading
                ? 'Ingesting with DuckDB parallel engine...'
                : 'Drop up to 25 files — CSV, Excel (.xlsx/.xls/.ods), Text (.txt/.tsv/.log), SQL (.sql), SQLite (.db), Parquet, JSON, XML'}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400 mt-1 text-center">
              Auto-detects delimiters, unwraps nested JSON/XML, executes SQL dumps, attaches SQLite/DuckDB files, and streams up to 50GB / 200M+ rows.
            </span>
            <input
              type="file"
              multiple
              accept=".csv,.tsv,.txt,.dat,.psv,.log,.xlsx,.xls,.xlsb,.ods,.fods,.parquet,.pq,.json,.ndjson,.jsonl,.xml,.sql,.sqlite,.sqlite3,.db,.duckdb"
              className="hidden"
              onChange={(e) => handleFiles(e.target.files)}
            />
          </label>

          {/* Power BI-Style "Get Data" Quick-Connect Strip */}
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2.5">
              Power BI &ldquo;Get Data&rdquo; — All Supported Sources
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <button
                type="button"
                onClick={() => setEnterDataOpen((v) => !v)}
                className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                  enterDataOpen
                    ? 'border-indigo-400 bg-indigo-50/70 dark:bg-indigo-500/15'
                    : 'border-slate-200 dark:border-slate-800 hover:border-indigo-300 bg-white dark:bg-slate-900'
                }`}
              >
                <FileText className="w-5 h-5 text-indigo-600 dark:text-indigo-400 mb-1.5" />
                <div className="text-xs font-bold text-slate-900 dark:text-white">Enter / Paste Data</div>
                <div className="text-[10.5px] text-slate-500 mt-0.5">Paste Excel/CSV/TSV</div>
              </button>
              <button
                type="button"
                onClick={() => setTab('external')}
                className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-emerald-300 bg-white dark:bg-slate-900 text-left transition cursor-pointer"
              >
                <Database className="w-5 h-5 text-emerald-600 dark:text-emerald-400 mb-1.5" />
                <div className="text-xs font-bold text-slate-900 dark:text-white">Live SQL DBs</div>
                <div className="text-[10.5px] text-slate-500 mt-0.5">Postgres, MySQL, SQLite</div>
              </button>
              <button
                type="button"
                onClick={() => setTab('cloud')}
                className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-sky-300 bg-white dark:bg-slate-900 text-left transition cursor-pointer"
              >
                <Cloud className="w-5 h-5 text-sky-600 dark:text-sky-400 mb-1.5" />
                <div className="text-xs font-bold text-slate-900 dark:text-white">Web / OData / Sheets</div>
                <div className="text-[10.5px] text-slate-500 mt-0.5">REST JSON, CSV, S3</div>
              </button>
              <button
                type="button"
                onClick={() => setTab('prep')}
                className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-violet-300 bg-white dark:bg-slate-900 text-left transition cursor-pointer"
              >
                <Wand2 className="w-5 h-5 text-violet-600 dark:text-violet-400 mb-1.5" />
                <div className="text-xs font-bold text-slate-900 dark:text-white">Power Query Editor</div>
                <div className="text-[10.5px] text-slate-500 mt-0.5">Transform &amp; Clean</div>
              </button>
              <button
                type="button"
                onClick={() => setBigDataOpen((v) => !v)}
                className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                  bigDataOpen
                    ? 'border-amber-400 bg-amber-50/70 dark:bg-amber-500/15'
                    : 'border-slate-200 dark:border-slate-800 hover:border-amber-300 bg-white dark:bg-slate-900'
                }`}
              >
                <Zap className="w-5 h-5 text-amber-500 mb-1.5" />
                <div className="text-xs font-bold text-slate-900 dark:text-white">200M+ Row Attach</div>
                <div className="text-[10.5px] text-slate-500 mt-0.5">Zero-Copy Parquet/CSV</div>
              </button>
              <div className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-left">
                <TableIcon className="w-5 h-5 text-rose-500 mb-1.5" />
                <div className="text-xs font-bold text-slate-900 dark:text-white">SQL / XML / JSON</div>
                <div className="text-[10.5px] text-slate-500 mt-0.5">.sql, .db, .xml, .parquet</div>
              </div>
            </div>
          </div>

          {/* 200M+ Row Zero-Copy Local / Partitioned File Attach Panel */}
          {bigDataOpen && (
            <div className="mt-4 p-4 rounded-xl border border-amber-200 dark:border-amber-500/35 bg-amber-50/40 dark:bg-amber-950/20 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <Zap className="w-4 h-4" /> 200M+ Row Zero-Copy File / Partition Attach (Instant, No HTTP Upload)
                </div>
                <button type="button" onClick={() => setBigDataOpen(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-[11.5px] text-slate-600 dark:text-slate-300">
                Point DuckDB directly at a massive local or network <strong>.parquet</strong>, <strong>.csv</strong>, <strong>.tsv</strong>, <strong>.ndjson</strong> file, or a partitioned folder glob (e.g. <code className="px-1 py-0.5 rounded bg-white/80 dark:bg-slate-900">D:\data\sales_*.parquet</code>). Zero-Copy View mode queries 200M+ rows directly with parallel disk spilling and zero extra storage.
              </p>
              <div className="grid sm:grid-cols-3 gap-2">
                <input
                  value={bigDataPath}
                  onChange={(e) => setBigDataPath(e.target.value)}
                  placeholder="e.g. D:\Datasets\transactions_200m.parquet or D:\data\*.csv"
                  className="sm:col-span-2 px-3 py-2 rounded-lg text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono"
                />
                <input
                  value={bigDataTableName}
                  onChange={(e) => setBigDataTableName(e.target.value)}
                  placeholder="Table Name (optional)"
                  className="px-3 py-2 rounded-lg text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setBigDataMode('view')}
                    className={`px-3 py-1 rounded-lg border font-semibold cursor-pointer ${
                      bigDataMode === 'view'
                        ? 'border-amber-500 bg-amber-500 text-white'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Zero-Copy View (Instant · 0 extra disk)
                  </button>
                  <button
                    type="button"
                    onClick={() => setBigDataMode('materialize')}
                    className={`px-3 py-1 rounded-lg border font-semibold cursor-pointer ${
                      bigDataMode === 'materialize'
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Import as DuckDB Table
                  </button>
                </div>
                <button
                  type="button"
                  disabled={bigDataBusy || !bigDataPath.trim()}
                  onClick={submitBigDataAttach}
                  className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                >
                  {bigDataBusy ? 'Attaching & Profiling...' : 'Attach 200M+ Dataset'}
                </button>
              </div>
            </div>
          )}

          {/* Inline Power BI "Enter Data" Paste Table Panel */}
          {enterDataOpen && (
            <div className="mt-4 p-4 rounded-xl border border-indigo-200 dark:border-indigo-500/35 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                  <FileText className="w-4 h-4" /> Enter Data — Paste CSV, TSV, Pipe, or Excel Rows Directly
                </div>
                <button type="button" onClick={() => setEnterDataOpen(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={enterTableName}
                  onChange={(e) => setEnterTableName(e.target.value)}
                  placeholder="New Table Name"
                  className="px-3 py-1.5 rounded-lg text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-semibold"
                />
                <button
                  type="button"
                  disabled={enterBusy || !enterContent.trim()}
                  onClick={submitEnterData}
                  className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
                >
                  {enterBusy ? 'Loading into DuckDB...' : 'Load Table into Workspace'}
                </button>
              </div>
              <textarea
                rows={5}
                value={enterContent}
                onChange={(e) => setEnterContent(e.target.value)}
                placeholder="Paste rows copied from Excel, Google Sheets, CSV, or plain text..."
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono text-xs"
              />
            </div>
          )}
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
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title="Rename table"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const next = await swalPrompt(`Rename Table "${t.name}"`, { defaultValue: t.name, confirmText: 'Rename' });
                      if (next && next.trim() && next.trim() !== t.name) {
                        applyPrep({ type: 'rename_table', table: t.name, newName: next.trim() }, `Rename table ${t.name} → ${next.trim()}`);
                      }
                    }}
                    className="text-slate-400 hover:text-indigo-500 p-1 cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title="Duplicate table"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const next = await swalPrompt(`Duplicate Table "${t.name}"`, { defaultValue: `${t.name}_copy`, confirmText: 'Duplicate' });
                      if (next && next.trim()) {
                        applyPrep({ type: 'duplicate_table', table: t.name, newName: next.trim() }, `Duplicate table ${t.name} → ${next.trim()}`);
                      }
                    }}
                    className="text-slate-400 hover:text-emerald-500 p-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title="Delete table"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const ok = await swalConfirm(`Delete table "${t.name}"?`, 'A snapshot will be saved so you can Undo if needed.', {
                        confirmText: 'Delete Table',
                        danger: true
                      });
                      if (!ok) return;
                      await applyPrep({ type: 'drop_table', table: t.name }, `Delete table ${t.name}`);
                      swalToast(`Deleted table "${t.name}"`, 'info');
                    }}
                    className="text-slate-400 hover:text-rose-500 p-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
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
                              onClick={async () => {
                                const newName = await swalPrompt(`Rename Column "${c.name}"`, { defaultValue: c.name, confirmText: 'Rename' });
                                if (newName && newName.trim() && newName.trim() !== c.name) {
                                  applyPrep({ type: 'rename_column', table: activeSchema.name, column: c.name, newName: newName.trim() }, `Rename ${c.name} → ${newName.trim()}`);
                                }
                              }}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-[10px] cursor-pointer"
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const fillValue = await swalPrompt(`Fill NULLs in "${c.name}"`, {
                                  defaultValue: c.isMeasure ? '0' : 'Unknown',
                                  confirmText: 'Fill NULLs'
                                });
                                if (fillValue !== null) {
                                  applyPrep({ type: 'fill_null', table: activeSchema.name, column: c.name, fillValue }, `Fill NULLs in ${c.name}`);
                                }
                              }}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-[10px] cursor-pointer"
                            >
                              Fill NULL
                            </button>
                            <button
                              type="button"
                              onClick={() => applyPrep({ type: 'cast_numeric', table: activeSchema.name, column: c.name }, `Cast ${c.name} to number`)}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-[10px] cursor-pointer"
                            >
                              → Num
                            </button>
                            <button
                              type="button"
                              onClick={() => applyPrep({ type: 'cast_date', table: activeSchema.name, column: c.name }, `Cast ${c.name} to date`)}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-[10px] cursor-pointer"
                            >
                              → Date
                            </button>
                            <button
                              type="button"
                              onClick={() => applyPrep({ type: 'trim', table: activeSchema.name, column: c.name }, `Trim ${c.name}`)}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white text-[10px] cursor-pointer"
                            >
                              Trim
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await swalConfirm(`Remove column "${c.name}"?`, `From "${activeSchema.name}". You can Undo this anytime from Time-Travel History.`, {
                                  confirmText: 'Remove Column',
                                  danger: true
                                });
                                if (ok) {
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

              {/* Interactive Power BI-Style Power Query Editor & Live Grid */}
              {preview && (() => {
                const activeCol = selectedCol && activeSchema.columns.some((c) => c.name === selectedCol)
                  ? selectedCol
                  : activeSchema.columns[0]?.name || '';
                const openColVals = colMenuOpen
                  ? [...new Set(preview.rows.map((r) => String(r[colMenuOpen] ?? '(Blank)')))].sort()
                  : [];
                const filteredMenuVals = colMenuSearch.trim()
                  ? openColVals.filter((v) => v.toLowerCase().includes(colMenuSearch.toLowerCase()))
                  : openColVals;

                return (
                  <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-4 space-y-3 shadow-2xs">
                    {/* Power BI Multi-Tab Ribbon Header + Undo/Redo Time-Travel Controls */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-display text-xs font-extrabold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                          Power Query Studio
                        </span>
                        <div className="inline-flex items-center gap-0.5 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 rounded-xl">
                          {(
                            [
                              { id: 'home', label: 'Home' },
                              { id: 'transform', label: 'Transform' },
                              { id: 'add_column', label: 'Add Column' },
                              { id: 'view', label: 'View' },
                              { id: 'ai', label: 'AI Automate' }
                            ] as const
                          ).map((rt) => (
                            <button
                              key={rt.id}
                              type="button"
                              onClick={() => setRibbonTab(rt.id)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                                ribbonTab === rt.id
                                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {rt.id === 'ai' && <Sparkles className="w-3 h-3 inline mr-1 text-indigo-500" />}
                              {rt.label}
                            </button>
                          ))}
                        </div>
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                          Col: <strong className="font-mono text-indigo-600 dark:text-indigo-400">{activeCol || 'None'}</strong>
                        </span>
                      </div>

                      {/* Real Power BI Time-Travel Undo / Redo */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          disabled={!historyState.canUndo}
                          onClick={handleUndo}
                          title="Undo last transform (restores exact DuckDB snapshot)"
                          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-400 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 disabled:opacity-35 cursor-pointer transition"
                        >
                          <Undo2 className="w-3.5 h-3.5 text-indigo-600" /> Undo
                        </button>
                        <button
                          type="button"
                          disabled={!historyState.canRedo}
                          onClick={handleRedo}
                          title="Redo forward to next snapshot"
                          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-400 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 disabled:opacity-35 cursor-pointer transition"
                        >
                          <Redo2 className="w-3.5 h-3.5 text-indigo-600" /> Redo
                        </button>
                      </div>
                    </div>

                    {/* Clickable Time-Travel Applied Steps Strip (jump backward OR forward to ANY step!) */}
                    {historyState.entries.length > 0 && (
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1 px-2 rounded-xl bg-slate-50/90 dark:bg-slate-950/50 border border-slate-200/70 dark:border-slate-800 text-[11px]">
                        <span className="font-bold text-slate-400 uppercase tracking-wider text-[10px] inline-flex items-center gap-1 shrink-0 mr-1">
                          <History className="w-3 h-3 text-indigo-500" /> Time-Travel:
                        </span>
                        {historyState.entries.map((entry, idx) => {
                          const isCurrent = idx === historyState.cursor;
                          const isFuture = idx > historyState.cursor;
                          return (
                            <button
                              key={entry.id}
                              type="button"
                              onClick={() => handleRestoreStep(idx)}
                              title={`Click to jump to step #${idx + 1}: ${entry.label}`}
                              className={`px-2.5 py-0.5 rounded-full font-semibold whitespace-nowrap cursor-pointer transition shrink-0 ${
                                isCurrent
                                  ? 'bg-indigo-600 text-white shadow-2xs'
                                  : isFuture
                                    ? 'bg-white/60 dark:bg-slate-900/60 border border-dashed border-slate-300 dark:border-slate-700 text-slate-400 hover:border-indigo-400 hover:text-indigo-600'
                                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600'
                              }`}
                            >
                              {idx + 1}. {entry.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* RIBBON TAB 1: HOME */}
                    {ribbonTab === 'home' && activeCol && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/75 dark:border-slate-800 rounded-xl p-2">
                        <button
                          type="button"
                          onClick={() => setTab('files')}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          + New Source
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setTab('files');
                            setEnterDataOpen(true);
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Enter Data
                        </button>
                        <button
                          type="button"
                          onClick={() => refreshPreviewNow(activeSchema.name)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3 text-indigo-500" /> Refresh
                        </button>
                        <span className="text-slate-300 dark:text-slate-700 mx-0.5">|</span>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'dedupe', table: activeSchema.name }, `Remove duplicates (${activeSchema.name})`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Remove Duplicates
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'remove_empty_rows', table: activeSchema.name, column: activeCol }, `Remove empty in ${activeCol}`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Remove Empty
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'sort_table', table: activeSchema.name, column: activeCol, direction: 'ASC' }, `Sort ${activeCol} A→Z`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ArrowUpDown className="w-3 h-3 text-indigo-500" /> A→Z
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'sort_table', table: activeSchema.name, column: activeCol, direction: 'DESC' }, `Sort ${activeCol} Z→A`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Z→A
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setGroupByCfg((prev) => ({
                              ...prev,
                              groupCol: prev.groupCol || activeCol,
                              aggCol: prev.aggCol || activeSchema.columns.find((c) => c.isMeasure)?.name || activeCol,
                              outputTable: prev.outputTable || `${activeSchema.name}_grouped`
                            }));
                            setGroupByOpen((v) => !v);
                            setMeasureOpen(false);
                          }}
                          className="px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Layers className="w-3 h-3" /> Group By
                        </button>
                        <button
                          type="button"
                          onClick={() => runAiTransform('Auto-detect relationships and build semantic data model')}
                          className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <GitBranch className="w-3 h-3" /> Auto-Detect Relations
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await swalConfirm(`Remove column "${activeCol}"?`, `From "${activeSchema.name}". You can click Undo anytime to bring it right back!`, {
                              confirmText: 'Remove Column',
                              danger: true
                            });
                            if (ok) {
                              applyPrep({ type: 'drop_column', table: activeSchema.name, column: activeCol }, `Remove ${activeCol}`);
                              setSelectedCol('');
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-600 hover:text-white font-semibold cursor-pointer"
                        >
                          Remove Col
                        </button>
                      </div>
                    )}

                    {/* RIBBON TAB 2: TRANSFORM */}
                    {ribbonTab === 'transform' && activeCol && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/75 dark:border-slate-800 rounded-xl p-2">
                        <select
                          value=""
                          onChange={(e) => {
                            const v = e.target.value;
                            if (!v) return;
                            applyPrep({ type: v, table: activeSchema.name, column: activeCol }, `Change type ${activeCol} (${v})`);
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                        >
                          <option value="">Data Type...</option>
                          <option value="cast_text">ABC Text (VARCHAR)</option>
                          <option value="cast_int">123 Whole Number (INT)</option>
                          <option value="cast_numeric">1.2 Decimal (DOUBLE)</option>
                          <option value="cast_date">📅 Date (DATE)</option>
                        </select>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await swalDualPrompt(`Replace Values in "${activeCol}"`, 'Value to Find', 'Replace With', {
                              placeholderA: 'e.g. N/A',
                              placeholderB: 'e.g. Unknown',
                              confirmText: 'Replace All'
                            });
                            if (res && res.a !== '') {
                              applyPrep({ type: 'replace_value', table: activeSchema.name, column: activeCol, findValue: res.a, replaceWith: res.b }, `Replace "${res.a}" → "${res.b}"`);
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Replace className="w-3 h-3 text-sky-500" /> Replace Values
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const fillValue = await swalPrompt(`Fill NULL Values in "${activeCol}"`, {
                              defaultValue: '0',
                              confirmText: 'Fill NULLs'
                            });
                            if (fillValue !== null) {
                              applyPrep({ type: 'fill_null', table: activeSchema.name, column: activeCol, fillValue }, `Fill NULLs in ${activeCol}`);
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Fill NULLs
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const delimiter = await swalPrompt(`Split Column "${activeCol}"`, {
                              text: `Creates ${activeCol}_1 and ${activeCol}_2 using your delimiter.`,
                              defaultValue: '-',
                              confirmText: 'Split Column'
                            });
                            if (delimiter !== null && delimiter.length > 0) {
                              applyPrep({ type: 'split_column', table: activeSchema.name, column: activeCol, delimiter }, `Split ${activeCol} by "${delimiter}"`);
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Scissors className="w-3 h-3 text-violet-500" /> Split Column
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'trim', table: activeSchema.name, column: activeCol }, `Trim ${activeCol}`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Trim
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'text_case', table: activeSchema.name, column: activeCol, mode: 'upper' }, `UPPER ${activeCol}`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          UPPER
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'text_case', table: activeSchema.name, column: activeCol, mode: 'lower' }, `lower ${activeCol}`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          lower
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'text_case', table: activeSchema.name, column: activeCol, mode: 'title' }, `Title Case ${activeCol}`)}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Capitalize
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const dec = await swalPrompt(`Round "${activeCol}" to Decimal Places`, { defaultValue: '2', confirmText: 'Round' });
                            if (dec !== null) {
                              applyPrep({ type: 'round_column', table: activeSchema.name, column: activeCol, decimals: Number(dec) || 0 }, `Round ${activeCol} (${dec}dp)`);
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Round
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const newName = await swalPrompt(`Rename Column "${activeCol}"`, { defaultValue: activeCol, confirmText: 'Rename' });
                            if (newName && newName.trim() && newName.trim() !== activeCol) {
                              applyPrep({ type: 'rename_column', table: activeSchema.name, column: activeCol, newName: newName.trim() }, `Rename ${activeCol} → ${newName.trim()}`);
                              setSelectedCol(newName.trim());
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Rename Col
                        </button>
                      </div>
                    )}

                    {/* RIBBON TAB 3: ADD COLUMN */}
                    {ribbonTab === 'add_column' && activeCol && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/75 dark:border-slate-800 rounded-xl p-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await swalDualPrompt(`Add Calculated Column to "${activeSchema.name}"`, 'New Column Name', 'SQL Formula Expression', {
                              a: 'custom_metric',
                              placeholderB: 'e.g. ROUND(100.0 * col_a / NULLIF(col_b, 0), 2)',
                              confirmText: 'Add Column'
                            });
                            if (res && res.a.trim() && res.b.trim()) {
                              applyPrep({ type: 'calculated_column', table: activeSchema.name, newColumn: res.a.trim(), expression: res.b.trim() }, `Add column ${res.a.trim()}`);
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-300 font-semibold cursor-pointer"
                        >
                          + Custom Column
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const cond = await swalDualPrompt(`Conditional Column on "${activeCol}"`, 'New Column Name', `Value to match in "${activeCol}" (sets "Match" / "Other")`, {
                              a: `${activeCol}_flag`,
                              placeholderB: 'e.g. NDA or >1000',
                              confirmText: 'Create Column'
                            });
                            if (cond && cond.a.trim() && cond.b.trim()) {
                              const rawVal = cond.b.trim();
                              const isGt = rawVal.startsWith('>');
                              const isLt = rawVal.startsWith('<');
                              applyPrep(
                                {
                                  type: 'conditional_column',
                                  table: activeSchema.name,
                                  newColumn: cond.a.trim(),
                                  sourceColumn: activeCol,
                                  operator: isGt ? 'gt' : isLt ? 'lt' : 'equals',
                                  compareValue: isGt || isLt ? rawVal.slice(1).trim() : rawVal,
                                  thenValue: 'Yes',
                                  elseValue: 'No'
                                },
                                `Conditional col ${cond.a.trim()}`
                              );
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Conditional Column
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPrep({ type: 'index_column', table: activeSchema.name, newColumn: 'row_index' }, `Add index column (${activeSchema.name})`)}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Index Column (1..N)
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const newName = await swalPrompt(`Duplicate "${activeCol}"`, { defaultValue: `${activeCol}_copy`, confirmText: 'Duplicate' });
                            if (newName && newName.trim()) {
                              applyPrep({ type: 'duplicate_column', table: activeSchema.name, column: activeCol, newName: newName.trim() }, `Duplicate ${activeCol} → ${newName.trim()}`);
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-indigo-400 font-semibold cursor-pointer"
                        >
                          Duplicate Column
                        </button>
                        <select
                          value=""
                          onChange={(e) => {
                            const part = e.target.value as 'year' | 'month' | 'quarter' | 'day';
                            if (!part) return;
                            applyPrep({ type: 'extract_date_part', table: activeSchema.name, column: activeCol, part }, `Extract ${part} from ${activeCol}`);
                          }}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                        >
                          <option value="">Extract Date Part...</option>
                          <option value="year">Year (YYYY)</option>
                          <option value="month">Year-Month (YYYY-MM)</option>
                          <option value="quarter">Quarter (Q1..Q4)</option>
                          <option value="day">Day of Month</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            const numCol = activeSchema.columns.find((c) => c.isMeasure)?.name || activeCol;
                            setMeasureForm({
                              name: `Total ${numCol.replace(/_/g, ' ')}`,
                              expression: `SUM(${numCol})`,
                              format: 'number',
                              description: ''
                            });
                            setMeasureOpen((v) => !v);
                            setGroupByOpen(false);
                          }}
                          className="px-2.5 py-1 rounded-lg border border-emerald-200 dark:border-emerald-500/35 bg-emerald-50/70 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Calculator className="w-3.5 h-3.5" /> + New Measure (DAX/SQL)
                        </button>
                      </div>
                    )}

                    {/* RIBBON TAB 4: VIEW */}
                    {ribbonTab === 'view' && (
                      <div className="flex flex-wrap items-center gap-4 text-xs bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/75 dark:border-slate-800 rounded-xl px-3 py-2">
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                          <input type="checkbox" checked={showColQuality} onChange={(e) => setShowColQuality(e.target.checked)} className="accent-indigo-600" />
                          Column Quality Bars (Valid / Empty %)
                        </label>
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                          <input type="checkbox" checked={monoPreview} onChange={(e) => setMonoPreview(e.target.checked)} className="accent-indigo-600" />
                          Monospaced Grid
                        </label>
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                          <input type="checkbox" checked={showWhitespace} onChange={(e) => setShowWhitespace(e.target.checked)} className="accent-indigo-600" />
                          Show Whitespace
                        </label>
                      </div>
                    )}

                    {/* RIBBON TAB 5: AI AUTOMATE (Natural-Language Transform + Dataset-Specific AI Suggestions) */}
                    {ribbonTab === 'ai' && (
                      <div className="space-y-3 bg-gradient-to-br from-indigo-50/70 via-white to-sky-50/50 dark:from-indigo-950/30 dark:via-slate-900 dark:to-sky-950/20 border border-indigo-200/80 dark:border-indigo-500/30 rounded-xl p-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Bot className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <input
                            value={aiTransformPrompt}
                            onChange={(e) => setAiTransformPrompt(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && runAiTransform()}
                            placeholder={`Tell AI how to transform "${activeSchema.name}" (e.g. "Split ${activeCol} by space", "Remove duplicates", "Add margin_pct column")...`}
                            className="flex-1 min-w-[240px] px-3 py-1.5 rounded-xl bg-white dark:bg-slate-950 border border-indigo-200 dark:border-slate-700 text-xs focus:outline-none focus:border-indigo-500"
                          />
                          <button
                            type="button"
                            disabled={aiTransformBusy || !aiTransformPrompt.trim()}
                            onClick={() => runAiTransform()}
                            className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer shadow-xs"
                          >
                            <Sparkles className="w-3.5 h-3.5" /> {aiTransformBusy ? 'Transforming...' : 'Run with AI'}
                          </button>
                        </div>

                        {aiSuggestions.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                              Dynamic AI Suggestions for Your Uploaded Data ({aiSuggestions.length})
                            </div>
                            <div className="grid sm:grid-cols-2 gap-2">
                              {aiSuggestions.map((sg) => (
                                <div
                                  key={sg.id}
                                  className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/85 dark:border-slate-800 flex items-center justify-between gap-2.5 shadow-2xs"
                                >
                                  <div className="min-w-0">
                                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">{sg.title}</div>
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1 mt-0.5">{sg.description}</div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => applyPrep(sg.payload, sg.title)}
                                    className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/20 hover:bg-indigo-600 text-indigo-700 dark:text-indigo-300 hover:text-white text-[11px] font-semibold shrink-0 cursor-pointer transition"
                                  >
                                    Apply
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Inline Power BI Group By Builder */}
                    {groupByOpen && (
                      <div className="p-3 rounded-xl border border-indigo-200 dark:border-indigo-500/35 bg-indigo-50/40 dark:bg-indigo-950/25 flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-indigo-700 dark:text-indigo-300">Group By:</span>
                        <select
                          value={groupByCfg.groupCol}
                          onChange={(e) => setGroupByCfg({ ...groupByCfg, groupCol: e.target.value })}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                        >
                          {activeSchema.columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                        </select>
                        <select
                          value={groupByCfg.aggFunc}
                          onChange={(e) => setGroupByCfg({ ...groupByCfg, aggFunc: e.target.value as typeof groupByCfg.aggFunc })}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold"
                        >
                          <option value="SUM">SUM</option>
                          <option value="AVG">AVG</option>
                          <option value="COUNT">COUNT</option>
                          <option value="COUNT_DISTINCT">COUNT DISTINCT</option>
                          <option value="MIN">MIN</option>
                          <option value="MAX">MAX</option>
                        </select>
                        <select
                          value={groupByCfg.aggCol}
                          onChange={(e) => setGroupByCfg({ ...groupByCfg, aggCol: e.target.value })}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                        >
                          {activeSchema.columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                        </select>
                        <input
                          value={groupByCfg.outputTable}
                          onChange={(e) => setGroupByCfg({ ...groupByCfg, outputTable: e.target.value })}
                          placeholder="Output table name"
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            applyPrep(
                              {
                                type: 'group_by',
                                table: activeSchema.name,
                                groupColumns: [groupByCfg.groupCol],
                                aggColumn: groupByCfg.aggCol,
                                aggFunc: groupByCfg.aggFunc,
                                outputColumn: `${groupByCfg.aggFunc.toLowerCase()}_${groupByCfg.aggCol}`,
                                outputTable: groupByCfg.outputTable.trim() || `${activeSchema.name}_grouped`
                              },
                              `Group ${activeSchema.name} by ${groupByCfg.groupCol}`
                            );
                            setGroupByOpen(false);
                          }}
                          className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
                        >
                          Apply Group By
                        </button>
                      </div>
                    )}

                    {/* Inline Power BI Semantic Measure Creator */}
                    {measureOpen && (
                      <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-500/35 bg-emerald-50/40 dark:bg-emerald-950/25 flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-emerald-700 dark:text-emerald-300">New Measure:</span>
                        <input
                          value={measureForm.name}
                          onChange={(e) => setMeasureForm({ ...measureForm, name: e.target.value })}
                          placeholder="Measure Name (e.g. Win Rate %)"
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                        />
                        <input
                          value={measureForm.expression}
                          onChange={(e) => setMeasureForm({ ...measureForm, expression: e.target.value })}
                          placeholder="SQL/DAX Expr (e.g. SUM(profit) / NULLIF(SUM(revenue), 0))"
                          className="flex-1 min-w-[220px] px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono"
                        />
                        <select
                          value={measureForm.format}
                          onChange={(e) => setMeasureForm({ ...measureForm, format: e.target.value as 'number' | 'currency' | 'percent' })}
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                        >
                          <option value="number">Number</option>
                          <option value="currency">Currency ($)</option>
                          <option value="percent">Percent (%)</option>
                        </select>
                        <button
                          type="button"
                          onClick={createSemanticMeasure}
                          className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer"
                        >
                          Save Measure
                        </button>
                      </div>
                    )}

                    {/* Interactive Power Query Table Grid with Column Quality Bars & Filter Popovers */}
                    <div className="overflow-auto max-h-80 rounded-xl border border-slate-200 dark:border-slate-800 relative">
                      <table className={`w-full text-xs text-left border-collapse ${monoPreview ? 'font-mono' : ''}`}>
                        <thead className="bg-slate-50 dark:bg-slate-800/95 sticky top-0 z-10">
                          <tr>
                            <th className="px-2.5 py-2 text-[10px] font-bold text-slate-400 border-b border-r border-slate-200 dark:border-slate-700 w-10 text-center">
                              #
                            </th>
                            {preview.columns.map((col) => {
                              const prof = activeSchema.columns.find((x) => x.name === col.name);
                              const validPct = prof ? Math.max(0, 100 - prof.nullPercent) : 100;
                              const isSelected = activeCol === col.name;
                              const typeBadge = /INT|DOUBLE|FLOAT|DECIMAL|NUM|BIGINT/i.test(col.type)
                                ? '123'
                                : /DATE|TIME/i.test(col.type)
                                  ? '📅'
                                  : 'ABC';

                              return (
                                <th
                                  key={col.name}
                                  onClick={() => setSelectedCol(col.name)}
                                  className={`px-3 py-2 border-b border-r border-slate-200 dark:border-slate-700 whitespace-nowrap cursor-pointer select-none transition relative ${
                                    isSelected
                                      ? 'bg-indigo-50/90 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200'
                                      : 'hover:bg-slate-100/80 dark:hover:bg-slate-800'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1.5 font-bold">
                                      <span className="text-[9.5px] font-mono px-1 py-0.5 rounded bg-slate-200/75 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                                        {typeBadge}
                                      </span>
                                      <span>{col.name}</span>
                                    </span>
                                    <button
                                      type="button"
                                      title="Sort & Filter column"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedCol(col.name);
                                        if (colMenuOpen === col.name) {
                                          setColMenuOpen(null);
                                        } else {
                                          const vals = [...new Set(preview.rows.map((r) => String(r[col.name] ?? '(Blank)')))].sort();
                                          setColMenuSelectedVals(vals);
                                          setColMenuSearch('');
                                          setColMenuOpen(col.name);
                                        }
                                      }}
                                      className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 cursor-pointer"
                                    >
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    </button>
                                  </div>

                                  {/* Power BI Column Quality Mini-Bar (Valid % vs Empty %) */}
                                  {showColQuality && (
                                    <div className="mt-1.5 flex items-center gap-1.5">
                                      <div className="flex-1 h-1.5 rounded-full bg-rose-200 dark:bg-rose-900/50 overflow-hidden">
                                        <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${validPct}%` }} />
                                      </div>
                                      <span className="text-[9.5px] font-medium text-slate-400 tabular-nums">
                                        {validPct}% • {prof ? prof.distinctCount.toLocaleString() : '—'} dist
                                      </span>
                                    </div>
                                  )}

                                  {/* Power BI Column Filter & Sort Dropdown Popover */}
                                  {colMenuOpen === col.name && (
                                    <div
                                      onClick={(e) => e.stopPropagation()}
                                      className="absolute left-0 top-full mt-1 w-60 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-2.5 z-30 text-left font-normal space-y-2"
                                    >
                                      <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
                                        <span className="text-[11px] font-bold text-slate-800 dark:text-white truncate">{col.name}</span>
                                        <button type="button" onClick={() => setColMenuOpen(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                                          <X className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                      <div className="grid grid-cols-2 gap-1 text-[11px]">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setColMenuOpen(null);
                                            applyPrep({ type: 'sort_table', table: activeSchema.name, column: col.name, direction: 'ASC' }, `Sort ${col.name} ASC`);
                                          }}
                                          className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                                        >
                                          ↑ Sort A→Z
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setColMenuOpen(null);
                                            applyPrep({ type: 'sort_table', table: activeSchema.name, column: col.name, direction: 'DESC' }, `Sort ${col.name} DESC`);
                                          }}
                                          className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                                        >
                                          ↓ Sort Z→A
                                        </button>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setColMenuOpen(null);
                                          applyPrep({ type: 'remove_empty_rows', table: activeSchema.name, column: col.name }, `Remove empty in ${col.name}`);
                                        }}
                                        className="w-full text-left px-2 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                                      >
                                        <Filter className="w-3 h-3 inline mr-1 text-indigo-500" /> Remove Empty / NULLs
                                      </button>
                                      <input
                                        value={colMenuSearch}
                                        onChange={(e) => setColMenuSearch(e.target.value)}
                                        placeholder="Search values..."
                                        className="w-full px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-[11px]"
                                      />
                                      <div className="max-h-32 overflow-y-auto space-y-1 text-[11px]">
                                        {filteredMenuVals.slice(0, 40).map((val) => {
                                          const checked = colMenuSelectedVals.includes(val);
                                          return (
                                            <label key={val} className="flex items-center gap-1.5 px-1 py-0.5 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                                              <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={(e) =>
                                                  setColMenuSelectedVals((prev) =>
                                                    e.target.checked ? [...prev, val] : prev.filter((x) => x !== val)
                                                  )
                                                }
                                                className="accent-indigo-600"
                                              />
                                              <span className="truncate">{val}</span>
                                            </label>
                                          );
                                        })}
                                      </div>
                                      <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                                        <button
                                          type="button"
                                          onClick={() => setColMenuSelectedVals(colMenuSelectedVals.length === openColVals.length ? [] : openColVals)}
                                          className="text-[10.5px] font-semibold text-indigo-600 cursor-pointer"
                                        >
                                          {colMenuSelectedVals.length === openColVals.length ? 'Clear All' : 'Select All'}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={colMenuSelectedVals.length === 0}
                                          onClick={() => {
                                            const vals = colMenuSelectedVals.filter((v) => v !== '(Blank)');
                                            setColMenuOpen(null);
                                            if (vals.length > 0) {
                                              applyPrep(
                                                { type: 'filter_rows', table: activeSchema.name, column: col.name, operator: 'in', value: vals },
                                                `Filter ${col.name} (${vals.length} values)`
                                              );
                                            }
                                          }}
                                          className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
                                        >
                                          Apply Filter
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/50 dark:divide-slate-800/50">
                          {preview.rows.map((r, i) => (
                            <tr key={i} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                              <td className="px-2.5 py-1.5 text-[10.5px] text-slate-400 border-r border-slate-100 dark:border-slate-800 text-center tabular-nums">
                                {((previewPage - 1) * previewPageSize + i + 1).toLocaleString()}
                              </td>
                              {preview.columns.map((col) => (
                                <td
                                  key={col.name}
                                  className={`px-3 py-1.5 whitespace-nowrap border-r border-slate-100/80 dark:border-slate-800/60 ${
                                    activeCol === col.name ? 'bg-indigo-50/35 dark:bg-indigo-500/5' : ''
                                  }`}
                                >
                                  {r[col.name] === null || r[col.name] === undefined ? (
                                    <span className="italic text-slate-400">null</span>
                                  ) : showWhitespace ? (
                                    String(r[col.name]).replace(/ /g, '·')
                                  ) : (
                                    String(r[col.name])
                                  )}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Full-Dataset Server-Side DuckDB Pagination Bar (supports 200M+ rows) */}
                    {(() => {
                      const totalRows = preview.totalSourceRows ?? activeSchema.rowCount ?? preview.rowCount;
                      const totalPages = Math.max(1, Math.ceil(totalRows / previewPageSize));
                      const startRow = totalRows === 0 ? 0 : (previewPage - 1) * previewPageSize + 1;
                      const endRow = Math.min(totalRows, (previewPage - 1) * previewPageSize + preview.rows.length);
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11.5px] text-slate-600 dark:text-slate-300">
                          <div className="flex items-center gap-3 flex-wrap">
                            <span>
                              Showing <strong>{startRow.toLocaleString()}–{endRow.toLocaleString()}</strong> of{' '}
                              <strong className="text-slate-900 dark:text-white">{totalRows.toLocaleString()}</strong> rows
                            </span>
                            <label className="inline-flex items-center gap-1.5">
                              <span className="text-slate-400">Rows/page:</span>
                              <select
                                value={previewPageSize}
                                onChange={(e) => {
                                  setPreviewPageSize(Number(e.target.value));
                                  setPreviewPage(1);
                                }}
                                className="px-2 py-0.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                              >
                                {[25, 50, 100, 250, 500].map((sz) => (
                                  <option key={sz} value={sz}>{sz}</option>
                                ))}
                              </select>
                            </label>
                          </div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              disabled={previewPage <= 1}
                              onClick={() => setPreviewPage(1)}
                              className="px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-indigo-400 cursor-pointer"
                            >
                              « First
                            </button>
                            <button
                              type="button"
                              disabled={previewPage <= 1}
                              onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                              className="px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-indigo-400 cursor-pointer"
                            >
                              ‹ Prev
                            </button>
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                const n = Number(previewJump);
                                if (Number.isFinite(n) && n >= 1) setPreviewPage(Math.min(totalPages, Math.floor(n)));
                                setPreviewJump('');
                              }}
                              className="inline-flex items-center gap-1 px-1"
                            >
                              <span>Page</span>
                              <input
                                type="number"
                                min={1}
                                max={totalPages}
                                value={previewJump}
                                onChange={(e) => setPreviewJump(e.target.value)}
                                placeholder={String(previewPage)}
                                className="w-16 px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-center font-bold tabular-nums"
                              />
                              <span>of <strong>{totalPages.toLocaleString()}</strong></span>
                            </form>
                            <button
                              type="button"
                              disabled={previewPage >= totalPages}
                              onClick={() => setPreviewPage((p) => Math.min(totalPages, p + 1))}
                              className="px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-indigo-400 cursor-pointer"
                            >
                              Next ›
                            </button>
                            <button
                              type="button"
                              disabled={previewPage >= totalPages}
                              onClick={() => setPreviewPage(totalPages)}
                              className="px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold disabled:opacity-40 hover:border-indigo-400 cursor-pointer"
                            >
                              Last »
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                );
              })()}
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-700 p-12 text-center text-sm text-slate-400">
              Upload CSV, Excel, Text, SQL, SQLite, Parquet, JSON, or XML files above — or click &ldquo;Enter / Paste Data&rdquo; — to transform and model them.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
