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
- [x] Write the parser, the validation and `effectiveSourceFilter`, test-first.
- [x] In main, load the settings at startup, skip disabled sources in `scanAllSessions`, and add the `app:get-sources` and `app:set-sources` handlers.
- [x] Settings → **SOURCES** panel: SCAN COPILOT ON/OFF, SCAN CLAUDE CODE ON/OFF, and DEFAULT FILTER ALL/COPILOT/CLAUDE (disabled unless both sources are on).
- [x] Pages start their filter from `loadSettings().defaultSource` and filter using `effectiveSourceFilter`.
- [x] Commit: `feat(settings): scan switches and default source filter (#28)`.

### Task 2: Async safeStorage (#20)
**Files:** new `electron/secret-store.ts` and `.test.ts`; modify `electron/main.ts`.
- [x] Tests: save then load round-trips; a missing file loads as `''`; encryption unavailable means a save returns `false`; `shouldReEncrypt` rewrites the file; an empty token deletes the file.
- [x] Replace every sync `safeStorage` call (`app:save-token`, `app:load-token`, `app:has-token`, `insights:analyse`).
- [x] Commit: `fix(security): move token storage to async safeStorage (#20)`.

### Task 3: Anthropic as an AI provider (#29)
**Files:** new `electron/ai-provider.ts` and `.test.ts`; modify `electron/main.ts`, `electron/preload.ts`, `src/types/global.d.ts`, `src/pages/SettingsPage.tsx`, `InsightsPage.tsx`, `TransferPage.tsx`, `package.json` (`@anthropic-ai/sdk`) and `tsconfig.json` (adds the `ES2022.Error` lib, for `new Error(msg, { cause })`).

**Decisions:**
- The provider is stored in `<userData>/gridwatch-ai.json` and defaults to GitHub Models. The Anthropic key goes in `<userData>/gridwatch-anthropic-key.enc`, through the #20 secret store.
- Credentials, in order: a saved key, then `ANTHROPIC_API_KEY`, then an `ant auth login` sign-in. The last two come from the SDK's no-argument client. GridWatch never reads the sign-in files itself.
- The request uses `claude-opus-5-5`, streamed and collected with `finalMessage()`, with `max_tokens` 16000 and `effort: 'medium'` set explicitly. Opus 5.5 rejects `temperature`, so it isn't sent.
- Server-side fallbacks are on (`fallbacks: 'default'`, beta `server-side-fallback-2026-07-01`), so a request Claude declines can be re-run on a fallback model within the same call.
- `stop_reason` is checked before reading the content: `refusal` reports its category, and `max_tokens` reports a cut-off. Only `text` blocks are read.
- Insights and Transfer send the same system and user prompts, and both providers' replies go through `parseInsightJson`.
- When Anthropic is the provider, Insights and Transfer don't pre-check for credentials, because only the request can see a sign-in. SDK errors are mapped to readable messages.

- [x] Commit: `feat(insights): Anthropic as an alternative AI provider (#29)`.
