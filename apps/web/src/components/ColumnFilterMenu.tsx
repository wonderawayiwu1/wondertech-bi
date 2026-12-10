import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownAZ, ArrowUpAZ, Filter, Layers, Loader2, Search, X } from 'lucide-react';
import { apiFetch } from '../api';

/**
 * Power Query style "Sort & Filter" menu for one column.
 *
 * Values come from the WHOLE table (DuckDB GROUP BY over every row), not from the rows on the current page, and
 * search runs in DuckDB. Selection is stored as "all except these" or "only these", so applying a filter never
 * touches a value the user did not see: with millions of distinct values the menu can show only the top ones,
 * and an unseen value is neither excluded (all-except mode) nor silently included (only mode).
 * NULLs are an explicit "(Blank)" choice, sent as filter_rows.nulls, so they are never dropped by accident.
 */

interface ValuesResponse {
  values: { value: string; count: number }[];
  truncated: boolean;
  totalRows: number;
  nullCount: number;
  approxDistinct: number;
}

type FilterPayload = Record<string, unknown>;

export const ColumnFilterMenu: React.FC<{
  workspaceId: string;
  table: string;
  column: string;
  onClose: () => void;
  onApply: (payload: FilterPayload, label: string) => void;
  /** Opens the Group Values dialog for this column. */
  onGroupValues?: () => void;
  /** Header button position: the menu floats above the page so the grid's scroll box never clips it. */
  anchorRect?: { top: number; bottom: number; left: number; right: number } | null;
}> = ({ workspaceId, table, column, onClose, onApply, onGroupValues, anchorRect }) => {
  const menuRef = useRef<HTMLDivElement>(null);
  // Click outside or Escape closes the menu.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const path = e.composedPath();
      // The header toggle buttons open/close the menu themselves.
      if (path.some((el) => el instanceof HTMLElement && el.title === 'Sort & Filter column')) return;
      if (menuRef.current && !path.includes(menuRef.current)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const t = setTimeout(() => document.addEventListener('mousedown', onDown), 0);
    document.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  const [search, setSearch] = useState('');
  const [data, setData] = useState<ValuesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Selection: mode 'except' = every value except `set`; mode 'only' = just the values in `set`.
  const [mode, setMode] = useState<'except' | 'only'>('except');
  const [set, setSet] = useState<Set<string>>(new Set());
  const [keepBlank, setKeepBlank] = useState(true);
  // Counts seen across searches, so "rows kept" stays exact for every value the user touched.
  const counts = useRef(new Map<string, number>());
  const base = useRef<ValuesResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      const q = new URLSearchParams({ limit: '500' });
      if (search.trim()) q.set('search', search.trim());
      apiFetch<ValuesResponse>(`/api/v1/workspaces/${workspaceId}/tables/${encodeURIComponent(table)}/columns/${encodeURIComponent(column)}/values?${q}`)
        .then((res) => {
          if (cancelled) return;
          for (const v of res.values) counts.current.set(v.value, v.count);
          if (!search.trim()) base.current = res;
          setData(res);
          setError('');
        })
        .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)))
        .finally(() => !cancelled && setLoading(false));
    }, search ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [workspaceId, table, column, search]);

  const stats = base.current || data;
  const isChecked = (v: string) => (mode === 'except' ? !set.has(v) : set.has(v));
  const toggle = (v: string) =>
    setSet((prev) => {
      const next = new Set(prev);
      if (next.has(v)) next.delete(v);
      else next.add(v);
      return next;
    });

  const list = useMemo(() => {
    const vals = data?.values || [];
    // A complete list reads best alphabetically; a truncated one keeps the most frequent values first.
    return data && !data.truncated ? [...vals].sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true })) : vals;
  }, [data]);

  const total = stats?.totalRows ?? 0;
  const nulls = stats?.nullCount ?? 0;
  const sumOf = (vals: Iterable<string>) => {
    let n = 0;
    for (const v of vals) n += counts.current.get(v) ?? 0;
    return n;
  };
  const keptRows = mode === 'except' ? total - sumOf(set) - (keepBlank ? 0 : nulls) : sumOf(set) + (keepBlank ? nulls : 0);
  const noChange = mode === 'except' && set.size === 0 && keepBlank;
  const removesEverything = mode === 'only' && set.size === 0 && !keepBlank;

  const apply = () => {
    if (noChange) return onClose();
    const nullsMode = keepBlank ? 'keep' : 'drop';
    let payload: FilterPayload;
    let label: string;
    if (mode === 'except') {
      if (set.size === 0) {
        payload = { type: 'filter_rows', table, column, operator: 'not_null', value: '' };
        label = `Remove blanks in ${column}`;
      } else {
        payload = { type: 'filter_rows', table, column, operator: 'not_in', value: [...set], nulls: nullsMode };
        label = `Filter ${column}: exclude ${set.size} value${set.size > 1 ? 's' : ''}`;
      }
    } else if (set.size === 0) {
      payload = { type: 'filter_rows', table, column, operator: 'is_null', value: '' };
      label = `Keep only blanks in ${column}`;
    } else {
      payload = { type: 'filter_rows', table, column, operator: 'in', value: [...set], nulls: nullsMode };
      label = `Filter ${column}: keep ${set.size} value${set.size > 1 ? 's' : ''}`;
    }
    onClose();
    onApply(payload, label);
  };

  const MENU_W = 320;
  const floating: React.CSSProperties | undefined = anchorRect
    ? {
        position: 'fixed',
        top: Math.min(anchorRect.bottom + 6, window.innerHeight - 220),
        left: Math.max(8, Math.min(anchorRect.right - MENU_W, window.innerWidth - MENU_W - 8)),
        width: MENU_W,
        maxHeight: Math.max(220, window.innerHeight - Math.min(anchorRect.bottom + 6, window.innerHeight - 220) - 12),
        overflowY: 'auto'
      }
    : undefined;

  const menu = (
    <div
      ref={menuRef}
      role="dialog"
      aria-label={`Sort and filter ${column}`}
      onClick={(e) => e.stopPropagation()}
      style={floating}
      className={`${floating ? 'z-[60]' : 'absolute left-0 top-full mt-1 w-80 max-w-[85vw] z-30'} rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl p-3 text-left font-normal space-y-2.5 normal-case tracking-normal`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2">
        <div className="min-w-0">
          <div className="text-[12px] font-bold text-slate-800 dark:text-white truncate">{column}</div>
          <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
            {stats ? `Values from all ${total.toLocaleString()} rows · ~${stats.approxDistinct.toLocaleString()} distinct` : 'Reading the whole table…'}
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close filter" className="shrink-0 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        <button
          type="button"
          onClick={() => {
            onClose();
            onApply({ type: 'sort_table', table, column, direction: 'ASC' }, `Sort ${column} ASC`);
          }}
          className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
        >
          <ArrowUpAZ className="w-3.5 h-3.5" /> Sort A→Z
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onApply({ type: 'sort_table', table, column, direction: 'DESC' }, `Sort ${column} DESC`);
          }}
          className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
        >
          <ArrowDownAZ className="w-3.5 h-3.5" /> Sort Z→A
        </button>
      </div>

      <button
        type="button"
        onClick={() => {
          onClose();
          onApply({ type: 'remove_empty_rows', table, column }, `Remove empty in ${column}`);
        }}
        className="w-full inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
      >
        <Filter className="w-3.5 h-3.5 text-indigo-500" /> Remove Empty / NULLs
        {stats && <span className="ml-auto text-[10.5px] font-normal text-slate-400 tabular-nums">{nulls.toLocaleString()} blank</span>}
      </button>

      {onGroupValues && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onGroupValues();
          }}
          className="w-full inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-indigo-50 dark:hover:bg-indigo-500/10 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 cursor-pointer"
        >
          <Layers className="w-3.5 h-3.5" /> Group values into categories…
        </button>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search all values…"
          className="block w-full box-border pl-7 pr-7 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-[11.5px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
        />
        {loading && <Loader2 className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-indigo-500 animate-spin" />}
      </div>

      <div className="max-h-56 overflow-y-auto space-y-0.5 text-[11.5px] pr-0.5">
        {error && <div className="px-1 py-2 text-rose-600 text-[11px]">{error}</div>}
        {!search.trim() && nulls > 0 && (
          <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
            <input type="checkbox" checked={keepBlank} onChange={(e) => setKeepBlank(e.target.checked)} className="accent-indigo-600 shrink-0" />
            <span className="italic text-slate-500 dark:text-slate-400">(Blank)</span>
            <span className="ml-auto text-[10.5px] text-slate-400 tabular-nums">{nulls.toLocaleString()}</span>
          </label>
        )}
        {list.map((v) => (
          <label key={v.value} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
            <input type="checkbox" checked={isChecked(v.value)} onChange={() => toggle(v.value)} className="accent-indigo-600 shrink-0" />
            <span className="truncate text-slate-700 dark:text-slate-200" title={v.value}>
              {v.value === '' ? <span className="italic text-slate-400">(empty text)</span> : v.value}
            </span>
            <span className="ml-auto text-[10.5px] text-slate-400 tabular-nums">{v.count.toLocaleString()}</span>
          </label>
        ))}
        {!loading && data && list.length === 0 && <div className="px-1 py-2 text-slate-400 text-[11px]">No values match “{search}”.</div>}
      </div>

      {data?.truncated && (
        <div className="rounded-lg bg-amber-50 dark:bg-amber-500/10 px-2 py-1.5 text-[10.5px] leading-snug text-amber-800 dark:text-amber-300">
          Showing the {data.values.length.toLocaleString()} most frequent values. Search to find others; values you have not seen are never changed by this filter.
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-2 text-[10.5px] font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode('except');
              setSet(new Set());
              setKeepBlank(true);
            }}
            className="text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
          >
            Select all
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('only');
              setSet(new Set());
              setKeepBlank(false);
            }}
            className="text-slate-500 dark:text-slate-400 hover:underline cursor-pointer"
          >
            Clear all
          </button>
        </div>
        <button
          type="button"
          disabled={removesEverything || !stats}
          onClick={apply}
          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
        >
          {noChange ? 'Close' : 'Apply Filter'}
        </button>
      </div>
      {stats && !noChange && (
        <div className="text-[10.5px] text-slate-500 dark:text-slate-400 tabular-nums">
          {removesEverything ? 'Select at least one value.' : `Keeps ${Math.max(0, keptRows).toLocaleString()} of ${total.toLocaleString()} rows (whole table).`}
        </div>
      )}
    </div>
  );
  return floating ? createPortal(menu, document.body) : menu;
};
