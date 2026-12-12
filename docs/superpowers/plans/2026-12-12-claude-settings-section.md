# Claude Code Settings Section (#27) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Settings gets a CLAUDE CODE section. It lets you pick the Claude data folder, and shows Claude Code's version, default model, permission mode and additional directories (read-only).

**Architecture:** The Claude data folder resolves in one place (`claudeConfigDir()` in `electron/claude-sessions.ts`) with this precedence: GridWatch setting, then `CLAUDE_CONFIG_DIR`, then `~/.claude`. The setting lives in `<userData>/gridwatch-claude-settings.json`, which the main process loads at startup. Reading Claude's `settings.json` happens in a pure module `electron/claude-settings.ts` (tested). Two IPC handlers (`claude:get-settings` and `claude:set-dir`) feed a new panel in `SettingsPage`.

**Tech Stack:** TypeScript, Electron 45, React, Vitest 5.

**Spec:** issue #27 (decisions in #26: questions 1, 3 and 9).

## Global Constraints
- Branch `feature/claude-settings-section` from `develop`. One PR to `develop` (closes #27).
- **Never write** to anything in the Claude data folder from this feature. From `<claude dir>/settings.json`, read **only** `model`, `permissions.defaultMode` and `permissions.additionalDirectories`. Never open `settings.local.json`.
- The override must be an existing folder. Clearing it (`null`) falls back to the environment variable or default. Changing it invalidates the sessions cache and clears the Claude parse caches, so the next scan reads the new folder.
- The GridWatch settings file lives in app data (not `~/.copilot`), because people who only use Claude may have no `~/.copilot`.
- `npm test`, `npm run build` and audit-ci pass; lint warnings stay at 24.

## Review Focus
1. **The override folder is deleted later:** the scan finds nothing and the panel says "folder not found". There's no crash, and resetting to default recovers. Test: `claudeConfigDir()` still returns the override, and `listClaudeTranscripts` of a missing folder returns `[]` (covered by an existing test).
2. **`settings.json` is missing, corrupt, or the keys have the wrong types:** each field is undefined and additional directories is `[]`. Test.
3. **`additionalDirectories` has non-string entries or `~/` paths:** keep strings only and expand a leading `~/` to the home folder. Test.
4. **`set-dir` with a file instead of a folder, a relative path, or a non-string:** rejected with an error and nothing saved. Test `validateClaudeDir`.
5. **The setting and the environment variable are both set:** the setting wins, and the panel says which source is in use. Test the precedence.

---

### Task 1: Resolve the folder, and read Claude Code settings

**Files:** Modify `electron/claude-sessions.ts` and its test. Create `electron/claude-settings.ts` and `electron/claude-settings.test.ts`.

**Interfaces (produced):**
- `setClaudeConfigDirOverride(dir: string | null): void`
- `claudeConfigDirSource(): 'setting' | 'env' | 'default'`
- `claudeConfigDir()` keeps its signature and applies the precedence above.
- `readClaudeCodeSettings(claudeDir: string, homeDir: string): Promise<{ found: boolean; model?: string; permissionMode?: string; additionalDirectories: string[] }>`
- `validateClaudeDir(dir: unknown): Promise<{ ok: true; dir: string } | { ok: false; error: string }>` (requires an absolute path to an existing folder; the result is `path.resolve`d)
- `parseGridwatchClaudeSettings(raw: unknown): { claudeDir?: string }`

- [ ] **Step 1: Write the failing tests.**
  - Precedence (override, then env, then default), with the environment restored after each test.
  - Settings reading: a full file, a missing file, corrupt JSON, wrong types, mixed `additionalDirectories` with `~/x`.
  - `validateClaudeDir`: an existing folder, a file, a relative path, a missing path, `42`.
  - `parseGridwatchClaudeSettings`: valid, empty string, non-object.
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 5: Commit** with the message `feat(claude): configurable Claude data folder and settings reader (#27)`.

### Task 2: IPC handlers and the Settings panel

**Files:** Modify `electron/main.ts` (load the override at startup; add `claude:get-settings` and `claude:set-dir`), `electron/preload.ts`, `src/types/global.d.ts` and `src/pages/SettingsPage.tsx`.

**Interfaces (produced):**
- `getClaudeSettings(): Promise<ClaudeSettingsInfo>`, where `ClaudeSettingsInfo = { dir: string; dirSource: 'setting' | 'env' | 'default'; dirExists: boolean; sessionCount: number; version?: string; settingsFound: boolean; model?: string; permissionMode?: string; additionalDirectories: { path: string; exists: boolean }[] }`. The type goes in `src/types/session.ts`.
- `setClaudeDir(dir: string | null): Promise<{ ok: boolean; error?: string }>`
- `version` comes from the most recently updated Claude session's `claudeVersion`, and `sessionCount` from the scan.

- [ ] **Step 1: Wire up the main process.**
  - Read `gridwatch-claude-settings.json` once after `app.setName` and call `setClaudeConfigDirOverride`.
  - `claude:set-dir` validates (or accepts `null`), writes the file atomically, sets the override, clears `claudeParseCache`, `claudeSubagentCache` and `claudeTranscriptPaths`, and invalidates the sessions cache.
  - `claude:get-settings` runs `loadAllSessions()` for the count and version.
- [ ] **Step 2: Add the CLAUDE CODE panel** after TRUSTED DIRECTORIES.
  - DATA FOLDER: the path, with a source label (`GridWatch setting`, `CLAUDE_CONFIG_DIR`, or `default`), a status line (`N sessions found` or `folder not found`), **CHANGE…** (uses the existing `app:pick-directory` dialog), and **USE DEFAULT**, shown only for a GridWatch setting.
  - CLAUDE CODE: the version, the default model, and the permission mode, each showing `not set (Claude Code default)` when absent.
  - ADDITIONAL DIRECTORIES: a read-only list with ✓/✗ and a note saying they're managed in Claude Code (`/permissions`).
  - After a folder change, the panel refreshes and calls the app's session reload, so the Sessions list updates.
- [ ] **Step 3: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 4: Commit** with the message `feat(settings): Claude Code section (#27)`, then open the PR.
