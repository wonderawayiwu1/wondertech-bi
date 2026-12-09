# Analytical Grain Safety & Join Fan-Out Protection

## Root Causes Fixed
1. **Line-Level COGS & Gross Profit Breakdowns (`apps/api/src/semanticEngine.ts`)**:
   - Added `rowExpr` to `cogs` (`quantity * (SELECT unit_cost FROM dim WHERE dim.key = fact.key)`) and extended `breakdownSql()` so same-table derived metrics (`gross_profit = net_sales - cogs`, `gross_margin_pct = 100 * (net_sales - cogs) / net_sales`) compute at exact transaction-line grain with zero fan-out.
   - Guarantees `SUM(monthly_gross_profit) == total_gross_profit`.
2. **Refund Status Filtering (`apps/api/src/semanticEngine.ts`)**:
   - When a `returns_fact` table includes a status column (`refund_status`, `return_status`, `status`) containing both approved (`Approved`, `Processed`, `Completed`, `Paid`, `Refunded`, `Settled`) and non-approved (`Pending`, `Rejected`, `Cancelled`, etc.) values, `refunds_total` automatically filters to approved/processed refunds and documents the filter in `defaultFilters`.
3. **Deterministic Financial Reconciliation (`reconcileFinancialMetrics`)**:
   - Independently verifies `gross_sales`, `discount_amount`, `net_sales`, `cogs`, `gross_profit`, `gross_margin_pct`, `refunds_total`, and `net_sales_after_refunds`.
   - Verifies dimension-join invariance (0.00 variance after joining a verified unique dimension) and monthly Gross Profit additivity.
   - Exposed via `GET /api/v1/workspaces/:workspaceId/semantic/reconcile`.
4. **AI Analyst Fan-Out & Anti-Pattern Guard (`apps/api/src/aiAnalyst.ts`)**:
   - Upgraded `guardAnalystSql` to return `{ sql, warnings, safe, fanoutIssues }`.
   - Explicitly catches `SUM(unit_cost)` without `quantity`, CROSS JOINs, many-to-many joins, and post-1:N aggregations, marking affected responses `verified: false` with explicit `verificationWarnings`.
