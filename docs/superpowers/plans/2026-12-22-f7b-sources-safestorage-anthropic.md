# F7b — Scan Switches, Async safeStorage, Anthropic Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Copilot or Claude Code scanning on or off, and choose a default source filter (#28). Move token storage to Electron's async `safeStorage` API (#20). Offer Anthropic as an alternative AI provider for Insights and Transfer summaries (#29).

**Architecture:**
- **#28: scan switches.** These live in the main process, in `<userData>/gridwatch-sources.json`, parsed by a pure, tested `parseSourceSettings`. `scanAllSessions` skips a source that is off. `app:set-sources` saves the file and clears the session and log-token caches. Turning both sources off is rejected, so the app is never left blank.
- **#28: default source filter.** This is a renderer display setting, `AppSettings.defaultSource` (default `'all'`). Each page starts its `SourceFilter` with it. A pure `effectiveSourceFilter(value, sessions)` falls back to `'all'` when fewer than two sources have sessions. That covers "only when both sources are on", and also the case where the filter is hidden but would otherwise still be filtering.
- **#20: async safeStorage.** A small `electron/secret-store.ts` module wraps `isAsyncEncryptionAvailable`, `encryptStringAsync` and `decryptStringAsync`, using an injected `safeStorage`-shaped object so it can be tested. When `shouldReEncrypt` is set, it rewrites the file. Electron documents that data from `encryptString` decrypts with `decryptStringAsync`, so existing `gridwatch-token.enc` files keep working without a migration. Writes are atomic.
- **#29: Anthropic provider.** This is added after #20 and uses the same secret store, with a second file. See Task 3.

**Tech Stack:** TypeScript, React, Electron 45, Vitest 5.

## Global Constraints
- Branch `feature/settings-sources-and-provider` from `develop`. Make one commit per issue and open one PR. "Closes" doesn't fire on `develop`, so close the issues by hand after merging.
- `npm test` and `npx tsc --noEmit` pass, and lint warnings don't increase (23 after #36).

## Review Focus
1. **A source file that is missing or malformed:** both sources stay on. Test.
2. **Both sources off:** rejected by main, and the UI disables the last ON switch. Test the parser and validation.
3. **The default filter is CLAUDE but there are no Claude sessions** (or Claude is switched off): the page shows all sessions rather than an empty list with no visible filter. Test `effectiveSourceFilter`.
4. **A token saved by the old sync API still loads** after #20. Test with a fake `safeStorage` whose decrypt reports `shouldReEncrypt: true`, and check the file is rewritten.

---

### Task 1: Scan switches and default source filter (#28)
**Files:** new `electron/source-settings.ts` and `.test.ts`; modify `electron/main.ts`, `electron/preload.ts`, `src/types/global.d.ts`, `src/lib/sessionStats.ts` (and its test), `src/pages/SettingsPage.tsx`, `SessionsPage.tsx`, `TokensPage.tsx` and `ActivityPage.tsx`.
- [ ] Write the parser, the validation and `effectiveSourceFilter`, test-first.
- [ ] In main, load the settings at startup, skip disabled sources in `scanAllSessions`, and add the `app:get-sources` and `app:set-sources` handlers.
- [ ] Settings → **SOURCES** panel: SCAN COPILOT ON/OFF, SCAN CLAUDE CODE ON/OFF, and DEFAULT FILTER ALL/COPILOT/CLAUDE (disabled unless both sources are on).
- [ ] Pages start their filter from `loadSettings().defaultSource` and filter using `effectiveSourceFilter`.
- [ ] Commit: `feat(settings): scan switches and default source filter (#28)`.

### Task 2: Async safeStorage (#20)
**Files:** new `electron/secret-store.ts` and `.test.ts`; modify `electron/main.ts`.
- [ ] Tests: save then load round-trips; a missing file loads as `''`; encryption unavailable means a save returns `false`; `shouldReEncrypt` rewrites the file; an empty token deletes the file.
- [ ] Replace every sync `safeStorage` call (`app:save-token`, `app:load-token`, `app:has-token`, `insights:analyse`).
- [ ] Commit: `fix(security): move token storage to async safeStorage (#20)`.

### Task 3: Anthropic as an AI provider (#29)
Design is to be confirmed against the current Claude API docs before implementing (see the PR for the decisions).
- [ ] Commit: `feat(insights): Anthropic as an alternative AI provider (#29)`.
