import type {
  ColumnDeepProfile,
  ColumnProfile,
  DateCoverageProfile,
  DateGapSample,
  FrequencyItem,
  HistogramBin,
  NumericDistributionProfile,
  PiiCategory,
  PiiDetection,
  ProfileComputationMode,
  TableDeepProfile,
  TextLengthProfile
} from '@wondertech/shared';
import { quoteIdent, runRawSql } from './duckdb.js';

// ============================================================================
// WonderPrep Phase 2 — Deterministic Deep Data Profiling Engine
// ============================================================================

const NUMERIC_TYPE_RE = /(INT|DOUBLE|FLOAT|DECIMAL|NUMERIC|REAL|HUGEINT|BIGINT)/i;
const DATE_TYPE_RE = /(DATE|TIME)/i;
const STRING_TYPE_RE = /(VARCHAR|TEXT|STRING|CHAR)/i;

export interface DeepProfileOptions {
  /** 'auto' uses exact up to sampleThreshold rows and sampled above; 'exact' forces full scan; 'sampled' forces sampling. */
  mode?: 'auto' | 'exact' | 'sampled';
  sampleThreshold?: number;
  sampleSize?: number;
  histogramBins?: number;
  topN?: number;
  /** Optionally restrict profiling to specific column names. */
  columns?: string[];
}

function round(v: number, decimals = 4): number {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

function classifySemantic(name: string, type: string, distinctCount: number, evaluatedRows: number): ColumnProfile['semanticType'] {
  const lower = name.toLowerCase();
  if (DATE_TYPE_RE.test(type) || /(date|time|month|year|created_at|updated_at|_at$)/i.test(lower)) return 'date';
  if (/BOOL/i.test(type)) return 'boolean';
  if (/(^id$|_id$|^uuid$|^guid$|_key$|^sku$|^order_no$|^invoice_no$)/i.test(lower)) return 'id';
  if (NUMERIC_TYPE_RE.test(type)) return 'numeric';
  if (/(country|state|province|city|region|zip|postal|lat|lon|longitude|latitude)/i.test(lower)) return 'geo';
  if (evaluatedRows > 0 && distinctCount <= Math.max(60, Math.min(120, evaluatedRows * 0.05))) return 'categorical';
  return 'text';
}

function maskPiiValue(type: PiiCategory, raw: string): string {
  const s = raw.trim();
  if (type === 'email') {
    const [local, domain] = s.split('@');
    if (!domain) return '***@***';
    const prefix = local.slice(0, 1);
    return `${prefix}***@${domain}`;
  }
  if (type === 'ssn_national_id') {
    return `***-**-${s.slice(-4)}`;
  }
  if (type === 'credit_card') {
    const digits = s.replace(/\D/g, '');
    return `****-****-****-${digits.slice(-4)}`;
  }
  if (type === 'phone') {
    const digits = s.replace(/\D/g, '');
    return `***-***-${digits.slice(-4)}`;
  }
  if (type === 'ip_address') {
    const parts = s.split('.');
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.***.***` : '***.***.***.***';
  }
  if (type === 'iban') {
    return `${s.slice(0, 4)}****${s.slice(-4)}`;
  }
  return '***';
}

const PII_RULES: {
  type: PiiCategory;
  label: string;
  regex: string;
  colNameHint: RegExp;
}[] = [
  {
    type: 'email',
    label: 'Email Address',
    regex: '^[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}$',
    colNameHint: /(email|e_mail|mail)/i
  },
  {
    type: 'ssn_national_id',
    label: 'SSN / National ID',
    regex: '^\\d{3}-\\d{2}-\\d{4}$',
    colNameHint: /(ssn|social_sec|national_id|tin|tax_id)/i
  },
  {
    type: 'credit_card',
    label: 'Payment Card Number',
    regex: '^(?:4\\d{3}|5[1-5]\\d{2}|3[47]\\d{2}|6011)[\\-\\s]?\\d{4}[\\-\\s]?\\d{4}[\\-\\s]?\\d{3,4}$',
    colNameHint: /(card|cc_|credit_card|pan)/i
  },
  {
    type: 'ip_address',
    label: 'IPv4 Address',
    regex: '^((25[0-5]|2[0-4]\\d|[01]?\\d\\d?)\\.){3}(25[0-5]|2[0-4]\\d|[01]?\\d\\d?)$',
    colNameHint: /(^ip$|_ip$|ip_addr|ipv4|client_ip)/i
  },
  {
    type: 'iban',
    label: 'IBAN Bank Account',
    regex: '^[A-Z]{2}\\d{2}[A-Z0-9]{11,30}$',
    colNameHint: /(iban|bank_acct|account_no)/i
  },
  {
    type: 'phone',
    label: 'Phone Number',
    regex: '^(\\+?\\d{1,3}[\\-.\\s]?)?(\\(?\\d{3}\\)?[\\-.\\s]?)\\d{3}[\\-.\\s]?\\d{4}$',
    colNameHint: /(phone|mobile|tel|cell|contact_no|fax)/i
  }
];

async function profileNumericColumn(
  workspaceId: string,
  srcCte: string,
  qc: string,
  histogramBins: number
): Promise<NumericDistributionProfile | undefined> {
  const statsSql = `${srcCte}
    SELECT
      COUNT(${qc}) AS non_null,
      MIN(CAST(${qc} AS DOUBLE)) AS min_v,
      MAX(CAST(${qc} AS DOUBLE)) AS max_v,
      AVG(CAST(${qc} AS DOUBLE)) AS mean_v,
      QUANTILE_CONT(CAST(${qc} AS DOUBLE), 0.5) AS median_v,
      QUANTILE_CONT(CAST(${qc} AS DOUBLE), 0.05) AS p05_v,
      QUANTILE_CONT(CAST(${qc} AS DOUBLE), 0.25) AS p25_v,
      QUANTILE_CONT(CAST(${qc} AS DOUBLE), 0.75) AS p75_v,
      QUANTILE_CONT(CAST(${qc} AS DOUBLE), 0.95) AS p95_v,
      COALESCE(STDDEV_SAMP(CAST(${qc} AS DOUBLE)), 0) AS stddev_v,
      COALESCE(VAR_SAMP(CAST(${qc} AS DOUBLE)), 0) AS var_v,
      COUNT(*) FILTER (WHERE CAST(${qc} AS DOUBLE) = 0) AS zero_cnt,
      COUNT(*) FILTER (WHERE CAST(${qc} AS DOUBLE) < 0) AS neg_cnt,
      COUNT(*) FILTER (WHERE CAST(${qc} AS DOUBLE) > 0) AS pos_cnt
    FROM _src
    WHERE ${qc} IS NOT NULL AND NOT isnan(CAST(${qc} AS DOUBLE))`;

  const res = await runRawSql(workspaceId, statsSql, { maxRows: 1 });
  const r = res.rows[0];
  const nonNull = Number(r?.non_null ?? 0);
  if (nonNull === 0) return undefined;

  const min = Number(r.min_v);
  const max = Number(r.max_v);
  const mean = Number(r.mean_v);
  const median = Number(r.median_v);
  const p05 = Number(r.p05_v);
  const p25 = Number(r.p25_v);
  const p75 = Number(r.p75_v);
  const p95 = Number(r.p95_v);
  const iqr = p75 - p25;
  const lowerFence = p25 - 1.5 * iqr;
  const upperFence = p75 + 1.5 * iqr;

  const outlierRes = await runRawSql(
    workspaceId,
    `${srcCte}
     SELECT COUNT(*) AS cnt
     FROM _src
     WHERE ${qc} IS NOT NULL
       AND NOT isnan(CAST(${qc} AS DOUBLE))
       AND (CAST(${qc} AS DOUBLE) < ${lowerFence} OR CAST(${qc} AS DOUBLE) > ${upperFence})`,
    { maxRows: 1 }
  );
  const outlierCount = Number(outlierRes.rows[0]?.cnt ?? 0);

  const histogram: HistogramBin[] = [];
  if (min === max) {
    histogram.push({
      binIndex: 0,
      lowerBound: round(min, 4),
      upperBound: round(max, 4),
      count: nonNull,
      pct: 100
    });
  } else {
    const bins = Math.max(2, Math.min(30, histogramBins));
    const width = (max - min) / bins;
    const histSql = `${srcCte}
      SELECT
        LEAST(${bins - 1}, GREATEST(0, CAST(FLOOR((CAST(${qc} AS DOUBLE) - (${min})) / (${width})) AS INTEGER))) AS bin_idx,
        COUNT(*) AS cnt
      FROM _src
      WHERE ${qc} IS NOT NULL AND NOT isnan(CAST(${qc} AS DOUBLE))
      GROUP BY 1
      ORDER BY 1`;
    const histRes = await runRawSql(workspaceId, histSql, { maxRows: bins + 2 });
    const countMap = new Map<number, number>();
    for (const hr of histRes.rows) {
      countMap.set(Number(hr.bin_idx), Number(hr.cnt));
    }
    for (let i = 0; i < bins; i++) {
      const cnt = countMap.get(i) ?? 0;
      histogram.push({
        binIndex: i,
        lowerBound: round(min + i * width, 4),
        upperBound: round(i === bins - 1 ? max : min + (i + 1) * width, 4),
        count: cnt,
        pct: round((cnt / nonNull) * 100, 2)
      });
    }
  }

  return {
    min: round(min, 4),
    max: round(max, 4),
    mean: round(mean, 4),
    median: round(median, 4),
    p05: round(p05, 4),
    p25: round(p25, 4),
    p75: round(p75, 4),
    p95: round(p95, 4),
    iqr: round(iqr, 4),
    stddev: round(Number(r.stddev_v), 4),
    variance: round(Number(r.var_v), 4),
    zeroCount: Number(r.zero_cnt ?? 0),
    negativeCount: Number(r.neg_cnt ?? 0),
    positiveCount: Number(r.pos_cnt ?? 0),
    outlierCount,
    lowerFence: round(lowerFence, 4),
    upperFence: round(upperFence, 4),
    histogram
  };
}

async function profileDateColumn(
  workspaceId: string,
  srcCte: string,
  qc: string
): Promise<DateCoverageProfile | undefined> {
  const summaryRes = await runRawSql(
    workspaceId,
    `${srcCte}
     SELECT
       CAST(MIN(CAST(${qc} AS DATE)) AS VARCHAR) AS min_d,
       CAST(MAX(CAST(${qc} AS DATE)) AS VARCHAR) AS max_d,
       DATEDIFF('day', MIN(CAST(${qc} AS DATE)), MAX(CAST(${qc} AS DATE))) AS span_days,
       COUNT(DISTINCT CAST(${qc} AS DATE)) AS distinct_dates,
       COUNT(*) FILTER (WHERE CAST(${qc} AS DATE) > CURRENT_DATE) AS future_cnt
     FROM _src
     WHERE ${qc} IS NOT NULL`,
    { maxRows: 1 }
  );
  const s = summaryRes.rows[0];
  if (!s || !s.min_d) return undefined;

  const distinctDates = Number(s.distinct_dates ?? 0);
  const spanDays = Number(s.span_days ?? 0);
  const futureDateCount = Number(s.future_cnt ?? 0);

  if (distinctDates <= 1) {
    return {
      minDate: String(s.min_d),
      maxDate: String(s.max_d),
      spanDays,
      distinctDates,
      inferredPeriodicity: 'single',
      missingGapCount: 0,
      sampleGaps: [],
      futureDateCount
    };
  }

  // Compute day deltas between consecutive distinct dates in DuckDB
  const gapsRes = await runRawSql(
    workspaceId,
    `${srcCte},
     _dates AS (
       SELECT DISTINCT CAST(${qc} AS DATE) AS d
       FROM _src
       WHERE ${qc} IS NOT NULL
       ORDER BY d
     ),
     _diffs AS (
       SELECT
         LAG(d) OVER (ORDER BY d) AS prev_d,
         d AS cur_d,
         DATEDIFF('day', LAG(d) OVER (ORDER BY d), d) AS diff_days
       FROM _dates
     )
     SELECT
       QUANTILE_DISC(diff_days, 0.5) AS median_diff
     FROM _diffs
     WHERE diff_days IS NOT NULL`,
    { maxRows: 1 }
  );

  const medianDiff = Number(gapsRes.rows[0]?.median_diff ?? 0);
  let inferredPeriodicity: DateCoverageProfile['inferredPeriodicity'] = 'irregular';
  let expectedStepDays = 1;
  let gapThresholdDays = 1;

  if (medianDiff === 1) {
    inferredPeriodicity = 'daily';
    expectedStepDays = 1;
    gapThresholdDays = 1;
  } else if (medianDiff >= 6 && medianDiff <= 8) {
    inferredPeriodicity = 'weekly';
    expectedStepDays = 7;
    gapThresholdDays = 10;
  } else if (medianDiff >= 27 && medianDiff <= 32) {
    inferredPeriodicity = 'monthly';
    expectedStepDays = 30;
    gapThresholdDays = 40;
  }

  let missingGapCount = 0;
  let sampleGaps: DateGapSample[] = [];

  if (inferredPeriodicity !== 'irregular') {
    const missingRes = await runRawSql(
      workspaceId,
      `${srcCte},
       _dates AS (
         SELECT DISTINCT CAST(${qc} AS DATE) AS d
         FROM _src
         WHERE ${qc} IS NOT NULL
         ORDER BY d
       ),
       _diffs AS (
         SELECT
           CAST(LAG(d) OVER (ORDER BY d) AS VARCHAR) AS prev_d,
           CAST(d AS VARCHAR) AS cur_d,
           DATEDIFF('day', LAG(d) OVER (ORDER BY d), d) AS diff_days
         FROM _dates
       )
       SELECT prev_d, cur_d, diff_days
       FROM _diffs
       WHERE diff_days > ${gapThresholdDays}
       ORDER BY diff_days DESC`,
      { maxRows: 500 }
    );
    missingGapCount = missingRes.rows.length;
    sampleGaps = missingRes.rows.slice(0, 10).map((r) => ({
      from: String(r.prev_d),
      to: String(r.cur_d),
      missingPeriods: Math.max(1, Math.round(Number(r.diff_days) / expectedStepDays) - 1)
    }));
  }

  return {
    minDate: String(s.min_d),
    maxDate: String(s.max_d),
    spanDays,
    distinctDates,
    inferredPeriodicity,
    missingGapCount,
    sampleGaps,
    futureDateCount
  };
}

async function detectPiiForColumn(
  workspaceId: string,
  srcCte: string,
  colName: string,
  qc: string,
  nonNullCount: number
): Promise<PiiDetection[]> {
  if (nonNullCount === 0) return [];
  const detections: PiiDetection[] = [];

  // Single-pass count across all PII regexes on trimmed non-empty strings
  const selectParts = PII_RULES.map(
    (rule, idx) =>
      `COUNT(*) FILTER (WHERE regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '${rule.regex}')) AS m_${idx}`
  );

  const countRes = await runRawSql(
    workspaceId,
    `${srcCte}
     SELECT ${selectParts.join(', ')}
     FROM _src
     WHERE ${qc} IS NOT NULL AND TRIM(CAST(${qc} AS VARCHAR)) <> ''`,
    { maxRows: 1 }
  );
  const row = countRes.rows[0] || {};

  for (let idx = 0; idx < PII_RULES.length; idx++) {
    const rule = PII_RULES[idx];
    const matchCount = Number(row[`m_${idx}`] ?? 0);
    if (matchCount === 0) continue;
    const matchPct = round((matchCount / nonNullCount) * 100, 2);
    const nameMatches = rule.colNameHint.test(colName);
    // Require either >= 10% match rate OR (>= 1 match AND column name hint) to avoid false positives
    if (matchPct < 10 && !nameMatches) continue;
    const confidence: 'high' | 'medium' = matchPct >= 50 || (nameMatches && matchPct >= 10) ? 'high' : 'medium';

    const sampleRes = await runRawSql(
      workspaceId,
      `${srcCte}
       SELECT DISTINCT TRIM(CAST(${qc} AS VARCHAR)) AS val
       FROM _src
       WHERE ${qc} IS NOT NULL AND regexp_matches(TRIM(CAST(${qc} AS VARCHAR)), '${rule.regex}')
       LIMIT 3`,
      { maxRows: 3 }
    );
    const maskedSamples = sampleRes.rows.map((sr) => maskPiiValue(rule.type, String(sr.val ?? '')));

    detections.push({
      type: rule.type,
      label: rule.label,
      matchCount,
      matchPct,
      confidence,
      maskedSamples
    });
  }

  return detections;
}

/**
 * Compute a deterministic, comprehensive deep profile for a single workspace table.
 * Explicitly labels `mode` ('exact' | 'sampled') and `sampleSize` so users always know
 * whether statistics were computed over every row or a bounded sample.
 */
export async function runTableDeepProfile(
  workspaceId: string,
  tableName: string,
  options: DeepProfileOptions = {}
): Promise<TableDeepProfile> {
  const started = performance.now();
  const qt = quoteIdent(tableName);
  const sampleThreshold = options.sampleThreshold ?? 250_000;
  const requestedSampleSize = options.sampleSize ?? 100_000;
  const histogramBins = options.histogramBins ?? 12;
  const topN = options.topN ?? 10;

  // 1. Exact total row count
  const countRes = await runRawSql(workspaceId, `SELECT COUNT(*) AS cnt FROM ${qt}`, { maxRows: 1 });
  const totalRows = Number(countRes.rows[0]?.cnt ?? 0);

  // 2. Determine computation mode explicitly
  let mode: ProfileComputationMode = 'exact';
  let sampleSize: number | null = null;
  let samplingReason: string | undefined;

  if (options.mode === 'sampled' && totalRows > 0) {
    mode = 'sampled';
    sampleSize = Math.min(totalRows, requestedSampleSize);
    samplingReason = `Sampled profiling requested (${sampleSize.toLocaleString()} of ${totalRows.toLocaleString()} rows).`;
  } else if ((options.mode ?? 'auto') === 'auto' && totalRows > sampleThreshold) {
    mode = 'sampled';
    sampleSize = Math.min(totalRows, requestedSampleSize);
    samplingReason = `Table exceeds ${sampleThreshold.toLocaleString()} rows; profiled on a ${sampleSize.toLocaleString()}-row sample for interactive latency.`;
  }

  const srcCte =
    mode === 'sampled' && sampleSize !== null
      ? `WITH _src AS (SELECT * FROM ${qt} USING SAMPLE ${sampleSize} ROWS)`
      : `WITH _src AS (SELECT * FROM ${qt})`;

  // 3. Column metadata from DESCRIBE
  const descRes = await runRawSql(workspaceId, `DESCRIBE ${qt}`, { maxRows: 1000 });
  let colDefs = descRes.rows.map((r) => ({
    name: String(r.column_name),
    type: String(r.column_type)
  }));
  if (options.columns && options.columns.length > 0) {
    const wanted = new Set(options.columns.map((c) => c.toLowerCase()));
    colDefs = colDefs.filter((c) => wanted.has(c.name.toLowerCase()));
  }

  // 4. Evaluated row count + duplicate row count
  const evalRes = await runRawSql(workspaceId, `${srcCte} SELECT COUNT(*) AS cnt FROM _src`, { maxRows: 1 });
  const evaluatedRows = Number(evalRes.rows[0]?.cnt ?? 0);

  let duplicateRowCount = 0;
  if (evaluatedRows > 0 && colDefs.length > 0) {
    const dupRes = await runRawSql(
      workspaceId,
      `${srcCte}
       SELECT (${evaluatedRows} - COUNT(*)) AS dup_cnt
       FROM (SELECT DISTINCT * FROM _src)`,
      { maxRows: 1 }
    );
    duplicateRowCount = Math.max(0, Number(dupRes.rows[0]?.dup_cnt ?? 0));
  }

  // 5. Profile each column
  const columns: ColumnDeepProfile[] = [];
  const piiColumns: { column: string; types: PiiCategory[] }[] = [];
  let sumNonNullPct = 0;

  for (const col of colDefs) {
    const qc = quoteIdent(col.name);
    const isNumeric = NUMERIC_TYPE_RE.test(col.type);
    const isDate = DATE_TYPE_RE.test(col.type);
    const isString = STRING_TYPE_RE.test(col.type);

    // Core counts
    const baseRes = await runRawSql(
      workspaceId,
      `${srcCte}
       SELECT
         COUNT(*) FILTER (WHERE ${qc} IS NULL) AS null_cnt,
         COUNT(DISTINCT ${qc}) AS distinct_cnt
       FROM _src`,
      { maxRows: 1 }
    );
    const nullCount = Number(baseRes.rows[0]?.null_cnt ?? 0);
    const nonNullCount = Math.max(0, evaluatedRows - nullCount);
    const distinctCount = Number(baseRes.rows[0]?.distinct_cnt ?? 0);
    const nullPercent = evaluatedRows > 0 ? round((nullCount / evaluatedRows) * 100, 2) : 0;
    const distinctPercent = nonNullCount > 0 ? round((distinctCount / nonNullCount) * 100, 2) : 0;
    sumNonNullPct += 100 - nullPercent;

    const semanticType = classifySemantic(col.name, col.type, distinctCount, evaluatedRows);
    const isUnique = nonNullCount > 0 && distinctCount === nonNullCount && nullCount === 0;
    const isConstant = nonNullCount > 0 && distinctCount === 1;

    // Sample values (up to 5 distinct non-null)
    const sampleRes = await runRawSql(
      workspaceId,
      `${srcCte}
       SELECT DISTINCT CAST(${qc} AS VARCHAR) AS v
       FROM _src
       WHERE ${qc} IS NOT NULL
       LIMIT 5`,
      { maxRows: 5 }
    );
    let sampleValues = sampleRes.rows.map((r) => String(r.v ?? ''));

    // Numeric profile
    let numeric: NumericDistributionProfile | undefined;
    if (isNumeric && nonNullCount > 0) {
      numeric = await profileNumericColumn(workspaceId, srcCte, qc, histogramBins);
    }

    // Top-N frequency table (useful for categorical, boolean, low-cardinality text, and discrete IDs)
    let topValues: FrequencyItem[] | undefined;
    if (nonNullCount > 0 && (!isNumeric || distinctCount <= 30)) {
      const freqRes = await runRawSql(
        workspaceId,
        `${srcCte}
         SELECT CAST(${qc} AS VARCHAR) AS val, COUNT(*) AS cnt
         FROM _src
         WHERE ${qc} IS NOT NULL
         GROUP BY 1
         ORDER BY cnt DESC, val ASC
         LIMIT ${topN}`,
        { maxRows: topN }
      );
      topValues = freqRes.rows.map((fr) => {
        const cnt = Number(fr.cnt ?? 0);
        return {
          value: String(fr.val ?? ''),
          count: cnt,
          pct: round((cnt / nonNullCount) * 100, 2)
        };
      });
    }

    // Text length & whitespace stats
    let textLength: TextLengthProfile | undefined;
    if (isString && nonNullCount > 0) {
      const lenRes = await runRawSql(
        workspaceId,
        `${srcCte}
         SELECT
           MIN(LENGTH(${qc})) AS min_len,
           MAX(LENGTH(${qc})) AS max_len,
           AVG(LENGTH(${qc})) AS avg_len,
           COUNT(*) FILTER (WHERE ${qc} = '') AS empty_cnt,
           COUNT(*) FILTER (WHERE ${qc} <> '' AND TRIM(${qc}) = '') AS ws_only_cnt,
           COUNT(*) FILTER (WHERE ${qc} <> TRIM(${qc})) AS pad_cnt
         FROM _src
         WHERE ${qc} IS NOT NULL`,
        { maxRows: 1 }
      );
      const lr = lenRes.rows[0];
      if (lr) {
        textLength = {
          minLength: Number(lr.min_len ?? 0),
          maxLength: Number(lr.max_len ?? 0),
          avgLength: round(Number(lr.avg_len ?? 0), 2),
          emptyStringCount: Number(lr.empty_cnt ?? 0),
          whitespaceOnlyCount: Number(lr.ws_only_cnt ?? 0),
          leadingTrailingSpaceCount: Number(lr.pad_cnt ?? 0)
        };
      }
    }

    // Date coverage & gap analysis
    let dateCoverage: DateCoverageProfile | undefined;
    if (isDate && nonNullCount > 0) {
      dateCoverage = await profileDateColumn(workspaceId, srcCte, qc);
    }

    // PII detection (for string columns or columns whose name suggests sensitive data)
    let pii: PiiDetection[] | undefined;
    if ((isString || /(ssn|phone|card|iban|email|ip)/i.test(col.name)) && nonNullCount > 0) {
      const detected = await detectPiiForColumn(workspaceId, srcCte, col.name, qc, nonNullCount);
      if (detected.length > 0) {
        pii = detected;
        piiColumns.push({ column: col.name, types: detected.map((d) => d.type) });
        // Mask sampleValues for columns with high-confidence PII so raw PII is not exposed
        const primaryType = detected[0].type;
        sampleValues = sampleValues.map((v) => maskPiiValue(primaryType, v));
        if (topValues) {
          topValues = topValues.map((tv) => ({ ...tv, value: maskPiiValue(primaryType, tv.value) }));
        }
      }
    }

    columns.push({
      name: col.name,
      type: col.type,
      semanticType,
      mode,
      totalRows,
      evaluatedRows,
      nullCount,
      nullPercent,
      distinctCount,
      distinctPercent,
      isUnique,
      isConstant,
      numeric,
      topValues,
      textLength,
      dateCoverage,
      pii,
      sampleValues
    });
  }

  const completenessPct = colDefs.length > 0 ? round(sumNonNullPct / colDefs.length, 2) : 100;

  return {
    workspaceId,
    tableName,
    totalRows,
    columnCount: colDefs.length,
    mode,
    sampleSize,
    samplingReason,
    completenessPct,
    duplicateRowCount,
    duplicateRowMode: mode,
    columns,
    piiColumns,
    generatedAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - started) * 10) / 10
  };
}
