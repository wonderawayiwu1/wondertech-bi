# Akwaaba Retail Benchmark Validation Report

## Methodology & Data Integrity Safeguards
- **Zero live-database interference**: Active user `.duckdb` files (`data/workspaces/ws_472679eb74ce31b6.duckdb`) were never opened or modified.
- **Read-only Parquet ingestion**: All 5 untouched original Parquet source snapshots in `data/workspaces/ws_472679eb74ce31b6_sources/` (`branches`, `customers`, `returns_raw`, `sales_representatives`, `sales_transactions_raw`) were loaded into an isolated temporary DuckDB workspace (`ws_test_akwaaba_*`), audited, and cleaned up after execution.
- **Independent recomputation**: No benchmark values were hardcoded; every figure below was independently computed by `semanticEngine.ts`, `relationshipEngine.ts`, and `standardizationEngine.ts`.

## 1. Real Akwaaba Parquet Source Results (5 Available Tables)
| Check | Measured Result | Status |
|---|---|---|
| Tables Loaded | `branches`, `customers`, `returns_raw`, `sales_representatives`, `sales_transactions_raw` | Verified |
| Relationship Intelligence | 15 relationships detected (`0` 1:1, `5` 1:N, `0` N:1, `10` N:M flagged inactive to prevent fan-out) | Verified |
| Completed Orders (`valid_orders`) | `98,886` | Reconciled |
| Gross Sales | `310,141,522.45` | Reconciled (`0.00` variance) |
| Discounts | `135,913.56` | Reconciled (`0.00` variance) |
| Net Sales Before Refunds | `310,005,608.90` | Reconciled (`0.00` variance) |
| Approved/Processed Refunds | `6,317,813.64` | Reconciled (`0.00` variance) |
| Net Sales After Refunds | `303,687,795.26` | Reconciled (`0.00` variance) |
| Standardization (`payment_method`) | `22` raw distinct → `11` canonical (`11` suggestions across `7,862` rows) | Verified |
| Standardization (`sales_channel`) | `17` raw distinct → `6` canonical (`11` suggestions across `25,165` rows) | Verified |

> **Transparency Note**: The `products` table (containing `unit_cost`) was not among the 5 Parquet files present in `ws_472679eb74ce31b6_sources/`. Line-level COGS (`quantity * unit_cost`), Gross Profit (`net_sales - cogs`), Gross Margin %, and monthly Gross Profit additivity (`SUM(monthly_gross_profit) == total_gross_profit`) were therefore independently verified in an isolated Akwaaba-schema multi-table fixture (`verify-correction-milestone.mjs`, Section 3) where every metric reconciled to `0.00` variance and broken `SUM(p.unit_cost)` / fact-to-fact fan-out queries were flagged `safe: false`.
