// ── Claude Code session parsing ───────────────────────────────────────────────
//
// Claude Code writes one JSONL transcript per session to
//   ${CLAUDE_CONFIG_DIR:-~/.claude}/projects/<encoded-cwd>/<sessionId>.jsonl
// (subagent transcripts live under <sessionId>/subagents/ and are not sessions).
//
// The transcript format is internal to Claude Code and changes between releases, so
// everything here is parsed defensively: unknown line types are ignored and every field
// is type-checked before use. Transcripts are never written to — Claude sessions are
// read-only in GridWatch.
//
// This module has no Electron imports so it can be exercised outside the app.

import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import type { TokenDataPoint, CompactionEvent, ModelUsage, SessionCost, SubagentUsage } from '../src/types/session'

export type ForEachLine = (file: string, onLine: (line: string) => void) => Promise<boolean>

export interface ParsedClaudeSession {
  id: string
  cwd: string
  branch?: string
  title?: string
  claudeVersion?: string
  createdAt?: string
  updatedAt?: string
  lastPrompt?: string
  userMessages: { content: string; model?: string; timestamp?: string }[]
  toolsUsed: string[]
  agentTypes: string[]
  filesModified: string[]
  tokenHistory: TokenDataPoint[]
  compactions: CompactionEvent[]
  peakTokens: number
  initialTokens?: number
  contextWindow?: number
  contextWindowEstimated: boolean
  model?: string
  /** Every model that answered in the main thread, in first-use order. */
  models: string[]
  cost: SessionCost
  /** Number of tool_use blocks issued. */
  toolCalls: number
}

// Set from GridWatch's own settings (Settings → Claude Code). An app launched from the Dock
// doesn't inherit shell variables, so CLAUDE_CONFIG_DIR alone isn't enough.
let configDirOverride: string | null = null

export function setClaudeConfigDirOverride(dir: string | null): void {
  configDirOverride = dir && dir.trim() ? dir : null
}

/** Where the Claude data folder setting comes from: GridWatch setting > CLAUDE_CONFIG_DIR > ~/.claude. */
export function claudeConfigDirSource(): 'setting' | 'env' | 'default' {
  if (configDirOverride) return 'setting'
  const env = process.env.CLAUDE_CONFIG_DIR
  return env && env.trim() ? 'env' : 'default'
}

export function claudeConfigDir(): string {
  switch (claudeConfigDirSource()) {
    case 'setting': return configDirOverride as string
    case 'env': return process.env.CLAUDE_CONFIG_DIR as string
    default: return path.join(os.homedir(), '.claude')
  }
}

export function claudeProjectsDir(): string {
  return path.join(claudeConfigDir(), 'projects')
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** List every top-level session transcript under the projects directory. */
export async function listClaudeTranscripts(projectsDir = claudeProjectsDir()): Promise<{ id: string; file: string }[]> {
  let projects: fs.Dirent[]
  try {
    projects = await fs.promises.readdir(projectsDir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: { id: string; file: string }[] = []
  for (const p of projects) {
    if (!p.isDirectory()) continue
    const dir = path.join(projectsDir, p.name)
    let files: fs.Dirent[]
    try {
      files = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue
      const id = f.name.slice(0, -'.jsonl'.length)
      if (UUID_RE.test(id)) out.push({ id, file: path.join(dir, f.name) })
    }
  }
  return out
}

// Context windows by model family (Claude model table, checked 2026-12-09). Transcripts never
// record the window itself, so it is inferred from the model id. Order matters: the first
// matching rule wins.
const WINDOW_1M = 1_000_000
const WINDOW_200K = 200_000
const CONTEXT_WINDOW_RULES: [RegExp, number][] = [
  [/^claude-(fable|mythos)-/, WINDOW_1M],
  [/^claude-opus-(5|4-[678])\b/, WINDOW_1M],
  [/^claude-sonnet-(5|4-6)\b/, WINDOW_1M],
  [/^claude-haiku-5\b/, WINDOW_1M],
  [/^claude-(opus|sonnet|haiku)-4\b/, WINDOW_200K],
  [/^claude-3/, WINDOW_200K],
]

/** Context window for a known Claude model id, or undefined if the id isn't recognised. */
export function claudeContextWindow(model: string): number | undefined {
  // Tolerate provider prefixes (e.g. Bedrock "us.anthropic.") and "@version" suffixes.
  const id = model.toLowerCase().replace(/^(?:[a-z]+\.)?anthropic\./, '').split('@')[0]
  return CONTEXT_WINDOW_RULES.find(([re]) => re.test(id))?.[1]
}

/**
 * Window for a session that used these models. Uses the largest known window; falls back to
 * 200K (or 1M if the peak didn't fit) and marks the result as estimated when no model is
 * recognised or the observed peak exceeds the table value.
 */
export function windowForModels(models: string[], peak: number): { window: number; estimated: boolean } {
  const known = models.map(claudeContextWindow).filter((w): w is number => w !== undefined)
  const best = known.length ? Math.max(...known) : undefined
  if (best !== undefined && peak <= best) return { window: best, estimated: false }
  return { window: peak > WINDOW_200K ? WINDOW_1M : WINDOW_200K, estimated: true }
}

// Keep IPC payloads small: long sessions can have thousands of API requests.
const MAX_HISTORY_POINTS = 400

// Harness-injected "user" text that is not a genuine prompt.
const NON_PROMPT_PREFIXES = [
  '<local-command-stdout>',
  '<local-command-stderr>',
  '<local-command-caveat>',
  '<system-reminder>',
  '<task-notification>',
  '<bash-stdout>',
  '<bash-stderr>',
  '[Request interrupted',
]

/** Turn a raw user message into display text, or null if it is not a genuine prompt. */
export function normaliseUserText(raw: string): string | null {
  const text = raw.trim()
  if (!text) return null
  if (NON_PROMPT_PREFIXES.some((p) => text.startsWith(p))) return null
  // Slash commands are stored as <command-name>/x</command-name>…<command-args>y</command-args>
  const cmd = text.match(/<command-name>([^<]*)<\/command-name>/)
  if (cmd) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim()
    return args ? `${cmd[1].trim()} ${args}` : cmd[1].trim()
  }
  return text
}

function userText(content: unknown): string | null {
  if (typeof content === 'string') return normaliseUserText(content)
  if (!Array.isArray(content)) return null
  // Tool results come back as user messages; they are not prompts.
  if (content.some((b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'tool_result')) return null
  const parts = content
    .filter((b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'text')
    .map((b) => String((b as { text?: unknown }).text ?? ''))
  return parts.length ? normaliseUserText(parts.join('\n')) : null
}

function summarise(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > 240 ? `${t.slice(0, 237)}…` : t
}

function downsample(points: TokenDataPoint[]): TokenDataPoint[] {
  if (points.length <= MAX_HISTORY_POINTS) return points
  // Keep the highest point in each bucket so peaks survive.
  const size = points.length / MAX_HISTORY_POINTS
  const out: TokenDataPoint[] = []
  for (let i = 0; i < MAX_HISTORY_POINTS; i++) {
    const bucket = points.slice(Math.floor(i * size), Math.floor((i + 1) * size))
    if (bucket.length) out.push(bucket.reduce((m, p) => (p.tokens > m.tokens ? p : m)))
  }
  return out
}

const FILE_EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const AGENT_TOOLS = new Set(['Agent', 'Task'])

// Only these top-level line types are parsed; everything else is skipped before JSON.parse
// (api-request-blob and similar lines can be very large).
const INTERESTING = ['"type":"cost-state"', '"type":"user"', '"type":"assistant"', '"type":"system"', '"type":"ai-title"', '"type":"custom-title"', '"type":"last-prompt"', '"type":"summary"']

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/**
 * Token sums always come from the main thread's per-request usage. Cost, durations, lines and
 * the per-model breakdown come from Claude Code's last cost-state entry when there is one
 * (it also covers background calls such as title generation).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildCost(perRequest: Map<string, ModelUsage>, costState: any): SessionCost {
  const sum = (k: keyof Omit<ModelUsage, 'model' | 'costUSD'>) => [...perRequest.values()].reduce((t, m) => t + m[k], 0)
  let byModel: ModelUsage[] = [...perRequest.values()]
  const mu = costState?.modelUsage
  if (mu && typeof mu === 'object') {
    byModel = Object.entries(mu as Record<string, Record<string, unknown>>).map(([model, u]) => ({
      model,
      costUSD: num(u?.costUSD),
      inputTokens: num(u?.inputTokens) ?? 0,
      outputTokens: num(u?.outputTokens) ?? 0,
      cacheReadTokens: num(u?.cacheReadInputTokens) ?? 0,
      cacheCreationTokens: num(u?.cacheCreationInputTokens) ?? 0,
    }))
  }
  byModel.sort((a, b) => (b.costUSD ?? 0) - (a.costUSD ?? 0) || b.outputTokens - a.outputTokens)
  return {
    totalCostUSD: num(costState?.totalCostUSD),
    apiDurationMs: num(costState?.totalAPIDuration),
    linesAdded: num(costState?.totalLinesAdded),
    linesRemoved: num(costState?.totalLinesRemoved),
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    cacheCreationTokens: sum('cacheCreationTokens'),
    byModel,
  }
}

/**
 * Parse one transcript in a single streaming pass. Returns null if the read failed part-way
 * (so callers don't cache a truncated result), or a session with no messages if the file
 * holds nothing displayable.
 */
export async function parseClaudeTranscript(
  file: string,
  id: string,
  forEachLine: ForEachLine,
  opts: { includeSidechain?: boolean } = {},
): Promise<ParsedClaudeSession | null> {
  // Subagent transcripts mark every line as sidechain; the main transcript's sidechain lines
  // belong to subagents and are excluded.
  const skipSidechain = !opts.includeSidechain
  const s: ParsedClaudeSession = {
    id,
    cwd: '',
    userMessages: [],
    toolsUsed: [],
    agentTypes: [],
    filesModified: [],
    tokenHistory: [],
    compactions: [],
    peakTokens: 0,
    contextWindowEstimated: false,
    models: [],
    cost: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, byModel: [] },
    toolCalls: 0,
  }
  const usageByModel = new Map<string, ModelUsage>()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let lastCostState: any
  const models = new Set<string>()
  const tools = new Set<string>()
  const agents = new Set<string>()
  const files = new Set<string>()
  const seenMessageIds = new Set<string>()
  let aiTitle: string | undefined
  let customTitle: string | undefined
  let legacySummary: string | undefined
  let awaitingModel: ParsedClaudeSession['userMessages'] = []
  let awaitingCompactSummary: CompactionEvent | null = null
  const rawHistory: TokenDataPoint[] = []

  const complete = await forEachLine(file, (line) => {
    if (!line || !INTERESTING.some((m) => line.includes(m))) return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let e: any
    try {
      e = JSON.parse(line)
    } catch {
      return
    }
    if (!e || typeof e !== 'object') return
    const ts: string | undefined = typeof e.timestamp === 'string' ? e.timestamp : undefined
    if (ts) {
      if (!s.createdAt || ts < s.createdAt) s.createdAt = ts
      if (!s.updatedAt || ts > s.updatedAt) s.updatedAt = ts
    }
    if (typeof e.cwd === 'string' && e.cwd && !s.cwd) s.cwd = e.cwd
    if (typeof e.gitBranch === 'string' && e.gitBranch) s.branch = e.gitBranch
    if (typeof e.version === 'string' && e.version) s.claudeVersion = e.version

    switch (e.type) {
      case 'ai-title':
        if (typeof e.aiTitle === 'string' && e.aiTitle.trim()) aiTitle = e.aiTitle.trim()
        return
      case 'custom-title':
        if (typeof e.customTitle === 'string' && e.customTitle.trim()) customTitle = e.customTitle.trim()
        return
      case 'summary':
        if (typeof e.summary === 'string' && e.summary.trim()) legacySummary = e.summary.trim()
        return
      case 'cost-state':
        lastCostState = e // written after each turn; the last one is the session total
        return
      case 'last-prompt':
        if (typeof e.lastPrompt === 'string') {
          const t = normaliseUserText(e.lastPrompt)
          if (t) s.lastPrompt = t
        }
        return
      case 'system':
        if (e.subtype === 'compact_boundary' && e.compactMetadata && typeof e.compactMetadata === 'object') {
          const pre = typeof e.compactMetadata.preTokens === 'number' ? e.compactMetadata.preTokens : 0
          const c: CompactionEvent = {
            timestamp: ts || '',
            triggerUtilisation: pre, // converted to % once the window is known
            forced: e.compactMetadata.trigger === 'manual',
          }
          s.compactions.push(c)
          awaitingCompactSummary = c
          if (pre > 0) rawHistory.push({ timestamp: ts || '', tokens: pre, utilisation: 0 })
        }
        return
      case 'user': {
        if (e.isSidechain && skipSidechain) return
        const content = e.message?.content
        if (e.isCompactSummary) {
          if (awaitingCompactSummary && typeof content === 'string') {
            awaitingCompactSummary.summary = summarise(content)
            awaitingCompactSummary.checkpointContent = content
          }
          awaitingCompactSummary = null
          return
        }
        if (e.isMeta) return
        const text = userText(content)
        if (!text) return
        const um = { content: text, timestamp: ts }
        s.userMessages.push(um)
        awaitingModel.push(um)
        return
      }
      case 'assistant': {
        if (e.isSidechain && skipSidechain) return
        const m = e.message
        if (!m || typeof m !== 'object') return
        const model = typeof m.model === 'string' && m.model !== '<synthetic>' ? m.model : undefined
        if (model) {
          s.model = model
          models.add(model)
          for (const um of awaitingModel) um.model = model
          awaitingModel = []
        }
        if (Array.isArray(m.content)) {
          for (const b of m.content) {
            if (!b || b.type !== 'tool_use' || typeof b.name !== 'string') continue
            tools.add(b.name)
            s.toolCalls++
            const input = b.input && typeof b.input === 'object' ? b.input : {}
            if (AGENT_TOOLS.has(b.name)) agents.add(typeof input.subagent_type === 'string' ? input.subagent_type : 'general-purpose')
            if (FILE_EDIT_TOOLS.has(b.name)) {
              const fp = input.file_path ?? input.notebook_path
              if (typeof fp === 'string' && fp) files.add(fp)
            }
          }
        }
        // One API response is split across several lines sharing a message id and usage.
        const u = m.usage
        const mid = typeof m.id === 'string' ? m.id : undefined
        if (u && typeof u === 'object' && model && (!mid || !seenMessageIds.has(mid))) {
          if (mid) seenMessageIds.add(mid)
          const n = (k: string): number => (typeof u[k] === 'number' ? u[k] : 0)
          const tokens = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens')
          let mu = usageByModel.get(model)
          if (!mu) usageByModel.set(model, (mu = { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }))
          mu.inputTokens += n('input_tokens')
          mu.outputTokens += n('output_tokens')
          mu.cacheReadTokens += n('cache_read_input_tokens')
          mu.cacheCreationTokens += n('cache_creation_input_tokens')
          if (tokens > 0) rawHistory.push({ timestamp: ts || '', tokens, utilisation: 0 })
        }
        return
      }
    }
  })
  if (!complete) return null

  s.title = customTitle || aiTitle || legacySummary
  s.toolsUsed = Array.from(tools)
  s.agentTypes = Array.from(agents)
  s.models = Array.from(models)
  s.cost = buildCost(usageByModel, lastCostState)
  s.filesModified = Array.from(files)

  rawHistory.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  s.peakTokens = rawHistory.reduce((mx, p) => Math.max(mx, p.tokens), 0)
  s.initialTokens = rawHistory[0]?.tokens
  if (s.peakTokens > 0) {
    const { window: w, estimated } = windowForModels([...models], s.peakTokens)
    s.contextWindow = w
    s.contextWindowEstimated = estimated
    for (const p of rawHistory) p.utilisation = (p.tokens / w) * 100
    for (const c of s.compactions) c.triggerUtilisation = (c.triggerUtilisation / w) * 100
  } else {
    for (const c of s.compactions) c.triggerUtilisation = 0
  }
  s.tokenHistory = downsample(rawHistory)
  return s
}

/**
 * Parse the subagent transcripts of a session: `<transcript without .jsonl>/subagents/agent-*.jsonl`,
 * each optionally described by a sibling `agent-*.meta.json`. Largest output first.
 */
export async function parseClaudeSubagents(transcriptFile: string, forEachLine: ForEachLine): Promise<SubagentUsage[]> {
  const dir = path.join(transcriptFile.replace(/\.jsonl$/, ''), 'subagents')
  let names: string[]
  try {
    names = (await fs.promises.readdir(dir)).filter((f) => /^agent-.+\.jsonl$/.test(f))
  } catch {
    return []
  }
  const out: SubagentUsage[] = []
  for (const name of names) {
    const agentId = name.slice('agent-'.length, -'.jsonl'.length)
    const parsed = await parseClaudeTranscript(path.join(dir, name), agentId, forEachLine, { includeSidechain: true })
    if (!parsed) continue
    let meta: Record<string, unknown> = {}
    try {
      const raw = JSON.parse(await fs.promises.readFile(path.join(dir, `agent-${agentId}.meta.json`), 'utf-8'))
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) meta = raw
    } catch { /* missing or corrupt meta */ }
    out.push({
      agentId,
      type: typeof meta.agentType === 'string' && meta.agentType ? meta.agentType : 'unknown',
      description: typeof meta.description === 'string' ? meta.description : undefined,
      model: parsed.model,
      peakTokens: parsed.peakTokens,
      outputTokens: parsed.cost.outputTokens,
      toolCalls: parsed.toolCalls,
      costUSD: parsed.cost.totalCostUSD,
    })
  }
  return out.sort((a, b) => b.outputTokens - a.outputTokens)
}
