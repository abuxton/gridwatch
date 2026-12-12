# F7a — Cost Toggle and Claude Metadata Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A **Show cost** switch hides every cost figure (#30). Settings shows where GridWatch stores Claude session metadata, with a separate, confirmed **Clear Claude metadata** button (#31).

**Architecture:**
- **#30** follows the existing display settings. `AppSettings.showCost` (default `true`) is saved in `gridwatch-settings`, and `applySettings` sets `data-show-cost` on the root element. One global CSS rule (`[data-show-cost="false"] [data-cost] { display: none }`) hides every element marked `data-cost`, so the pages need no new props.
- **#31** extends the CLAUDE CODE panel from #32. `claude:get-settings` returns the metadata folder and file count, and a new `claude:clear-meta` handler calls a pure, tested `clearClaudeMetaFiles(dir)`.

**Tech Stack:** TypeScript, React, Electron 45, Vitest 5.

**Spec:** issues #30 and #31 (decisions 6 and 8 in #26).

## Global Constraints
- Branch `feature/settings-cost-and-metadata` from `develop`. One PR (closes #30 and #31).
- **Show cost** only hides dollar figures, never token counts. It covers:
  - Sessions → USAGE: the COST row and each model's `$` value (the model's output tokens stay)
  - Tokens: the CLAUDE COST card and COST column
  - Activity: the CLAUDE COST card
- **Clear Claude metadata:**
  - deletes only `<uuid>.json` files directly inside `<userData>/claude-meta/`; nothing else in that folder, and never anything under the Claude folder
  - asks for confirmation (`CLEAR`, `CANCEL`), and the existing RESET never triggers it
  - afterwards, invalidates the sessions cache and reloads the session list
- The metadata folder is shown with a **REVEAL** button (`openItemFolder('claude-meta')`), and the folder is created if it's missing.
- `npm test`, `npm run build` and audit-ci pass; lint warnings stay at 24.

## Review Focus
1. **Files in `claude-meta/` that aren't GridWatch's** (`notes.txt`, `x.json`, a subfolder, or a temp file from an interrupted atomic write): left alone. Test.
2. **The metadata folder doesn't exist yet:** the count is 0, clearing returns `{ removed: 0 }`, and REVEAL creates the folder rather than failing. Test the first two.
3. **Settings saved before `showCost` existed:** default to showing cost. Covered by the `{ ...DEFAULT_SETTINGS, ...saved }` merge in `loadSettings`; build check.
4. **Cost hidden while a row has no cost data** (`—`): the cell is still hidden, so the columns stay aligned. The header and cells share `data-cost`. Build check.

---

### Task 1: Show/hide cost (#30)

**Files:** Modify `src/pages/SettingsPage.tsx` (`AppSettings`, `DEFAULT_SETTINGS`, `applySettings`, and a new COST panel with ON/OFF buttons in the existing preset style), `src/index.css` (the global rule), and `src/pages/SessionsPage.tsx`, `TokensPage.tsx` and `ActivityPage.tsx` (add `data-cost` to the cost elements).

- [ ] **Step 1:** Add `showCost: boolean` (default `true`). `applySettings` sets `document.documentElement.dataset.showCost = String(s.showCost)`.
- [ ] **Step 2:** Add the CSS rule and mark the cost elements with `data-cost`. In the USAGE model rows, wrap the `$` part in a `<span data-cost>`, so the output-token text stays visible.
- [ ] **Step 3:** Add the Settings panel: **COST**, ON / OFF, with the description "Hide dollar figures (e.g. for screen sharing or subscription plans). Token counts stay visible."
- [ ] **Step 4: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 5: Commit** with the message `feat(settings): show/hide cost figures (#30)`.

### Task 2: Claude metadata location and clear (#31)

**Files:** Modify `electron/claude-meta.ts` and its tests, `electron/main.ts`, `electron/preload.ts`, `src/types/session.ts` (`ClaudeSettingsInfo` gains `metaDir` and `metaCount`), `src/types/global.d.ts` and `src/pages/SettingsPage.tsx`.

**Interfaces (produced):**
- `isClaudeMetaFileName(name: string): boolean` (a UUID followed by `.json`)
- `countClaudeMetaFiles(dir: string): Promise<number>`
- `clearClaudeMetaFiles(dir: string): Promise<{ removed: number }>`
- Renderer API: `clearClaudeMeta(): Promise<{ ok: boolean; removed?: number; error?: string }>`; plus `openItemFolder('claude-meta', '')`

- [ ] **Step 1: Write the failing tests** in a temp folder: GridWatch files are counted and removed; `notes.txt`, `x.json`, a subfolder and `<uuid>.json.tmp-123-456` are left alone; a missing folder gives a count of 0 and `removed: 0`.
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement.** `claude:get-settings` adds `metaDir` and `metaCount`. `claude:clear-meta` clears the files and invalidates the sessions cache. `app:open-item-folder` handles `'claude-meta'` by creating the folder and opening it.
- [ ] **Step 4: Update the UI.** In the CLAUDE CODE panel, add **GRIDWATCH METADATA** with the folder path, `N sessions with tags, notes, pins or titles`, a **REVEAL** button, and **CLEAR CLAUDE METADATA…**, which shows a confirmation row before clearing. After clearing, refresh the panel and call `onSessionsChanged`.
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(settings): show and clear Claude metadata (#31)`. Update the roadmap doc's status, then open the PR.
