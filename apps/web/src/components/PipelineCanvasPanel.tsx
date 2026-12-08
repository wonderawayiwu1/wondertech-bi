import React, { useEffect, useState } from 'react';
import {
  Workflow,
  Plus,
  Save,
  Play,
  Eye,
  Trash2,
  Sparkles,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  History,
  GitBranch,
  RotateCcw,
  ZoomIn,
  ZoomOut,
  Maximize2
} from 'lucide-react';
import type {
  DatasetLineageRecord,
  PipelineDefinition,
  PipelineEdge,
  PipelineExecutionRun,
  PipelineNode,
  PipelineNodePreviewResult,
  PipelineNodeType,
  PipelineStalenessReport,
  PipelineValidationResult,
  PipelineVersionRecord,
  TableSchema
} from '@wondertech/shared';
import { apiFetch } from '../api';
import { swalToast } from '../lib/swal';

const QUICK_NODE_PALETTE: { type: PipelineNodeType; label: string; color: string }[] = [
  { type: 'source_table', label: 'Source', color: 'border-sky-500/50 bg-sky-500/10 text-sky-600 dark:text-sky-400' },
  { type: 'profile', label: 'Profile', color: 'border-indigo-500/50 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400' },
  { type: 'validate', label: 'Validate', color: 'border-teal-500/50 bg-teal-500/10 text-teal-600 dark:text-teal-400' },
  { type: 'dedupe', label: 'Dedupe', color: 'border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  { type: 'fill_null', label: 'Fill Null', color: 'border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  { type: 'normalize_text', label: 'Normalize', color: 'border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  { type: 'filter_rows', label: 'Filter', color: 'border-purple-500/50 bg-purple-500/10 text-purple-600 dark:text-purple-400' },
  { type: 'calculated_column', label: 'Calc Col', color: 'border-purple-500/50 bg-purple-500/10 text-purple-600 dark:text-purple-400' },
  { type: 'aggregate', label: 'Aggregate', color: 'border-purple-500/50 bg-purple-500/10 text-purple-600 dark:text-purple-400' },
  { type: 'join', label: 'Join', color: 'border-pink-500/50 bg-pink-500/10 text-pink-600 dark:text-pink-400' },
  { type: 'union', label: 'Union', color: 'border-pink-500/50 bg-pink-500/10 text-pink-600 dark:text-pink-400' },
  { type: 'output_table', label: 'Output', color: 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' }
];

export const PipelineCanvasPanel: React.FC<{
  workspaceId: string;
  tables: TableSchema[];
  selectedTable: string;
  onDataChanged: () => Promise<void>;
}> = ({ workspaceId, tables, selectedTable, onDataChanged }) => {
  const [pipelines, setPipelines] = useState<PipelineDefinition[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [name, setName] = useState('New Preparation Pipeline');
  const [nodes, setNodes] = useState<PipelineNode[]>([]);
  const [edges, setEdges] = useState<PipelineEdge[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('');
  const [connectFromId, setConnectFromId] = useState<string>('');
  const [zoom, setZoom] = useState(1);

  const [validation, setValidation] = useState<PipelineValidationResult | null>(null);
  const [staleness, setStaleness] = useState<PipelineStalenessReport | null>(null);
  const [nodePreview, setNodePreview] = useState<PipelineNodePreviewResult | null>(null);
  const [runs, setRuns] = useState<PipelineExecutionRun[]>([]);
  const [versions, setVersions] = useState<PipelineVersionRecord[]>([]);
  const [lineage, setLineage] = useState<DatasetLineageRecord[]>([]);
  const [subView, setSubView] = useState<'canvas' | 'runs' | 'versions' | 'lineage'>('canvas');
  const [busy, setBusy] = useState(false);

  const loadPipelines = async (selectId?: string) => {
    try {
      const [pRes, lRes] = await Promise.all([
        apiFetch<{ pipelines: PipelineDefinition[] }>(`/api/v1/workspaces/${workspaceId}/prep/pipelines`),
        apiFetch<{ lineage: DatasetLineageRecord[] }>(`/api/v1/workspaces/${workspaceId}/prep/lineage`)
      ]);
      const list = pRes.pipelines || [];
      setPipelines(list);
      setLineage(lRes.lineage || []);
      const targetId = selectId || activeId || list[0]?.id || '';
      if (targetId) {
        const found = list.find((p) => p.id === targetId);
        if (found) {
          setActiveId(found.id);
          setName(found.name);
          setNodes(found.nodes);
          setEdges(found.edges);
          void loadPipelineDetails(found.id);
        }
      }
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Failed to load pipelines', 'error');
    }
  };

  const loadPipelineDetails = async (pipelineId: string) => {
    try {
      const [vRes, rRes, sRes] = await Promise.all([
        apiFetch<{ versions: PipelineVersionRecord[] }>(`/api/v1/workspaces/${workspaceId}/prep/pipelines/${pipelineId}/versions`),
        apiFetch<{ runs: PipelineExecutionRun[] }>(`/api/v1/workspaces/${workspaceId}/prep/pipelines/${pipelineId}/runs`),
        apiFetch<PipelineStalenessReport>(`/api/v1/workspaces/${workspaceId}/prep/pipelines/${pipelineId}/staleness`)
      ]);
      setVersions(vRes.versions || []);
      setRuns(rRes.runs || []);
      setStaleness(sRes);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadPipelines();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const addNode = (type: PipelineNodeType) => {
    const id = `${type.slice(0, 4)}_${Date.now().toString(36).slice(-4)}`;
    const defaultCfg: Record<string, unknown> = {};
    if (type === 'source_table') defaultCfg.tableName = selectedTable || tables[0]?.name || '';
    if (type === 'output_table') defaultCfg.tableName = `${selectedTable || 'dataset'}_prepared`;
    if (type === 'calculated_column') {
      defaultCfg.outputColumn = 'new_metric';
      defaultCfg.expression = '1 + 1';
    }
    if (type === 'filter_rows') defaultCfg.expression = 'TRUE';
    if (type === 'join') {
      defaultCfg.joinType = 'LEFT';
      defaultCfg.keys = [{ leftColumn: '', rightColumn: '' }];
    }
    const newNode: PipelineNode = {
      id,
      type,
      label: QUICK_NODE_PALETTE.find((q) => q.type === type)?.label || type,
      config: defaultCfg,
      position: { x: 40 + (nodes.length % 4) * 220, y: 50 + Math.floor(nodes.length / 4) * 120 }
    };
    setNodes((prev) => [...prev, newNode]);
    setSelectedNodeId(id);
  };

  const connectNodes = (targetId: string, port = 'in') => {
    if (!connectFromId || connectFromId === targetId) return;
    const edgeId = `e_${connectFromId}_${targetId}_${Date.now().toString(36).slice(-3)}`;
    setEdges((prev) => [...prev, { id: edgeId, source: connectFromId, target: targetId, targetPort: port }]);
    setConnectFromId('');
  };

  const autoLayout = () => {
    setNodes((prev) =>
      prev.map((n, idx) => ({
        ...n,
        position: { x: 40 + (idx % 4) * 230, y: 50 + Math.floor(idx / 4) * 125 }
      }))
    );
  };

  const savePipeline = async () => {
    setBusy(true);
    try {
      if (!activeId) {
        const res = await apiFetch<{ pipeline: PipelineDefinition; validation: PipelineValidationResult }>(
          `/api/v1/workspaces/${workspaceId}/prep/pipelines`,
          {
            method: 'POST',
            body: JSON.stringify({ name, nodes, edges })
          }
        );
        setValidation(res.validation);
        swalToast(`Created pipeline "${res.pipeline.name}" (v${res.pipeline.version})`, 'success');
        await loadPipelines(res.pipeline.id);
      } else {
        const res = await apiFetch<{ pipeline: PipelineDefinition; validation: PipelineValidationResult }>(
          `/api/v1/workspaces/${workspaceId}/prep/pipelines/${activeId}`,
          {
            method: 'PUT',
            body: JSON.stringify({ name, nodes, edges, refreshSnapshots: true })
          }
        );
        setValidation(res.validation);
        swalToast(`Saved pipeline v${res.pipeline.version}`, 'success');
        await loadPipelines(res.pipeline.id);
      }
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const generateFromAutopilot = async () => {
    if (!selectedTable) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ pipeline: PipelineDefinition; validation: PipelineValidationResult }>(
        `/api/v1/workspaces/${workspaceId}/prep/pipelines/from-autopilot`,
        {
          method: 'POST',
          body: JSON.stringify({ tableName: selectedTable })
        }
      );
      setValidation(res.validation);
      swalToast(`Autopilot generated "${res.pipeline.name}" (${res.pipeline.nodes.length} nodes)`, 'success');
      await loadPipelines(res.pipeline.id);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Autopilot pipeline generation failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const runActivePipeline = async (allowStale = false) => {
    if (!activeId) {
      swalToast('Save the pipeline before running', 'warning');
      return;
    }
    setBusy(true);
    try {
      const run = await apiFetch<PipelineExecutionRun>(
        `/api/v1/workspaces/${workspaceId}/prep/pipelines/${activeId}/run`,
        {
          method: 'POST',
          body: JSON.stringify({ allowStale })
        }
      );
      await loadPipelines(activeId);
      await onDataChanged();
      swalToast(
        `Pipeline ${run.status.toUpperCase()} (${run.publishedOutputs.length} output table(s) published in ${run.durationMs}ms)`,
        run.status === 'succeeded' ? 'success' : 'error'
      );
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Pipeline execution failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const previewSelectedNode = async () => {
    if (!activeId || !selectedNodeId) return;
    setBusy(true);
    try {
      const res = await apiFetch<PipelineNodePreviewResult>(
        `/api/v1/workspaces/${workspaceId}/prep/pipelines/${activeId}/preview-node`,
        {
          method: 'POST',
          body: JSON.stringify({ nodeId: selectedNodeId, sampleLimit: 15 })
        }
      );
      setNodePreview(res);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Node preview failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const revertVersion = async (version: number) => {
    if (!activeId) return;
    setBusy(true);
    try {
      await apiFetch(`/api/v1/workspaces/${workspaceId}/prep/pipelines/${activeId}/revert`, {
        method: 'POST',
        body: JSON.stringify({ version })
      });
      swalToast(`Reverted pipeline to v${version}`, 'success');
      await loadPipelines(activeId);
    } catch (err) {
      swalToast(err instanceof Error ? err.message : 'Revert failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId);
  const latestRun = runs[0];

  return (
    <div className="space-y-4">
      {/* Top Pipeline Toolbar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Workflow className="w-4 h-4 text-indigo-500" />
          <select
            value={activeId}
            onChange={(e) => {
              const id = e.target.value;
              if (!id) {
                setActiveId('');
                setName('New Preparation Pipeline');
                setNodes([]);
                setEdges([]);
                setValidation(null);
                setStaleness(null);
              } else {
                void loadPipelines(id);
              }
            }}
            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 font-semibold"
          >
            <option value="">+ New Pipeline…</option>
            {pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} (v{p.version})
              </option>
            ))}
          </select>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 w-52"
          />
          <button
            type="button"
            onClick={() => void generateFromAutopilot()}
            disabled={busy}
            className="px-2.5 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-500 font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" /> Autopilot DAG
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => void savePipeline()}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" /> Save
          </button>
          <button
            type="button"
            onClick={() => void runActivePipeline(false)}
            disabled={busy || !activeId}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" /> Run DAG
          </button>
          {(['canvas', 'runs', 'versions', 'lineage'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setSubView(tab)}
              className={`px-2.5 py-1.5 rounded-lg font-semibold capitalize cursor-pointer ${
                subView === tab ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Stale-Plan Warning Banner */}
      {staleness?.isStale && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              <strong>Stale Pipeline Plan Detected:</strong> {staleness.reasons.join(' ')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void savePipeline()}
              className="px-2.5 py-1 rounded bg-amber-600 text-white font-semibold cursor-pointer"
            >
              Revalidate & Refresh Snapshot
            </button>
            <button
              type="button"
              onClick={() => void runActivePipeline(true)}
              className="px-2.5 py-1 rounded border border-amber-500/50 font-semibold cursor-pointer"
            >
              Override & Run Anyway
            </button>
          </div>
        </div>
      )}

      {subView === 'canvas' && (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
          {/* Canvas Area */}
          <div className="lg:col-span-3 space-y-2">
            {/* Node Palette + Zoom Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
              <div className="flex flex-wrap gap-1">
                {QUICK_NODE_PALETTE.map((item) => (
                  <button
                    key={item.type}
                    type="button"
                    onClick={() => addNode(item.type)}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold border cursor-pointer inline-flex items-center gap-1 ${item.color}`}
                  >
                    <Plus className="w-3 h-3" /> {item.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1 text-xs">
                <button type="button" onClick={() => setZoom((z) => Math.max(0.6, z - 0.1))} className="p-1 rounded bg-slate-100 dark:bg-slate-800 cursor-pointer"><ZoomOut className="w-3.5 h-3.5" /></button>
                <button type="button" onClick={() => setZoom((z) => Math.min(1.4, z + 0.1))} className="p-1 rounded bg-slate-100 dark:bg-slate-800 cursor-pointer"><ZoomIn className="w-3.5 h-3.5" /></button>
                <button type="button" onClick={autoLayout} className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"><Maximize2 className="w-3 h-3" /> Auto-Layout</button>
              </div>
            </div>

            {/* Interactive SVG + Node Canvas */}
            <div className="relative h-[420px] overflow-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80">
              <div style={{ transform: `scale(${zoom})`, transformOrigin: '0 0', width: 1400, height: 700 }} className="relative">
                <svg className="absolute inset-0 w-full h-full pointer-events-none">
                  {edges.map((e) => {
                    const src = nodes.find((n) => n.id === e.source);
                    const dst = nodes.find((n) => n.id === e.target);
                    if (!src || !dst) return null;
                    const x1 = src.position.x + 176;
                    const y1 = src.position.y + 34;
                    const x2 = dst.position.x;
                    const y2 = dst.position.y + 34;
                    const mx = (x1 + x2) / 2;
                    return (
                      <path
                        key={e.id}
                        d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke="#6366f1"
                        strokeWidth={2}
                      />
                    );
                  })}
                </svg>

                {nodes.map((n) => {
                  const runRec = latestRun?.nodeResults.find((r) => r.nodeId === n.id);
                  const isSel = selectedNodeId === n.id;
                  const isConnSrc = connectFromId === n.id;
                  return (
                    <div
                      key={n.id}
                      onClick={() => setSelectedNodeId(n.id)}
                      style={{ left: n.position.x, top: n.position.y, width: 176 }}
                      className={`absolute rounded-xl border-2 p-2.5 bg-white dark:bg-slate-900 shadow-sm cursor-pointer select-none transition ${
                        isSel ? 'border-indigo-500 ring-2 ring-indigo-500/20' : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase text-slate-400">
                        <span>{n.type}</span>
                        {runRec?.status === 'succeeded' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />}
                        {runRec?.status === 'failed' && <XCircle className="w-3.5 h-3.5 text-rose-500" />}
                      </div>
                      <div className="text-xs font-bold truncate mt-0.5">{n.label}</div>
                      {runRec?.outputRowCount !== undefined && (
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                          {runRec.outputRowCount.toLocaleString()} rows
                        </div>
                      )}
                      <div className="flex items-center justify-between mt-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 text-[10px]">
                        {connectFromId && connectFromId !== n.id ? (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              connectNodes(n.id, n.type === 'join' ? (edges.some((x) => x.target === n.id && x.targetPort === 'left') ? 'right' : 'left') : 'in');
                            }}
                            className="px-1.5 py-0.5 rounded bg-emerald-600 text-white font-semibold cursor-pointer"
                          >
                            Connect Here
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setConnectFromId(isConnSrc ? '' : n.id);
                            }}
                            className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${
                              isConnSrc ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                            }`}
                          >
                            {isConnSrc ? 'Cancel Link' : 'Link →'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setNodes((prev) => prev.filter((x) => x.id !== n.id));
                            setEdges((prev) => prev.filter((x) => x.source !== n.id && x.target !== n.id));
                            if (selectedNodeId === n.id) setSelectedNodeId('');
                          }}
                          className="text-slate-400 hover:text-rose-500 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {validation && validation.issues.length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs space-y-1">
                {validation.issues.map((i, idx) => (
                  <div key={idx} className={i.severity === 'error' ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-amber-600'}>
                    [{i.code}] {i.message}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right Node Inspector & Preview */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-3.5 space-y-3 text-xs">
            <h4 className="font-bold text-slate-500 uppercase text-[11px]">Node Inspector</h4>
            {!selectedNode ? (
              <div className="text-slate-400 py-6 text-center">Select a node on the canvas to configure or preview it.</div>
            ) : (
              <div className="space-y-2.5">
                <div>
                  <label className="block text-[10px] text-slate-400 uppercase mb-1">Label</label>
                  <input
                    type="text"
                    value={selectedNode.label}
                    onChange={(e) =>
                      setNodes((prev) => prev.map((n) => (n.id === selectedNode.id ? { ...n, label: e.target.value } : n)))
                    }
                    className="w-full px-2 py-1.5 rounded bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 uppercase mb-1">Config (JSON)</label>
                  <textarea
                    rows={6}
                    value={JSON.stringify(selectedNode.config, null, 2)}
                    onChange={(e) => {
                      try {
                        const parsed = JSON.parse(e.target.value);
                        setNodes((prev) => prev.map((n) => (n.id === selectedNode.id ? { ...n, config: parsed } : n)));
                      } catch {
                        // wait until valid JSON
                      }
                    }}
                    className="w-full p-2 rounded font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void previewSelectedNode()}
                  disabled={busy || !activeId}
                  className="w-full py-1.5 rounded-lg bg-indigo-600 text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Eye className="w-3.5 h-3.5" /> Preview Intermediate Output
                </button>
              </div>
            )}

            {nodePreview && nodePreview.nodeId === selectedNodeId && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5 text-[11px]">
                <div className="font-bold text-indigo-500">
                  Rows: {nodePreview.inputRowCount.toLocaleString()} → {nodePreview.outputRowCount.toLocaleString()} ({nodePreview.rowDelta >= 0 ? `+${nodePreview.rowDelta}` : nodePreview.rowDelta})
                </div>
                {nodePreview.addedColumns.length > 0 && (
                  <div className="text-emerald-500">+ Added: {nodePreview.addedColumns.join(', ')}</div>
                )}
                {nodePreview.sampleRows.length > 0 && (
                  <div className="max-h-40 overflow-auto rounded border border-slate-200 dark:border-slate-800 p-1 font-mono text-[10px]">
                    {nodePreview.sampleRows.slice(0, 5).map((r, i) => (
                      <div key={i} className="truncate">{JSON.stringify(r)}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {subView === 'runs' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-2 text-xs">
          <h4 className="font-bold flex items-center gap-1.5"><History className="w-4 h-4 text-indigo-500" /> Execution History ({runs.length})</h4>
          {runs.map((r) => (
            <div key={r.id} className="p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-bold">{r.pipelineName} v{r.pipelineVersion}</span> ·{' '}
                <span className="text-slate-400">{new Date(r.startedAt).toLocaleString()}</span> · {r.durationMs}ms
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px]">Outputs: {r.publishedOutputs.map((o) => `${o.tableName} (${o.rowCount})`).join(', ') || 'none'}</span>
                <span className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] ${r.status === 'succeeded' ? 'bg-emerald-500/15 text-emerald-600' : 'bg-rose-500/15 text-rose-600'}`}>
                  {r.status}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {subView === 'versions' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-2 text-xs">
          <h4 className="font-bold flex items-center gap-1.5"><GitBranch className="w-4 h-4 text-indigo-500" /> Pipeline Versions ({versions.length})</h4>
          {versions.map((v) => (
            <div key={v.id} className="p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div>
                <strong>v{v.version}</strong> — {v.changeNote || v.name} ({v.nodes.length} nodes, {v.edges.length} edges) ·{' '}
                <span className="text-slate-400">{new Date(v.savedAt).toLocaleString()}</span>
              </div>
              <button
                type="button"
                onClick={() => void revertVersion(v.version)}
                className="px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-600 hover:text-white inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" /> Revert
              </button>
            </div>
          ))}
        </div>
      )}

      {subView === 'lineage' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-2 text-xs">
          <h4 className="font-bold">SourceVault Dataset Lineage ({lineage.length})</h4>
          {lineage.map((l) => (
            <div key={l.id} className="p-3 rounded-xl border border-slate-100 dark:border-slate-800 space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold text-indigo-500">{l.outputTable}</span>
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${l.reproducible ? 'bg-emerald-500/15 text-emerald-600' : 'bg-amber-500/15 text-amber-600'}`}>
                  {l.reproducible ? 'REPRODUCIBLE' : 'PARTIALLY REPRODUCIBLE'}
                </span>
              </div>
              <div className="text-slate-500">
                Pipeline: <strong>{l.pipelineName} v{l.pipelineVersion}</strong> · Sources:{' '}
                {l.sources.map((s) => `${s.tableName} (v${s.version}, sha256:${s.checksum.slice(0, 8)}…)`).join(', ')}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
