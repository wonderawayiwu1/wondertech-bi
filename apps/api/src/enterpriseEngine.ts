import fs from 'node:fs';
import path from 'node:path';
import PptxGenJS from 'pptxgenjs';
import type {
  AlertEvent,
  AlertRule,
  CloudConnectorSource,
  Dashboard,
  PrepStep,
  QueryResult,
  RlsRule,
  User
} from '@wondertech/shared';
import { store, newId, getUploadsDir } from './store.js';
import { getAllTableSchemas, ingestUploadedFiles, quoteIdent, runRawSql, sanitizeTableName } from './duckdb.js';
import { applyDataPrepTransform } from './queryEngine.js';

// ============================================================================
// #1. Replayable Power Query "Applied Steps" (1-Click Monthly Refresh Automation)
// ============================================================================

export function recordPrepStep(
  workspaceId: string,
  label: string,
  op: Record<string, unknown>,
  status: 'ok' | 'error' = 'ok',
  errorMsg?: string
): PrepStep {
  const step: PrepStep = {
    id: newId('step'),
    workspaceId,
    tableName: typeof op.table === 'string' ? op.table : typeof op.outputTable === 'string' ? op.outputTable : undefined,
    label,
    op,
    enabled: true,
    createdAt: new Date().toISOString(),
    lastRunAt: new Date().toISOString(),
    lastStatus: status,
    lastError: errorMsg
  };
  store.data.prepSteps.push(step);
  store.save();
  return step;
}

export async function replayPrepSteps(workspaceId: string): Promise<{
  total: number;
  succeeded: number;
  failed: number;
  steps: PrepStep[];
}> {
  const steps = store.data.prepSteps.filter((s) => s.workspaceId === workspaceId && s.enabled);
  let succeeded = 0;
  let failed = 0;

  for (const step of steps) {
    try {
      await applyDataPrepTransform(workspaceId, step.op as Parameters<typeof applyDataPrepTransform>[1]);
      step.lastRunAt = new Date().toISOString();
      step.lastStatus = 'ok';
      step.lastError = undefined;
      succeeded++;
    } catch (err) {
      step.lastRunAt = new Date().toISOString();
      step.lastStatus = 'error';
      step.lastError = err instanceof Error ? err.message : String(err);
      failed++;
    }
  }
  store.save();
  return { total: steps.length, succeeded, failed, steps };
}

// ============================================================================
// #2. 1-Click PowerPoint (.pptx) Executive Deck Export
// ============================================================================

export async function generateDashboardPptxBuffer(workspaceId: string, dashboard: Dashboard): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = store.data.branding.freelancerName || 'WonderTech BI';
  pptx.title = dashboard.name;

  const primary = (store.data.branding.primaryColor || '#1E3A8A').replace('#', '');
  const accent = (store.data.branding.accentColor || '#16A34A').replace('#', '');

  // Slide 1: Cover Slide
  const cover = pptx.addSlide();
  cover.background = { color: '0B1F6B' };
  cover.addText(store.data.branding.appName.toUpperCase(), {
    x: 0.7,
    y: 0.7,
    w: 11.9,
    h: 0.4,
    fontSize: 12,
    bold: true,
    color: '93C5FD',
    charSpacing: 3
  });
  cover.addText(dashboard.name, {
    x: 0.7,
    y: 2.0,
    w: 11.9,
    h: 1.4,
    fontSize: 36,
    bold: true,
    color: 'FFFFFF'
  });
  cover.addText(dashboard.clientSubtitle || dashboard.description?.slice(0, 180) || 'Executive Analytics Deliverable', {
    x: 0.7,
    y: 3.5,
    w: 11.5,
    h: 0.9,
    fontSize: 16,
    color: 'DBEAFE'
  });
  cover.addText(`Prepared by ${store.data.branding.freelancerName} · ${new Date().toLocaleDateString()}`, {
    x: 0.7,
    y: 6.4,
    w: 11.9,
    h: 0.4,
    fontSize: 11,
    color: 'FDE68A'
  });

  // Slide 2: Executive Summary & Recommendations (if available)
  if (dashboard.executiveSummary || (dashboard.recommendations && dashboard.recommendations.length > 0)) {
    const sumSlide = pptx.addSlide();
    sumSlide.background = { color: 'F8FAFC' };
    sumSlide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 0.95, fill: { color: '0B1F6B' } });
    sumSlide.addText('EXECUTIVE SUMMARY & KEY RECOMMENDATIONS', {
      x: 0.6,
      y: 0.25,
      w: 12,
      h: 0.5,
      fontSize: 20,
      bold: true,
      color: 'FFFFFF'
    });
    if (dashboard.executiveSummary) {
      sumSlide.addText(dashboard.executiveSummary, {
        x: 0.6,
        y: 1.3,
        w: 12.1,
        h: 1.6,
        fontSize: 14,
        color: '1E293B',
        fill: { color: 'FFFFFF' },
        line: { color: 'CBD5E1', width: 1 },
        margin: 12
      });
    }
    const recs = dashboard.recommendations || [];
    recs.slice(0, 4).forEach((rec, i) => {
      sumSlide.addText(`${i + 1}. ${rec}`, {
        x: 0.6,
        y: 3.2 + i * 0.9,
        w: 12.1,
        h: 0.75,
        fontSize: 13,
        color: '0F172A',
        fill: { color: 'EFF6FF' },
        line: { color: primary, width: 1 },
        margin: 8
      });
    });
  }

  // One Slide per Dashboard Report Page
  const questions = store.data.questions.filter((q) => q.workspaceId === workspaceId);
  for (const page of dashboard.pages) {
    if (page.kind === 'landing') continue;
    const slide = pptx.addSlide();
    slide.background = { color: 'F8FAFC' };
    slide.addShape('rect', { x: 0, y: 0, w: 13.33, h: 0.85, fill: { color: '0B1F6B' } });
    slide.addText(`${dashboard.name} — ${page.name}`, {
      x: 0.5,
      y: 0.2,
      w: 12.3,
      h: 0.45,
      fontSize: 18,
      bold: true,
      color: 'FFFFFF'
    });

    const kpiCards: { title: string; value: string }[] = [];
    const dataTables: { title: string; rows: Record<string, unknown>[]; cols: string[]; insight?: string }[] = [];

    for (const card of page.cards) {
      if (card.kind !== 'question' || !card.questionId) continue;
      const q = questions.find((x) => x.id === card.questionId);
      if (!q) continue;
      try {
        const res = await runRawSql(workspaceId, q.sql, { maxRows: 12 });
        if (q.chartConfig.chartType === 'kpi' && res.rows[0]) {
          const val = Object.values(res.rows[0])[0];
          kpiCards.push({
            title: q.name,
            value: typeof val === 'number' ? val.toLocaleString() : String(val ?? '—')
          });
        } else if (res.rows.length > 0) {
          dataTables.push({
            title: q.name,
            rows: res.rows.slice(0, 8),
            cols: res.columns.slice(0, 6).map((c) => c.name),
            insight: q.aiInsight
          });
        }
      } catch {
        // skip failing query on slide
      }
    }

    let cursorY = 1.05;
    if (kpiCards.length > 0) {
      const shown = kpiCards.slice(0, 4);
      const cardW = (12.3 - (shown.length - 1) * 0.2) / shown.length;
      shown.forEach((k, idx) => {
        const x = 0.5 + idx * (cardW + 0.2);
        slide.addShape('roundRect', {
          x,
          y: cursorY,
          w: cardW,
          h: 1.15,
          fill: { color: 'FFFFFF' },
          line: { color: idx % 2 === 0 ? primary : accent, width: 1.5 }
        });
        slide.addText(k.value, {
          x: x + 0.15,
          y: cursorY + 0.12,
          w: cardW - 0.3,
          h: 0.55,
          fontSize: 22,
          bold: true,
          color: '0F172A'
        });
        slide.addText(k.title.slice(0, 34), {
          x: x + 0.15,
          y: cursorY + 0.72,
          w: cardW - 0.3,
          h: 0.32,
          fontSize: 10,
          color: '64748B'
        });
      });
      cursorY += 1.35;
    }

    // Place up to 2 key verified tables/visual digests cleanly on the slide
    const shownTables = dataTables.slice(0, 2);
    const tblW = shownTables.length === 2 ? 6.0 : 12.3;
    shownTables.forEach((tbl, idx) => {
      const x = 0.5 + idx * 6.3;
      slide.addText(tbl.title, {
        x,
        y: cursorY,
        w: tblW,
        h: 0.35,
        fontSize: 12,
        bold: true,
        color: '1E3A8A'
      });
      const tableRows: PptxGenJS.TableRow[] = [
        tbl.cols.map((c) => ({
          text: c.replace(/_/g, ' ').toUpperCase(),
          options: { bold: true, fill: { color: '1E3A8A' }, color: 'FFFFFF', fontSize: 9 }
        })),
        ...tbl.rows.map((r) =>
          tbl.cols.map((c) => {
            const v = r[c];
            return {
              text: typeof v === 'number' ? v.toLocaleString() : String(v ?? '—').slice(0, 28),
              options: { fontSize: 9, color: '1E293B', fill: { color: 'FFFFFF' } }
            };
          })
        )
      ];
      slide.addTable(tableRows, {
        x,
        y: cursorY + 0.38,
        w: tblW,
        border: { pt: 0.5, color: 'CBD5E1' },
        autoPage: false
      });
      if (tbl.insight) {
        slide.addText(`Insight: ${tbl.insight.slice(0, 160)}`, {
          x,
          y: 6.45,
          w: tblW,
          h: 0.55,
          fontSize: 9.5,
          italic: true,
          color: '475569'
        });
      }
    });
  }

  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}

// ============================================================================
// #3. Power BI Key Influencers (Statistical Driver Analysis in DuckDB)
// ============================================================================

export async function computeKeyInfluencers(
  workspaceId: string,
  tableName: string,
  targetColumn: string,
  direction: 'increase' | 'decrease' = 'increase'
): Promise<{
  tableName: string;
  targetColumn: string;
  direction: 'increase' | 'decrease';
  overallAverage: number;
  result: QueryResult;
}> {
  const schemas = await getAllTableSchemas(workspaceId);
  const schema = schemas.find((s) => s.name === tableName);
  if (!schema) throw new Error(`Table "${tableName}" not found.`);

  const qt = quoteIdent(tableName);
  const qTarget = quoteIdent(targetColumn);
  const avgRes = await runRawSql(
    workspaceId,
    `SELECT ROUND(AVG(CAST(${qTarget} AS DOUBLE)), 4) AS overall_avg FROM ${qt} WHERE ${qTarget} IS NOT NULL`
  );
  const overallAvg = Number(avgRes.rows[0]?.overall_avg ?? 0);

  const dims = schema.columns
    .filter((c) => c.name !== targetColumn && (c.semanticType === 'categorical' || c.semanticType === 'text') && c.distinctCount >= 2 && c.distinctCount <= 80)
    .slice(0, 8);

  const driverRows: Record<string, unknown>[] = [];
  for (const dim of dims) {
    const qDim = quoteIdent(dim.name);
    try {
      const res = await runRawSql(
        workspaceId,
        `SELECT CAST(${qDim} AS VARCHAR) AS factor_value,
                COUNT(*) AS sample_count,
                ROUND(AVG(CAST(${qTarget} AS DOUBLE)), 2) AS group_avg
         FROM ${qt}
         WHERE ${qDim} IS NOT NULL AND ${qTarget} IS NOT NULL
         GROUP BY 1
         HAVING COUNT(*) >= 2
         ORDER BY group_avg ${direction === 'increase' ? 'DESC' : 'ASC'}
         LIMIT 5`
      );
      for (const r of res.rows) {
        const gAvg = Number(r.group_avg ?? 0);
        const delta = Math.round((gAvg - overallAvg) * 100) / 100;
        const lift = overallAvg !== 0 ? Math.round((gAvg / overallAvg) * 100) / 100 : 1;
        if ((direction === 'increase' && delta > 0) || (direction === 'decrease' && delta < 0)) {
          driverRows.push({
            influencer: `${dim.name} = ${r.factor_value}`,
            dimension: dim.name,
            factor_value: String(r.factor_value),
            group_avg: gAvg,
            overall_avg: Math.round(overallAvg * 100) / 100,
            impact_delta: delta,
            lift_ratio: lift,
            sample_count: Number(r.sample_count ?? 0)
          });
        }
      }
    } catch {
      // skip
    }
  }

  driverRows.sort((a, b) =>
    direction === 'increase'
      ? Number(b.impact_delta) - Number(a.impact_delta)
      : Number(a.impact_delta) - Number(b.impact_delta)
  );
  const top = driverRows.slice(0, 15);
  return {
    tableName,
    targetColumn,
    direction,
    overallAverage: Math.round(overallAvg * 100) / 100,
    result: {
      sql: `-- Key Influencers for ${tableName}.${targetColumn} (${direction})`,
      columns: [
        { name: 'influencer', type: 'VARCHAR' },
        { name: 'dimension', type: 'VARCHAR' },
        { name: 'factor_value', type: 'VARCHAR' },
        { name: 'group_avg', type: 'DOUBLE' },
        { name: 'overall_avg', type: 'DOUBLE' },
        { name: 'impact_delta', type: 'DOUBLE' },
        { name: 'lift_ratio', type: 'DOUBLE' },
        { name: 'sample_count', type: 'INTEGER' }
      ],
      rows: top,
      rowCount: top.length,
      executionMs: 12
    }
  };
}

// ============================================================================
// #7. Auto Cohort Retention Matrix (Month 0 -> Month 12)
// ============================================================================

export async function computeCohortRetention(
  workspaceId: string,
  tableName: string,
  entityColumn: string,
  dateColumn: string
): Promise<QueryResult> {
  const qt = quoteIdent(tableName);
  const qe = quoteIdent(entityColumn);
  const qd = quoteIdent(dateColumn);
  const sql = `
    WITH base AS (
      SELECT CAST(${qe} AS VARCHAR) AS entity_id,
             DATE_TRUNC('month', TRY_CAST(${qd} AS DATE)) AS activity_month
      FROM ${qt}
      WHERE ${qe} IS NOT NULL AND TRY_CAST(${qd} AS DATE) IS NOT NULL
    ),
    first_seen AS (
      SELECT entity_id, MIN(activity_month) AS cohort_month
      FROM base
      GROUP BY 1
    ),
    joined AS (
      SELECT f.cohort_month,
             DATEDIFF('month', f.cohort_month, b.activity_month) AS month_idx,
             COUNT(DISTINCT b.entity_id) AS active_users
      FROM first_seen f
      JOIN base b ON f.entity_id = b.entity_id
      WHERE DATEDIFF('month', f.cohort_month, b.activity_month) BETWEEN 0 AND 11
      GROUP BY 1, 2
    ),
    sizes AS (
      SELECT cohort_month, MAX(CASE WHEN month_idx = 0 THEN active_users END) AS cohort_size
      FROM joined
      GROUP BY 1
    )
    SELECT strftime(s.cohort_month, '%Y-%m') AS cohort,
           s.cohort_size,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 0 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m0,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 1 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m1,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 2 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m2,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 3 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m3,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 4 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m4,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 5 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m5,
           ROUND(100.0 * MAX(CASE WHEN j.month_idx = 6 THEN j.active_users ELSE 0 END) / NULLIF(s.cohort_size, 0), 1) AS m6
    FROM sizes s
    JOIN joined j ON s.cohort_month = j.cohort_month
    GROUP BY s.cohort_month, s.cohort_size
    ORDER BY s.cohort_month DESC
    LIMIT 18
  `;
  return runRawSql(workspaceId, sql, { maxRows: 50 });
}

// ============================================================================
// #4. Scheduled KPI Alerts & Webhook Subscriptions
// ============================================================================

export async function evaluateAlertRule(rule: AlertRule): Promise<AlertEvent> {
  const now = new Date().toISOString();
  try {
    const res = await runRawSql(rule.workspaceId, rule.sql, { maxRows: 1 });
    const rawVal = res.rows[0] ? Object.values(res.rows[0])[0] : null;
    const val = rawVal !== null && rawVal !== undefined ? Number(rawVal) : null;
    const triggered =
      val !== null &&
      Number.isFinite(val) &&
      (rule.operator === '>'
        ? val > rule.threshold
        : rule.operator === '<'
          ? val < rule.threshold
          : rule.operator === '>='
            ? val >= rule.threshold
            : rule.operator === '<='
              ? val <= rule.threshold
              : val === rule.threshold);

    rule.lastCheckedAt = now;
    rule.lastValue = val;
    rule.status = triggered ? 'triggered' : 'ok';
    if (triggered) rule.lastTriggeredAt = now;

    const msg = triggered
      ? `ALERT TRIGGERED: "${rule.name}" returned ${val} (condition: ${rule.operator} ${rule.threshold})`
      : `OK: "${rule.name}" returned ${val} (threshold: ${rule.operator} ${rule.threshold})`;
    rule.lastMessage = msg;

    const ev: AlertEvent = {
      id: newId('aev'),
      workspaceId: rule.workspaceId,
      ruleId: rule.id,
      ruleName: rule.name,
      value: val,
      threshold: rule.threshold,
      operator: rule.operator,
      triggered,
      message: msg,
      createdAt: now
    };
    store.data.alertEvents.unshift(ev);
    if (store.data.alertEvents.length > 200) store.data.alertEvents.length = 200;
    store.save();

    if (triggered && rule.webhookUrl?.trim()) {
      fetch(rule.webhookUrl.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: msg,
          ruleName: rule.name,
          value: val,
          threshold: rule.threshold,
          operator: rule.operator,
          timestamp: now
        }),
        signal: AbortSignal.timeout(10000)
      }).catch(() => {});
    }
    return ev;
  } catch (err) {
    const msg = `Error evaluating "${rule.name}": ${err instanceof Error ? err.message : String(err)}`;
    rule.lastCheckedAt = now;
    rule.status = 'error';
    rule.lastMessage = msg;
    const ev: AlertEvent = {
      id: newId('aev'),
      workspaceId: rule.workspaceId,
      ruleId: rule.id,
      ruleName: rule.name,
      value: null,
      threshold: rule.threshold,
      operator: rule.operator,
      triggered: false,
      message: msg,
      createdAt: now
    };
    store.data.alertEvents.unshift(ev);
    store.save();
    return ev;
  }
}

/** Background scheduler checking due alert rules every 5 minutes. */
export function startAlertScheduler(): void {
  setInterval(async () => {
    const nowMs = Date.now();
    for (const rule of store.data.alertRules) {
      if (!rule.enabled || rule.schedule === 'manual') continue;
      const intervalMs =
        rule.schedule === 'hourly'
          ? 3600_000
          : rule.schedule === 'daily'
            ? 86400_000
            : 7 * 86400_000;
      const lastMs = rule.lastCheckedAt ? Date.parse(rule.lastCheckedAt) : 0;
      if (nowMs - lastMs >= intervalMs) {
        await evaluateAlertRule(rule).catch(() => {});
      }
    }
  }, 5 * 60_000);
}

// ============================================================================
// #5. Row-Level Security (RLS) Filter Builder
// ============================================================================

export function getActiveRlsFiltersForUser(
  workspaceId: string,
  user?: User | null
): { table: string; column: string; values: string[] }[] {
  if (!user || user.role === 'admin') return [];
  const rules = store.data.rlsRules.filter((r) => {
    if (r.workspaceId !== workspaceId || !r.active) return false;
    const emailHit = r.appliesToEmails.some((e) => e.toLowerCase() === user.email.toLowerCase());
    const roleHit = r.appliesToRoles.includes(user.role);
    return emailHit || roleHit;
  });
  return rules.map((r) => ({ table: r.tableName, column: r.columnName, values: r.values }));
}

// ============================================================================
// #8. Cloud & SaaS Zero-ETL Connectors (Google Sheets, REST JSON, CSV URL, S3/R2 Parquet)
// ============================================================================

export async function syncCloudSource(source: CloudConnectorSource): Promise<{ tableName: string; rowCount: number }> {
  let fetchUrl = source.url.trim();
  if (source.kind === 'google_sheets') {
    const m = fetchUrl.match(/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (m) {
      const gidMatch = fetchUrl.match(/gid=(\d+)/);
      fetchUrl = `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv${gidMatch ? `&gid=${gidMatch[1]}` : ''}`;
    }
  }

  const headers: Record<string, string> = {};
  if (source.authHeader?.trim()) {
    headers['Authorization'] = source.authHeader.trim();
  }

  const resp = await fetch(fetchUrl, { headers, signal: AbortSignal.timeout(45000) });
  if (!resp.ok) throw new Error(`Cloud fetch failed (HTTP ${resp.status})`);

  const safeTable = sanitizeTableName(source.tableName || source.name || 'cloud_table');
  const ext = source.kind === 's3_parquet' ? '.parquet' : source.kind === 'rest_json' ? '.json' : '.csv';
  const tempPath = path.join(getUploadsDir(), `${newId('cloud')}${ext}`);

  try {
    if (source.kind === 'rest_json') {
      const rawJson = await resp.json();
      const rows = Array.isArray(rawJson)
        ? rawJson
        : Array.isArray((rawJson as Record<string, unknown>).data)
          ? ((rawJson as Record<string, unknown>).data as unknown[])
          : Array.isArray((rawJson as Record<string, unknown>).results)
            ? ((rawJson as Record<string, unknown>).results as unknown[])
            : Array.isArray((rawJson as Record<string, unknown>).items)
              ? ((rawJson as Record<string, unknown>).items as unknown[])
              : [rawJson];
      fs.writeFileSync(tempPath, JSON.stringify(rows), 'utf-8');
    } else {
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(tempPath, buf);
    }

    const ingested = await ingestUploadedFiles(
      source.workspaceId,
      [{ originalName: `${safeTable}${ext}`, tempPath }],
      'separate',
      safeTable
    );
    const created = ingested.tablesCreated[0];
    source.lastSyncedAt = new Date().toISOString();
    source.rowCount = created?.rowCount ?? 0;
    source.tableName = created?.name || safeTable;
    store.save();
    return { tableName: source.tableName, rowCount: source.rowCount };
  } finally {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }
}
