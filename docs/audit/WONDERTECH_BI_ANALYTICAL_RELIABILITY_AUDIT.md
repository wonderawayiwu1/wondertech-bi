# WonderTech BI — Analytical Reliability Audit (Phase 1)

## 1. Executive Verdict
WonderTech BI has made major progress on analytical reliability through [apps/api/src/semanticEngine.ts](file:///c:/Ai_Data_Analysis/apps/api/src/semanticEngine.ts), which enforces deterministic, grain-safe SQL execution in DuckDB rather than letting an LLM invent numbers. However, **statistical breadth is still narrow** (no inferential statistics, hypothesis tests, or confidence intervals), and **per-visual AI insight verification & Autopilot LLM-path regression testing** require attention before claiming enterprise statistical rigor.

---

## 2. Retail Benchmark Investigation (Evidence-Based)

We executed [scripts/verify-semantic.mjs](file:///c:/Ai_Data_Analysis/scripts/verify-semantic.mjs) directly against the real benchmark fixture in `scripts/fixtures/retail-benchmark/` (`orders.csv` 7,200 rows, `customers.csv`, `products.csv`, `returns.csv`, `marketing_spend.csv`, `inventory_snapshots.csv`, `stores.csv`).

### Verified Benchmark Results (16 / 16 Exact Matches)

| Metric | Benchmark Expected | Verified Engine Output | Status |
| :--- | ---: | ---: | :---: |
| Total order rows | 7,200 | 7,200 | **PASS (validated)** |
| Completed orders | 6,547 | 6,547 | **PASS (validated)** |
| Cancelled orders | 422 | 422 | **PASS (validated)** |
| Pending orders | 231 | 231 | **PASS (validated)** |
| Completed units sold | 9,727 | 9,727 | **PASS (validated)** |
| Gross sales | GHS 11,363,266.00 | GHS 11,363,266.00 | **PASS (validated)** |
| Discounts | GHS 861,272.70 | GHS 861,272.70 | **PASS (validated)** |
| Net sales before refunds | GHS 10,501,993.30 | GHS 10,501,993.30 | **PASS (validated)** |
| Refunds | GHS 672,242.95 | GHS 672,242.95 | **PASS (validated)** |
| Net sales after refunds | GHS 9,829,750.35 | GHS 9,829,750.35 | **PASS (validated)** |
| Average order value (AOV) | GHS 1,604.09 | GHS 1,604.09 | **PASS (validated)** |
| Orders with returns | 491 | 491 | **PASS (validated)** |
| Order return rate | 7.50% | 7.50% | **PASS (validated)** |
| Marketing spend | GHS 319,357.98 | GHS 319,357.98 | **PASS (validated)** |
| Marketing efficiency | 32.88 | 32.88 | **PASS (validated)** |
| Marketing ratio after refunds | 30.78 | 30.78 | **PASS (validated)** |

### Root-Cause & Current-State Findings
1. **The original 7,200-row bug is FIXED in the deterministic engine:** `semanticEngine.ts` automatically infers `statusRule = { table: 'orders', column: 'order_status', validValues: ['Completed'], excludedValues: ['Cancelled', 'Pending'] }` and bakes it into every sales metric, dashboard card, slicer query, and Explain Spike/Drop query.
2. **Grain & Fan-Out Safety Verified:** Base metrics aggregate independently on their own fact tables (`orders`, `returns`, `marketing_spend`, latest `inventory_snapshots` only = `30` items vs `336` across all snapshots), and derived ratios (`AOV`, `return_rate`, `marketing_efficiency`) combine single-row aggregates so fact-to-fact multiplication cannot occur.
3. **Offline Autopilot Plan Verified:** Every KPI in the offline Autopilot plan is certified, never sums `unit_price`, and all dimensional breakdowns (Payment Method, City, Region, Segment, Product, Monthly Trend) reconcile to `10,501,993.30`.
4. **Verification Caveat (Section D — Controlled Mock LLM):** In this sandboxed run of `verify-semantic.mjs`, `81/96` checks passed and `15/96` failed because `[FAIL] Controlled model was actually used for planning` — the local loopback mock LLM server was not reached inside the sandbox, causing Autopilot to fall back to the offline deterministic planner. **Recommendation:** Re-run `verify-semantic.mjs` in a standard environment where localhost loopback HTTP is permitted to confirm the LLM-plan guardrails (SQL rewrite, fan-out flagging, and narrative number-rejection) pass 100%.

---

## 3. Shared vs. Divergent Calculation Paths

| Consumer | Uses `semanticEngine.ts`? | Analytical Risk |
| :--- | :---: | :--- |
| **Autopilot (Stages 1–5)** | Yes | Low (certified metrics + reconciliation); LLM-generated custom charts still need strict validation badges when uncertified. |
| **WonderBot Chat (`askAnythingAI`)** | Yes (SQL guard + certified lookup) | Medium — complex ad-hoc natural-language queries with custom CTEs can still bypass heuristic status-filter injection if phrased unusually. |
| **Explain Spike / Drop** | Yes | Low — verified totals match certified net sales; explicitly warns on raw all-status columns. |
| **Explore Visual Query Builder** | Partial | Medium — users dragging raw `quantity * price` without applying `order_status = 'Completed'` can build charts that disagree with Autopilot KPIs unless default metric filters are surfaced in the UI. |
| **DAX Studio (`daxEngine.ts`)** | No | Medium — regex-based DAX transpiler handles a subset of DAX; complex filter context (`ALLSELECTED`, `EARLIER`, `USERELATIONSHIP`) is not supported and may silently approximate or fail. |

---

## 4. Statistical Correctness & Gaps
- **Verified Deterministic Math:** Mean, median, quartiles (`QUANTILE_CONT`), IQR, MAD Modified Z-Score, `STDDEV_SAMP`, and OLS linear trend slope are computed deterministically in DuckDB SQL or verified TypeScript — the LLM does **not** perform arithmetic.
- **Confirmed Statistical Gaps:**
  - No **correlation matrix** (`CORR()`), **multiple linear/logistic regression**, **R² / adjusted R² / p-values / F-statistic**, **t-test / Welch's t-test / ANOVA / Chi-square**, **confidence intervals**, **normality tests (Shapiro-Wilk / skewness / kurtosis)**, or **survey weighting**.
  - **Forecasting** is limited to simple OLS linear trend regression (`aiAnalyst.ts`) — no seasonality (Holt-Winters / ETS / SARIMA), no train/test backtest error metrics (MAPE/RMSE), and no formal prediction intervals.
  - **Per-Visual AI Insights:** Dashboard cards do not yet compute structured anomaly confidence + top contributing factors per visual automatically on load (unlike the Nexora-style Executive Overview pattern).
