import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  ShieldAlert,
  CalendarClock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Plus,
  Play,
  Trash2,
  RefreshCw,
  Eye,
  Database
} from 'lucide-react';
import type {
  ColumnDeepProfile,
  TableDeepProfile,
  TableSchema,
  ValidationRule,
  ValidationRuleSeverity,
  ValidationRuleType,
  ValidationRunReport
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalToast } from '../lib/swal';

// ============================================================================
// Phase 2 — Deep Table & Column Profile Inspector
// ============================================================================

export const DeepProfilePanel: React.FC<{
  workspaceId: string;
  tableName: string;
}> = ({ workspaceId, tableName }) => {
  const [profile, setProfile] = useState<TableDeepProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'auto' | 'exact' | 'sampled'>('auto');
  const [search, setSearch] = useState('');

  const loadProfile = async (requestedMode = mode) => {
    if (!tableName) return;
    setLoading(true);
    try {
      const res = await apiFetch<TableDeepProfile>(
        `/api/v1/workspaces/${workspaceId}/prep/profile?table=${encodeURIComponent(tableName)}&mode=${requestedMode}`
      );
      setProfile(res);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to profile table', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProfile(mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, tableName]);

  const filteredCols = (profile?.columns || []).filter((c) =>
    !search.trim() ? true : c.name.toLowerCase().includes(search.trim().toLowerCase())
  );

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-bold">Deep Column Profile — {tableName}</h3>
          </div>
          {profile && (
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                profile.mode === 'exact'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                  : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
              }`}
              title={profile.samplingReason || 'All rows scanned deterministically'}
            >
              {profile.mode === 'exact'
                ? `EXACT · ${profile.totalRows.toLocaleString()} rows`
                : `SAMPLED · ${(profile.sampleSize || 0).toLocaleString()} / ${profile.totalRows.toLocaleString()} rows`}
            </span>
          )}
          {profile && (
            <span className="text-[11px] text-slate-400">
              {profile.durationMs} ms · Completeness {profile.completenessPct}% · Duplicates {profile.duplicateRowCount.toLocaleString()}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter columns..."
            className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          />
          <select
            value={mode}
            onChange={(e) => {
              const next = e.target.value as 'auto' | 'exact' | 'sampled';
              setMode(next);
              void loadProfile(next);
            }}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          >
            <option value="auto">Auto (Exact ≤ 250K)</option>
            <option value="exact">Force Exact Full Scan</option>
            <option value="sampled">Fast Sampled</option>
          </select>
          <button
            type="button"
            onClick={() => void loadProfile(mode)}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {profile && profile.piiColumns.length > 0 && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 flex items-center gap-2.5 text-xs text-rose-700 dark:text-rose-300">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <div>
            <strong>Sensitive / PII columns detected:</strong>{' '}
            {profile.piiColumns.map((p) => `${p.column} (${p.types.join(', ')})`).join(' · ')}. Sample values below are automatically masked.
          </div>
        </div>
      )}

      {loading && !profile ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-8 text-center text-xs text-slate-400">
          Computing deterministic column distributions, histograms, PII scan, and date gap analysis…
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredCols.map((col) => (
            <ColumnProfileCard key={col.name} col={col} />
          ))}
        </div>
      )}
    </div>
  );
};

const ColumnProfileCard: React.FC<{ col: ColumnDeepProfile }> = ({ col }) => {
  const maxHist = Math.max(1, ...(col.numeric?.histogram.map((b) => b.count) || [1]));
  const maxFreq = Math.max(1, ...(col.topValues?.map((v) => v.count) || [1]));

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-3 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-sm">{col.name}</span>
            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-500">
              {col.type}
            </span>
            <span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 text-[10px] font-semibold">
              {col.semanticType}
            </span>
            {col.isUnique && (
              <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-semibold">
                UNIQUE
              </span>
            )}
            {col.isConstant && (
              <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px] font-semibold">
                CONSTANT
              </span>
            )}
          </div>
        </div>
        <div className="text-right text-[11px] text-slate-400 shrink-0">
          <div>Nulls: <strong className={col.nullPercent > 0 ? 'text-amber-500' : 'text-emerald-500'}>{col.nullPercent}%</strong> ({col.nullCount.toLocaleString()})</div>
          <div>Distinct: <strong>{col.distinctCount.toLocaleString()}</strong> ({col.distinctPercent}%)</div>
        </div>
      </div>

      {/* PII badges */}
      {col.pii && col.pii.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {col.pii.map((p) => (
            <span
              key={p.type}
              className="px-2 py-0.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-[11px] font-semibold"
            >
              PII: {p.label} ({p.matchPct}% · {p.confidence})
            </span>
          ))}
        </div>
      )}

      {/* Numeric distribution + histogram */}
      {col.numeric && (
        <div className="space-y-2">
          <div className="h-16 flex items-end gap-1 px-1 pt-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800">
            {col.numeric.histogram.map((bin) => (
              <div
                key={bin.binIndex}
                className="flex-1 bg-indigo-500/80 hover:bg-indigo-400 rounded-t transition-all"
                style={{ height: `${Math.max(4, (bin.count / maxHist) * 100)}%` }}
                title={`[${bin.lowerBound} – ${bin.upperBound}]: ${bin.count.toLocaleString()} (${bin.pct}%)`}
              />
            ))}
          </div>
          <div className="grid grid-cols-4 gap-2 text-[11px]">
            <div className="p-1.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-400">Min / Max</div>
              <div className="font-mono font-semibold truncate">{col.numeric.min} / {col.numeric.max}</div>
            </div>
            <div className="p-1.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-400">Mean / Med</div>
              <div className="font-mono font-semibold truncate">{col.numeric.mean} / {col.numeric.median}</div>
            </div>
            <div className="p-1.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-400">IQR / StdDev</div>
              <div className="font-mono font-semibold truncate">{col.numeric.iqr} / {col.numeric.stddev}</div>
            </div>
            <div className="p-1.5 rounded bg-slate-50 dark:bg-slate-950">
              <div className="text-slate-400">0 / &lt;0 / Out</div>
              <div className="font-mono font-semibold truncate">
                {col.numeric.zeroCount} / {col.numeric.negativeCount} / {col.numeric.outlierCount}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Date coverage & gap analysis */}
      {col.dateCoverage && (
        <div className="p-2.5 rounded-xl bg-teal-500/5 border border-teal-500/20 text-[11px] space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-teal-600 dark:text-teal-400 inline-flex items-center gap-1">
              <CalendarClock className="w-3.5 h-3.5" />
              {col.dateCoverage.minDate} → {col.dateCoverage.maxDate} ({col.dateCoverage.spanDays}d)
            </span>
            <span className="px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-700 dark:text-teal-300 font-bold uppercase text-[10px]">
              {col.dateCoverage.inferredPeriodicity}
            </span>
          </div>
          <div className="text-slate-500">
            Distinct dates: <strong>{col.dateCoverage.distinctDates}</strong> · Missing gaps:{' '}
            <strong className={col.dateCoverage.missingGapCount > 0 ? 'text-amber-500' : 'text-emerald-500'}>
              {col.dateCoverage.missingGapCount}
            </strong>{' '}
            · Future dates: <strong>{col.dateCoverage.futureDateCount}</strong>
          </div>
          {col.dateCoverage.sampleGaps.length > 0 && (
            <div className="text-[10px] text-amber-600 dark:text-amber-400">
              Largest gap: {col.dateCoverage.sampleGaps[0].from} → {col.dateCoverage.sampleGaps[0].to} (~
              {col.dateCoverage.sampleGaps[0].missingPeriods} missing period(s))
            </div>
          )}
        </div>
      )}

      {/* Top frequency bars */}
      {col.topValues && col.topValues.length > 0 && (
        <div className="space-y-1">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Top Values</div>
          {col.topValues.slice(0, 5).map((tv) => (
            <div key={tv.value} className="flex items-center gap-2 text-[11px]">
              <span className="w-28 truncate font-mono text-slate-600 dark:text-slate-300" title={tv.value}>
                {tv.value || '(empty)'}
              </span>
              <div className="flex-1 h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div className="h-full bg-sky-500 rounded-full" style={{ width: `${(tv.count / maxFreq) * 100}%` }} />
              </div>
              <span className="w-20 text-right font-mono text-slate-400">
                {tv.count.toLocaleString()} ({tv.pct}%)
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Text length stats */}
      {col.textLength && (
        <div className="flex flex-wrap gap-3 text-[11px] text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800">
          <span>Length: {col.textLength.minLength}–{col.textLength.maxLength} (avg {col.textLength.avgLength})</span>
          {col.textLength.emptyStringCount > 0 && <span className="text-amber-500">Empty: {col.textLength.emptyStringCount}</span>}
          {col.textLength.leadingTrailingSpaceCount > 0 && (
            <span className="text-amber-500">Padded spaces: {col.textLength.leadingTrailingSpaceCount}</span>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Phase 2 — User-Defined Validation Rules Builder & Runner
// ============================================================================

export const ValidationRulesPanel: React.FC<{
  workspaceId: string;
  tables: TableSchema[];
  selectedTable: string;
}> = ({ workspaceId, tables, selectedTable }) => {
  const [rules, setRules] = useState<ValidationRule[]>([]);
  const [report, setReport] = useState<ValidationRunReport | null>(null);
  const [history, setHistory] = useState<ValidationRunReport[]>([]);
  const [running, setRunning] = useState(false);
  const [inspectRuleId, setInspectRuleId] = useState<string | null>(null);

  // Builder form state
  const activeSchema = tables.find((t) => t.name === selectedTable) || tables[0];
  const cols = activeSchema?.columns || [];
  const [name, setName] = useState('');
  const [ruleType, setRuleType] = useState<ValidationRuleType>('not_null');
  const [columnName, setColumnName] = useState(cols[0]?.name || '');
  const [severity, setSeverity] = useState<ValidationRuleSeverity>('error');
  const [minVal, setMinVal] = useState('');
  const [maxVal, setMaxVal] = useState('');
  const [allowedCsv, setAllowedCsv] = useState('');
  const [pattern, setPattern] = useState('');
  const [compareCol, setCompareCol] = useState('');
  const [operator, setOperator] = useState<'=' | '!=' | '>' | '>=' | '<' | '<='>('<=');
  const [expression, setExpression] = useState('');
  const [refTable, setRefTable] = useState('');
  const [refColumn, setRefColumn] = useState('');

  useEffect(() => {
    if (cols.length > 0 && !cols.some((c) => c.name === columnName)) {
      setColumnName(cols[0].name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTable, tables]);

  const loadRulesAndRuns = async () => {
    try {
      const [rRes, hRes] = await Promise.all([
        apiFetch<{ rules: ValidationRule[] }>(
          `/api/v1/workspaces/${workspaceId}/prep/validation-rules?table=${encodeURIComponent(selectedTable)}`
        ),
        apiFetch<{ runs: ValidationRunReport[] }>(`/api/v1/workspaces/${workspaceId}/prep/validation-runs?limit=10`)
      ]);
      setRules(rRes.rules || []);
      setHistory(hRes.runs || []);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to load validation rules', 'error');
    }
  };

  useEffect(() => {
    void loadRulesAndRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, selectedTable]);

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      swalToast('Please enter a rule name', 'warning');
      return;
    }
    const config: ValidationRule['config'] = {};
    if (ruleType === 'range') {
      if (minVal !== '') config.min = Number(minVal);
      if (maxVal !== '') config.max = Number(maxVal);
    } else if (ruleType === 'allowed_values') {
      config.allowedValues = allowedCsv.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (ruleType === 'regex') {
      config.pattern = pattern.trim();
    } else if (ruleType === 'cross_column') {
      config.compareColumn = compareCol;
      config.operator = operator;
    } else if (ruleType === 'row_expression') {
      config.expression = expression.trim();
    } else if (ruleType === 'referential_integrity') {
      config.refTable = refTable;
      config.refColumn = refColumn;
    }

    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/prep/validation-rules`, {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          tableName: selectedTable,
          columnName: ruleType === 'row_expression' ? undefined : columnName,
          ruleType,
          severity,
          config
        })
      });
      setName('');
      swalToast('Validation rule saved', 'success');
      await loadRulesAndRuns();
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to create rule', 'error');
    }
  };

  const handleRunRules = async () => {
    setRunning(true);
    try {
      const res = await apiFetch<ValidationRunReport>(
        `/api/v1/workspaces/${workspaceId}/prep/validation-rules/run`,
        {
          method: 'POST',
          body: JSON.stringify({ tableName: selectedTable })
        }
      );
      setReport(res);
      await loadRulesAndRuns();
      swalToast(
        `Validation complete: ${res.passedRules}/${res.totalRules} passed (${res.overallStatus.toUpperCase()})`,
        res.overallStatus === 'passed' ? 'success' : res.overallStatus === 'warning' ? 'warning' : 'error'
      );
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Validation run failed', 'error');
    } finally {
      setRunning(false);
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/prep/validation-rules/${ruleId}`, { method: 'DELETE' });
      await loadRulesAndRuns();
      swalToast('Rule deleted', 'success');
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  };

  const refSchema = tables.find((t) => t.name === refTable);

  return (
    <div className="space-y-4">
      {/* Add Validation Rule Form */}
      <form
        onSubmit={handleCreateRule}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-bold">Create Validation Rule on "{selectedTable}"</h3>
          </div>
          <button
            type="button"
            onClick={() => void handleRunRules()}
            disabled={running || rules.length === 0}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {running ? 'Running…' : `Run All Rules (${rules.length})`}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 text-xs">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Rule name (e.g. Price must be positive)"
            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          />
          <select
            value={ruleType}
            onChange={(e) => setRuleType(e.target.value as ValidationRuleType)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          >
            <option value="not_null">Not Null</option>
            <option value="unique">Unique Key</option>
            <option value="range">Numeric Range (Min/Max)</option>
            <option value="allowed_values">Allowed Values List</option>
            <option value="regex">Regex Pattern</option>
            <option value="cross_column">Cross-Column Comparison</option>
            <option value="row_expression">Row SQL Predicate</option>
            <option value="referential_integrity">Referential Integrity (FK)</option>
          </select>

          {ruleType !== 'row_expression' && (
            <select
              value={columnName}
              onChange={(e) => setColumnName(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            >
              {cols.map((c) => (
                <option key={c.name} value={c.name}>{c.name}</option>
              ))}
            </select>
          )}

          <select
            value={severity}
            onChange={(e) => setSeverity(e.target.value as ValidationRuleSeverity)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
          >
            <option value="error">Severity: Error (Blocking)</option>
            <option value="warning">Severity: Warning</option>
          </select>
        </div>

        {/* Dynamic Rule Parameters */}
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {ruleType === 'range' && (
            <>
              <input
                type="number"
                step="any"
                value={minVal}
                onChange={(e) => setMinVal(e.target.value)}
                placeholder="Min value (optional)"
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 w-40"
              />
              <input
                type="number"
                step="any"
                value={maxVal}
                onChange={(e) => setMaxVal(e.target.value)}
                placeholder="Max value (optional)"
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 w-40"
              />
            </>
          )}
          {ruleType === 'allowed_values' && (
            <input
              type="text"
              value={allowedCsv}
              onChange={(e) => setAllowedCsv(e.target.value)}
              placeholder="Comma-separated allowed values (e.g. Completed, Pending, Cancelled)"
              className="flex-1 min-w-[260px] px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            />
          )}
          {ruleType === 'regex' && (
            <input
              type="text"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder="RE2 regex pattern (e.g. ^[A-Z]{2}-[0-9]{4}$)"
              className="flex-1 min-w-[260px] px-2.5 py-1.5 rounded-lg font-mono bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            />
          )}
          {ruleType === 'cross_column' && (
            <>
              <select
                value={operator}
                onChange={(e) => setOperator(e.target.value as typeof operator)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="<=">&le;</option>
                <option value="<">&lt;</option>
                <option value=">=">&ge;</option>
                <option value=">">&gt;</option>
                <option value="=">=</option>
                <option value="!=">!=</option>
              </select>
              <select
                value={compareCol}
                onChange={(e) => setCompareCol(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="">Select comparison column…</option>
                {cols.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </>
          )}
          {ruleType === 'row_expression' && (
            <input
              type="text"
              value={expression}
              onChange={(e) => setExpression(e.target.value)}
              placeholder="Boolean SQL expression (e.g. quantity * price >= discount)"
              className="flex-1 min-w-[280px] px-2.5 py-1.5 rounded-lg font-mono bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
            />
          )}
          {ruleType === 'referential_integrity' && (
            <>
              <select
                value={refTable}
                onChange={(e) => {
                  setRefTable(e.target.value);
                  setRefColumn('');
                }}
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="">Reference table…</option>
                {tables.map((t) => (
                  <option key={t.name} value={t.name}>{t.name}</option>
                ))}
              </select>
              <select
                value={refColumn}
                onChange={(e) => setRefColumn(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
              >
                <option value="">Reference column…</option>
                {(refSchema?.columns || []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </>
          )}

          <button
            type="submit"
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-500 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Rule
          </button>
        </div>
      </form>

      {/* Defined Rules List */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          Configured Rules ({rules.length})
        </h4>
        {rules.length === 0 ? (
          <div className="text-xs text-slate-400 py-4 text-center">
            No validation rules defined for "{selectedTable}" yet. Add one above to enforce data contracts.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {rules.map((r) => {
              const res = report?.results.find((x) => x.ruleId === r.id);
              return (
                <div key={r.id} className="py-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      {res ? (
                        res.status === 'passed' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                        ) : res.severity === 'warning' ? (
                          <AlertTriangle className="w-4 h-4 text-amber-500" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-500" />
                        )
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-slate-300 dark:bg-slate-600" />
                      )}
                      <span className="font-semibold">{r.name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono">
                        {r.ruleType}
                      </span>
                      {r.columnName && <span className="text-slate-400 font-mono">[{r.columnName}]</span>}
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                          r.severity === 'error'
                            ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                            : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {r.severity}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {res && (
                        <span className="font-mono text-[11px]">
                          {res.status === 'error'
                            ? `Error: ${res.errorMessage}`
                            : `${res.passRatePct}% pass (${res.failedRows.toLocaleString()} failed)`}
                        </span>
                      )}
                      {res && res.sampleFailedRows.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectRuleId(inspectRuleId === r.id ? null : r.id)}
                          className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          Inspect ({res.sampleFailedRows.length})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteRule(r.id)}
                        className="p-1 rounded text-slate-400 hover:text-rose-500 cursor-pointer"
                        title="Delete rule"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {inspectRuleId === r.id && res && res.sampleFailedRows.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2">
                      <table className="w-full text-[11px] font-mono">
                        <thead>
                          <tr className="text-left text-slate-400 border-b border-slate-200 dark:border-slate-800">
                            {Object.keys(res.sampleFailedRows[0]).map((k) => (
                              <th key={k} className="px-2 py-1">{k}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {res.sampleFailedRows.slice(0, 10).map((row, idx) => (
                            <tr key={idx} className="border-b border-slate-100 dark:border-slate-900">
                              {Object.values(row).map((v, j) => (
                                <td key={j} className="px-2 py-1 truncate max-w-[180px]">
                                  {v === null || v === undefined ? 'NULL' : String(v)}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Validation Runs */}
      {history.length > 0 && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Recent Validation Runs
          </h4>
          <div className="space-y-1.5 text-xs">
            {history.slice(0, 5).map((run) => (
              <div key={run.id} className="flex items-center justify-between text-[11px] py-1 border-b border-slate-100 dark:border-slate-800 last:border-0">
                <span className="font-mono text-slate-500">{new Date(run.executedAt).toLocaleString()}</span>
                <span>
                  {run.passedRules}/{run.totalRules} passed · {run.failedErrorRules} errors · {run.failedWarningRules} warnings
                </span>
                <span
                  className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                    run.overallStatus === 'passed'
                      ? 'bg-emerald-500/10 text-emerald-600'
                      : run.overallStatus === 'warning'
                      ? 'bg-amber-500/10 text-amber-600'
                      : 'bg-rose-500/10 text-rose-600'
                  }`}
                >
                  {run.overallStatus}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
