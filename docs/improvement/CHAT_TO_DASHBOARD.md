# Autopilot Data Preparation & Chat-to-Dashboard Integration

## 1. Autopilot Data Understanding (`apps/api/src/autopilotEngine.ts`)
During Stage 2 of `analyzeAndCreateAutopilotPlan`, Autopilot now automatically:
- Runs `analyzeWorkspaceRelationships(workspaceId)` across multi-table workspaces, surfacing exact cardinality counts (`1:1`, `1:N`, `N:1`, `N:M`, composite keys, bridge tables) and flagging inactive `N:M` fan-out risks in plan deliverables.
- Scans low-to-medium cardinality categorical columns via `analyzeColumnStandardization(...)`, reporting value fragmentation counts and prioritizing the highest-impact column for normalization.

## 2. Chat Composer `Shift + Enter` Fix
- Extracted deterministic keyboard logic in `apps/web/src/lib/chatKeyboard.ts` (`handleChatComposerKeyDown`):
  - `Shift + Enter` inserts a newline without submitting.
  - Plain `Enter` (when not IME composing and not busy) submits.
  - `busy` state blocks duplicate sends; IME composition (`isComposing` / `keyCode === 229`) is ignored.
- Replaced single-line `<input>` with auto-resizing `<textarea>` in both `WonderBotSidecar.tsx` and `AskAIPage.tsx`.

## 3. Persisted Chat-to-Dashboard Integration (`apps/api/src/chatInsightsService.ts`)
- Persists `SavedChatInsight` records in `store.data.savedChatInsights` with full provenance (`originalQuestion`, `sql`, `chartConfig`, `insightText`, `snapshotRows`, `mode: 'live' | 'snapshot'`, `verified`, `verificationWarnings`, `dashboardIds`).
- Supports idempotent promotion (`promoteChatInsightToDashboard` prevents duplicate cards on the same dashboard), clean removal (`removeChatInsightFromDashboard`), and live vs. snapshot refresh (`refreshChatInsight` re-runs SQL through `guardAnalystSql` for `live` mode while preserving `snapshot` rows untouched).
- Exposed via `/api/v1/workspaces/:workspaceId/chat-insights*` endpoints and integrated into `WonderBotSidecar.tsx`, `AskAIPage.tsx`, and the new **Chat** tab in `DashboardDesignStudio.tsx`.
