import React, { useMemo, useState } from 'react';
import {
  Activity,
  BadgeCheck,
  Banknote,
  BarChart3,
  Check,
  ChevronDown,
  ClipboardCopy,
  Coins,
  Crosshair,
  Gauge,
  Lightbulb,
  ListChecks,
  Megaphone,
  Package,
  Percent,
  Pin,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShoppingCart,
  Sparkles,
  Tag,
  Target,
  TrendingUp,
  Users,
  X
} from 'lucide-react';
import type { AISummaryAction, AISummaryResponse, ExecutiveFinding, ExecutiveKpi, InsightPillar } from '@wondertech/shared';
import { RichText, briefToClipboard, pillarOf, plainText } from './richText';

// ----------------------------------------------------------------------------
// Visual language
// ----------------------------------------------------------------------------

const PILLARS: Record<
  InsightPillar,
  {
    label: string;
    Icon: typeof TrendingUp;
    glow: string;
    chip: string;
    iconColor: string;
    iconDrop: string;
    accentText: string;
    hoverBorder: string;
    hoverShadow: string;
  }
> = {
  scale: {
    label: 'Scale & Revenue Performance',
    Icon: TrendingUp,
    glow: 'bg-indigo-400/15 dark:bg-indigo-500/20',
    chip: 'text-indigo-700 bg-indigo-50 border-indigo-200/80 dark:text-indigo-300 dark:bg-indigo-500/15 dark:border-indigo-400/30',
    iconColor: 'text-indigo-600 dark:text-indigo-400',
    iconDrop: 'drop-shadow-[0_4px_12px_rgba(79,70,229,0.28)] group-hover:drop-shadow-[0_6px_16px_rgba(79,70,229,0.48)]',
    accentText: 'group-hover:text-indigo-600 dark:group-hover:text-indigo-400',
    hoverBorder: 'hover:border-indigo-300/90 dark:hover:border-indigo-500/45',
    hoverShadow: 'hover:shadow-indigo-500/10'
  },
  profitability: {
    label: 'Profitability & Margin Health',
    Icon: Coins,
    glow: 'bg-emerald-400/15 dark:bg-emerald-500/20',
    chip: 'text-emerald-700 bg-emerald-50 border-emerald-200/80 dark:text-emerald-300 dark:bg-emerald-500/15 dark:border-emerald-400/30',
    iconColor: 'text-emerald-600 dark:text-emerald-400',
    iconDrop: 'drop-shadow-[0_4px_12px_rgba(16,185,129,0.28)] group-hover:drop-shadow-[0_6px_16px_rgba(16,185,129,0.48)]',
    accentText: 'group-hover:text-emerald-600 dark:group-hover:text-emerald-400',
    hoverBorder: 'hover:border-emerald-300/90 dark:hover:border-emerald-500/45',
    hoverShadow: 'hover:shadow-emerald-500/10'
  },
  drivers: {
    label: 'Top Drivers & Concentration',
    Icon: Target,
    glow: 'bg-violet-400/15 dark:bg-violet-500/20',
    chip: 'text-violet-700 bg-violet-50 border-violet-200/80 dark:text-violet-300 dark:bg-violet-500/15 dark:border-violet-400/30',
    iconColor: 'text-violet-600 dark:text-violet-400',
    iconDrop: 'drop-shadow-[0_4px_12px_rgba(139,92,246,0.28)] group-hover:drop-shadow-[0_6px_16px_rgba(139,92,246,0.48)]',
    accentText: 'group-hover:text-violet-600 dark:group-hover:text-violet-400',
    hoverBorder: 'hover:border-violet-300/90 dark:hover:border-violet-500/45',
    hoverShadow: 'hover:shadow-violet-500/10'
  },
  risk: {
    label: 'Risk, Returns & Margin Leakage',
    Icon: ShieldAlert,
    glow: 'bg-amber-400/15 dark:bg-amber-500/20',
    chip: 'text-amber-800 bg-amber-50 border-amber-200/80 dark:text-amber-300 dark:bg-amber-500/15 dark:border-amber-400/30',
    iconColor: 'text-amber-500 dark:text-amber-400',
    iconDrop: 'drop-shadow-[0_4px_12px_rgba(245,158,11,0.28)] group-hover:drop-shadow-[0_6px_16px_rgba(245,158,11,0.48)]',
    accentText: 'group-hover:text-amber-600 dark:group-hover:text-amber-400',
    hoverBorder: 'hover:border-amber-300/90 dark:hover:border-amber-500/45',
    hoverShadow: 'hover:shadow-amber-500/10'
  }
};
const PILLAR_ORDER: InsightPillar[] = ['scale', 'profitability', 'drivers', 'risk'];

const KPI_STYLE: Record<
  NonNullable<ExecutiveKpi['kind']>,
  { Icon: typeof TrendingUp; glow: string; iconColor: string; iconDrop: string; hoverBorder: string; hoverShadow: string; accentText: string }
> = {
  revenue: {
    Icon: Banknote,
    glow: 'bg-indigo-400/15 dark:bg-indigo-500/20',
    iconColor: 'text-indigo-600 dark:text-indigo-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(79,70,229,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(79,70,229,0.45)]',
    hoverBorder: 'hover:border-indigo-300/85 dark:hover:border-indigo-500/45',
    hoverShadow: 'hover:shadow-indigo-500/10',
    accentText: 'group-hover:text-indigo-600 dark:group-hover:text-indigo-400'
  },
  profit: {
    Icon: Coins,
    glow: 'bg-emerald-400/15 dark:bg-emerald-500/20',
    iconColor: 'text-emerald-600 dark:text-emerald-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(16,185,129,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(16,185,129,0.45)]',
    hoverBorder: 'hover:border-emerald-300/85 dark:hover:border-emerald-500/45',
    hoverShadow: 'hover:shadow-emerald-500/10',
    accentText: 'group-hover:text-emerald-600 dark:group-hover:text-emerald-400'
  },
  margin: {
    Icon: Percent,
    glow: 'bg-teal-400/15 dark:bg-teal-500/20',
    iconColor: 'text-teal-600 dark:text-teal-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(20,184,166,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(20,184,166,0.45)]',
    hoverBorder: 'hover:border-teal-300/85 dark:hover:border-teal-500/45',
    hoverShadow: 'hover:shadow-teal-500/10',
    accentText: 'group-hover:text-teal-600 dark:group-hover:text-teal-400'
  },
  orders: {
    Icon: ShoppingCart,
    glow: 'bg-sky-400/15 dark:bg-sky-500/20',
    iconColor: 'text-sky-600 dark:text-sky-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(14,165,233,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(14,165,233,0.45)]',
    hoverBorder: 'hover:border-sky-300/85 dark:hover:border-sky-500/45',
    hoverShadow: 'hover:shadow-sky-500/10',
    accentText: 'group-hover:text-sky-600 dark:group-hover:text-sky-400'
  },
  aov: {
    Icon: Receipt,
    glow: 'bg-violet-400/15 dark:bg-violet-500/20',
    iconColor: 'text-violet-600 dark:text-violet-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(139,92,246,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(139,92,246,0.45)]',
    hoverBorder: 'hover:border-violet-300/85 dark:hover:border-violet-500/45',
    hoverShadow: 'hover:shadow-violet-500/10',
    accentText: 'group-hover:text-violet-600 dark:group-hover:text-violet-400'
  },
  returns: {
    Icon: RotateCcw,
    glow: 'bg-rose-400/15 dark:bg-rose-500/20',
    iconColor: 'text-rose-600 dark:text-rose-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(244,63,94,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(244,63,94,0.45)]',
    hoverBorder: 'hover:border-rose-300/85 dark:hover:border-rose-500/45',
    hoverShadow: 'hover:shadow-rose-500/10',
    accentText: 'group-hover:text-rose-600 dark:group-hover:text-rose-400'
  },
  discount: {
    Icon: Tag,
    glow: 'bg-amber-400/15 dark:bg-amber-500/20',
    iconColor: 'text-amber-500 dark:text-amber-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(245,158,11,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(245,158,11,0.45)]',
    hoverBorder: 'hover:border-amber-300/85 dark:hover:border-amber-500/45',
    hoverShadow: 'hover:shadow-amber-500/10',
    accentText: 'group-hover:text-amber-600 dark:group-hover:text-amber-400'
  },
  units: {
    Icon: Package,
    glow: 'bg-cyan-400/15 dark:bg-cyan-500/20',
    iconColor: 'text-cyan-600 dark:text-cyan-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(6,182,212,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(6,182,212,0.45)]',
    hoverBorder: 'hover:border-cyan-300/85 dark:hover:border-cyan-500/45',
    hoverShadow: 'hover:shadow-cyan-500/10',
    accentText: 'group-hover:text-cyan-600 dark:group-hover:text-cyan-400'
  },
  spend: {
    Icon: Megaphone,
    glow: 'bg-fuchsia-400/15 dark:bg-fuchsia-500/20',
    iconColor: 'text-fuchsia-600 dark:text-fuchsia-400',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(217,70,239,0.25)] group-hover:drop-shadow-[0_6px_14px_rgba(217,70,239,0.45)]',
    hoverBorder: 'hover:border-fuchsia-300/85 dark:hover:border-fuchsia-500/45',
    hoverShadow: 'hover:shadow-fuchsia-500/10',
    accentText: 'group-hover:text-fuchsia-600 dark:group-hover:text-fuchsia-400'
  },
  other: {
    Icon: Activity,
    glow: 'bg-emerald-400/12 dark:bg-emerald-500/15',
    iconColor: 'text-slate-600 dark:text-slate-300',
    iconDrop: 'drop-shadow-[0_4px_10px_rgba(100,116,139,0.2)]',
    hoverBorder: 'hover:border-slate-300/85 dark:hover:border-slate-600/60',
    hoverShadow: 'hover:shadow-slate-500/10',
    accentText: 'group-hover:text-slate-800 dark:group-hover:text-white'
  }
};

const PRIORITY: Record<
  AISummaryAction['priority'],
  { label: string; badge: string; glow: string; hoverBorder: string; hoverShadow: string; accentText: string }
> = {
  Critical: {
    label: 'P1 · Critical',
    badge: 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-500/15 dark:border-rose-400/35',
    glow: 'bg-rose-400/15 dark:bg-rose-500/20',
    hoverBorder: 'hover:border-rose-300/90 dark:hover:border-rose-500/45',
    hoverShadow: 'hover:shadow-rose-500/10',
    accentText: 'group-hover:text-rose-600 dark:group-hover:text-rose-400'
  },
  High: {
    label: 'P2 · High Impact',
    badge: 'text-amber-800 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-500/15 dark:border-amber-400/35',
    glow: 'bg-amber-400/15 dark:bg-amber-500/20',
    hoverBorder: 'hover:border-amber-300/90 dark:hover:border-amber-500/45',
    hoverShadow: 'hover:shadow-amber-500/10',
    accentText: 'group-hover:text-amber-600 dark:group-hover:text-amber-400'
  },
  Medium: {
    label: 'P3 · Strategic',
    badge: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-500/15 dark:border-emerald-400/35',
    glow: 'bg-emerald-400/15 dark:bg-emerald-500/20',
    hoverBorder: 'hover:border-emerald-300/90 dark:hover:border-emerald-500/45',
    hoverShadow: 'hover:shadow-emerald-500/10',
    accentText: 'group-hover:text-emerald-600 dark:group-hover:text-emerald-400'
  },
  Strategic: {
    label: 'P3 · Strategic',
    badge: 'text-violet-700 bg-violet-50 border-violet-200 dark:text-violet-300 dark:bg-violet-500/15 dark:border-violet-400/35',
    glow: 'bg-violet-400/15 dark:bg-violet-500/20',
    hoverBorder: 'hover:border-violet-300/90 dark:hover:border-violet-500/45',
    hoverShadow: 'hover:shadow-violet-500/10',
    accentText: 'group-hover:text-violet-600 dark:group-hover:text-violet-400'
  },
  Monitor: {
    label: 'P4 · Monitor',
    badge: 'text-sky-700 bg-sky-50 border-sky-200 dark:text-sky-300 dark:bg-sky-500/15 dark:border-sky-400/35',
    glow: 'bg-sky-400/15 dark:bg-sky-500/20',
    hoverBorder: 'hover:border-sky-300/90 dark:hover:border-sky-500/45',
    hoverShadow: 'hover:shadow-sky-500/10',
    accentText: 'group-hover:text-sky-600 dark:group-hover:text-sky-400'
  }
};

const stagger = (i: number) => ({ animationDelay: `${Math.min(i, 12) * 65}ms` });

// ----------------------------------------------------------------------------
// Building blocks
// ----------------------------------------------------------------------------

export const KpiStrip: React.FC<{ kpis: ExecutiveKpi[]; compact?: boolean }> = ({ kpis, compact }) => {
  if (kpis.length === 0) return null;
  return (
    <div className={`grid gap-3.5 ${compact ? 'grid-cols-[repeat(auto-fill,minmax(170px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(185px,1fr))]'}`}>
      {kpis.map((k, i) => {
        const st = KPI_STYLE[k.kind || 'other'];
        const Icon = st.Icon;
        return (
          <div
            key={`${k.label}-${i}`}
            style={stagger(i)}
            className={`wt-fade-up wt-card-sheen group relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 px-4 py-5 flex flex-col items-center text-center shadow-2xs hover:shadow-xl ${st.hoverShadow} ${st.hoverBorder} hover:-translate-y-1.5 transition-all duration-300`}
          >
            {/* Soft ambient color glow behind the icon (matching Home cards) */}
            <div className={`pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 w-32 h-24 rounded-full ${st.glow} blur-2xl opacity-75 group-hover:opacity-100 group-hover:scale-125 transition-all duration-500`} />
            <div style={{ animationDelay: `${i * 0.35}s` }} className="wt-icon-float relative z-10 flex items-center justify-center">
              <Icon className={`h-7 w-7 stroke-[1.75] ${st.iconColor} ${st.iconDrop} transition-all duration-300 ease-out group-hover:scale-115 group-hover:-rotate-6`} />
            </div>
            <div className={`relative z-10 mt-2.5 text-[11px] font-semibold leading-snug text-slate-500 dark:text-slate-400 ${st.accentText} transition-colors line-clamp-2 min-h-[28px] flex items-center justify-center`} title={plainText(k.label)}>
              {plainText(k.label)}
            </div>
            <div className="relative z-10 mt-1 font-display text-[clamp(16px,1.25vw,20px)] font-extrabold tabular-nums tracking-tight text-slate-900 dark:text-white whitespace-nowrap" title={plainText(k.value)}>
              {plainText(k.value).replace(/^([A-Z]{2,4}|[$€£₹]) (?=\d)/, '$1\u00A0')}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const FindingCard: React.FC<{ finding: ExecutiveFinding; index: number }> = ({ finding, index }) => {
  const p = PILLARS[finding.pillar] || PILLARS.drivers;
  const Icon = p.Icon;
  return (
    <article
      style={stagger(index)}
      className={`wt-fade-up wt-card-sheen group relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 p-5 shadow-2xs hover:shadow-xl ${p.hoverShadow} ${p.hoverBorder} hover:-translate-y-1.5 transition-all duration-300`}
    >
      {/* Soft ambient color glow behind the icon (matching Home cards) */}
      <div className={`pointer-events-none absolute -top-10 -left-6 w-36 h-28 rounded-full ${p.glow} blur-2xl opacity-75 group-hover:opacity-100 group-hover:scale-125 transition-all duration-500`} />
      <div className="relative z-10 flex items-start gap-3.5">
        <div style={{ animationDelay: `${index * 0.4}s` }} className="wt-icon-float mt-0.5 shrink-0 flex items-center justify-center">
          <Icon className={`h-7 w-7 stroke-[1.75] ${p.iconColor} ${p.iconDrop} transition-all duration-300 ease-out group-hover:scale-115 group-hover:-rotate-6`} />
        </div>
        <div className="min-w-0 space-y-1.5">
          {finding.title && (
            <h4 className={`font-display text-[14.5px] font-bold leading-snug tracking-tight text-slate-900 dark:text-white ${p.accentText} transition-colors`}>
              {plainText(finding.title)}
            </h4>
          )}
          <p className="text-[13px] leading-[1.7] text-slate-600 dark:text-slate-300/90">
            <RichText text={finding.text} />
          </p>
        </div>
      </div>
    </article>
  );
};

export const ActionCard: React.FC<{ action: AISummaryAction; index: number; compact?: boolean }> = ({ action, index, compact }) => {
  const pr = PRIORITY[action.priority] || PRIORITY.Strategic;
  const [open, setOpen] = useState(!compact && index === 0);
  const steps = action.steps || [];
  return (
    <article
      style={stagger(index)}
      className={`wt-fade-up wt-card-sheen group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 shadow-2xs hover:shadow-xl ${pr.hoverShadow} ${pr.hoverBorder} hover:-translate-y-1.5 transition-all duration-300`}
    >
      {/* Soft ambient top glow (matching Home cards) */}
      <div className={`pointer-events-none absolute -top-12 left-1/2 -translate-x-1/2 w-48 h-28 rounded-full ${pr.glow} blur-2xl opacity-70 group-hover:opacity-100 group-hover:scale-125 transition-all duration-500`} />
      <div className="relative z-10 flex flex-1 flex-col gap-3 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold tracking-wide ${pr.badge}`}>{pr.label}</span>
          {action.owner && (
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5 px-2.5 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
              <Users className="h-3 w-3" /> {plainText(action.owner)}
            </span>
          )}
        </div>
        <h4 className={`font-display text-[15.5px] font-extrabold leading-snug tracking-tight text-slate-900 dark:text-white ${pr.accentText} transition-colors`}>
          {plainText(action.title)}
        </h4>
        {action.scope && (
          <div className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-lg bg-indigo-50/80 dark:bg-indigo-500/10 px-2.5 py-1 text-[11.5px] font-semibold text-indigo-700 dark:text-indigo-300">
            <Crosshair className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate" title={plainText(action.scope)}>
              <RichText text={action.scope} highlight={false} />
            </span>
          </div>
        )}
        <p className="text-[13px] leading-[1.7] text-slate-700 dark:text-slate-200">
          <RichText text={action.action} />
        </p>
        {steps.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="no-print inline-flex items-center gap-1.5 text-[11.5px] font-bold text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-300 cursor-pointer transition-colors"
              aria-expanded={open}
            >
              <ListChecks className="h-3.5 w-3.5" /> {open ? 'Hide' : 'Show'} execution steps ({steps.length})
              <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
            </button>
            <ol className={`mt-2 space-y-1.5 ${open ? '' : 'hidden print:block'}`}>
              {steps.map((s, i) => (
                <li key={i} className="flex gap-2 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  <span className="mt-0.5 inline-flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-slate-100 dark:bg-white/10 text-[10px] font-bold text-slate-500 dark:text-slate-300">
                    {i + 1}
                  </span>
                  <RichText text={s} />
                </li>
              ))}
            </ol>
          </div>
        )}
        {action.rationale && (
          <div className="rounded-xl border border-slate-200/70 dark:border-white/10 bg-slate-50/80 dark:bg-white/[0.03] px-3 py-2.5">
            <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-slate-500 dark:text-slate-400">
              <BarChart3 className="h-3 w-3" /> Data evidence
            </div>
            <p className="text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-200">
              <RichText text={action.rationale} />
            </p>
          </div>
        )}
        {(action.expectedImpact || action.kpi) && (
          <div className="mt-auto grid gap-2 pt-1 sm:grid-cols-2">
            {action.expectedImpact && (
              <div className="rounded-xl bg-emerald-50/80 dark:bg-emerald-500/10 px-3 py-2 text-[12px] leading-snug text-emerald-800 dark:text-emerald-300">
                <div className="mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.1em]">
                  <TrendingUp className="h-3 w-3" /> Expected impact
                </div>
                <RichText text={action.expectedImpact} highlight={false} />
              </div>
            )}
            {action.kpi && (
              <div className="rounded-xl bg-sky-50/80 dark:bg-sky-500/10 px-3 py-2 text-[12px] leading-snug text-sky-800 dark:text-sky-300">
                <div className="mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.1em]">
                  <Gauge className="h-3 w-3" /> KPI to track
                </div>
                <RichText text={action.kpi} highlight={false} />
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
};

const VerifiedBadge: React.FC<{ verified?: boolean; visualCount?: number; onDark?: boolean }> = ({ verified, visualCount, onDark }) =>
  verified ? (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
        onDark ? 'bg-white/10 text-emerald-200 ring-1 ring-white/20' : 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/30'
      }`}
    >
      <BadgeCheck className="h-3.5 w-3.5" /> Verified in DuckDB{visualCount ? ` · ${visualCount} visuals` : ''}
    </span>
  ) : null;

function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  return [
    copied,
    (text: string) => {
      navigator.clipboard
        ?.writeText(text)
        .then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        })
        .catch(() => undefined);
    }
  ];
}

const groupFindings = (findings: ExecutiveFinding[]) =>
  PILLAR_ORDER.map((p) => ({ pillar: p, items: findings.filter((f) => (f.pillar || pillarOf(f.text)) === p) })).filter((g) => g.items.length > 0);

// ----------------------------------------------------------------------------
// Executive Intelligence Brief (dashboard landing page)
// ----------------------------------------------------------------------------

export interface BriefView {
  headline: string;
  verdict: string;
  findings: ExecutiveFinding[];
  actions: AISummaryAction[];
  kpis: ExecutiveKpi[];
  providerUsed: string;
  verified: boolean;
  generatedAt?: string;
  visualCount?: number;
  scopeNote?: string;
  source?: string;
  legacy?: boolean;
  droppedGeneric?: number;
}

type BriefTab = 'overview' | 'findings' | 'playbook';

export const ExecutiveBriefPanel: React.FC<{
  brief: BriefView;
  reportTitle: string;
  subtitle?: string;
  onRegenerate?: () => void;
  regenerating?: boolean;
}> = ({ brief, reportTitle, subtitle, onRegenerate, regenerating }) => {
  const [tab, setTab] = useState<BriefTab>('overview');
  const [copied, copy] = useCopy();
  const groups = useMemo(() => groupFindings(brief.findings), [brief.findings]);
  const tabs: { id: BriefTab; label: string; count?: number; Icon: typeof TrendingUp }[] = [
    { id: 'overview', label: 'Overview & KPIs', count: brief.kpis.length || undefined, Icon: Gauge },
    { id: 'findings', label: 'Deep Findings', count: brief.findings.length || undefined, Icon: Lightbulb },
    { id: 'playbook', label: 'Decision Playbook', count: brief.actions.length || undefined, Icon: ListChecks }
  ];
  const generated = brief.generatedAt ? new Date(brief.generatedAt) : null;

  return (
    <section className="print-card wt-fade-up relative overflow-hidden rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white dark:bg-slate-950/60 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_40px_-12px_rgba(30,41,59,0.18)]">
      {/* Hero — Very light, airy surface with gentle emerald & warm yellow ambient glow */}
      <div className="relative overflow-hidden border-b border-slate-200/70 dark:border-white/10 bg-gradient-to-br from-emerald-50/55 via-white to-amber-50/60 dark:from-emerald-950/30 dark:via-slate-950 dark:to-amber-950/20 px-6 py-6 md:px-8 md:py-7 text-slate-900 dark:text-white">
        <div className="pointer-events-none absolute -top-20 -left-16 h-60 w-60 rounded-full bg-emerald-300/25 dark:bg-emerald-500/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 right-12 h-64 w-64 rounded-full bg-amber-200/35 dark:bg-amber-400/12 blur-3xl" />
        <div className="relative z-10 flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <span className="relative mt-0.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/12 to-amber-400/15 text-emerald-600 dark:text-emerald-300 ring-1 ring-emerald-200/80 dark:ring-emerald-400/25 shadow-[0_6px_20px_-6px_rgba(16,185,129,0.28)]">
              <Sparkles className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-emerald-700/85 dark:text-emerald-300/90">Executive Intelligence Brief</div>
              <h3 className="font-display mt-0.5 text-[20px] md:text-[22px] font-extrabold leading-tight tracking-tight text-slate-900 dark:text-white">Key Findings &amp; Strategic Takeaways</h3>
              <div className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400 truncate">{plainText(subtitle || reportTitle)}</div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 no-print">
            <VerifiedBadge verified={brief.verified} visualCount={brief.visualCount} />
            <button
              type="button"
              onClick={() => copy(briefToClipboard(brief, reportTitle))}
              className="inline-flex items-center gap-1.5 rounded-full bg-white/90 dark:bg-white/10 px-3 py-1.5 text-[11.5px] font-semibold text-slate-700 dark:text-slate-200 ring-1 ring-slate-200/90 dark:ring-white/15 hover:bg-slate-50 dark:hover:bg-white/15 cursor-pointer transition"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <ClipboardCopy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy brief'}
            </button>
            {onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                disabled={regenerating}
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3.5 py-1.5 text-[11.5px] font-bold text-white shadow-sm shadow-emerald-600/20 hover:bg-emerald-700 disabled:opacity-70 cursor-pointer transition"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} /> {regenerating ? 'Analysing…' : 'Regenerate'}
              </button>
            )}
          </div>
        </div>
        {brief.verdict && (
          <p className="relative z-10 mt-4 max-w-5xl text-[14.5px] md:text-[15.5px] font-medium leading-[1.7] text-slate-700 dark:text-slate-200">
            <RichText text={brief.verdict} />
          </p>
        )}
        <div className="relative z-10 mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400 dark:text-slate-500">
          <span>Source: {plainText(brief.providerUsed)}</span>
          {generated && !Number.isNaN(generated.getTime()) && <span>Generated {generated.toLocaleString()}</span>}
          {brief.scopeNote && <span>{plainText(brief.scopeNote)}</span>}
        </div>
      </div>

      {brief.legacy && onRegenerate && (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-amber-200/70 dark:border-amber-400/20 bg-amber-50/80 dark:bg-amber-500/10 px-6 py-3 text-[12.5px] text-amber-900 dark:text-amber-200">
          <span>
            This brief was saved by an earlier version{brief.droppedGeneric ? ` (${brief.droppedGeneric} dashboard-usage tip${brief.droppedGeneric > 1 ? 's' : ''} hidden)` : ''}. Regenerate it for pillar findings and a prioritised playbook computed from the live data.
          </span>
          <button type="button" onClick={onRegenerate} disabled={regenerating} className="inline-flex items-center gap-1.5 rounded-full bg-amber-600 px-3 py-1.5 text-[11.5px] font-bold text-white hover:bg-amber-700 disabled:opacity-70 cursor-pointer transition">
            <RefreshCw className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`} /> Build decision playbook
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="no-print sticky top-0 z-10 border-b border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-slate-950/80 backdrop-blur px-4 md:px-6">
        <div role="tablist" aria-label="Brief sections" className="no-scrollbar -mb-px flex gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setTab(t.id)}
                className={`relative inline-flex shrink-0 items-center gap-2 px-3.5 py-3 text-[13px] font-semibold transition-colors cursor-pointer ${
                  active ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <t.Icon className="h-4 w-4" />
                {t.label}
                {t.count !== undefined && (
                  <span className={`rounded-full px-1.5 py-px text-[10.5px] font-bold tabular-nums ${active ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200' : 'bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-400'}`}>
                    {t.count}
                  </span>
                )}
                <span className={`absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-gradient-to-r from-emerald-500 to-amber-400 transition-transform duration-300 ${active ? 'scale-x-100' : 'scale-x-0'}`} />
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-6 px-4 py-6 md:px-6">
        {/* Overview */}
        <div key={`ov-${tab}`} className={tab === 'overview' ? 'space-y-6' : 'hidden print:block print:space-y-6'}>
          <KpiStrip kpis={brief.kpis} />
          {groups.length > 0 && (
            <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(230px,1fr))] no-print">
              {groups.map((g, i) => {
                const p = PILLARS[g.pillar];
                return (
                  <button
                    key={g.pillar}
                    type="button"
                    onClick={() => setTab('findings')}
                    style={stagger(i + brief.kpis.length)}
                    className={`wt-fade-up wt-card-sheen group relative overflow-hidden flex items-center gap-3.5 rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 p-4 text-left shadow-2xs hover:shadow-xl ${p.hoverShadow} ${p.hoverBorder} hover:-translate-y-1.5 transition-all duration-300 cursor-pointer`}
                  >
                    <div className={`pointer-events-none absolute -top-8 -left-6 w-28 h-24 rounded-full ${p.glow} blur-2xl opacity-75 group-hover:opacity-100 group-hover:scale-125 transition-all duration-500`} />
                    <div style={{ animationDelay: `${i * 0.45}s` }} className="wt-icon-float relative z-10 shrink-0 flex items-center justify-center">
                      <p.Icon className={`h-7 w-7 stroke-[1.75] ${p.iconColor} ${p.iconDrop} transition-all duration-300 ease-out group-hover:scale-115 group-hover:-rotate-6`} />
                    </div>
                    <span className="relative z-10 min-w-0">
                      <span className={`block font-display text-[13px] font-bold leading-snug text-slate-900 dark:text-white ${p.accentText} transition-colors`}>{p.label}</span>
                      <span className="block text-[11.5px] text-slate-500 dark:text-slate-400">
                        {g.items.length} finding{g.items.length > 1 ? 's' : ''} →
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {brief.actions[0] && (
            <div className="no-print rounded-2xl border border-indigo-200/70 dark:border-indigo-400/20 bg-gradient-to-r from-indigo-50/90 via-white to-cyan-50/60 dark:from-indigo-500/10 dark:via-slate-900/40 dark:to-cyan-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-indigo-600 dark:text-indigo-300">Top decision</div>
                <div className="mt-0.5 text-[14px] font-bold text-slate-900 dark:text-white">{plainText(brief.actions[0].title)}</div>
                <div className="text-[12.5px] text-slate-600 dark:text-slate-300 line-clamp-2">
                  <RichText text={brief.actions[0].rationale || brief.actions[0].action} />
                </div>
              </div>
              <button type="button" onClick={() => setTab('playbook')} className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 px-3.5 py-2 text-[12px] font-bold text-white hover:bg-indigo-700 cursor-pointer transition shadow-sm shadow-indigo-500/30">
                Open playbook <ListChecks className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Findings */}
        <div key={`fd-${tab}`} className={tab === 'findings' ? 'space-y-6' : 'hidden print:block print:space-y-6'}>
          {groups.length === 0 && <p className="text-[13px] text-slate-500">No findings recorded for this report yet.</p>}
          {groups.map((g, gi) => {
            const p = PILLARS[g.pillar];
            return (
              <div key={g.pillar} className="space-y-3">
                <div className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-[0.1em] ${p.chip}`}>
                  <p.Icon className="h-3.5 w-3.5" /> {p.label}
                </div>
                <div className="grid gap-3 lg:grid-cols-2">
                  {g.items.map((f, i) => (
                    <FindingCard key={i} finding={f} index={gi * 2 + i} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Playbook */}
        <div key={`pb-${tab}`} className={tab === 'playbook' ? '' : 'hidden print:block'}>
          {brief.actions.length === 0 ? (
            <p className="text-[13px] text-slate-500">No decision-grade actions yet.{onRegenerate ? ' Regenerate the brief to build a playbook from the live data.' : ''}</p>
          ) : (
            <div className={`grid gap-4 ${brief.actions.length >= 2 ? 'lg:grid-cols-2' : ''}`}>
              {brief.actions.map((a, i) => (
                <ActionCard key={i} action={a} index={i} />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

// ----------------------------------------------------------------------------
// One-Click AI Summary panel
// ----------------------------------------------------------------------------

export const AISummaryPanel: React.FC<{
  title: string;
  busy: boolean;
  summary: AISummaryResponse | null;
  onClose: () => void;
  onRegenerate: () => void;
  onPin?: () => void;
  pinning?: boolean;
  pinned?: boolean;
}> = ({ title, busy, summary, onClose, onRegenerate, onPin, pinning, pinned }) => {
  const [copied, copy] = useCopy();
  const findings: ExecutiveFinding[] =
    summary?.findings && summary.findings.length > 0 ? summary.findings : (summary?.bullets || []).map((b) => ({ pillar: pillarOf(b), title: '', text: b.replace(/^[^:]{3,40}:\s*/, '') }));
  const actions = summary?.actions || [];

  return (
    <section className="wt-scale-in relative overflow-hidden rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white dark:bg-slate-950/80 shadow-[0_16px_44px_-18px_rgba(16,185,129,0.22)]">
      <div className="relative px-5 py-5 md:px-7 md:py-6">
        <div className="pointer-events-none absolute -left-20 -top-20 h-56 w-56 rounded-full bg-emerald-300/20 dark:bg-emerald-500/12 blur-3xl" />
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-amber-200/25 dark:bg-amber-400/10 blur-3xl" />
        <header className="relative flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-white/10 pb-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/15 to-amber-400/20 text-emerald-600 dark:text-emerald-300 ring-1 ring-emerald-200/80 dark:ring-emerald-400/25">
              <Sparkles className="h-5 w-5" />
              <span className="wt-ping absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-white dark:ring-slate-950" />
            </span>
            <div className="min-w-0">
              <div className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-emerald-700/85 dark:text-emerald-300">One-Click AI Executive Brief</div>
              <h3 className="font-display text-[16px] md:text-[17px] font-extrabold leading-snug tracking-tight text-slate-900 dark:text-white">
                {busy ? `Analysing ${plainText(title)}…` : summary?.headline ? <RichText text={summary.headline} /> : plainText(title)}
              </h3>
              {!busy && summary && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <VerifiedBadge verified={summary.verified} />
                  <span className="rounded-full bg-slate-100 dark:bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">{plainText(summary.providerUsed)}</span>
                  {summary.scopeNote && <span className="rounded-full bg-amber-50 dark:bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300">{plainText(summary.scopeNote)}</span>}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {summary && !busy && (
              <>
                <button type="button" onClick={() => copy(briefToClipboard(summary, title))} className="wt-tool-btn">
                  {copied ? <Check className="h-3.5 w-3.5" /> : <ClipboardCopy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy'}
                </button>
                {onPin && (
                  <button type="button" onClick={onPin} disabled={pinning || pinned} className="wt-tool-btn">
                    {pinned ? <Check className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />} {pinned ? 'Pinned' : pinning ? 'Pinning…' : 'Pin to dashboard'}
                  </button>
                )}
              </>
            )}
            <button type="button" onClick={onRegenerate} disabled={busy} className="wt-tool-btn">
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Regenerate
            </button>
            <button type="button" onClick={onClose} aria-label="Close summary" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200 cursor-pointer transition">
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {busy ? (
          <div className="relative mt-5 space-y-4" aria-busy="true" aria-label="Generating summary">
            <div className="wt-skeleton h-16 rounded-2xl" />
            <div className="grid gap-3 md:grid-cols-2">
              {[0, 1, 2, 3].map((k) => (
                <div key={k} className="wt-skeleton h-24 rounded-2xl" style={{ animationDelay: `${k * 120}ms` }} />
              ))}
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              {[0, 1, 2].map((k) => (
                <div key={k} className="wt-skeleton h-32 rounded-2xl" style={{ animationDelay: `${k * 140}ms` }} />
              ))}
            </div>
          </div>
        ) : summary ? (
          <div className="relative mt-5 space-y-6">
            {summary.verdict && (
              <div className="wt-fade-up wt-card-sheen group relative overflow-hidden rounded-2xl border border-slate-200/85 dark:border-slate-800 bg-white dark:bg-slate-900/95 hover:border-emerald-300/85 dark:hover:border-emerald-500/45 hover:shadow-xl hover:shadow-emerald-500/10 hover:-translate-y-1 transition-all duration-300 px-5 py-4">
                <div className="pointer-events-none absolute -top-10 left-12 w-40 h-24 rounded-full bg-emerald-400/15 dark:bg-emerald-500/20 blur-2xl opacity-75 group-hover:opacity-100 group-hover:scale-125 transition-all duration-500" />
                <div className="relative z-10 mb-1 text-[10.5px] font-bold uppercase tracking-[0.14em] text-emerald-700 dark:text-emerald-400">Executive verdict</div>
                <p className="relative z-10 text-[14.5px] font-medium leading-[1.7] text-slate-800 dark:text-slate-100">
                  <RichText text={summary.verdict} />
                </p>
              </div>
            )}
            {summary.kpis && summary.kpis.length > 0 && <KpiStrip kpis={summary.kpis.slice(0, 8)} compact />}
            {findings.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[13px] font-extrabold text-slate-900 dark:text-white">
                  <Lightbulb className="h-4 w-4 text-amber-500" /> Deep findings
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  {findings.map((f, i) => (
                    <FindingCard key={i} finding={f} index={i} />
                  ))}
                </div>
              </div>
            )}
            {actions.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[13px] font-extrabold text-slate-900 dark:text-white">
                  <ListChecks className="h-4 w-4 text-indigo-500" /> Prioritised decision playbook
                </div>
                <div className={`grid gap-4 ${actions.length >= 3 ? 'lg:grid-cols-2 2xl:grid-cols-3' : 'lg:grid-cols-2'}`}>
                  {actions.map((a, i) => (
                    <ActionCard key={i} action={a} index={i} compact />
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
};
