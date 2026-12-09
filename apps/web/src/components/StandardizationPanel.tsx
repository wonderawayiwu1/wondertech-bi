import React, { useEffect, useState } from 'react';
import { Sparkles, Check, ShieldCheck, RefreshCw, AlertTriangle, BookOpen } from 'lucide-react';
import type {
  ColumnStandardizationReport,
  StandardizationDictionary,
  TableSchema
} from '@wondertech/shared';
import { apiFetch } from '../api';

interface StandardizationPanelProps {
  workspaceId: string;
  tableName: string;
  schema?: TableSchema;
  onApplied?: () => void;
}

export const StandardizationPanel: React.FC<StandardizationPanelProps> = ({
  workspaceId,
  tableName,
  schema,
  onApplied
}) => {
  const textColumns = (schema?.columns || []).filter((c) => /(VARCHAR|TEXT|STRING)/i.test(c.type));
  const [selectedColumn, setSelectedColumn] = useState<string>(textColumns[0]?.name || '');
  const [dictionaries, setDictionaries] = useState<StandardizationDictionary[]>([]);
  const [selectedDictId, setSelectedDictId] = useState<string>('');
  const [report, setReport] = useState<ColumnStandardizationReport | null>(null);
  const [selectedMap, setSelectedMap] = useState<Record<string, boolean>>({});
  const [preserveRawColumn, setPreserveRawColumn] = useState<boolean>(true);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');

  useEffect(() => {
    if (textColumns.length > 0 && !textColumns.some((c) => c.name === selectedColumn)) {
      setSelectedColumn(textColumns[0].name);
    }
  }, [tableName, schema]);

  useEffect(() => {
    apiFetch<{ dictionaries: StandardizationDictionary[] }>(
      `/api/v1/workspaces/${workspaceId}/prep/standardize/dictionaries`
    )
      .then((res) => setDictionaries(res.dictionaries || []))
      .catch(() => setDictionaries([]));
  }, [workspaceId]);

  const runAnalysis = async () => {
    if (!tableName || !selectedColumn) return;
    setBusy(true);
    setStatusMsg('');
    try {
      const res = await apiFetch<ColumnStandardizationReport>(
        `/api/v1/workspaces/${workspaceId}/prep/standardize/analyze`,
        {
          method: 'POST',
          body: JSON.stringify({
            tableName,
            columnName: selectedColumn,
            dictionaryId: selectedDictId || undefined
          })
        }
      );
      setReport(res);
      const defaults: Record<string, boolean> = {};
      for (const s of res.suggestions) {
        defaults[s.originalValue] = s.autoSafe;
      }
      setSelectedMap(defaults);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Standardization analysis failed');
    } finally {
      setBusy(false);
    }
  };

  const applySelected = async () => {
    if (!report) return;
    const mappings = report.suggestions
      .filter((s) => selectedMap[s.originalValue])
      .map((s) => ({ originalValue: s.originalValue, canonicalValue: s.canonicalValue }));
    if (mappings.length === 0) return;
    setBusy(true);
    setStatusMsg('');
    try {
      const res = await apiFetch<{ updatedRows: number; preservedColumn?: string }>(
        `/api/v1/workspaces/${workspaceId}/prep/standardize/apply`,
        {
          method: 'POST',
          body: JSON.stringify({
            tableName,
            columnName: selectedColumn,
            mappings,
            preserveRawColumn
          })
        }
      );
      setStatusMsg(
        `Standardized ${(res.updatedRows || 0).toLocaleString()} row(s) in "${selectedColumn}"` +
          (res.preservedColumn ? ` (original values preserved in "${res.preservedColumn}")` : '') +
          '.'
      );
      onApplied?.();
      await runAnalysis();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to apply standardization');
    } finally {
      setBusy(false);
    }
  };

  const selectedCount = report ? report.suggestions.filter((s) => selectedMap[s.originalValue]).length : 0;
  const totalAffected = report ? report.suggestions.reduce((acc, s) => acc + s.frequency, 0) : 0;

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-500" /> Semantic Value Standardization
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Normalize casing, punctuation, synonyms, abbreviations, and typos while protecting distinct entities (e.g. administrative regions).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={selectedColumn}
            onChange={(e) => setSelectedColumn(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
          >
            {textColumns.map((c) => (
              <option key={c.name} value={c.name}>
                Column: {c.name}
              </option>
            ))}
          </select>
          <select
            value={selectedDictId}
            onChange={(e) => setSelectedDictId(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
          >
            <option value="">Auto-detect Dictionary</option>
            {dictionaries.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || !selectedColumn}
            onClick={runAnalysis}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Scan Column
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
          {statusMsg}
        </div>
      )}

      {report && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-50 dark:bg-slate-950 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Distinct values: <strong>{report.distinctBefore}</strong> → <strong>{report.distinctAfterAuto}</strong>
              </span>
              <span>
                Affected rows: <strong>{totalAffected.toLocaleString()}</strong>
              </span>
              {report.detectedDictionaryId && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 font-semibold">
                  <BookOpen className="w-3 h-3" /> {report.detectedDictionaryId}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveRawColumn}
                  onChange={(e) => setPreserveRawColumn(e.target.checked)}
                />
                <span>Preserve raw column ({selectedColumn}_raw)</span>
              </label>
              <button
                type="button"
                disabled={busy || selectedCount === 0}
                onClick={applySelected}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" /> Apply Selected ({selectedCount})
              </button>
            </div>
          </div>

          {report.suggestions.length === 0 ? (
            <div className="p-4 rounded-xl bg-emerald-500/5 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              No value inconsistencies detected in "{report.columnName}". All {report.distinctBefore} distinct values are clean.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="p-2 text-left">Apply</th>
                    <th className="p-2 text-left">Raw Value</th>
                    <th className="p-2 text-left">Canonical Value</th>
                    <th className="p-2 text-right">Rows</th>
                    <th className="p-2 text-center">Confidence</th>
                    <th className="p-2 text-left">Classification</th>
                    <th className="p-2 text-left">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.suggestions.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="p-2">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedMap[s.originalValue])}
                          onChange={(e) =>
                            setSelectedMap((prev) => ({ ...prev, [s.originalValue]: e.target.checked }))
                          }
                        />
                      </td>
                      <td className="p-2 font-mono text-rose-600 dark:text-rose-400">{s.originalValue}</td>
                      <td className="p-2 font-mono font-bold text-emerald-600 dark:text-emerald-400">
                        {s.canonicalValue}
                      </td>
                      <td className="p-2 text-right">{s.frequency.toLocaleString()}</td>
                      <td className="p-2 text-center font-semibold">{s.confidence}%</td>
                      <td className="p-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            s.autoSafe
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : s.classification === 'ambiguous'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                          }`}
                        >
                          {s.classification} {s.autoSafe ? '· auto-safe' : '· review'}
                        </span>
                      </td>
                      <td className="p-2 text-slate-500 dark:text-slate-400">{s.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            Protected distinct entities (such as distinct administrative regions) are never merged automatically.
          </div>
        </div>
      )}
    </div>
  );
};
