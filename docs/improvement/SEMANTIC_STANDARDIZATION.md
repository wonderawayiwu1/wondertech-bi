# Semantic Value Standardization Engine

## Overview (`apps/api/src/standardizationEngine.ts`)
A reusable, multi-domain standardization engine designed to collapse inconsistent categorical labels without merging legitimately distinct entities.

## Normalization Pipeline
1. **Unicode & Whitespace/Punctuation Normalization**: NFKC normalization, trimming, collapsing repeated whitespace, separator normalization (`In Store`, `In-Store`, `InStore`, `in_store` → `In-Store`).
2. **Case & Pluralization Folding**: `ELECTRONICS` / `electronic` → `Electronics`; `Cash Payment` / `Cash Payments` → `Cash`.
3. **Built-in & Custom Dictionaries**:
   - `payment_method_dictionary` (`Cash`, `Mobile Money`, `Bank Transfer`, `Card`, etc. — handles `MoMo`/`MOMO`/`MobileMoney`, `Bank Trf`, `Cach`, `Cash Payment(s)`).
   - `sales_channel_dictionary` (`In-Store`, `Online`, `Wholesale`, `Mobile App`, etc.).
   - `order_status_dictionary` (`Completed`, `Pending`, `Cancelled`, `Refunded`, etc.).
   - `product_category_dictionary` (`Electronics`, `Groceries`, `Apparel`, etc.).
   - `ghana_regions_dictionary` (all 16 administrative regions registered in `protectedDistinctValues` so `Northern`, `North East`, `Savannah`, `Upper East`, `Upper West`, `Western`, `Western North`, `Bono`, `Bono East`, `Ahafo`, `Volta`, `Oti`, `Greater Accra`, `Ashanti`, `Central`, and `Eastern` are **never** falsely merged).
   - Workspace custom dictionaries persisted in `store.data.standardizationDictionaries`.
4. **Controlled Fuzzy Matching**: Levenshtein edit distance + Jaro-Winkler similarity with confidence scoring (`0–100`), `autoSafe` vs. `review` classification, and digit/code protection.
5. **Auditability & Reversibility**: `applyColumnStandardization` preserves the original dataset in `sourceVault.ts` and optionally retains `<column>_raw` alongside the standardized column.

## API Endpoints & UI
- `POST /api/v1/workspaces/:workspaceId/prep/standardize/analyze`
- `POST /api/v1/workspaces/:workspaceId/prep/standardize/apply`
- `GET /api/v1/workspaces/:workspaceId/prep/standardize/dictionaries`
- `POST /api/v1/workspaces/:workspaceId/prep/standardize/dictionaries`
- UI: `StandardizationPanel.tsx` mounted as the **Standardization** tab in `WonderPrepStudio.tsx`.
