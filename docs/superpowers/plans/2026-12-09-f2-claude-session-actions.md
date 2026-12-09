# F2 — Claude Session Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude sessions can be tagged, noted, pinned, renamed, archived and deleted like Copilot sessions, and "show in folder" works for edited files from both sources.

**Architecture:** The file and policy logic goes in new modules with no Electron imports, so Vitest can test them: `electron/claude-meta.ts` (the GridWatch metadata store), `electron/claude-session-files.ts` (live detection, archive, delete) and `electron/reveal-policy.ts` (which paths may be revealed). `electron/main.ts` routes each IPC handler by session source and calls these modules.

**Tech Stack:** TypeScript, Electron 45, React, Vitest 5.

**Spec:** `docs/superpowers/plans/2026-12-05-claude-parity-roadmap.md` (F2) and issues #1, #11, #2.

## Global Constraints
- Branch `feature/claude-session-actions` from `develop`. **One PR** to `develop` with one commit per issue, in the order #1, #11, #2.
- GridWatch metadata for Claude sessions lives in `<app userData>/claude-meta/<sessionId>.json`, as `{ tags: string[], notes: string, pinned: boolean, title?: string }`. It is written atomically (temp file and rename) through the existing per-session write queue. **Transcripts under `~/.claude/projects` are never written.** The only exceptions are the archive (move) and delete in Task 3.
- Limits match the Copilot handlers: notes at most 100,000 characters, titles at most 1,000 characters with newlines removed, and tags must be strings.
- `~/.claude/sessions/*.json`: read only the `pid` and `sessionId` fields. Never log or return the other fields (they include tokens and socket paths).
- Copilot behaviour and storage are unchanged. `npm test`, `npm run build` and audit-ci pass, and lint warnings stay at 24.

## Review Focus
1. **Corrupt or partial `claude-meta/<id>.json`:** it should be read as empty and never crash the scan. A write when the existing file is corrupt doesn't overwrite it (same rule as Copilot). Test: `parseClaudeMeta('{bad')` returns the defaults.
2. **Archive or delete a session that is running:** refuse with the error "Session is still running in Claude Code", leaving no files moved or deleted. Test with a live pid (`process.pid`).
3. **A stale live-session file whose pid is dead:** don't treat the session as running. Test with a pid that doesn't exist (e.g. 2^22 + 12345).
4. **Archiving when the target already exists in the archive:** don't overwrite it. Return an error and leave the source in place. Test.
5. **A session cwd that is the home folder or `/`:** that root must not allow revealing arbitrary paths. Test `isRevealAllowed('/Users/x/secret', ['/Users/x'], '/Users/x')` returns false.

---

### Task 1: Tags, notes, pin and rename for Claude sessions (#1)

**Files:**
- Create: `electron/claude-meta.ts`, `electron/claude-meta.test.ts`
- Modify: `electron/main.ts` (`sessionMetaPath`, `mutateSessionMeta` folder creation, `set-tags`/`set-notes`/`set-pinned`/`rename` handlers, `scanClaudeSessions`), `src/pages/SessionsPage.tsx` (show the tags, notes, pin and rename controls for Claude; keep archive and delete hidden)

**Interfaces:**
- Produces: `interface ClaudeMeta { tags: string[]; notes: string; pinned: boolean; title?: string }`, `claudeMetaFile(baseDir: string, sessionId: string): string`, `parseClaudeMeta(raw: unknown): ClaudeMeta`.
- In `main.ts`: `claudeMetaDir()` = `path.join(app.getPath('userData'), 'claude-meta')`. `sessionMetaPath(id)` returns `claudeMetaFile(claudeMetaDir(), id)` for Claude sessions. `sessionExists(id)` returns true if the Copilot folder exists or `isClaudeSession(id)`.

- [ ] **Step 1: Write the failing tests** in `claude-meta.test.ts`:
  - `claudeMetaFile('/base', ID)` → `/base/<ID>.json`
  - `parseClaudeMeta({tags:['a',1,'b'], notes:'n', pinned:true, title:' T '})` → `{tags:['a','b'], notes:'n', pinned:true, title:'T'}`
  - `parseClaudeMeta(null)` and `parseClaudeMeta('{bad')` → `{tags:[], notes:'', pinned:false}`
  - an empty title becomes `undefined`
- [ ] **Step 2: Run `npm test`.** Expected: fails because the module doesn't exist yet.
- [ ] **Step 3: Implement** `claude-meta.ts`.
- [ ] **Step 4: Wire `main.ts`.**
  - `mutateSessionMeta` runs `fs.promises.mkdir(dirname, {recursive:true})` before writing.
  - The four handlers check `sessionExists`.
  - `rename` stores `title` for Claude sessions; Copilot keeps its existing workspace.yaml path.
  - `scanClaudeSessions` reads the metadata: tags, notes and pinned, plus `summary = meta.title ?? parsed.title`.
  - Show the UI controls for Claude sessions. Update the read-only note to: "Archive and delete are not available for Claude Code sessions yet."
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(claude): tags, notes, pin and rename for Claude sessions (#1)`.

### Task 2: Show in folder for edited files (#11)

**Files:**
- Create: `electron/reveal-policy.ts`, `electron/reveal-policy.test.ts`
- Modify: `electron/main.ts` (`app:show-in-folder`), `src/pages/SessionsPage.tsx` (show the reveal button again for Claude files)

**Interfaces:**
- Produces: `isRevealAllowed(filePath: string, roots: string[], homeDir: string): boolean`. True when `filePath` resolves inside any root, ignoring roots that resolve to `/`, to `homeDir`, or to an ancestor of `homeDir`.
- In `main.ts`: the roots are `~/.copilot`, the Claude projects folder, and every cached session's `gitRoot ?? cwd`.

- [ ] **Step 1: Write the failing tests:**
  - inside a root → true
  - outside every root → false
  - `../` traversal (`/p/a/../../etc/x` with root `/p/a`) → false
  - a root equal to the home folder is ignored
  - a root of `/` is ignored
  - a sibling-prefix path (`/p/ab/x` with root `/p/a`) → false
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement.** Use `path.resolve`, then `path.relative`, rejecting results that start with `..` or are absolute.
- [ ] **Step 4: Wire it up.** The handler builds the roots from `sessionsCache?.data` and throws "Path outside allowed directory" otherwise. Show the button again for Claude sessions.
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `fix: allow revealing edited files inside a session's project (#11)`.

### Task 3: Archive and delete for Claude sessions (#2)

**Files:**
- Create: `electron/claude-session-files.ts`, `electron/claude-session-files.test.ts`
- Modify: `electron/main.ts` (`sessions:archive`, `sessions:delete`), `src/pages/SessionsPage.tsx` (show archive and delete for Claude, with Claude-specific confirmation text)

**Interfaces:**
- Produces:
  - `liveClaudeSessionIds(sessionsDir: string, isAlive: (pid: number) => boolean): Promise<Set<string>>`
  - `isPidAlive(pid: number): boolean` (`process.kill(pid, 0)`; an EPERM error counts as alive)
  - `archiveClaudeSession(transcript: string, projectsDir: string, archiveDir: string): Promise<{ ok: boolean; error?: string }>`
  - `deleteClaudeSession(transcript: string): Promise<{ ok: boolean; error?: string }>`
- Archive moves `<proj>/<id>.jsonl` and, if present, `<proj>/<id>/` to `<archiveDir>/<proj>/`. `archiveDir` is `<claudeConfigDir>/projects-archived`. Delete removes both. The callers in `main.ts` check liveness first, and also refuse when the transcript was modified in the last 60 seconds. Both delete the session's claude-meta file on success.

- [ ] **Step 1: Write the failing tests**, each in a temp folder:
  - `liveClaudeSessionIds` returns only ids whose pid passes `isAlive`, and skips corrupt files.
  - `isPidAlive(process.pid)` is true; for 2^22 + 12345 it is false.
  - Archive moves both the transcript and its folder, and the source no longer exists.
  - Archive refuses when the target exists and leaves the source untouched.
  - Delete removes both.
  - Delete of a missing file returns `ok:false`.
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement** with `fs.promises.rename` (falling back to copy then remove on EXDEV) and `fs.promises.rm({recursive:true})`.
- [ ] **Step 4: Wire it up.** The handlers route by `isClaudeSession`. They return "Session is still running in Claude Code" when the session is live or was modified within 60 seconds. Confirmation text:
  - archive: "ARCHIVE this session? Its transcript will be moved to ~/.claude/projects-archived/ and `claude --resume` will no longer find it."
  - delete: "PERMANENTLY DELETE this session's transcript? This cannot be undone."
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(claude): archive and delete Claude sessions (#2)`, then open the PR with the body `Closes #1, #11, #2`.
