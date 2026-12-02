import React, { useEffect, useState } from 'react';
import {
  GitBranch,
  Sparkles,
  Plus,
  Trash2,
  KeyRound,
  Hash,
  Calendar,
  Tag,
  Calculator,
  BookOpen,
  LayoutGrid,
  AlertTriangle
} from 'lucide-react';
import type {
  TableSchema,
  TableRelationship,
  CalculatedMeasure,
  TableNodePosition,
  GlossaryTerm
} from '@wondertech/shared';
import { apiFetch } from '../api';

interface ModelViewPageProps {
  workspaceId: string;
}

function computeStarLayout(tables: TableSchema[], rels: TableRelationship[]): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {};
  if (tables.length === 0) return out;

  // Score central fact table (most outgoing relationships + measures)
  const sorted = [...tables].sort((a, b) => {
    const aOut = rels.filter((r) => r.fromTable === a.name).length * 3 + a.columns.filter((c) => c.isMeasure).length;
    const bOut = rels.filter((r) => r.fromTable === b.name).length * 3 + b.columns.filter((c) => c.isMeasure).length;
    return bOut - aOut;
  });

  const center = sorted[0];
  const others = sorted.slice(1);
  out[center.name] = { x: 460, y: 210 };

  const radiusX = 390;
  const radiusY = 200;
  others.forEach((t, i) => {
    const angle = (2 * Math.PI * i) / Math.max(1, others.length) - Math.PI / 2;
    out[t.name] = {
      x: Math.max(24, Math.round(460 + Math.cos(angle) * radiusX)),
      y: Math.max(24, Math.round(210 + Math.sin(angle) * radiusY))
    };
  });
  return out;
}

export const ModelViewPage: React.FC<ModelViewPageProps> = ({ workspaceId }) => {
  const [tables, setTables] = useState<TableSchema[]>([]);
  const [relationships, setRelationships] = useState<TableRelationship[]>([]);
  const [measures, setMeasures] = useState<CalculatedMeasure[]>([]);
  const [glossary, setGlossary] = useState<GlossaryTerm[]>([]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [dragging, setDragging] = useState<{ table: string; offsetX: number; offsetY: number } | null>(null);
  const [msg, setMsg] = useState('');

  const [newRel, setNewRel] = useState({
    fromTable: '',
    fromColumn: '',
    toTable: '',
    toColumn: '',
    cardinality: 'many-to-one' as TableRelationship['cardinality'],
    joinType: 'LEFT' as TableRelationship['joinType']
  });

  const [newMeasure, setNewMeasure] = useState({
    name: '',
    tableName: '',
    expression: '',
    format: 'currency' as CalculatedMeasure['format'],
    description: ''
  });

  const [newTerm, setNewTerm] = useState({
    term: '',
    synonyms: '',
    definition: '',
    formulaHint: ''
  });

  const loadModel = async () => {
    const [res, gl] = await Promise.all([
      apiFetch<{
        tables: TableSchema[];
        relationships: TableRelationship[];
        measures: CalculatedMeasure[];
        nodePositions: TableNodePosition[];
      }>(`/api/v1/workspaces/${workspaceId}/model`),
      apiFetch<GlossaryTerm[]>(`/api/v1/workspaces/${workspaceId}/glossary`)
    ]);
    setTables(res.tables);
    setRelationships(res.relationships);
    setMeasures(res.measures);
    setGlossary(gl);

    if (res.nodePositions.length > 0) {
      const posMap: Record<string, { x: number; y: number }> = {};
      res.nodePositions.forEach((p) => {
        posMap[p.tableName] = { x: p.x, y: p.y };
      });
      const defaults = computeStarLayout(res.tables, res.relationships);
      res.tables.forEach((t) => {
        if (!posMap[t.name]) posMap[t.name] = defaults[t.name] || { x: 40, y: 40 };
      });
      setPositions(posMap);
    } else {
      setPositions(computeStarLayout(res.tables, res.relationships));
    }

    if (res.tables.length >= 2 && !newRel.fromTable) {
      setNewRel((prev) => ({ ...prev, fromTable: res.tables[0].name, toTable: res.tables[1].name }));
    }
    if (res.tables[0] && !newMeasure.tableName) {
      setNewMeasure((prev) => ({ ...prev, tableName: res.tables[0].name }));
    }
  };

  useEffect(() => {
    loadModel().catch(() => {});
  }, [workspaceId]);

  const savePositions = async (nextPos: Record<string, { x: number; y: number }>) => {
    const arr = Object.entries(nextPos).map(([tableName, p]) => ({ tableName, x: p.x, y: p.y }));
    await apiFetch(`/api/v1/workspaces/${workspaceId}/model/positions`, {
      method: 'PUT',
      body: JSON.stringify(arr)
    }).catch(() => {});
  };

  const arrangeStarSchema = () => {
    const next = computeStarLayout(tables, relationships);
    setPositions(next);
    savePositions(next);
    setMsg('Arranged tables in a clean Star-Schema layout around your primary fact table.');
  };

  const autoDetect = async () => {
    setMsg('Verifying primary/foreign key uniqueness & overlap in DuckDB...');
    const res = await apiFetch<{ added: number; relationships: TableRelationship[] }>(
      `/api/v1/workspaces/${workspaceId}/model/auto-detect`,
      { method: 'POST' }
    );
    setRelationships(res.relationships);
    const next = computeStarLayout(tables, res.relationships);
    setPositions(next);
    savePositions(next);
    setMsg(
      res.added > 0
        ? `Auto-detected ${res.added} uniqueness-verified Star Schema relationship(s)!`
        : 'All valid many-to-one relationships are already mapped.'
    );
  };

  const addRelationship = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRel.fromTable || !newRel.fromColumn || !newRel.toTable || !newRel.toColumn) return;
    await apiFetch(`/api/v1/workspaces/${workspaceId}/relationships`, {
      method: 'POST',
      body: JSON.stringify({ ...newRel, active: true })
    });
    await loadModel();
  };

  const addMeasure = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMeasure.name || !newMeasure.expression) return;
    await apiFetch(`/api/v1/workspaces/${workspaceId}/measures`, {
      method: 'POST',
      body: JSON.stringify(newMeasure)
    });
    setNewMeasure({ name: '', tableName: tables[0]?.name || '', expression: '', format: 'currency', description: '' });
    await loadModel();
  };

  const addGlossaryTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTerm.term || !newTerm.definition) return;
    await apiFetch(`/api/v1/workspaces/${workspaceId}/glossary`, {
      method: 'POST',
      body: JSON.stringify({
        term: newTerm.term.trim(),
        synonyms: newTerm.synonyms.split(',').map((s) => s.trim()).filter(Boolean),
        definition: newTerm.definition.trim(),
        formulaHint: newTerm.formulaHint.trim() || undefined
      })
    });
    setNewTerm({ term: '', synonyms: '', definition: '', formulaHint: '' });
    await loadModel();
  };

  const fromSchema = tables.find((t) => t.name === newRel.fromTable);
  const toSchema = tables.find((t) => t.name === newRel.toTable);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight flex items-center gap-2 text-[#22242B] dark:text-white">
            <GitBranch className="w-5 h-5 text-[#509EE3]" /> Data Studio — Semantic Model, Metrics &amp; Glossary
          </h1>
          <p className="text-xs text-[#696E7B] dark:text-slate-400">
            Define once, used everywhere: WonderBot, Semantic Search, and Visual Queries all inherit your verified joins, metrics, and glossary definitions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={arrangeStarSchema}
            className="px-3.5 py-2 rounded-xl border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-[#509EE3] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LayoutGrid className="w-3.5 h-3.5 text-[#509EE3]" /> Star-Schema Layout
          </button>
          <button
            onClick={autoDetect}
            className="px-4 py-2 rounded-xl bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-2xs"
          >
            <Sparkles className="w-3.5 h-3.5" /> Auto-Detect Verified Joins
          </button>
        </div>
      </div>

      {msg && (
        <div className="px-4 py-2.5 rounded-xl bg-[#EEF6FC] dark:bg-sky-500/10 border border-[#509EE3]/30 text-xs text-[#2C6FA8] dark:text-sky-300 flex justify-between">
          <span>{msg}</span>
          <button onClick={() => setMsg('')} className="cursor-pointer">✕</button>
        </div>
      )}

      {/* Interactive Relationship Diagram Canvas */}
      <div
        className="relative rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-950 overflow-auto h-[500px] select-none shadow-2xs"
        style={{
          backgroundImage: 'radial-gradient(rgba(148,163,184,0.28) 1px, transparent 1px)',
          backgroundSize: '20px 20px'
        }}
        onMouseMove={(e) => {
          if (!dragging) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const x = Math.max(12, e.clientX - rect.left + e.currentTarget.scrollLeft - dragging.offsetX);
          const y = Math.max(12, e.clientY - rect.top + e.currentTarget.scrollTop - dragging.offsetY);
          setPositions((prev) => ({ ...prev, [dragging.table]: { x, y } }));
        }}
        onMouseUp={() => {
          if (dragging) {
            savePositions(positions);
            setDragging(null);
          }
        }}
      >
        <svg className="absolute inset-0 w-[1350px] h-[820px] pointer-events-none">
          {relationships.map((rel, idx) => {
            const p1 = positions[rel.fromTable];
            const p2 = positions[rel.toTable];
            if (!p1 || !p2) return null;
            const x1 = p1.x + 124;
            const y1 = p1.y + 40;
            const x2 = p2.x + 124;
            const y2 = p2.y + 40;
            // Stagger badge vertically slightly by index so labels never stack on top of each other
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2 + ((idx % 3) - 1) * 18;
            const invalid = rel.valid === false;
            return (
              <g key={rel.id}>
                <path
                  d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke={invalid ? '#f59e0b' : '#509EE3'}
                  strokeWidth="2"
                  strokeDasharray={!rel.active || invalid ? '5 4' : undefined}
                />
                <rect
                  x={midX - 58}
                  y={midY - 11}
                  width="116"
                  height="22"
                  rx="11"
                  fill={invalid ? '#fef3c7' : '#EEF6FC'}
                  stroke={invalid ? '#f59e0b' : '#509EE3'}
                />
                <text x={midX} y={midY + 3.5} textAnchor="middle" fill={invalid ? '#b45309' : '#2C6FA8'} fontSize="10" fontWeight="700">
                  {rel.fromColumn} ({rel.cardinality === 'one-to-one' ? '1:1' : '*:1'})
                </text>
              </g>
            );
          })}
        </svg>

        {tables.map((t) => {
          const pos = positions[t.name] || { x: 40, y: 40 };
          return (
            <div
              key={t.name}
              style={{ left: pos.x, top: pos.y }}
              className="absolute w-62 rounded-xl border border-[#D8E0EA] dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden"
            >
              <div
                onMouseDown={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setDragging({
                    table: t.name,
                    offsetX: e.clientX - rect.left,
                    offsetY: e.clientY - rect.top
                  });
                }}
                className="px-3 py-2 bg-[#509EE3] text-white cursor-grab active:cursor-grabbing flex items-center justify-between gap-2"
              >
                <span className="text-xs font-bold truncate" title={t.name}>{t.name}</span>
                <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded-full shrink-0">
                  {t.rowCount.toLocaleString()}
                </span>
              </div>
              <div className="p-2 max-h-44 overflow-auto divide-y divide-[#F0F3F6] dark:divide-slate-800/70">
                {t.columns.map((c) => {
                  const isKey = relationships.some(
                    (r) => (r.fromTable === t.name && r.fromColumn === c.name) || (r.toTable === t.name && r.toColumn === c.name)
                  );
                  return (
                    <div key={c.name} className="py-1 px-1 flex items-center justify-between text-[11px]">
                      <span className="flex items-center gap-1.5 truncate">
                        {isKey ? (
                          <KeyRound className="w-3 h-3 text-amber-500 shrink-0" />
                        ) : c.isMeasure ? (
                          <Hash className="w-3 h-3 text-[#88BF4D] shrink-0" />
                        ) : c.semanticType === 'date' ? (
                          <Calendar className="w-3 h-3 text-purple-500 shrink-0" />
                        ) : (
                          <Tag className="w-3 h-3 text-slate-400 shrink-0" />
                        )}
                        <span className={isKey ? 'font-bold text-[#22242B] dark:text-amber-300' : 'text-[#4C5773] dark:text-slate-300'}>
                          {c.name}
                        </span>
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">{c.type.slice(0, 7)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* 3 Semantic Studio Pillars: Relationships + Canonical Metrics + Business Glossary */}
      <div className="grid lg:grid-cols-3 gap-5">
        {/* 1. Verified Relationships */}
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <h3 className="text-sm font-bold text-[#22242B] dark:text-white">
            Table Relationships ({relationships.length})
          </h3>
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {relationships.map((r) => (
              <div key={r.id} className="p-2.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate font-mono text-[11px]">
                    <strong className="text-[#509EE3]">{r.fromTable}.{r.fromColumn}</strong>
                    <span className="mx-1 text-slate-400">→</span>
                    <strong className="text-[#88BF4D]">{r.toTable}.{r.toColumn}</strong>
                  </div>
                  <button
                    onClick={async () => {
                      await apiFetch(`/api/v1/workspaces/${workspaceId}/relationships/${r.id}`, { method: 'DELETE' });
                      loadModel();
                    }}
                    className="text-slate-400 hover:text-rose-500 cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                {r.warning && (
                  <div className="text-[10.5px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3 shrink-0" /> {r.warning}
                  </div>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={addRelationship} className="pt-3 border-t border-[#F0F3F6] dark:border-slate-800 space-y-2 text-xs">
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={newRel.fromTable}
                onChange={(e) => setNewRel({ ...newRel, fromTable: e.target.value, fromColumn: '' })}
                className="px-2 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="">From Table...</option>
                {tables.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
              <select
                value={newRel.fromColumn}
                onChange={(e) => setNewRel({ ...newRel, fromColumn: e.target.value })}
                className="px-2 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="">Key...</option>
                {(fromSchema?.columns || []).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
              <select
                value={newRel.toTable}
                onChange={(e) => setNewRel({ ...newRel, toTable: e.target.value, toColumn: '' })}
                className="px-2 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="">To Table...</option>
                {tables.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </select>
              <select
                value={newRel.toColumn}
                onChange={(e) => setNewRel({ ...newRel, toColumn: e.target.value })}
                className="px-2 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="">Unique Key...</option>
                {(toSchema?.columns || []).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            </div>
            <button type="submit" className="w-full py-1.5 rounded-lg bg-[#509EE3] text-white font-bold cursor-pointer">
              <Plus className="w-3.5 h-3.5 inline mr-1" /> Connect Tables
            </button>
          </form>
        </div>

        {/* 2. Canonical Business Metrics */}
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <h3 className="text-sm font-bold flex items-center gap-1.5 text-[#22242B] dark:text-white">
            <Calculator className="w-4 h-4 text-[#88BF4D]" /> Canonical Metrics ({measures.length})
          </h3>
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {measures.map((m) => (
              <div key={m.id} className="p-2.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 flex items-center justify-between text-xs">
                <div className="min-w-0">
                  <div className="font-bold text-[#22242B] dark:text-slate-100">{m.name}</div>
                  <div className="font-mono text-[10.5px] text-slate-400 truncate">{m.expression}</div>
                </div>
                <button
                  onClick={async () => {
                    await apiFetch(`/api/v1/workspaces/${workspaceId}/measures/${m.id}`, { method: 'DELETE' });
                    loadModel();
                  }}
                  className="text-slate-400 hover:text-rose-500 ml-2 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <form onSubmit={addMeasure} className="pt-3 border-t border-[#F0F3F6] dark:border-slate-800 space-y-2 text-xs">
            <div className="grid grid-cols-2 gap-1.5">
              <input
                value={newMeasure.name}
                onChange={(e) => setNewMeasure({ ...newMeasure, name: e.target.value })}
                placeholder="Metric Name (e.g. ARR)"
                className="px-2.5 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              />
              <select
                value={newMeasure.format}
                onChange={(e) => setNewMeasure({ ...newMeasure, format: e.target.value as CalculatedMeasure['format'] })}
                className="px-2 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              >
                <option value="currency">Currency</option>
                <option value="percent">Percent</option>
                <option value="number">Number</option>
                <option value="compact">Compact</option>
              </select>
            </div>
            <input
              value={newMeasure.expression}
              onChange={(e) => setNewMeasure({ ...newMeasure, expression: e.target.value })}
              placeholder="SQL Formula e.g. SUM(orders.revenue)"
              className="w-full px-2.5 py-1.5 rounded-lg font-mono bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
            />
            <button type="submit" className="w-full py-1.5 rounded-lg bg-[#88BF4D] hover:bg-[#76ad3c] text-white font-bold cursor-pointer">
              <Plus className="w-3.5 h-3.5 inline mr-1" /> Define Metric
            </button>
          </form>
        </div>

        {/* 3. Business Glossary ("Define once, used everywhere" — Screenshot 14) */}
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <h3 className="text-sm font-bold flex items-center gap-1.5 text-[#22242B] dark:text-white">
            <BookOpen className="w-4 h-4 text-purple-500" /> Business Glossary ({glossary.length})
          </h3>
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {glossary.map((g) => (
              <div key={g.id} className="p-2.5 rounded-xl bg-[#F9FBFC] dark:bg-slate-950 border border-[#E8EDF3] dark:border-slate-800 flex items-start justify-between text-xs gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-purple-600 dark:text-purple-400">
                    {g.term}{' '}
                    {g.synonyms.length > 0 && (
                      <span className="text-[10px] font-normal text-slate-400">({g.synonyms.join(', ')})</span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#4C5773] dark:text-slate-300 mt-0.5">{g.definition}</div>
                </div>
                <button
                  onClick={async () => {
                    await apiFetch(`/api/v1/workspaces/${workspaceId}/glossary/${g.id}`, { method: 'DELETE' });
                    loadModel();
                  }}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <form onSubmit={addGlossaryTerm} className="pt-3 border-t border-[#F0F3F6] dark:border-slate-800 space-y-2 text-xs">
            <div className="grid grid-cols-2 gap-1.5">
              <input
                value={newTerm.term}
                onChange={(e) => setNewTerm({ ...newTerm, term: e.target.value })}
                placeholder="Term (e.g. ARR)"
                className="px-2.5 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              />
              <input
                value={newTerm.synonyms}
                onChange={(e) => setNewTerm({ ...newTerm, synonyms: e.target.value })}
                placeholder="Synonyms (earnings, sales)"
                className="px-2.5 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
              />
            </div>
            <input
              value={newTerm.definition}
              onChange={(e) => setNewTerm({ ...newTerm, definition: e.target.value })}
              placeholder="Definition referenced by WonderBot..."
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#F9FBFC] dark:bg-slate-950 border border-[#D8E0EA] dark:border-slate-700"
            />
            <button type="submit" className="w-full py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold cursor-pointer">
              <Plus className="w-3.5 h-3.5 inline mr-1" /> Add Glossary Term
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
