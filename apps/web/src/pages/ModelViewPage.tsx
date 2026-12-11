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
import { FullName } from '../components/FullName';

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
  const [cardinalityFilter, setCardinalityFilter] = useState<string>('all');
  const [candidates, setCandidates] = useState<TableRelationship[]>([]);
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(new Set());
  const [candidateTierFilter, setCandidateTierFilter] = useState<string>('all');
  const [candidateJoinTypes, setCandidateJoinTypes] = useState<Record<string, 'INNER' | 'LEFT' | 'RIGHT' | 'FULL'>>({});
  const [previewState, setPreviewState] = useState<{
    relId: string;
    loading: boolean;
    error?: string;
    data?: {
      expectedOutputRows: number;
      matchedRows: number;
      unmatchedLeftRows?: number;
      unmatchedRightRows?: number;
      fanOutRatio?: number;
      warnings?: string[];
      previewRows?: Record<string, unknown>[];
    };
  } | null>(null);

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
    setMsg('Scanning ALL columns (IDs, categorical names, semantic concepts & normalized values) across all tables...');
    const res = await apiFetch<{
      added: number;
      updated?: number;
      candidates?: TableRelationship[];
      summary?: {
        oneToOne: number;
        oneToMany: number;
        manyToOne: number;
        manyToMany: number;
        composite: number;
        categorical?: number;
        strong?: number;
        probable?: number;
        possible?: number;
        ambiguous?: number;
        bridgeTables: string[];
      };
      relationships: TableRelationship[];
    }>(`/api/v1/workspaces/${workspaceId}/model/auto-detect`, { method: 'POST', body: JSON.stringify({ autoAcceptStrong: true }) });
    setRelationships(res.relationships);
    setCandidates(res.candidates || []);
    const next = computeStarLayout(tables, res.relationships);
    setPositions(next);
    savePositions(next);
    const s = res.summary;
    const breakdown = s
      ? ` (${s.oneToOne} 1:1, ${s.oneToMany} 1:N, ${s.manyToOne} N:1, ${s.manyToMany} N:M${s.categorical ? `, ${s.categorical} categorical/name` : ''}${s.composite ? `, ${s.composite} composite` : ''})`
      : '';
    const reviewCount = (res.candidates || []).length;
    setMsg(
      res.added > 0
        ? `Auto-accepted ${res.added} strong relationship(s)${reviewCount > 0 ? ` and found ${reviewCount} additional candidate(s) for review` : ''}${breakdown}.`
        : reviewCount > 0
          ? `All strong relationships are mapped; ${reviewCount} additional candidate(s) discovered below for your review${breakdown}.`
          : res.relationships.length > 0
            ? `All ${res.relationships.length} discovered relationships are up to date${breakdown}.`
            : 'No column value overlaps met the relationship discovery threshold across workspace tables.'
    );
  };

  const acceptCandidate = async (cand: TableRelationship) => {
    const joinType = candidateJoinTypes[cand.id] || cand.joinType || 'LEFT';
    const isNM = cand.cardinality === 'many-to-many';
    if (isNM && !window.confirm(`Warning: "${cand.fromTable}.${cand.fromColumn} ↔ ${cand.toTable}.${cand.toColumn}" is Many-to-Many (N:M) and can multiply rows / inflate totals. Accept anyway?`)) {
      return;
    }
    await apiFetch(`/api/v1/workspaces/${workspaceId}/relationships/accept`, {
      method: 'POST',
      body: JSON.stringify({ ...cand, joinType, confirmManyToMany: isNM })
    });
    setCandidates((prev) => prev.filter((c) => c.id !== cand.id));
    await loadModel();
    setMsg(`Accepted ${cand.cardinality} relationship: ${cand.fromTable}.${cand.fromColumn} → ${cand.toTable}.${cand.toColumn} (${joinType} JOIN).`);
  };

  const previewCandidateJoin = async (cand: TableRelationship) => {
    const joinType = candidateJoinTypes[cand.id] || cand.joinType || 'LEFT';
    const keys =
      cand.compositeKeys && cand.compositeKeys.length > 0
        ? cand.compositeKeys.map((k) => ({ leftColumn: k.fromColumn, rightColumn: k.toColumn }))
        : [{ leftColumn: cand.fromColumn, rightColumn: cand.toColumn }];
    setPreviewState({ relId: cand.id, loading: true });
    try {
      const data = await apiFetch<{
        expectedOutputRows: number;
        matchedRows: number;
        unmatchedLeftRows?: number;
        unmatchedRightRows?: number;
        fanOutRatio?: number;
        warnings?: string[];
        previewRows?: Record<string, unknown>[];
      }>(`/api/v1/workspaces/${workspaceId}/relationships/preview`, {
        method: 'POST',
        body: JSON.stringify({ leftTable: cand.fromTable, rightTable: cand.toTable, keys, joinType })
      });
      setPreviewState({ relId: cand.id, loading: false, data });
    } catch (err) {
      setPreviewState({ relId: cand.id, loading: false, error: err instanceof Error ? err.message : 'Preview failed' });
    }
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
                <FullName name={t.name} className="text-xs font-bold leading-snug" />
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

      {/* Automatically Discovered Relationship Candidates (Unreviewed Suggestions) */}
      {candidates.filter((c) => !ignoredIds.has(c.id)).length > 0 && (
        <div className="rounded-2xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/40 dark:bg-slate-900/90 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#22242B] dark:text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-500" />
                Automatically Discovered Relationships ({candidates.filter((c) => !ignoredIds.has(c.id)).length} awaiting review)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Discovered across all columns using exact names, semantic matching, and non-destructive normalized value overlap.
              </p>
            </div>
            <div className="flex flex-wrap gap-1">
              {[
                { id: 'all', label: 'All' },
                { id: 'strong', label: 'Strong' },
                { id: 'probable', label: 'Probable' },
                { id: 'possible', label: 'Possible' },
                { id: 'ambiguous', label: 'Ambiguous / N:M' }
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setCandidateTierFilter(t.id)}
                  className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer ${
                    candidateTierFilter === t.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-3">
            {candidates
              .filter((c) => !ignoredIds.has(c.id) && (candidateTierFilter === 'all' || c.tier === candidateTierFilter))
              .map((c) => {
                const joinType = candidateJoinTypes[c.id] || c.joinType || 'LEFT';
                const ev = c.evidence;
                const isPreview = previewState?.relId === c.id;
                return (
                  <div
                    key={c.id}
                    className="p-3.5 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-mono text-[11.5px] break-all">
                        <strong className="text-[#509EE3]">{c.fromTable}.{c.fromColumn}</strong>
                        <span className="mx-1.5 text-slate-400">↔</span>
                        <strong className="text-[#88BF4D]">{c.toTable}.{c.toColumn}</strong>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                          c.tier === 'strong'
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : c.tier === 'probable'
                              ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                              : c.tier === 'ambiguous'
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {c.tier || 'possible'} · {c.confidence ?? 0}%
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 font-semibold">
                        {c.cardinality}
                      </span>
                      {ev && (
                        <>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            Exact: {ev.exactOverlapPercent ?? ev.overlapPercent}%
                          </span>
                          {ev.normalizedOverlapPercent !== undefined && ev.normalizedOverlapPercent > (ev.exactOverlapPercent ?? 0) && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold">
                              Normalized: {ev.normalizedOverlapPercent}%
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                            Unmatched: L={ev.unmatchedFromKeys}, R={ev.unmatchedToKeys}
                          </span>
                        </>
                      )}
                      {(c.strategies || []).map((st) => (
                        <span key={st} className="px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600 dark:text-purple-300">
                          {st.replace('_', ' ')}
                        </span>
                      ))}
                    </div>

                    {ev?.matchedSamples && ev.matchedSamples.length > 0 && (
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                        Matched examples: <span className="font-mono">{ev.matchedSamples.slice(0, 4).join(', ')}</span>
                      </div>
                    )}

                    {c.warning && (
                      <div className="text-[10.5px] text-amber-600 dark:text-amber-400 flex items-start gap-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> <span>{c.warning}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <select
                        value={joinType}
                        onChange={(e) =>
                          setCandidateJoinTypes((prev) => ({
                            ...prev,
                            [c.id]: e.target.value as 'INNER' | 'LEFT' | 'RIGHT' | 'FULL'
                          }))
                        }
                        className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10.5px]"
                        title="SQL Join Type (independent of relationship cardinality)"
                      >
                        <option value="LEFT">LEFT JOIN</option>
                        <option value="INNER">INNER JOIN</option>
                        <option value="RIGHT">RIGHT JOIN</option>
                        <option value="FULL">FULL OUTER</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => void acceptCandidate(c)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10.5px] font-semibold cursor-pointer"
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => void previewCandidateJoin(c)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[10.5px] font-semibold cursor-pointer"
                      >
                        Preview Join
                      </button>
                      <button
                        type="button"
                        onClick={() => setIgnoredIds((prev) => new Set(prev).add(c.id))}
                        className="px-2 py-1 rounded-lg text-slate-400 hover:text-rose-500 text-[10.5px] cursor-pointer"
                      >
                        Ignore
                      </button>
                    </div>

                    {isPreview && (
                      <div className="mt-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[10.5px] space-y-1">
                        {previewState.loading && <div>Running DuckDB join preview...</div>}
                        {previewState.error && <div className="text-rose-500">{previewState.error}</div>}
                        {previewState.data && (
                          <>
                            <div className="font-semibold text-slate-700 dark:text-slate-200">
                              Expected Output: {previewState.data.expectedOutputRows.toLocaleString()} rows · Matched: {previewState.data.matchedRows.toLocaleString()}
                              {previewState.data.fanOutRatio ? ` · Fan-out: ${previewState.data.fanOutRatio.toFixed(2)}x` : ''}
                            </div>
                            {(previewState.data.warnings || []).map((w, i) => (
                              <div key={i} className="text-amber-600 dark:text-amber-400">⚠ {w}</div>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* 3 Semantic Studio Pillars: Relationships + Canonical Metrics + Business Glossary */}
      <div className="grid lg:grid-cols-3 gap-5">
        {/* 1. Verified Relationships */}
        <div className="rounded-2xl border border-[#E8EDF3] dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#22242B] dark:text-white">
                Table Relationships ({relationships.length})
              </h3>
              <p className="text-[10.5px] text-slate-400">
                Relationship cardinality (data grain) is tracked separately from SQL join type (INNER/LEFT/RIGHT/FULL).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {[
              { id: 'all', label: 'All' },
              { id: 'one-to-one', label: '1:1' },
              { id: 'one-to-many', label: '1:N' },
              { id: 'many-to-one', label: 'N:1' },
              { id: 'many-to-many', label: 'N:M' }
            ].map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setCardinalityFilter(pill.id)}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer transition ${
                  cardinalityFilter === pill.id
                    ? 'bg-[#509EE3] text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {relationships
              .filter((r) => cardinalityFilter === 'all' || r.cardinality === cardinalityFilter)
              .map((r) => (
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
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span
                      className={`px-1.5 py-0.5 rounded font-bold ${
                        r.cardinality === 'many-to-many'
                          ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                          : 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'
                      }`}
                    >
                      {r.cardinality}
                    </span>
                    {typeof r.confidence === 'number' && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold">
                        {r.confidence}% conf
                      </span>
                    )}
                    {r.compositeKeys && r.compositeKeys.length > 1 && (
                      <span className="px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600 dark:text-purple-300 font-semibold">
                        Composite ({r.compositeKeys.length} keys)
                      </span>
                    )}
                    {r.bridgeTable && (
                      <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-600 dark:text-cyan-300 font-semibold">
                        Bridge: {r.bridgeTable}
                      </span>
                    )}
                    {r.active === false && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-500">Inactive (fan-out guard)</span>
                    )}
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
