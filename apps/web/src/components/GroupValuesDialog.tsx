import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Layers, Loader2, Sparkles, X } from 'lucide-react';
import { apiFetch } from '../api';

/**
 * Group Values: combine a column's labels into categories in a NEW column (Power BI "Groups").
 * e.g. 15 vehicle types -> Agricultural / Bike / Bus / Car / Other / Van, or 5 light conditions -> Day / Dark.
 * Suggestions (domain rules, shared prefixes, validated AI) pre-fill an editable value -> group table.
 */

interface Suggestion {
  id: string;
  title: string;
  source: 'domain' | 'prefix' | 'ai';
  newColumn: string;
  groups: Record<string, string[]>;
  coveragePct: number;
  otherwise: 'keep' | 'null' | { label: string };
  note?: string;
}

interface SuggestionsResponse {
  values: { value: string; count: number }[];
  suggestions: Suggestion[];
  truncated: boolean;
}

type Otherwise = 'keep' | 'null' | 'label';

export const GroupValuesDialog: React.FC<{
  workspaceId: string;
  table: string;
  column: string;
  onClose: () => void;
  onApply: (payload: Record<string, unknown>, label: string) => void;
}> = ({ workspaceId, table, column, onClose, onApply }) => {
  const [data, setData] = useState<SuggestionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState('');
  const [assign, setAssign] = useState<Record<string, string>>({});
  const [newColumn, setNewColumn] = useState(`${column}_group`);
  const [otherwise, setOtherwise] = useState<Otherwise>('keep');
  const [otherLabel, setOtherLabel] = useState('Other');
  const [activeId, setActiveId] = useState<string>('');
  // 'new' = add a grouped column next to the original; 'replace' = overwrite the original column's values.
  const [target, setTarget] = useState<'new' | 'replace'>('new');

  const base = `/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(table)}/columns/${encodeURIComponent(column)}/group-suggestions`;

  const applySuggestion = (s: Suggestion) => {
    const next: Record<string, string> = {};
    for (const [label, vals] of Object.entries(s.groups)) for (const v of vals) next[v] = label;
    setAssign(next);
    setNewColumn(s.newColumn);
    setActiveId(s.id);
    if (typeof s.otherwise === 'object') {
      setOtherwise('label');
      setOtherLabel(s.otherwise.label);
    } else setOtherwise(s.otherwise);
  };

  useEffect(() => {
    apiFetch<SuggestionsResponse>(base)
      .then((res) => {
        setData(res);
        if (res.suggestions[0]) applySuggestion(res.suggestions[0]);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  const askAi = async () => {
    setAiLoading(true);
    try {
      const res = await apiFetch<SuggestionsResponse>(`${base}?ai=1`);
      const ai = res.suggestions.find((s) => s.source === 'ai');
      if (!ai) {
        setError('AI could not produce a valid grouping (or no AI provider is configured). Use a suggestion or edit the groups.');
        return;
      }
      setData((d) => (d ? { ...d, suggestions: [...d.suggestions.filter((s) => s.source !== 'ai'), ai] } : res));
      applySuggestion(ai);
      setError('');
    } finally {
      setAiLoading(false);
    }
  };

  const groupNames = useMemo(() => [...new Set(Object.values(assign).filter(Boolean))].sort(), [assign]);
  const groupTotals = useMemo(() => {
    const t: Record<string, number> = {};
    for (const v of data?.values || []) {
      const g = assign[v.value];
      if (g) t[g] = (t[g] || 0) + v.count;
    }
    return t;
  }, [assign, data]);
  const unassigned = (data?.values || []).filter((v) => !assign[v.value]);

  const apply = () => {
    const groups: Record<string, string[]> = {};
    for (const [v, g] of Object.entries(assign)) if (g.trim()) (groups[g.trim()] ||= []).push(v);
    const outColumn = target === 'replace' ? column : newColumn.trim();
    onApply(
      {
        type: 'group_values',
        table,
        column,
        newColumn: outColumn,
        groups,
        otherwise: otherwise === 'label' ? { label: otherLabel.trim() || 'Other' } : otherwise
      },
      target === 'replace'
        ? `Group ${column} into ${Object.keys(groups).length} categories (replaced values in "${column}")`
        : `Group ${column} into ${Object.keys(groups).length} categories (new column "${outColumn}")`
    );
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label={`Group values of ${column}`} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-3xl max-h-[88vh] overflow-hidden flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
              <Layers className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">Group values of “{column}”</h2>
              <p className="text-[12px] text-slate-500 dark:text-slate-400">Creates a new column with the group of each row. The original column is not changed; the step can be undone.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading && (
            <div className="flex items-center gap-2 text-[12.5px] text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Reading every value of the column…
            </div>
          )}
          {error && <div className="rounded-lg bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-300">{error}</div>}

          {data && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {data.suggestions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => applySuggestion(s)}
                    className={`rounded-xl border px-3 py-1.5 text-[12px] font-semibold cursor-pointer transition ${
                      activeId === s.id
                        ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-indigo-300'
                    }`}
                    title={s.note}
                  >
                    {s.source === 'ai' && <Sparkles className="inline h-3.5 w-3.5 mr-1" />}
                    {s.title}
                  </button>
                ))}
                <button type="button" onClick={askAi} disabled={aiLoading} className="rounded-xl border border-violet-200 dark:border-violet-500/30 bg-violet-50 dark:bg-violet-500/10 px-3 py-1.5 text-[12px] font-semibold text-violet-700 dark:text-violet-300 cursor-pointer disabled:opacity-60">
                  {aiLoading ? <Loader2 className="inline h-3.5 w-3.5 mr-1 animate-spin" /> : <Sparkles className="inline h-3.5 w-3.5 mr-1" />} Suggest with AI
                </button>
                {data.suggestions.length === 0 && <span className="text-[12px] text-slate-500">No automatic grouping recognised; type group names below.</span>}
              </div>

              <fieldset className="rounded-xl border border-slate-200 dark:border-slate-700 p-3">
                <legend className="px-1 text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">Where to put the result</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-[12px] ${target === 'new' ? 'border-indigo-400 bg-indigo-50/70 dark:bg-indigo-500/10' : 'border-slate-200 dark:border-slate-700'}`}>
                    <input type="radio" name="wt-group-target" checked={target === 'new'} onChange={() => setTarget('new')} className="mt-0.5 accent-indigo-600" />
                    <span>
                      <span className="block font-semibold text-slate-900 dark:text-white">Add a new column</span>
                      <span className="text-slate-500 dark:text-slate-400">Keeps “{column}” as it is and adds the groups right next to it.</span>
                    </span>
                  </label>
                  <label className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2.5 text-[12px] ${target === 'replace' ? 'border-indigo-400 bg-indigo-50/70 dark:bg-indigo-500/10' : 'border-slate-200 dark:border-slate-700'}`}>
                    <input type="radio" name="wt-group-target" checked={target === 'replace'} onChange={() => setTarget('replace')} className="mt-0.5 accent-indigo-600" />
                    <span>
                      <span className="block font-semibold text-slate-900 dark:text-white">Replace values in “{column}”</span>
                      <span className="text-slate-500 dark:text-slate-400">The column itself shows the groups (e.g. Wet instead of Snow). Undo restores it.</span>
                    </span>
                  </label>
                </div>
              </fieldset>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-1">
                  New column name
                  <input
                    value={target === 'replace' ? column : newColumn}
                    disabled={target === 'replace'}
                    onChange={(e) => setNewColumn(e.target.value)}
                    className="mt-1 block w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono text-[12px] disabled:opacity-60"
                  />
                </label>
                <label className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300 sm:col-span-2">
                  Values not in any group
                  <div className="mt-1 flex gap-2">
                    <select value={otherwise} onChange={(e) => setOtherwise(e.target.value as Otherwise)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-[12px]">
                      <option value="keep">Keep their own label</option>
                      <option value="label">Put in a group named…</option>
                      <option value="null">Leave empty (NULL)</option>
                    </select>
                    {otherwise === 'label' && <input value={otherLabel} onChange={(e) => setOtherLabel(e.target.value)} className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[12px]" />}
                  </div>
                </label>
              </div>

              {groupNames.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {groupNames.map((g) => (
                    <span key={g} className="rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-1 text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                      {g} <span className="tabular-nums text-slate-400">· {(groupTotals[g] || 0).toLocaleString()} rows</span>
                    </span>
                  ))}
                </div>
              )}

              <datalist id="wt-group-names">
                {groupNames.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                <table className="w-full text-[12px]">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Value</th>
                      <th className="text-right px-3 py-2 font-semibold">Rows</th>
                      <th className="text-left px-3 py-2 font-semibold">Group</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.values.map((v) => (
                      <tr key={v.value}>
                        <td className="px-3 py-1.5 text-slate-800 dark:text-slate-100">{v.value}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{v.count.toLocaleString()}</td>
                        <td className="px-3 py-1">
                          <input
                            list="wt-group-names"
                            value={assign[v.value] || ''}
                            onChange={(e) => setAssign((a) => ({ ...a, [v.value]: e.target.value }))}
                            placeholder={otherwise === 'keep' ? '(keeps its label)' : otherwise === 'null' ? '(empty)' : otherLabel}
                            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[12px]"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {data.truncated && <p className="text-[11px] text-amber-700 dark:text-amber-300">This column has more than 400 distinct values; values not listed follow the “not in any group” rule.</p>}
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-100 dark:border-slate-800">
          <span className="text-[11.5px] text-slate-500">
            {groupNames.length} group(s) · {unassigned.length} value(s) not in a group
          </span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-[12px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              disabled={(target === 'new' && !newColumn.trim()) || groupNames.length === 0}
              onClick={apply}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40 cursor-pointer"
            >
              {target === 'replace' ? `Replace values in “${column}”` : `Create “${newColumn.trim() || 'column'}”`}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
