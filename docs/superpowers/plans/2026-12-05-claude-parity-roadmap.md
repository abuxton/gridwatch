# Claude Code Parity — Roadmap

**Goal:** Claude Code sessions in GridWatch should match Copilot sessions in what users can see and do, and go further where Claude's data allows. Going further is welcome but not required.

**Baseline (merged to `develop` in #10):** Claude sessions are listed read-only, with prompts, tools, agents, files edited, token history per API request, and compactions. They have a COPILOT / CLAUDE filter and a CLAUDE badge. All parsing lives in `electron/claude-sessions.ts`, which has no Electron imports.

**Tracking:** each feature set has a GitHub milestone (F0–F5) on `abuxton/gridwatch`.

**Workflow:** gitflow. Each feature set is a `feature/<name>` branch cut from `develop`. It merges through one PR per row in the tables below, with `gh pr create --repo abuxton/gridwatch --base develop`. Each feature set gets a detailed plan in `docs/superpowers/plans/` just before work on it starts. Only F0 is written in detail now, because the later plans depend on what F0 sets up.

---

## Status (2026-12-12)

| Set | Issues | State |
|---|---|---|
| F0 Parser tests | #9, #17 | Done (#18, #19) |
| F1 Usage and cost | #3, #4, #7 | Done (#22) |
| F2 Session actions | #1, #2, #11 | Done (#23) |
| F3 Source-aware pages | #5 | Done (#24) |
| F4 Transfer from Claude | #8 | Done (#25) |
| F5 Claude config surfaces | #12, #13, #14, #15, #26 | Done (#33, #34; #26 decided the F7 settings) |
| F7 Claude settings | #27, #28, #20, #29, #30, #31 | Done (#32, #35, #37) |
| F6 Whimsy | #21 | Done (#41, #43, #44) |
| F8 Claude desktop | — | In review (`feature/claude-desktop`) |

Added after this roadmap was written:
- **F7 Claude settings**, which came out of the #26 review.
- **F6 Whimsy (#21)**, a nice-to-have.
- **F8 Claude desktop**: desktop Code-tab sessions get DESKTOP and PROJECT/CHAT badges and readable titles; recent claude.ai project messages are recorded by GridWatch; the read-only `gridwatch-claude` CLI and its skill let Claude Code read them. Read-only, macOS only, silent without the desktop app.
- **#20**, moving `safeStorage` to the async API, has a deadline: it must land before Electron 46. It's in F7 because #29 depends on it.

## Issue review

All nine issues were checked for overlap and size. Three need restructuring:

| Issue | Verdict | Action |
|---|---|---|
| #9 parser tests | Separate piece of work. Every other feature depends on it. | Becomes **F0**. |
| #3 context window, #4 cost & usage | Same data source (`usage`, `cost-state.modelUsage`) and same code paths (parser, `SessionSummary`, detail panel). `modelUsage` has no context-window field, so #3 still needs inference. | Grouped as **F1**, delivered as 2 PRs. |
| #7 subagents / context cost / show-in-folder | **Three unrelated pieces of work in one issue.** | Split it (done): subagent usage stays in #7 (F1), context cost is now #12 (F5), and the show-in-folder path guard is now #11 (F2). |
| #1 metadata, #2 archive/delete | Both need the IPC handlers to choose a store by session source. #2 also needs live-session detection. | Grouped as **F2**, delivered as 3 PRs. |
| #5 cross-page | Single feature. Its cost aggregates depend on F1. | **F3**. |
| #8 transfer | Single feature. It reuses F2's metadata for notes and tags. | **F4**. |
| #6 skills / agents / MCP | **Epic**: three separate pages, each read from its own config files. | Split it (done): #6 is now an epic tracking #12–#15. Grouped as **F5**. |

## Feature sets

### F0 — Test harness and parser fixtures (#9) · `feature/parser-tests`
Adds Vitest, anonymised fixture transcripts, and unit tests for `parseClaudeTranscript`. Also extends CI to run on `develop` and to run the tests. CI currently triggers only on `main`, so PRs into `develop` go unchecked.
**Depends on:** nothing. **Detailed plan:** `2026-12-05-f0-parser-tests.md`.

### F1 — Claude usage accuracy and cost (#3, #4, #7 subagents) · `feature/claude-usage`
| PR | Scope |
|---|---|
| F1.1 (#3) | Context-window inference moves into one function, `inferClaudeContextWindow(model, peak, compactions)`. `SessionSummary.contextWindowEstimated: boolean` is added, and the UI marks estimated windows with "~". |
| F1.2 (#4) | The parser reads the last `cost-state` (`totalCostUSD`, `modelUsage`, durations, lines added/removed). `output_tokens` and cache-read share are summed per request. New `SessionSummary.cost?: SessionCost`, shown as a USAGE section in session detail. |
| F1.3 (#7) | The parser reads `<id>/subagents/*.jsonl` and adds `subagents: { type, tokens, toolCalls }[]` to the session detail. |
**Better than Copilot:** dollar cost and cache efficiency, which Copilot's data doesn't provide.

### F2 — Session management parity (#1, #2, #11) · `feature/claude-session-actions`
| PR | Scope |
|---|---|
| F2.1 (#1) | New `electron/claude-meta.ts`, storing `<userData>/claude-meta/<id>.json` with atomic writes like `mutateSessionMeta`. The tags, notes, pin and rename handlers choose a store by `source`. Rename is stored by GridWatch only; transcripts are never written. |
| F2.2 (#2) | Live-session detection, so archive and delete are blocked while a session is running. The files under `~/.claude/sessions/` need investigating: they hold pids and tokens, and only their keys should be read. Archive moves `<id>.jsonl` and `<id>/` to `~/.claude/projects-archived/<encoded-cwd>/`. |
| F2.3 (#11) | `app:show-in-folder` also allows paths inside a known session's `cwd`. That fixes the reveal button for edited files for both sources. |

### F3 — Source awareness across pages (#5) · `feature/source-aware-pages`
Tokens, Activity, Agents and Insights pages get a shared source filter (`src/components/SourceFilter.tsx`, taken out of SessionsPage). The Tokens chart is checked with up to 400 points per Claude session, and the Tokens/Activity pages show aggregate cost (needs F1.2).

### F4 — Transfer from Claude sessions (#8) · `feature/claude-transfer-source`
`sessions:get-context` reads Claude sessions (the latest compact summary, prompts, and F2.1 notes and tags). The Transfer page allows a Claude session as the source, while the target stays Copilot-only.

### F5 — Claude Code configuration surfaces (epic #6: #12–#15) · one branch per sub-issue
| Sub-issue | Scope |
|---|---|
| F5.1 (#12) context cost | `CLAUDE.md` (`~/.claude/`, project root, `.claude/`) and memory files feed `contextCost` for Claude sessions. |
| F5.2 (#13) skills | Skills page: `~/.claude/skills/` and plugin skills, read-only, shown with a source badge. |
| F5.3 (#14) agents | Agents page: `~/.claude/agents/*.md`, read-only. |
| F5.4 (#15) MCP | MCP page: `mcpServers` from `~/.claude.json` and `.mcp.json`, read-only, with secrets masked using the existing masker. |
These four are independent of each other and of F1–F4, so they can run in parallel.

## Order

```
F0 ─┬─ F1 ─── F3
    ├─ F2 ─── F4
    └─ F5.1–F5.4 (any order, parallel)
```
Recommended order: F0 → F1 → F2 → F3 → F4 → F5.x. After F0, F1 and F2 touch different files (parser and types vs IPC handlers and the new meta store), so they can run side by side.

## Cross-cutting rules (all feature sets)
- Never write to anything under `~/.claude/projects/` except the explicit archive and delete in F2.2.
- Parse defensively: the transcript format is undocumented. Every new field gets a fixture case in F0's test suite.
- Never read or display `~/.claude/sessions/*.key` files or the `peerToken` values in session files.
- Copilot behaviour must not change. Each PR includes a Copilot regression check: `npm run build` plus a manual look at a Copilot session.
