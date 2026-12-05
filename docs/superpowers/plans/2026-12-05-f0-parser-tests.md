# F0 — Parser Test Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a unit-test runner, fixture transcripts and CI coverage, so every later Claude-parity feature can be built test-first.

**Architecture:** Vitest runs from its own `vitest.config.ts`, so the Electron Vite plugins in `vite.config.ts` aren't loaded during tests. Tests live next to the module (`electron/claude-sessions.test.ts`) and read small hand-written JSONL fixtures from `electron/__fixtures__/claude/`. CI runs on `develop` as well as `main`, and runs the tests.

**Tech Stack:** Vitest 3.x (supports Vite 6), Node 20 in CI, TypeScript 5.

**Spec:** `docs/superpowers/plans/2026-12-05-claude-parity-roadmap.md` (F0) and issue #9.

## Global Constraints
- Branch `feature/parser-tests` from `develop`. One PR to `develop` via `gh pr create --repo abuxton/gridwatch --base develop`.
- Fixtures are hand-written and anonymised: no real paths under `/Users/abuxton`, no real prompts. Use `/home/dev/project` as the cwd and `0000…`-style UUIDs.
- No changes to parser behaviour in F0, except fixes for bugs that a test exposes. Each such fix must be named in the PR body.
- `npm run build` and `npm test` must both pass. Lint warnings must not go above the 24 already on `develop`.

## Review Focus
1. **An empty or metadata-only transcript** (only `ai-title` or `last-prompt` lines): the parser should return a session with `userMessages.length === 0` and `peakTokens === 0`, and not throw. Test: `metadata-only.jsonl` in Task 2.
2. **A line truncated mid-write** (Claude is still appending): the bad line should be skipped and everything before it kept. Test: `malformed.jsonl` ends with a half-written JSON line, in Task 2.
3. **A streamed reply split across lines with the same `message.id`**: its usage should be counted once. Test in Task 2.
4. **A failed read** (`forEachLine` returns `false`): the parser should return `null`, so the result isn't cached. Test in Task 2.
5. **Over 400 API requests**: history should be capped at 400 points and the peak kept. Test: generated in code in Task 2, with no fixture file.

---

### Task 1: Vitest runner and CI wiring

**Files:**
- Create: `vitest.config.ts`
- Modify: `package.json` (`scripts.test`, `devDependencies.vitest`)
- Modify: `.github/workflows/ci.yml` (branches, test step)
- Test: `electron/smoke.test.ts` (temporary, removed in Task 2)

**Interfaces:**
- Produces: `npm test`, which runs `vitest run`; the test file glob `electron/**/*.test.ts` and `src/**/*.test.ts`.

- [ ] **Step 1: Write `electron/smoke.test.ts`** asserting `expect(1 + 1).toBe(2)`, importing `{ describe, it, expect }` from `vitest`.
- [ ] **Step 2: Run `npx vitest run`.** Expected: fails, because the command is not found or vitest isn't installed.
- [ ] **Step 3: Install and configure.** Run `npm i -D vitest@^3`. Add `"test": "vitest run"` to scripts. Create `vitest.config.ts` using `defineConfig` from `vitest/config` with `test: { environment: 'node', include: ['electron/**/*.test.ts', 'src/**/*.test.ts'] }`. Do **not** import `vite.config.ts`.
- [ ] **Step 4: Run `npm test`.** Expected: `1 passed`. Then run `npm run build`; expected: succeeds. Because `tsconfig` includes `electron/`, tests are type-checked in the build too.
- [ ] **Step 5: CI.** In `ci.yml`, set `push.branches` and `pull_request.branches` to `[main, develop]` and add a step `- name: Unit tests` / `run: npm test` after "Type check & build".
- [ ] **Step 6: Commit** with the message `test: add vitest runner and run CI on develop`.

### Task 2: Fixture transcripts and parser tests

**Files:**
- Create: `electron/__fixtures__/claude/basic.jsonl`, `compaction.jsonl`, `metadata-only.jsonl`, `malformed.jsonl`, `sidechain.jsonl`
- Create: `electron/__fixtures__/claude/fixtures.ts` (the `readLines` helper)
- Create: `electron/claude-sessions.test.ts`
- Delete: `electron/smoke.test.ts`
- Modify (only if a test exposes a bug): `electron/claude-sessions.ts`

**Interfaces:**
- Consumes: `parseClaudeTranscript(file: string, id: string, forEachLine: ForEachLine): Promise<ParsedClaudeSession | null>`, `normaliseUserText(raw: string): string | null`, `listClaudeTranscripts(projectsDir?: string)`, all from `electron/claude-sessions.ts`.
- Produces: `fixture(name: string): string`, which returns an absolute fixture path, and `readLines: ForEachLine`, a Node `readline` implementation that resolves `true`. Later feature sets add fixtures here and reuse both helpers.

Fixture contents (one JSON object per line, using only the fields the parser reads):
- `basic.jsonl`:
  - `ai-title` `"Basic session"`, then later `custom-title` `"Renamed"`
  - a `user` prompt `"hello"` (string content) with cwd `/home/dev/project` and gitBranch `main`
  - a `user` slash command `<command-name>/review</command-name><command-args>42</command-args>`
  - an `isMeta` user line
  - a `user` line whose array content holds a `tool_result`
  - an `assistant` with model `claude-opus-5-5`, id `msg_1`, usage `{input_tokens:10, cache_read_input_tokens:1000, cache_creation_input_tokens:90}`, and `tool_use` blocks `Edit{file_path:"/home/dev/project/a.ts"}` and `Agent{subagent_type:"Explore"}`
  - a **second line with the same `msg_1`** and identical usage
  - an `assistant` `msg_2` with usage totalling 2,000
  - `last-prompt` `"hello"`
- `compaction.jsonl`: an assistant with usage totalling 250,000; a `system` `compact_boundary` with `compactMetadata:{trigger:"manual", preTokens:250000}`; a `user` with `isCompactSummary:true` and string content `"Summary text"`.
- `metadata-only.jsonl`: only `ai-title` and `last-prompt` lines.
- `malformed.jsonl`: one valid user prompt `"ok"`, then the half-written line `{"type":"user","message":{"content":"tru`.
- `sidechain.jsonl`: one normal prompt `"main"`, plus a user prompt and an assistant (usage 5,000) both marked `isSidechain:true`.

- [ ] **Step 1: Write the failing tests** in `electron/claude-sessions.test.ts`:

```ts
describe('parseClaudeTranscript', () => {
  it('extracts prompts, skipping meta and tool results, normalising slash commands', async () => {
    const s = await parse('basic.jsonl')
    expect(s.userMessages.map((m) => m.content)).toEqual(['hello', '/review 42'])
    expect(s.userMessages[0].model).toBe('claude-opus-5-5')
    expect(s.cwd).toBe('/home/dev/project'); expect(s.branch).toBe('main')
  })
  it('prefers custom-title over ai-title', async () => { expect((await parse('basic.jsonl')).title).toBe('Renamed') })
  it('counts usage once per message id', async () => {
    const s = await parse('basic.jsonl')
    expect(s.tokenHistory.map((p) => p.tokens)).toEqual([1100, 2000])
    expect(s.peakTokens).toBe(2000); expect(s.initialTokens).toBe(1100); expect(s.contextWindow).toBe(200000)
  })
  it('collects tools, agents and edited files', async () => {
    const s = await parse('basic.jsonl')
    expect(s.toolsUsed.sort()).toEqual(['Agent', 'Edit']); expect(s.agentTypes).toEqual(['Explore'])
    expect(s.filesModified).toEqual(['/home/dev/project/a.ts'])
  })
  it('records compactions with summary, manual trigger and 1M window above 200K', async () => {
    const s = await parse('compaction.jsonl')
    expect(s.contextWindow).toBe(1000000)
    expect(s.compactions).toHaveLength(1)
    expect(s.compactions[0]).toMatchObject({ forced: true, summary: 'Summary text', checkpointContent: 'Summary text' })
    expect(s.compactions[0].triggerUtilisation).toBeCloseTo(25)
  })
  it('handles metadata-only transcripts', async () => {
    const s = await parse('metadata-only.jsonl')
    expect(s.userMessages).toHaveLength(0); expect(s.peakTokens).toBe(0)
  })
  it('skips a truncated trailing line', async () => {
    expect((await parse('malformed.jsonl')).userMessages.map((m) => m.content)).toEqual(['ok'])
  })
  it('ignores sidechain lines', async () => {
    const s = await parse('sidechain.jsonl')
    expect(s.userMessages.map((m) => m.content)).toEqual(['main']); expect(s.peakTokens).toBe(0)
  })
  it('returns null when the read fails part-way', async () => {
    expect(await parseClaudeTranscript(fixture('basic.jsonl'), ID, async () => false)).toBeNull()
  })
  it('caps history at 400 points and keeps the peak', async () => {
    // feed 1000 synthetic assistant lines via an in-memory ForEachLine; peak at index 517 = 150000
    expect(s.tokenHistory).toHaveLength(400); expect(Math.max(...s.tokenHistory.map((p) => p.tokens))).toBe(150000)
  })
})
describe('normaliseUserText', () => {
  it.each([['<system-reminder>x', null], ['  ', null], ['[Request interrupted by user]', null], ['hi', 'hi']])('%s', (i, o) => expect(normaliseUserText(i)).toBe(o))
})
describe('listClaudeTranscripts', () => {
  it('lists only top-level UUID-named .jsonl files', async () => {
    // build a temp dir (fs.mkdtemp) with proj/<uuid>.jsonl, proj/notes.jsonl, proj/<uuid>/subagents/x.jsonl
    expect((await listClaudeTranscripts(tmp)).map((t) => t.id)).toEqual([UUID])
  })
  it('returns [] for a missing directory', async () => { expect(await listClaudeTranscripts('/nonexistent')).toEqual([]) })
})
```
`parse(name)` is a local helper: `parseClaudeTranscript(fixture(name), ID, readLines)` with a non-null assertion.

- [ ] **Step 2: Run `npm test`.** Expected: every test fails because the fixtures and helpers don't exist yet.
- [ ] **Step 3: Write the fixtures** and `fixtures.ts`. `fixture` uses `fileURLToPath(new URL(name, import.meta.url))`. `readLines` streams with `readline` and resolves `true`. Delete `smoke.test.ts`.
- [ ] **Step 4: Run `npm test`.** Expected: all tests pass. If one fails because of the parser and not the fixture, fix the parser with the smallest change and note it for the PR body.
- [ ] **Step 5: Run `npm run build` and `npx eslint electron --max-warnings 0`.** Expected: both succeed with no warnings in `electron/`.
- [ ] **Step 6: Commit** with the message `test: cover Claude transcript parser with fixtures (#9)`.
- [ ] **Step 7: Open the PR** to `develop` with the body `Closes #9`, and check that the CI run on the PR includes "Unit tests".
