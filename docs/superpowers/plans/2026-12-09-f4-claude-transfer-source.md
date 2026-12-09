# F4 — Transfer From Claude Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code session can be the **source** of a transfer to a Copilot session, carrying its compaction summaries, recent prompts, notes and tags.

**Architecture:** `sessions:get-context` routes by source. For Claude sessions, a pure helper `claudeTransferContext` (in `electron/claude-context.ts`, tested) builds the context from the cached session (compaction `checkpointContent`, user prompts) and the F2 metadata. Building the markdown moves out of `TransferPage` into a pure `src/lib/transferContent.ts` (tested), so the Copilot output can be pinned as unchanged.

**Tech Stack:** TypeScript, React, Vitest 5.

**Spec:** `docs/superpowers/plans/2026-12-05-claude-parity-roadmap.md` (F4) and issue #8.

## Global Constraints
- Branch `feature/claude-transfer-source` from `develop`. One PR to `develop` (closes #8).
- **Targets stay Copilot-only.** Transfers are written into Copilot session folders. The source picker lists both sources; the target picker lists Copilot sessions only.
- **Copilot sources produce byte-identical markdown to before,** pinned by a test.
- The context shape gains `prompts: string[]`. It is filled only for Claude sources: the last **20** genuine prompts, each cut to **2,000** characters with `…`. Copilot sources keep `[]` and the Copilot output doesn't change.
- **For Claude sessions, `checkpoints`** are the compaction summaries (`checkpointContent`) in order. `plan` is always `null`, because Claude Code has no per-session plan file.
- The AI-summary prompt stops saying "Copilot CLI session" and says "coding-assistant session (Claude Code or GitHub Copilot CLI)".
- `npm test`, `npm run build` and audit-ci pass; lint warnings stay at 24.

## Review Focus
1. **A Claude session with no compactions, notes or tags:** the transfer should still have content (its recent prompts), so the button is enabled. Test: `claudeTransferContext` with only prompts gives `prompts.length > 0`, and `hasTransferContent` returns true.
2. **A Claude session with more than 20 prompts or very long prompts:** keep the last 20, each at most 2,000 characters. Test.
3. **The same session chosen as source and target:** impossible for a Claude source (it isn't in the target list), and a Copilot one behaves as before. No test.
4. **A Copilot source:** the markdown is unchanged. Test against a fixed expected string.
5. **Corrupt Claude metadata:** notes and tags come out empty, without an error. Covered by F2's `parseClaudeMeta` tests; `claudeTransferContext` takes parsed metadata.

---

### Task 1: Claude context in the main process

**Files:** Create `electron/claude-context.ts` and `electron/claude-context.test.ts`. Modify `electron/main.ts` (`sessions:get-context`) and `src/types/global.d.ts`.

**Interfaces (produced):**
- `interface TransferContext { plan: string | null; checkpoints: string[]; notes: string; tags: string[]; prompts: string[] }`, exported from `src/types/session.ts`
- `claudeTransferContext(compactions: { checkpointContent?: string }[], prompts: string[], meta: ClaudeMeta): TransferContext`

- [ ] **Step 1: Write the failing tests:**
  - empty compaction content is skipped
  - the last 20 prompts are kept
  - prompts over 2,000 characters are cut to 2,000 ending in `…`
  - notes and tags come from the metadata
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement it.** In `get-context`, for Claude sessions, call the helper with the cached `SessionData` (`compactions`, `userMessages`) and `parseClaudeMeta` of the stored metadata. Copilot sessions return `prompts: []`.
- [ ] **Step 4: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 5: Commit** with the message `feat(claude): transfer context from Claude sessions (#8)`.

### Task 2: Transfer page

**Files:** Create `src/lib/transferContent.ts` and `src/lib/transferContent.test.ts`. Modify `src/pages/TransferPage.tsx`.

**Interfaces (produced):**
- `buildTransferMarkdown(sourceLabel: string, date: string, ctx: TransferContext): string`
- `hasTransferContent(ctx: TransferContext): boolean`
- The prompts section is written as `## Recent Prompts` (a numbered list) after Session History, and only when `prompts` isn't empty.

- [ ] **Step 1: Write the failing tests:**
  - the Copilot-shaped context gives exactly the old markdown (expected string copied from the current `transferPlan` logic)
  - a Claude context includes `## Recent Prompts`
  - `hasTransferContent` is true with only prompts and false when everything is empty
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement it and update the page:**
  - the source picker uses all sessions; the target picker uses Copilot sessions
  - `transferPlan` uses `buildTransferMarkdown`
  - `hasContent` uses `hasTransferContent`
  - use the neutral AI-summary prompt
  - show a CLAUDE note under the source picker: "Includes compaction summaries and recent prompts."
- [ ] **Step 4: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 5: Commit** with the message `feat(transfer): allow Claude sessions as the source (#8)`, then open the PR.
