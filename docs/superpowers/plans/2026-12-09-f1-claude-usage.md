# F1 — Claude Usage Accuracy and Cost Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude sessions show the right context-window utilisation, their dollar cost and token breakdown, and what their subagents used.

**Architecture:** All transcript reading stays in `electron/claude-sessions.ts`, which has no Electron imports and is unit-tested with fixtures. `electron/main.ts` only maps parsed results onto `SessionSummary`/`SessionDetail`. The UI adds to the existing session detail panel in `src/pages/SessionsPage.tsx`.

**Tech Stack:** TypeScript, Electron 45, React, Vitest 5.

**Spec:** `docs/superpowers/plans/2026-12-05-claude-parity-roadmap.md` (F1) and issues #3, #4, #7.

## Global Constraints
- Branch `feature/claude-usage` from `develop`. **One PR** to `develop` with one commit per issue. Ruling: the roadmap's PR-per-row would mean three stacked PRs on the same files.
- Copilot behaviour must not change. `contextWindowForModel` in `main.ts` (used for Copilot) is not touched.
- Context windows come from the Claude model table (checked 2026-12-09): **1M** for `claude-fable-*`, `claude-mythos-*`, `claude-opus-5*`, `claude-opus-4-6/7/8`, `claude-sonnet-5*`, `claude-sonnet-4-6`, `claude-haiku-5*`. **200K** for `claude-haiku-4-5`, other `claude-opus-4-*`, other `claude-sonnet-4-*`, and `claude-3*`. Anything else is unknown.
- Transcripts never record the window (no 1M beta flag; checked across 1,751 requests). Windows are inferred from the model id, and marked as estimated whenever the id is unknown or the observed peak exceeds the table value.
- Every new transcript field gets a fixture case. `npm test`, `npm run build` and `npx audit-ci --config audit-ci.jsonc` all pass, and lint warnings stay at 24.

## Review Focus
1. **A session that switches models part-way:** the window should be the largest window among the models used. Test: `windowForModels(['claude-haiku-4-5','claude-opus-5-5'])` returns 1M.
2. **A transcript with no `cost-state` line** (older Claude Code versions or aborted sessions): cost should be `undefined` while the token sums are still filled in, and the UI should show tokens without a $ figure. Test: `basic.jsonl` has no cost-state, so `cost.totalCostUSD` is undefined and `outputTokens` is above 0.
3. **Several `cost-state` lines** (one is written per turn): the last one wins. Test: the `cost.jsonl` fixture has two lines, and the second line's values are expected.
4. **A subagent folder with a `.jsonl` but no `.meta.json`**, or with corrupt meta: the type should fall back to `'unknown'` and the agent still be listed. Test in Task 3.
5. **Subagent lines are all `isSidechain: true`:** they must be counted in the subagent's own parse, but never in the parent session's tokens. Test in Task 3.

---

### Task 1: Accurate context window (#3)

**Files:**
- Modify: `electron/claude-sessions.ts`, `electron/claude-sessions.test.ts`, `electron/main.ts` (`scanClaudeSessions`, `toSummary`), `src/types/session.ts`, `src/pages/SessionsPage.tsx` (token section)

**Interfaces:**
- Produces: `claudeContextWindow(model: string): number | undefined`, `windowForModels(models: string[], peak: number): { window: number; estimated: boolean }`, `ParsedClaudeSession.models: string[]`, `ParsedClaudeSession.contextWindowEstimated: boolean`, `SessionSummary.contextWindowEstimated?: boolean`.

- [ ] **Step 1: Write the failing tests.**
  - `claudeContextWindow`: `claude-opus-5-5` → 1e6; `claude-haiku-4-5-20251001` → 200000; `claude-sonnet-4-5-20250929` → 200000; `claude-opus-4-8` → 1e6; `claude-3-7-sonnet-latest` → 200000; `gpt-5` → undefined.
  - `windowForModels`: `(['claude-opus-5-5'], 2000)` → `{window:1e6, estimated:false}`; `(['claude-haiku-4-5'], 250000)` → `{1e6, true}`; `(['claude-next-9'], 50000)` → `{200000, true}`; `(['claude-next-9'], 300000)` → `{1e6, true}`; `(['claude-haiku-4-5','claude-opus-5-5'], 10)` → `{1e6, false}`.
  - Update the existing basic-fixture assertion to `contextWindow` 1e6, `contextWindowEstimated` false. Keep compaction at 1e6 and 25%.
- [ ] **Step 2: Run `npm test`.** Expected: fails because the new exports don't exist yet.
- [ ] **Step 3: Implement.** Use ordered prefix rules and strip any date suffix. `parseClaudeTranscript` collects `models` (excluding `<synthetic>`) and uses `windowForModels(models, peakTokens)` in place of the DEFAULT/LARGE heuristic. Remove the now-unused constants.
- [ ] **Step 4: Wire it up.** `main.ts` passes `contextWindowEstimated` into the summary. In `SessionsPage`, prefix the window in the token-bar tooltip with `~` when estimated, and add a `tokenNote` line: "Context window estimated from the model name".
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `fix(claude): use real per-model context windows (#3)`.

### Task 2: Cost and usage (#4)

**Files:**
- Create: `electron/__fixtures__/claude/cost.jsonl`
- Modify: `electron/claude-sessions.ts`, `electron/claude-sessions.test.ts`, `src/types/session.ts`, `electron/main.ts`, `src/pages/SessionsPage.tsx`

**Interfaces:**
- Produces, in `src/types/session.ts`:
```ts
export interface ModelUsage { model: string; costUSD?: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number }
export interface SessionCost {
  totalCostUSD?: number; apiDurationMs?: number; linesAdded?: number; linesRemoved?: number
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number
  byModel: ModelUsage[]
}
```
  `ParsedClaudeSession.cost: SessionCost` and `SessionSummary.cost?: SessionCost` (on the summary so F3 can aggregate it).
- The token sums come from deduplicated per-request `usage` (the same message-id dedup as the history). `byModel`, `totalCostUSD`, durations and lines come from the **last** `cost-state` line. Without a cost-state, `byModel` is built from the per-request sums with no `costUSD`.

- [ ] **Step 1: Write the failing tests.** `cost.jsonl` holds two assistant lines (output 100 and 50; cache_read 1000 and 2000; input 10 and 20; cache_creation 0 and 5) and two `cost-state` lines; the second has `totalCostUSD: 0.5`, `totalAPIDuration: 1200`, `totalLinesAdded: 8`, `totalLinesRemoved: 2`, and `modelUsage: {"claude-opus-5-5": {inputTokens:30, outputTokens:150, cacheReadInputTokens:3000, cacheCreationInputTokens:5, costUSD:0.49}, "claude-haiku-5-5": {inputTokens:7, outputTokens:1, cacheReadInputTokens:0, cacheCreationInputTokens:0, costUSD:0.01}}`. Assert `cost.totalCostUSD` 0.5, `outputTokens` 150, `cacheReadTokens` 3000, `apiDurationMs` 1200, `linesAdded` 8, and `byModel` sorted by cost descending with `[0].model` `claude-opus-5-5`. For `basic.jsonl`, assert `totalCostUSD` is undefined, `outputTokens` 0, `byModel[0].model` `claude-opus-5-5`.
- [ ] **Step 2: Run `npm test`.** Expected: the cost tests fail.
- [ ] **Step 3: Implement.** Add `'"type":"cost-state"'` to `INTERESTING`. Sum `output_tokens`, `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens` inside the existing dedup branch.
- [ ] **Step 4: Wire it up.** Map `cost` through `main.ts` (`scanClaudeSessions` and `toSummary`). Add a **USAGE** section to the session detail, shown when `session.cost` is set:
  - COST `$0.50` (omitted when undefined)
  - OUTPUT tokens
  - CACHE HIT `cacheRead / (input + cacheRead + cacheCreation)` as %
  - API TIME (seconds)
  - LINES `+8 / −2`
  - one row per model: `model · $cost · out N`
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(claude): show session cost and token usage (#4)`.

### Task 3: Subagent usage (#7)

**Files:**
- Create: `electron/__fixtures__/claude/sub/<ID>.jsonl`; `electron/__fixtures__/claude/sub/<ID>/subagents/agent-a1.jsonl` and `agent-a1.meta.json` (`{"agentType":"Explore","description":"Find files"}`); `agent-a2.jsonl` with no meta.
- Modify: `electron/claude-sessions.ts`, `electron/claude-sessions.test.ts`, `src/types/session.ts`, `electron/main.ts`, `src/pages/SessionsPage.tsx`

**Interfaces:**
- Produces: `parseClaudeTranscript(file, id, forEachLine, opts?: { includeSidechain?: boolean })`, plus `parseClaudeSubagents(transcriptFile: string, forEachLine: ForEachLine): Promise<SubagentUsage[]>`, where
  `SubagentUsage = { agentId: string; type: string; description?: string; model?: string; peakTokens: number; outputTokens: number; toolCalls: number; costUSD?: number }` goes in `src/types/session.ts`. `SessionDetail.subagents?: SubagentUsage[]`.
- The subagents folder is `<transcript without .jsonl>/subagents/`. `toolCalls` is the number of `tool_use` blocks. Results are sorted by `outputTokens` descending.

- [ ] **Step 1: Write the failing tests.** `parseClaudeSubagents(fixture('sub/<ID>.jsonl'), readLines)` returns two entries: `a1` with type `Explore`, description `Find files`, `toolCalls` 1 and `outputTokens` 40; and `a2` with type `unknown`. The parent `parseClaudeTranscript` on the same file has `peakTokens` that excludes the subagent tokens. A missing folder returns `[]`.
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement.** With `includeSidechain`, the parser stops skipping sidechain lines. Count `tool_use` blocks as `toolCalls`. Parse each `agent-*.jsonl` using `includeSidechain: true`, read the meta JSON defensively, and map `cost.outputTokens` and `peakTokens`.
- [ ] **Step 4: Wire it up.** `main.ts` parses subagents **on demand in `sessions:get-detail`** for Claude sessions (not during the scan), memoised by the subagent files' fingerprints. The session detail gets a **SUBAGENTS (n)** section: `type — description · peak N · out N · tools N`.
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(claude): show subagent usage (#7)`, then open the PR with the body `Closes #3, #4, #7`.
