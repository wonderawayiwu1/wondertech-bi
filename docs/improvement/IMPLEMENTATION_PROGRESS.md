# Implementation Progress

Resume from the **Next recommended task**. Every "done" item below has a passing automated check.

## Completed

### Phase 0 — inspection
- `docs/improvement/PHASE0_ASSESSMENT.md`: verified architecture, module classification (KEEP/FIX/IMPROVE/REFACTOR/MISSING), prep lifecycle trace, security/scalability/UI notes, roadmap.

### Phase 1, task 1 — data integrity of preparation (2026-12-08)
- **Source vault** (`apps/api/src/sourceVault.ts`, new): untouched original of every prepared table saved as ZSTD Parquet before its first transform; attached views preserved by reference; rename keeps the original reachable under both names.
- **Replayable history** (`apps/api/src/queryEngine.ts`): entries store SQL, schema before/after, replayability; large tables keep their history (no purge); snapshot tables capped at 50 while up to 500 entries stay restorable; states without a snapshot are rebuilt from the nearest saved base or the vault original.
- **Restore original** API (`GET /prep/originals`, `POST /prep/restore-original`) and UI button + "rebuilt on restore" badges in Prep Studio's timeline.
- **Row order guaranteed** for every in-place transform (`dataPrepEngine.ts`): 7 window/join/distinct ops fixed; central wrapper orders all row-wise ops.
- **Dependency pin**: `@duckdb/node-api` 2.0.1-r.1 (package.json + lockfile).
- Store type extended (`apps/api/src/store.ts`) — all fields optional, existing metadata loads unchanged.

## Tests
| Suite | Before | After |
|---|---|---|
| verify-dataprep | 86/86 | 99/99 (+13: vault, replay undo/redo, >50 snapshots, restore original, views, rename, non-replayable warning, 23-op row order at 300k rows) |
| verify-wonderprep | 28/28 | 28/28 |
| verify-enrichment | 19/19 | 19/19 |
| verify-semantic | 96/96 | 96/96 |
| verify-security | 87/87 | 87/87 (one check rewritten to the stronger property: with every undo snapshot deleted, Redo rebuilds the exact state of a normal Redo from the vault, or refuses with tables unchanged — previously it could only refuse) |
| typecheck + production build | pass | pass |

## Files modified this task
`apps/api/src/sourceVault.ts` (new), `apps/api/src/queryEngine.ts`, `apps/api/src/dataPrepEngine.ts`,
`apps/api/src/store.ts`, `apps/api/src/index.ts` (2 routes + 2 imports + error class), `apps/web/src/components/WonderPrepStudio.tsx`,
`apps/api/package.json`, `package-lock.json`, `scripts/verify-dataprep.mjs`, `scripts/verify-security.mjs`, `docs/improvement/*`.

## Known limitations
- Rebuilding a large table's past state replays every step since the nearest base: exact, but slower than a snapshot.
- Steps that read other tables (merge, append, orphan removal, custom SQL) or are random (sampling) cannot be replayed; on large tables they clear step-by-step undo for that table (original remains restorable) and say so.
- Vault originals are kept until the table is deleted (deleting a table removes its original unless another name still shares it); disk use ≈ compressed size of each original (no quota yet).
- The intermittent row-group swap's root cause inside DuckDB was not isolated; order is now enforced explicitly, which makes the cause irrelevant for correctness.

## In progress
- none

## Next recommended task
**Phase 1, task 2 — column profiling engine**: `profileColumnDetail(ws, table, column)` with type-specific exact statistics
(numeric: count/nulls/min/max/mean/median/mode/std/var/quartiles/p5/p95/histogram/IQR outliers; categorical: frequencies,
cardinality, case/space variant groups; date: range, invalid text, granularity, gaps; text: length stats, empty/whitespace,
shape patterns; boolean), sampled mode above a row threshold clearly labelled, API route, and a column profile drawer in Prep Studio.
Then task 3: join analysis before merge.
