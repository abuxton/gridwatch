# F3 — Source-Aware Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Tokens, Activity and Agents pages can be filtered by source (Copilot or Claude), show Claude cost totals, and stop presenting Claude sessions as Copilot agents.

**Architecture:** The pure aggregation helpers go in `src/lib/sessionStats.ts` (tested with Vitest). A shared `src/components/SourceFilter.tsx` replaces the inline filter buttons in `SessionsPage`. The daily token aggregate in the main process (`sessions:get-log-tokens`) gains a `source` field, so the Tokens chart can be filtered in the renderer.

**Tech Stack:** TypeScript, React, Recharts, Vitest 5.

**Spec:** `docs/superpowers/plans/2026-12-05-claude-parity-roadmap.md` (F3) and issue #5.

## Global Constraints
- Branch `feature/source-aware-pages` from `develop`; one PR to `develop` (closes #5).
- The source filter values are `'all' | 'copilot' | 'claude'`, with buttons labelled ALL / COPILOT / CLAUDE, and the default is `all` on every page. The filter only appears when sessions from both sources exist.
- Cost figures only ever sum `cost.totalCostUSD` (Claude Code's own number). Sessions without one are counted as "no cost data" and never as $0.
- Checks done while writing this plan; no changes needed:
  - **Tokens chart density:** the chart plots one point per day, aggregated in the main process, so the up to 400 history points per Claude session don't reach the chart.
  - **Insights:** prompts load through `getSessionDetail().userMessages`, which Claude sessions already populate.
- `npm test`, `npm run build` and audit-ci pass; lint warnings stay at 24.

## Review Focus
1. **Only one source present** (Copilot-only or Claude-only machines): no filter is shown, and the pages behave as before. Test: `sourcesPresent([...copilot only])` returns `['copilot']`.
2. **No Claude session has cost data:** the cost card shows "—" with the subtitle "no cost data", and there is no $0.00. Test: `sumCost([])` returns `{ totalUSD: 0, withCost: 0, withoutCost: 0 }` and the UI checks `withCost`.
3. **The selected source has no sessions in the current tag filter:** each page's existing empty state shows. No test; checked by build only.
4. **A Claude session that used no subagents:** it doesn't appear under any Claude agent, and it isn't counted as Copilot "Coding". Test: `claudeAgentGroups` ignores sessions with no `agentTypes`, and `buildBuiltInAgents` gets Copilot sessions only.
5. **Agent type names that collide across sources** (a Copilot custom agent named `Explore` and a Claude `Explore`): custom-agent matching uses Copilot sessions only. Test: `claudeAgentGroups` reads only `source === 'claude'` sessions.

---

### Task 1: Shared helpers and SourceFilter component

**Files:** Create `src/lib/sessionStats.ts`, `src/lib/sessionStats.test.ts`, `src/components/SourceFilter.tsx`. Modify `src/pages/SessionsPage.tsx` to use the component.

**Interfaces (produced):**
- `type SourceFilterValue = 'all' | 'copilot' | 'claude'`
- `filterBySource<T extends { source: SessionSource }>(items: T[], f: SourceFilterValue): T[]`
- `sourcesPresent(sessions: { source: SessionSource }[]): SessionSource[]` (order: copilot, claude)
- `sumCost(sessions: SessionSummary[]): { totalUSD: number; withCost: number; withoutCost: number }` (counts Claude sessions only)
- `claudeAgentGroups(sessions: SessionSummary[]): { type: string; sessions: SessionSummary[] }[]` (Claude sessions only, sorted by session count descending, then by name)
- `<SourceFilter sessions value onChange />`, which renders nothing when `sourcesPresent(sessions).length < 2`

- [ ] **Step 1: Write the failing tests** for each helper, including Review Focus items 1, 2, 4 and 5.
- [ ] **Step 2: Run `npm test`.** Expected: fails because the module is missing.
- [ ] **Step 3: Implement** the helpers and the component. The component reuses SessionsPage's existing `typeFilter` button styles, moved into `SourceFilter.module.css`. SessionsPage switches to `<SourceFilter>` and `filterBySource`.
- [ ] **Step 4: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 5: Commit** with the message `refactor: shared SourceFilter and session stats helpers (#5)`.

### Task 2: Tokens page

**Files:** Modify `electron/main.ts` (`sessions:get-log-tokens` adds `source` to each entry and aggregates per date and source), `electron/preload.ts`/`src/types/global.d.ts` (the type), and `src/pages/TokensPage.tsx`.

- [ ] **Step 1:** Change the `getLogTokens` result type to `{ date; tokens; utilisation; source: SessionSource }[]`.
- [ ] **Step 2:** In TokensPage:
  - apply `filterBySource` to both the sessions and the log entries; the existing per-date re-aggregation keeps the peak
  - add a **TOTAL COST** stat card (`$x.xx`, with the subtitle `n sessions with cost data`; shown only when any Claude session is in view)
  - add a **COST** column to the table (`—` when there's no data)
  - add a SOURCE badge column
- [ ] **Step 3: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 4: Commit** with the message `feat(tokens): filter by source and show Claude cost (#5)`.

### Task 3: Activity page

**Files:** Modify `src/pages/ActivityPage.tsx`.

- [ ] **Step 1:** Add `<SourceFilter>`, applied before the tag filter, and a **TOTAL COST** stat card as on the Tokens page (only when Claude sessions are in view).
- [ ] **Step 2: Run `npm run build`.** Expected: passes.
- [ ] **Step 3: Commit** with the message `feat(activity): filter by source and show Claude cost (#5)`.

### Task 4: Agents page

**Files:** Modify `src/pages/AgentsPage.tsx` and `AgentsPage.module.css`.

- [ ] **Step 1:** Change the agent lists:
  - `buildBuiltInAgents` and `buildCustomAgents` receive Copilot sessions only.
  - The Coding description stays the same, since it's now accurate.
  - Add a `kind: 'claude'` entry per `claudeAgentGroups` group, with the badge `claude` (label CLAUDE, a `badge_claude` style in `--tron-yellow`, the same colour as the session badge) and the description "Claude Code subagent type used in N sessions".
  - These entries appear after the custom agents.
- [ ] **Step 2: Run `npm run build`.** Expected: passes.
- [ ] **Step 3: Commit** with the message `feat(agents): separate Claude subagent types from Copilot agents (#5)`, then open the PR with `Closes #5`.
