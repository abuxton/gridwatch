# F5b — Claude Skills and MCP Servers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Skills and MCP pages can switch to a read-only CLAUDE view listing Claude Code's skills (user, project and plugin) and MCP servers (user, local, project and plugin).

**Architecture:**
- Discovery goes in `electron/claude-config.ts` next to the F5a helpers, reusing `claudePluginRoots`, and is tested against temp folders.
- `main.ts` adds `claude:get-skills`, `claude:get-skill-file` and `claude:get-mcp-servers`. Each file read goes through an ID map, so the renderer never sends a path.
- The existing Copilot views stay as they are. Each page gets a COPILOT / CLAUDE switch, shown only when Claude items exist. CLAUDE renders a new read-only component (`src/components/ClaudeSkillsView.tsx` or `ClaudeMcpView.tsx`). This keeps the 940-line Skills page and its editing features clear of Claude-specific conditions.

**Tech Stack:** TypeScript, Electron 45, React, Vitest 5.

**Spec:** issues #13 and #15 (epic #6), and part 1 (PR #33).

## Global Constraints
- Branch `feature/claude-skills-and-mcp` from `develop`. One PR (closes #13 and #15).
- **Read-only, and nothing is executed.** GridWatch **never starts** Claude's MCP servers. A project's `.mcp.json` comes from whatever repo was cloned, so starting it would run arbitrary commands. No tool lists are queried.
- **Skill sources:**
  - `<claude dir>/skills/<name>/SKILL.md` (scope `user`)
  - `<project root>/.claude/skills/<name>/SKILL.md` for each Claude project root (scope `project`)
  - `<plugin root>/skills/<name>/SKILL.md` (scope `plugin`)

  `name` and `description` come from frontmatter (via `parseAgentFrontmatter`), with the folder name as the fallback. Up to **50** files per skill are listed (relative paths, recursive, skipping dot-folders). `estimatedTokens` is the SKILL.md character count ÷ 4.
- **MCP sources:**
  - `.claude.json` (at `~/.claude.json` when the Claude folder is the default `~/.claude`, otherwise `<claude dir>/.claude.json`): top-level `mcpServers` (scope `user`), and `projects[<path>].mcpServers` (scope `local`, project = that path)
  - `<project root>/.mcp.json` `mcpServers` for each Claude project root (scope `project`)
  - `<plugin root>/.mcp.json`: `mcpServers`, or a top-level map of servers (scope `plugin`)

  `.claude.json` also holds account data, so only `mcpServers` and `projects.*.mcpServers` are read from it, and nothing else from that file is kept or logged.
- **Masking for MCP:**
  - Environment variables and headers: names only. Values never leave the main process.
  - Args: an arg following a secret-looking flag (`token|secret|key|password|auth`) becomes `••••`, as does the value of a `--flag=value` arg with a secret-looking name, and any arg that looks like a credential (`sk-`, `ghp_`, `gho_`, `xox`, `glpat-`, `AKIA`, or a run of 32 or more `[A-Za-z0-9_-]` characters).
  - URLs: user and password removed, and every query parameter value becomes `••••`.
- `npm test`, `npm run build` and audit-ci pass; lint warnings stay at 24.

## Review Focus
1. **A secret in an MCP argument or URL** (`--api-key sk-abc…`, `https://x.dev/mcp?token=abc`, `https://user:pass@host`): never shown. Test each.
2. **A corrupt `.claude.json` or `.mcp.json`:** that source is skipped and the others are listed. Test.
3. **The same server name in several scopes:** all are listed with their scope, and IDs are unique. Test.
4. **A skill folder without SKILL.md, or a dot-folder:** not a skill. Test.
5. **`claude:get-skill-file` asking for `../`, an absolute path, or a file not in the listing:** returns `null`. Test the pure resolver `resolveSkillFile(skillDir, files, rel)`.

---

### Task 1: Claude skills (#13)

**Files:** Modify `electron/claude-config.ts` and its tests, `electron/main.ts`, `electron/preload.ts`, `src/types/skill.ts`, `src/types/global.d.ts` and `src/pages/SkillsPage.tsx`. Create `src/components/ClaudeSkillsView.tsx` and `.module.css`.

**Interfaces (produced):**
- `ClaudeSkillDef` goes in `src/types/skill.ts`: `{ id; name; description; scope: 'user' | 'project' | 'plugin'; pluginName?; projectRoot?; files: { name: string; size: number }[]; estimatedTokens: number; modifiedAt: string }`
- `listClaudeSkills(opts: { claudeDir; projectRoots; plugins }): Promise<(ClaudeSkillDef & { dirPath: string })[]>`
- `resolveSkillFile(dirPath: string, files: { name: string }[], rel: unknown): string | null`
- Renderer API: `getClaudeSkills()` and `getClaudeSkillFile(id, rel)`

- [ ] **Step 1: Write the failing tests:** all three sources, the frontmatter fallback, folders without SKILL.md or starting with a dot skipped, the 50-file cap, nested files, and `resolveSkillFile` rejecting traversal, absolute paths and unlisted files.
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement.** Handlers use an ID map, as with agents.
- [ ] **Step 4: Build the UI.**
  - The Skills page shows a COPILOT / CLAUDE switch above its list when there are Claude skills.
  - CLAUDE renders `ClaudeSkillsView`: a search box, a list with scope or plugin badges, and a detail panel with the description, scope, plugin or project, estimated tokens, file tabs, and rendered markdown (sanitised with DOMPurify as on the Agents page).
  - No edit, toggle, rename or export controls.
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(skills): read-only Claude Code skills view (#13)`.

### Task 2: Claude MCP servers (#15)

**Files:** Modify `electron/claude-config.ts` and its tests, `electron/main.ts`, `electron/preload.ts`, `src/types/mcp.ts`, `src/types/global.d.ts` and `src/pages/McpPage.tsx`. Create `src/components/ClaudeMcpView.tsx` and `.module.css`.

**Interfaces (produced):**
- `ClaudeMcpServer` goes in `src/types/mcp.ts`: `{ id; name; scope: 'user' | 'local' | 'project' | 'plugin'; projectRoot?; pluginName?; type: 'stdio' | 'http' | 'sse'; command?; args: string[]; url?; envVars: McpEnvVar[]; headerNames: string[] }`
- `claudeJsonPath(claudeDir: string, homeDir: string): string`
- `maskMcpArgs(args: string[]): string[]` and `maskUrl(url: string): string`
- `listClaudeMcpServers(opts: { claudeJsonPath; projectRoots; plugins }): Promise<ClaudeMcpServer[]>`

- [ ] **Step 1: Write the failing tests:** the masking cases (Review Focus 1), all four scopes, a corrupt file skipped, duplicate names across scopes, type inference (`type` field, else `url` means `http`, else `stdio`), and the `.claude.json` path for default and custom folders.
- [ ] **Step 2: Run `npm test`.** Expected: fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Build the UI.** The MCP page gets a COPILOT / CLAUDE switch (when there are Claude servers). `ClaudeMcpView` lists servers with scope badges, and a detail panel shows the type, the command and masked args or masked URL, env var names (with a SECRET tag) and header names, plus the note "GridWatch doesn't start Claude Code's MCP servers, so tools aren't listed."
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: all pass.
- [ ] **Step 6: Commit** with the message `feat(mcp): read-only Claude Code MCP servers view (#15)`, then open the PR.
