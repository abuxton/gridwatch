# F5a — Claude Context Cost and Agents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude sessions get a CONTEXT COST breakdown (CLAUDE.md files and project memory), and the Agents page lists Claude Code agent definitions (user, project and plugin), read-only.

**Architecture:** A new pure module `electron/claude-config.ts` (no Electron imports, tested against temp folders) finds Claude's context files, plugin folders and agent files. `main.ts` uses it in the scan (context cost) and in two new IPC handlers (`claude:get-agents` and `claude:get-agent-file`). `AgentsPage` shows the definitions as entries with a CLAUDE badge.

**Tech Stack:** TypeScript, Electron 45, React, Vitest 5.

**Spec:** issues #12 and #14 (epic #6). This is the first of two F5 PRs; #13 (skills) and #15 (MCP) follow and reuse `claudePluginRoots`.

## Global Constraints
- Branch `feature/claude-context-and-agents` from `develop`. One PR (closes #12 and #14).
- **Read-only.** Nothing under the Claude folder or in any project is written. Every Claude path comes from `claudeConfigDir()` (the #27 setting).
- **Context cost** uses the same estimate as Copilot (`chars / 4`). The files are:
  - `<claude dir>/CLAUDE.md` (label `CLAUDE.md (user)`)
  - for each folder from the filesystem root down to the session's `cwd`: `CLAUDE.md`, `CLAUDE.local.md` and `.claude/CLAUDE.md` (label `<file> · <folder>`)
  - `<transcript folder>/memory/MEMORY.md` (label `MEMORY.md (project memory)`)

  Duplicates are removed by resolved path, and missing or empty files are left out.
- **Plugin folders** (shared with #13):
  - each `installPath` in `<claude dir>/plugins/installed_plugins.json` (name = the key before `@`)
  - each synced plugin `<claude dir>/plugins/synced/*/*/`, named by `.claude-plugin/plugin.json` or `.codex-plugin/plugin.json` `name` (falling back to the folder name), keeping only the most recently modified copy per name
  - **never** `plugins/cache` or `plugins/marketplaces`, which are catalogues, not installed plugins
- **Agent files:**
  - `<claude dir>/agents/*.md` (scope `user`)
  - `<project root>/.claude/agents/*.md` for each distinct `gitRoot ?? cwd` among Claude sessions (scope `project`)
  - `<plugin folder>/agents/*.md` (scope `plugin`, with `pluginName`)

  Frontmatter `name` and `description` come from single-line `key: value` pairs, with surrounding quotes removed; `name` falls back to the file name. Agent file IDs are opaque, and the main process maps them to paths, so the renderer never sends a path.
- `npm test`, `npm run build` and audit-ci pass; lint warnings stay at 24.

## Review Focus
1. **A project folder that's a parent of another** (sessions in both `~/src/app` and `~/src/app/web`): no duplicate context files or project agents. Test: dedupe by resolved path.
2. **`installed_plugins.json` that's missing or corrupt, or an `installPath` that no longer exists:** that source is skipped and the others still work. Test.
3. **Two synced copies of the same plugin** (`<id>` and `<id>~g2`): one plugin, the newest copy. Test.
4. **An agent file with no frontmatter, or a multi-line YAML description:** the name falls back to the file name, and the description is the first line or empty. Test.
5. **`claude:get-agent-file` with an unknown ID:** returns `null` and never reads an arbitrary path. Test of the ID map at the module level: `listClaudeAgents` returns IDs, and a lookup of anything else is undefined.

---

### Task 1: Context cost for Claude sessions (#12)

**Files:** Create `electron/claude-config.ts` and `electron/claude-config.test.ts`. Modify `electron/main.ts` (`scanClaudeSessions` sets `contextCost`).

**Interfaces (produced):**
- `claudeContextFiles(opts: { claudeDir: string; cwd: string; transcriptPath: string }): Promise<{ label: string; path: string; chars: number }[]>`, listed in the order user, ancestors from root to `cwd`, then memory.

- [ ] **Step 1: Write the failing tests** in a temp folder tree: user CLAUDE.md, a project with `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md`, a parent folder's `CLAUDE.md`, a memory file, an empty file (excluded), and a `cwd` with no files.
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement it.** In `main.ts`, convert the result to `ContextCostItem`s (`tokens = Math.round(chars / 4)`) and memoise it per `cwd` and memory folder for the duration of each scan, like `buildContextCost` does.
- [ ] **Step 4: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 5: Commit** with the message `feat(claude): context cost from CLAUDE.md files and project memory (#12)`.

### Task 2: Claude agent definitions on the Agents page (#14)

**Files:** Modify `electron/claude-config.ts` and its tests, `electron/main.ts`, `electron/preload.ts`, `src/types/agent.ts`, `src/types/global.d.ts`, `src/pages/AgentsPage.tsx` and `src/lib/sessionStats.ts` (only if a helper is needed).

**Interfaces (produced):**
- `claudePluginRoots(claudeDir: string): Promise<{ name: string; root: string; kind: 'installed' | 'synced' }[]>`
- `parseAgentFrontmatter(content: string, fallbackName: string): { name: string; description: string }`
- `listClaudeAgents(opts: { claudeDir: string; projectRoots: string[]; plugins: { name: string; root: string }[] }): Promise<ClaudeAgentDef[]>`
- `ClaudeAgentDef` lives in `src/types/agent.ts`: `{ id: string; name: string; description: string; scope: 'user' | 'project' | 'plugin'; pluginName?: string; projectRoot?: string; fileName: string; size: number; modifiedAt: string }`. The `id` is opaque, and the main process keeps a map from ID to path.
- Renderer API: `getClaudeAgents(): Promise<ClaudeAgentDef[]>` and `getClaudeAgentFile(id: string): Promise<string | null>`.

- [ ] **Step 1: Write the failing tests:**
  - plugin roots: installed plugins, synced plugins with two generations, a missing or corrupt registry, a missing `installPath`, and catalogue folders ignored
  - frontmatter: quoted values, no frontmatter, a multi-line description
  - `listClaudeAgents` across all three scopes, with the project-root dedupe
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement it.** `claude:get-agents` collects the project roots from Claude sessions, lists the agents, and replaces the ID map. `claude:get-agent-file` reads only mapped paths.
- [ ] **Step 4: Update `AgentsPage`.**
  - Each definition becomes an entry (`kind: 'claudeDef'`, badge `claude`) linked to Claude sessions whose `agentTypes` include its `name` (case-insensitive).
  - Subagent types that match a definition no longer get the separate F3 entry.
  - The detail panel shows the scope, plugin or project, and modified time, plus a file viewer that uses `getClaudeAgentFile`. There's no open-folder button.
  - `focusAgent` matching stays Copilot-only.
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(agents): list Claude Code agent definitions (#14)`, then open the PR.
