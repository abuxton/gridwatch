import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell, safeStorage } from 'electron'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import readline from 'node:readline'
import https from 'node:https'
import { randomUUID, createHash } from 'node:crypto'
import type { ClaudeSettingsInfo, SessionData, SessionSummary, SessionDetail, SubagentUsage, TransferContext, TokenDataPoint, RewindSnapshot, CompactionEvent, ContextCostItem } from '../src/types/session'
import type { ClaudeSkillDef, SkillData, SkillFile } from '../src/types/skill'
import type { ClaudeAgentDef, CustomAgentData } from '../src/types/agent'
import type { ClaudeMcpServer, McpServerData, McpEnvVar, McpTool } from '../src/types/mcp'
import type { LspServerData } from '../src/types/lsp'
import type { AllowedDirectory } from '../src/types/dirs'
import type { AutoTagRule } from '../src/types/autotag'
import type { OrchestrationConfig, OrchestrationStatus } from '../src/types/skill'
import { claudeMetaFile, clearClaudeMetaFiles, countClaudeMetaFiles, parseClaudeMeta } from './claude-meta'
import { claudeDesktopCacheDir, claudeDesktopLocalStorageDir, desktopRecordFile, levelDbFingerprint, projectSessionTitle, readDesktopSessions, recordMessages, type DesktopMessage, type DesktopProject } from './claude-desktop'
import { Worker } from 'node:worker_threads'
import { isRevealAllowed } from './reveal-policy'
import { claudeTransferContext } from './claude-context'
import { parseGridwatchClaudeSettings, readClaudeCodeSettings, validateClaudeDir } from './claude-settings'
import { parseSourceSettings, validateSourceSettings, type SourceSettings } from './source-settings'
import { createSecretStore } from './secret-store'
import { analyseWithAnthropic, parseAiSettings, parseInsightJson, type AiProvider, type AiSettings } from './ai-provider'
import Anthropic from '@anthropic-ai/sdk'
import { claudeContextFiles, claudeJsonPath, claudePluginRoots, listClaudeAgents, listClaudeMcpServers, listClaudeSkills, resolveSkillFile } from './claude-config'
import { archiveClaudeSession, deleteClaudeSession, isPidAlive, liveClaudeSessionIds } from './claude-session-files'
import { claudeConfigDir, claudeConfigDirSource, setClaudeConfigDirOverride, claudeProjectsDir, listClaudeTranscripts, parseClaudeSubagents, parseClaudeTranscript, type ParsedClaudeSession } from './claude-sessions'
import {
  buildManagedBlock,
  computeOrchestrationStatus,
  mergeManagedBlock,
  normaliseBlock,
  renderOrchestratorWorkflow,
} from '../src/lib/orchestration'

// Must be set before app is ready so the OS picks it up for dock/taskbar tooltip
app.setName('GridWatch')

// GridWatch's Claude settings (Settings → Claude Code), loaded before the first scan.
const claudeSettingsPath = path.join(app.getPath('userData'), 'gridwatch-claude-settings.json')
try {
  setClaudeConfigDirOverride(parseGridwatchClaudeSettings(JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf-8'))).claudeDir ?? null)
} catch { /* no settings yet */ }

// Which sources are scanned (Settings → SOURCES). A source that is off is never read.
const sourceSettingsPath = path.join(app.getPath('userData'), 'gridwatch-sources.json')
let sourceSettings: SourceSettings = parseSourceSettings(undefined)
try {
  sourceSettings = parseSourceSettings(JSON.parse(fs.readFileSync(sourceSettingsPath, 'utf-8')))
} catch { /* no settings yet: both on */ }

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let jsyaml: any
try {
  jsyaml = require('js-yaml')
} catch {
  jsyaml = null
}

process.env.APP_ROOT = path.join(__dirname, '..')

export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

// Guard: refuse to run with dev CSP in a packaged build
if (VITE_DEV_SERVER_URL && app.isPackaged) {
  dialog.showErrorBox(
    'GridWatch — Configuration Error',
    'This packaged build is incorrectly configured with a dev server URL. Please reinstall from an official release.',
  )
  app.quit()
}

let win: BrowserWindow | null

function createWindow() {
  win = new BrowserWindow({
    title: 'GridWatch',
    icon: path.join(process.env.VITE_PUBLIC!, 'icon.png'),
    width: 1200,
    height: 750,
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 12 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      sandbox: true,
    },
  })

  win.once('ready-to-show', () => win?.show())

  // Set Content Security Policy
  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const csp = VITE_DEV_SERVER_URL
      ? "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: https://api.github.com https://models.inference.ai.azure.com; img-src 'self' data:; font-src 'self' data:"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src https://api.github.com https://models.inference.ai.azure.com; img-src 'self' data:; font-src 'self' data:"
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    })
  })

  // Prevent navigation to external origins
  win.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const parsed = new URL(navigationUrl)
      const allowedHosts = VITE_DEV_SERVER_URL ? [new URL(VITE_DEV_SERVER_URL).host] : []
      if (parsed.protocol !== 'file:' && !allowedHosts.includes(parsed.host)) {
        event.preventDefault()
      }
    } catch {
      event.preventDefault()
    }
  })

  // Block new window creation; open external links in the default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
    if (process.env.GRIDWATCH_DEVTOOLS === '1') {
      win.webContents.openDevTools()
    }
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'))
  }
}

// ── Security helpers ──────────────────────────────────────────────────────────

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isValidSessionId(id: string): boolean {
  return typeof id === 'string' && SESSION_ID_PATTERN.test(id)
}

function isPathWithin(filePath: string, parentDir: string): boolean {
  const resolved = path.resolve(filePath)
  const parent = path.resolve(parentDir)
  return resolved.startsWith(parent + path.sep) || resolved === parent
}

const MAX_TRANSFER_SIZE = 1_048_576 // 1 MB

const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/

// ── IPC response cache ────────────────────────────────────────────────────────
let sessionsCache: { data: SessionData[]; timestamp: number } | null = null

// Coalesce concurrent scans. Several IPC handlers funnel into loadAllSessions
// (get-summaries on the 30s poll, get-detail on session click, get-log-tokens on the Tokens
// page). Without this, a scan that outlives the poll interval lets a second, third and fourth
// full scan start while the first is still running — each holding its own copy of the parsed
// session tree. That multiplied peak memory and was a direct contributor to the main-process
// OOM crash.
let sessionsInFlight: Promise<SessionData[]> | null = null
const CACHE_TTL = 60_000 // 60 seconds — exceeds the renderer's 30s auto-refresh so the
                         // periodic refresh is served from memory; user mutations (rename,
                         // archive, delete, tags, notes, orchestration) invalidate it eagerly.

type DailyTokens = { date: string; tokens: number; utilisation: number; source: SessionSummary['source'] }
let logTokensCache: { data: DailyTokens[]; timestamp: number } | null = null
const LOG_TOKENS_CACHE_TTL = 15_000 // 15 seconds

let mcpServersCache: { data: McpServerData[]; timestamp: number } | null = null
const MCP_CACHE_TTL = 60_000 // 60 seconds — must exceed the renderer's poll interval, or
                             // every poll is a guaranteed miss and re-scans the logs.

// Bumped on every mutation. A scan that started before the bump must not be shared with
// callers that came after it, and must not write its now-stale result into sessionsCache.
let sessionsGeneration = 0

function invalidateSessionsCache() {
  sessionsCache = null
  sessionsGeneration++
  sessionsInFlight = null
}

// ── Session gridwatch.json: serialised, atomic read-modify-write ───────────────
// All writes to a session's gridwatch.json (tags, notes, tokenStats) funnel through
// mutateSessionMeta so concurrent writers can't lose each other's updates, and writes
// are atomic (temp file + rename) so a crash can't truncate the file.

const metaWriteQueues = new Map<string, Promise<void>>()

// Claude sessions keep GridWatch metadata in the app-data folder (their transcripts are never
// written); Copilot sessions keep it beside the session as gridwatch.json.
function claudeMetaDir(): string {
  return path.join(app.getPath('userData'), 'claude-meta')
}

function sessionMetaPath(sessionId: string): string {
  if (isClaudeSession(sessionId)) return claudeMetaFile(claudeMetaDir(), sessionId)
  return path.join(os.homedir(), '.copilot', 'session-state', sessionId, 'gridwatch.json')
}

function sessionExists(sessionId: string): boolean {
  return isClaudeSession(sessionId) || fs.existsSync(path.join(os.homedir(), '.copilot', 'session-state', sessionId))
}

// Returns the parsed object, {} if missing, or null if the file exists but is unreadable/invalid.
// Async so a scan-tail burst of token-snapshot writes doesn't block the main-process event loop.
async function readSessionMeta(file: string): Promise<Record<string, unknown> | null> {
  let raw: string
  try {
    raw = await fs.promises.readFile(file, 'utf-8')
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? {} : null
  }
  try {
    const d = JSON.parse(raw)
    return d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : {}
  } catch {
    return null
  }
}

// ── Async, non-blocking file helpers ──────────────────────────────────────────
// The session scan touches thousands of files; using these keeps the Electron main
// process event loop responsive (no busy cursor / window lag during a refresh).

async function readTextMaybe(p: string): Promise<string | null> {
  try {
    return await fs.promises.readFile(p, 'utf-8')
  } catch {
    return null
  }
}

// Cheap change-detection fingerprint (size + mtime) used to skip re-parsing unchanged files.
// Returns null when the file is missing.
async function fileFingerprint(p: string): Promise<string | null> {
  try {
    const st = await fs.promises.stat(p)
    return `${st.size}:${st.mtimeMs}`
  } catch {
    return null
  }
}

// Stream a file line-by-line.
//
// IMPORTANT: never read events.jsonl with fs.readFile — a single session's log can be 80 MB+
// and the whole session-state tree exceeds 1 GB. Loading those into V8 strings (and then
// splitting them into per-line arrays) across hundreds of sessions concurrently exhausted the
// heap and crashed the main process with a V8 fatal error. Streaming keeps peak memory flat
// because only one line is resident at a time.
async function forEachLine(p: string, onLine: (line: string) => void): Promise<boolean> {
  let stream: fs.ReadStream
  try {
    stream = fs.createReadStream(p, { encoding: 'utf-8', highWaterMark: 1 << 16 })
  } catch {
    return false
  }
  try {
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
    try {
      for await (const line of rl) onLine(line)
    } finally {
      rl.close()
    }
    return true
  } catch {
    return false
  } finally {
    stream.destroy()
  }
}

// Run an async mapper over items with a bounded number of in-flight tasks. Unbounded
// Promise.all over every session meant hundreds of concurrent file reads competing for I/O
// and stacking their peak memory; a small pool is both faster and flat in memory.
const SESSION_SCAN_CONCURRENCY = 8

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = cursor++
      if (i >= items.length) return
      results[i] = await mapper(items[i])
    }
  })
  await Promise.all(workers)
  return results
}

async function atomicWriteJsonAsync(file: string, data: unknown): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
  await fs.promises.rename(tmp, file)
}

// Queue a read-modify-write for a session's gridwatch.json. The mutator receives the current
// meta object and returns the object to write, or null to skip the write entirely.
function mutateSessionMeta(
  sessionId: string,
  mutator: (meta: Record<string, unknown>) => Record<string, unknown> | null,
): Promise<void> {
  const file = sessionMetaPath(sessionId)
  const prev = metaWriteQueues.get(sessionId) ?? Promise.resolve()
  const next = prev.then(async () => {
    try {
      const existing = await readSessionMeta(file)
      if (existing === null) return // unreadable/corrupt — don't clobber
      const updated = mutator(existing)
      if (updated === null) return
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await atomicWriteJsonAsync(file, updated)
    } catch { /* ignore write failures */ }
  })
  const settled = next.catch(() => {})
  metaWriteQueues.set(sessionId, settled)
  // Drop the queue entry once this write is the last one for the session, so the map
  // doesn't grow for the lifetime of the app.
  void settled.then(() => {
    if (metaWriteQueues.get(sessionId) === settled) metaWriteQueues.delete(sessionId)
  })
  return next
}

// ── Persisted token stats (survive Copilot's ~14-day log pruning) ─────────────

interface StoredTokenStats {
  peakTokens: number
  peakUtilisation: number
  contextWindow?: number
  initialTokens?: number
  initialUtilisation?: number
  compactions?: number
}

// Read a previously-persisted token snapshot from a session's gridwatch.json object.
function parseStoredTokenStats(meta: Record<string, unknown>): StoredTokenStats | null {
  const t = meta.tokenStats
  if (!t || typeof t !== 'object') return null
  const o = t as Record<string, unknown>
  if (typeof o.peakTokens !== 'number' || o.peakTokens <= 0) return null
  return {
    peakTokens: o.peakTokens,
    peakUtilisation: typeof o.peakUtilisation === 'number' ? o.peakUtilisation : 0,
    contextWindow: typeof o.contextWindow === 'number' ? o.contextWindow : undefined,
    initialTokens: typeof o.initialTokens === 'number' ? o.initialTokens : undefined,
    initialUtilisation: typeof o.initialUtilisation === 'number' ? o.initialUtilisation : undefined,
    compactions: typeof o.compactions === 'number' ? o.compactions : undefined,
  }
}

// Persist a token snapshot, but only when the numbers actually changed (avoids churn).
// capturedAt therefore means "when these values last changed".
function persistTokenStats(sessionId: string, stats: StoredTokenStats): void {
  void mutateSessionMeta(sessionId, (meta) => {
    const prev = meta.tokenStats as Record<string, unknown> | undefined
    if (prev
      && prev.peakTokens === stats.peakTokens
      && prev.peakUtilisation === stats.peakUtilisation
      && prev.contextWindow === stats.contextWindow
      && prev.initialTokens === stats.initialTokens
      && prev.initialUtilisation === stats.initialUtilisation
      && prev.compactions === stats.compactions) {
      return null // unchanged — skip write
    }
    return { ...meta, tokenStats: { ...stats, capturedAt: new Date().toISOString() } }
  })
}

const TOKEN_SNAPSHOT_LIMIT = 20 // mirror SessionsPage PAGE_SIZE — only snapshot the first page

// ── IPC: sessions:get-all ─────────────────────────────────────────────────────

function parseTokenLine(line: string): { tokens: number; utilisation: number; window: number } | null {
  // CompactionProcessor: Utilization 24.4% (31211/128000 tokens) below threshold 80%
  const m = line.match(/Utiliz[ae]tion\s+([\d.]+)%\s+\((\d+)\/(\d+)\s+tokens\)/)
  if (!m) return null
  return {
    utilisation: parseFloat(m[1]),
    tokens: parseInt(m[2], 10),
    window: parseInt(m[3], 10),
  }
}

interface SessionTokenData {
  tokenHistory: TokenDataPoint[]
  peakTokens: number
  peakUtilisation: number
  compactions: CompactionEvent[]
  contextWindow: number
}

// ── events.jsonl token parsing (source of truth since Copilot CLI ~1.0.70) ────
//
// Copilot stopped emitting `CompactionProcessor: Utilization X% (used/total tokens)`
// log lines. Token context now lives in each session's events.jsonl, primarily as
// `session.compaction_complete.data.preCompactionTokens` — the context occupancy just
// before each compaction. This is present uniformly (verified back to Feb 2026) and is
// never pruned, unlike the process logs. The context-window denominator is no longer
// logged numerically, so it is inferred from the model (with a data-driven fallback).

// Copilot triggers a background compaction at roughly 80% context utilisation. Used as the
// fallback divisor to infer an unknown model's context window from the observed peak.
const COMPACTION_THRESHOLD = 0.8

// Context-window sizes observed across Copilot models (used to snap an inferred value).
const KNOWN_CONTEXT_WINDOWS = [128000, 168000, 200000, 272000, 922000, 1000000]

// Map a model id to its context window. Claude 4.x = 200K (verified: 162,697 ≈ 81% of 200K),
// GPT-5.x = 272K, GPT-4.x = 128K, Gemini = ~1M. Unknown models return undefined so callers
// can fall back to data-driven inference.
function contextWindowForModel(model?: string): number | undefined {
  if (!model) return undefined
  const m = model.toLowerCase()
  if (m.startsWith('claude-')) return 200000
  if (m.startsWith('gpt-5')) return 272000
  if (m.startsWith('gpt-4')) return 128000
  if (m.startsWith('gemini')) return 1000000
  return undefined
}

// Snap an inferred window size to the nearest observed context-window size.
function snapContextWindow(n: number): number {
  return KNOWN_CONTEXT_WINDOWS.reduce(
    (best, w) => (Math.abs(w - n) < Math.abs(best - n) ? w : best),
    KNOWN_CONTEXT_WINDOWS[0],
  )
}

// Extract a concise one-paragraph summary from a compaction's summaryContent block
// (prefers the <overview>…</overview> section) for display when no log-derived summary exists.
function extractOverview(summaryContent?: string): string | undefined {
  if (!summaryContent) return undefined
  const m = summaryContent.match(/<overview>\s*([\s\S]*?)\s*<\/overview>/i)
  const text = (m ? m[1] : summaryContent).replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > 240 ? `${text.slice(0, 237)}…` : text
}

interface TokenIndex {
  index: Map<string, SessionTokenData>
  oldestLogTs: number | null
  logsAvailable: boolean
}

const SESSION_ID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

// Build a reliable session-id -> token-usage index from Copilot's process logs.
//
// Each `process-<ms>-<pid>.log` records `Registering foreground session: <uuid>` /
// `Unregistering foreground session: <uuid>` lines. The utilisation/compaction lines
// themselves carry no session id, so they are attributed to whichever foreground session
// is currently registered. Lines that cannot be attributed (no active session) are skipped
// rather than guessed. This replaces the previous "closest log by timestamp" heuristic,
// which silently bound sessions to unrelated logs once Copilot pruned the originals.
async function buildTokenIndex(logDir: string): Promise<TokenIndex> {
  const index = new Map<string, SessionTokenData>()
  let oldestLogTs: number | null = null
  try {
    let files: string[]
    try {
      files = (await fs.promises.readdir(logDir)).filter((f) => f.startsWith('process-') && f.endsWith('.log'))
    } catch {
      return { index, oldestLogTs, logsAvailable: false }
    }
    if (files.length === 0) return { index, oldestLogTs, logsAvailable: false }

    const regRe = new RegExp(`Registering foreground session: (${SESSION_ID_RE})`)
    const unregRe = new RegExp(`Unregistering foreground session: (${SESSION_ID_RE})`)

    // Process logs in chronological order so multi-log sessions accumulate in order.
    const ordered = files
      .map((f) => { const m = f.match(/process-(\d+)-\d+\.log/); return m ? { f, ts: parseInt(m[1], 10) } : null })
      .filter((x): x is { f: string; ts: number } => x !== null)
      .sort((a, b) => a.ts - b.ts)

    const getEntry = (sid: string): SessionTokenData => {
      let e = index.get(sid)
      if (!e) { e = { tokenHistory: [], peakTokens: 0, peakUtilisation: 0, compactions: [], contextWindow: 0 }; index.set(sid, e) }
      return e
    }

    for (const { f, ts } of ordered) {
      if (oldestLogTs === null || ts < oldestLogTs) oldestLogTs = ts
      const content = await readTextMaybe(path.join(logDir, f))
      if (content === null) continue

      let current: string | null = null
      const pending = new Map<string, { timestamp: string; triggerUtilisation: number; forced: boolean; summary?: string }>()

      for (const line of content.split('\n')) {
        const reg = regRe.exec(line)
        if (reg) { current = reg[1]; continue }
        const unreg = unregRe.exec(line)
        if (unreg) { if (current === unreg[1]) current = null; continue }

        if (!line.includes('CompactionProcessor') && !line.includes('Utiliz') && !line.includes('Persisted checkpoint')) continue
        if (!current) continue // unattributable — skip rather than guess

        const tsMatch = line.match(/\[?([\d]{4}-[\d]{2}-[\d]{2}T[\d:.]+Z)\]?/)
        const timestamp = tsMatch ? tsMatch[1] : new Date(ts).toISOString()
        const entry = getEntry(current)

        // Token utilisation line
        const parsed = parseTokenLine(line)
        if (parsed) {
          entry.tokenHistory.push({ timestamp, tokens: parsed.tokens, utilisation: parsed.utilisation })
          // Anchor "peak" on the line with the most tokens so peakTokens, peakUtilisation and
          // contextWindow all describe one coherent moment. The window can change across
          // compactions (e.g. 168k → 200k), so tracking them independently produced an
          // inconsistent snapshot (e.g. tokens/window implying a different % than stored).
          if (parsed.tokens > entry.peakTokens) {
            entry.peakTokens = parsed.tokens
            entry.peakUtilisation = parsed.utilisation
            entry.contextWindow = parsed.window
          }
          continue
        }

        // Compaction started
        const startMatch = line.match(/Context at ([\d.]+)% utilization(\s*\(forced\))?\s*-\s*starting background compaction/)
        if (startMatch) {
          pending.set(current, { timestamp, triggerUtilisation: parseFloat(startMatch[1]), forced: !!startMatch[2] })
          continue
        }

        // Persisted checkpoint summary (between compaction start and complete)
        const checkpointMatch = line.match(/Persisted checkpoint #\d+:\s*(.+)/)
        const pend = pending.get(current)
        if (checkpointMatch && pend) { pend.summary = checkpointMatch[1].trim(); continue }

        // Compaction completed with details
        const completeMatch = line.match(/Compaction complete - replaced (\d+) messages with summary \+ (\d+) new messages, saved ~(\d+) tokens/)
        if (completeMatch) {
          entry.compactions.push({
            timestamp: pend?.timestamp ?? timestamp,
            triggerUtilisation: pend?.triggerUtilisation ?? 0,
            forced: pend?.forced ?? false,
            messagesReplaced: parseInt(completeMatch[1], 10),
            newMessages: parseInt(completeMatch[2], 10),
            tokensSaved: parseInt(completeMatch[3], 10),
            summary: pend?.summary,
          })
          pending.delete(current)
          continue
        }
      }

      // Flush any unmatched compaction starts (interrupted) to their session
      for (const [sid, p] of pending) {
        getEntry(sid).compactions.push({
          timestamp: p.timestamp,
          triggerUtilisation: p.triggerUtilisation,
          forced: p.forced,
          summary: p.summary,
        })
      }
    }

    // Chronological order within each session (ISO timestamps sort lexicographically).
    for (const entry of index.values()) {
      entry.tokenHistory.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    }

    return { index, oldestLogTs, logsAvailable: true }
  } catch {
    return { index, oldestLogTs, logsAvailable: false }
  }
}

// ── Context cost estimation helpers ───────────────────────────────────────────

async function estimateFileTokens(filePath: string): Promise<number> {
  const content = await readTextMaybe(filePath)
  return content === null ? 0 : Math.round(content.length / 4)
}

async function buildContextCost(
  projectRoot: string | undefined,
  cache?: Map<string, { items: ContextCostItem[]; totalTokens: number }>,
): Promise<{ items: ContextCostItem[]; totalTokens: number }> {
  const key = projectRoot ?? ''
  const cached = cache?.get(key)
  if (cached) return cached

  const items: ContextCostItem[] = []

  // Instruction files — check gitRoot (or cwd) for .github/copilot-instructions.md
  if (projectRoot) {
    const instructionPath = path.join(projectRoot, '.github', 'copilot-instructions.md')
    const tokens = await estimateFileTokens(instructionPath)
    if (tokens > 0) {
      items.push({ label: 'copilot-instructions.md', path: instructionPath, tokens })
    }
  }

  const totalTokens = items.reduce((sum, i) => sum + i.tokens, 0)
  const result = { items, totalTokens }
  cache?.set(key, result)
  return result
}

// ── Cached, streaming session file parsing ────────────────────────────────────
//
// A full scan touches every session's events.jsonl (>1 GB in total on an established
// machine), but almost all of those files are immutable once a session ends. Each parse
// result is therefore memoised against the file's size+mtime fingerprint, so a refresh only
// re-reads the handful of sessions that actually changed.

interface ParsedEvents {
  turnCount: number
  toolsUsed: string[]
  copilotVersion?: string
  lastUserMessage?: string
  userMessages: { content: string; model?: string; timestamp?: string }[]
  hasCodeReviewAgent: boolean
  agentTypes: string[]
  compactionSnapshots: { ts: string; pre: number; summary?: string; messages?: number }[]
  compactionModel?: string
  eventModelFallback?: string
  shutdownTokens?: number
  shutdownTokensTs?: string
  shutdownModel?: string
  baselineTokens?: number
}

interface ParsedRewind {
  rewindSnapshots: RewindSnapshot[]
  filesModified: string[]
}

interface SessionParseCacheEntry {
  eventsFp?: string | null
  events?: ParsedEvents
  rewindFp?: string | null
  rewind?: ParsedRewind
}

const sessionParseCache = new Map<string, SessionParseCacheEntry>()

const EMPTY_PARSED_EVENTS: ParsedEvents = {
  turnCount: 0,
  toolsUsed: [],
  userMessages: [],
  hasCodeReviewAgent: false,
  agentTypes: [],
  compactionSnapshots: [],
}

// Parse a session's events.jsonl in a single streaming pass, extracting only the small
// amount of data GridWatch needs. Events are never accumulated into an array — the file is
// far too large for that (see forEachLine).
async function parseEventsFile(eventsFile: string): Promise<ParsedEvents | null> {
  const result: ParsedEvents = {
    turnCount: 0,
    toolsUsed: [],
    userMessages: [],
    hasCodeReviewAgent: false,
    agentTypes: [],
    compactionSnapshots: [],
  }
  const toolsUsed = new Set<string>()
  const agentTypesUsed = new Set<string>()
  let pendingCompactionTs: string | null = null
  // events.jsonl is append-ordered, so a user message's model is the first
  // tool.execution_complete model that appears after it. Tracked incrementally instead of
  // buffering every tool event.
  let awaitingModel: { content: string; model?: string; timestamp?: string }[] = []

  const complete = await forEachLine(eventsFile, (line) => {
    if (!line) return
    if (line.includes('"agent_type":"code-review"')) result.hasCodeReviewAgent = true
    const agentMatch = line.match(/"agent_type"\s*:\s*"([^"]+)"/)
    if (agentMatch) agentTypesUsed.add(agentMatch[1])
    if (!line.includes('session.start') && !line.includes('user.message') && !line.includes('tool.execution_start') && !line.includes('tool.execution_complete') && !line.includes('session.compaction_start') && !line.includes('session.compaction_complete') && !line.includes('session.shutdown')) return

    let event: { type: string; data?: Record<string, unknown>; timestamp?: string }
    try {
      event = JSON.parse(line)
    } catch {
      return // skip malformed lines
    }

    if (event.type === 'session.start' && event.data?.copilotVersion) {
      result.copilotVersion = event.data.copilotVersion as string
    }
    if (event.type === 'user.message') {
      result.turnCount++
      const msg = (event.data?.content || event.data?.message) as string | undefined
      if (msg) {
        const um = { content: msg, timestamp: event.timestamp }
        result.userMessages.push(um)
        awaitingModel.push(um)
        // Skip system-injected skill-context blocks and empty messages when deriving the
        // title fallback — they are not genuine user prompts.
        if (msg.trim() && !msg.trimStart().startsWith('<skill-context')) {
          result.lastUserMessage = msg
        }
      }
    }
    if (event.type === 'tool.execution_start' && event.data?.toolName) {
      toolsUsed.add(event.data.toolName as string)
    }
    if (event.type === 'tool.execution_complete' && event.data?.model) {
      const model = event.data.model as string
      const ts = event.timestamp || ''
      result.eventModelFallback = model
      if (awaitingModel.length > 0) {
        const stillWaiting: typeof awaitingModel = []
        for (const um of awaitingModel) {
          if (ts > (um.timestamp || '')) um.model = model
          else stillWaiting.push(um)
        }
        awaitingModel = stillWaiting
      }
    }
    if (event.type === 'session.compaction_start') {
      pendingCompactionTs = event.timestamp || null
      const dm = event.data?.model
      if (typeof dm === 'string' && dm) result.compactionModel = dm
      if (result.baselineTokens === undefined) {
        const sys = event.data?.systemTokens
        const tools = event.data?.toolDefinitionsTokens
        if (typeof sys === 'number' && typeof tools === 'number') result.baselineTokens = sys + tools
      }
    }
    if (event.type === 'session.compaction_complete') {
      const d = event.data ?? {}
      if (typeof d.model === 'string' && d.model) result.compactionModel = d.model
      const pre = typeof d.preCompactionTokens === 'number' ? d.preCompactionTokens : 0
      if (pre > 0) {
        result.compactionSnapshots.push({
          ts: pendingCompactionTs || event.timestamp || '',
          pre,
          summary: extractOverview(typeof d.summaryContent === 'string' ? d.summaryContent : undefined),
          messages: typeof d.preCompactionMessagesLength === 'number' ? d.preCompactionMessagesLength : undefined,
        })
      }
      pendingCompactionTs = null
    }
    if (event.type === 'session.shutdown') {
      const d = event.data ?? {}
      if (typeof d.currentTokens === 'number' && d.currentTokens > 0) {
        result.shutdownTokens = d.currentTokens
        result.shutdownTokensTs = event.timestamp
      }
      if (result.baselineTokens === undefined) {
        const sys = d.systemTokens
        const tools = d.toolDefinitionsTokens
        if (typeof sys === 'number' && typeof tools === 'number') result.baselineTokens = sys + tools
      }
      const mm = d.modelMetrics
      if (mm && typeof mm === 'object') {
        const k = Object.keys(mm as Record<string, unknown>)[0]
        if (k) result.shutdownModel = k
      }
    }
  })

  // A stream error (e.g. a transient EMFILE under concurrency) leaves a partial result.
  // Returning null keeps it out of the cache so the next scan retries, rather than pinning a
  // truncated parse to a fingerprint that will never change again.
  if (!complete) return null

  result.toolsUsed = Array.from(toolsUsed)
  result.agentTypes = Array.from(agentTypesUsed)
  return result
}

function parseRewindIndex(raw: string): ParsedRewind {
  const rewindSnapshots: RewindSnapshot[] = []
  const filesModified: string[] = []
  try {
    const rewindData = JSON.parse(raw)
    if (Array.isArray(rewindData.snapshots)) {
      for (const s of rewindData.snapshots) {
        rewindSnapshots.push({
          snapshotId: s.snapshotId ?? '',
          userMessage: s.userMessage ?? '',
          timestamp: s.timestamp ?? '',
          gitBranch: s.gitBranch,
          fileCount: s.fileCount ?? 0,
        })
      }
    }
    if (rewindData.filePathMap && typeof rewindData.filePathMap === 'object') {
      filesModified.push(...Object.values<string>(rewindData.filePathMap))
    }
  } catch {
    // ignore malformed index
  }
  return { rewindSnapshots, filesModified }
}

function loadAllSessions(): Promise<SessionData[]> {
  // Return cached result if fresh enough
  if (sessionsCache && Date.now() - sessionsCache.timestamp < CACHE_TTL) {
    return Promise.resolve(sessionsCache.data)
  }
  if (sessionsInFlight) return sessionsInFlight
  const generation = sessionsGeneration
  const scan = scanAllSessions(generation).finally(() => {
    if (sessionsInFlight === scan) sessionsInFlight = null
  })
  sessionsInFlight = scan
  return scan
}

async function scanAllSessions(generation: number): Promise<SessionData[]> {
  try {
    const sessionStateDir = path.join(os.homedir(), '.copilot', 'session-state')
    const logDir = path.join(os.homedir(), '.copilot', 'logs')

    // Read once so a settings change mid-scan can't mix the two states.
    const sources = sourceSettings

    let entries: string[] = []
    if (sources.copilot) {
      try {
        entries = (await fs.promises.readdir(sessionStateDir, { withFileTypes: true }))
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
      } catch {
        // No Copilot sessions — still scan Claude Code sessions below.
      }
    }

    // Build the session-id -> token-usage index once from the process logs (skipped, with the
    // logs unread, when Copilot scanning is off).
    const tokenIndex: TokenIndex = sources.copilot
      ? await buildTokenIndex(logDir)
      : { index: new Map(), oldestLogTs: null, logsAvailable: false }

    // Memoise per-project-root context-cost reads so a repo's copilot-instructions.md is
    // read once per scan rather than once per session sharing that repo.
    const contextCostCache = new Map<string, { items: ContextCostItem[]; totalTokens: number }>()

    // Drop cache entries for sessions that no longer exist so the map can't grow unbounded.
    const liveEntries = new Set(entries)
    for (const key of sessionParseCache.keys()) {
      if (!liveEntries.has(key)) sessionParseCache.delete(key)
    }

    // Parse sessions with bounded concurrency and non-blocking, streaming I/O so the main
    // process stays responsive and peak memory stays flat regardless of session count.
    const results = await mapWithConcurrency(entries, SESSION_SCAN_CONCURRENCY, async (entry): Promise<SessionData | null> => {
      try {
        const sessionDir = path.join(sessionStateDir, entry)
        const workspaceFile = path.join(sessionDir, 'workspace.yaml')
        const yamlContent = await readTextMaybe(workspaceFile)
        if (yamlContent === null) return null

        let cacheEntry = sessionParseCache.get(entry)
        if (!cacheEntry) {
          cacheEntry = {}
          sessionParseCache.set(entry, cacheEntry)
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let workspace: any = {}
        if (jsyaml) {
          workspace = jsyaml.load(yamlContent) || {}
        } else {
          // Minimal YAML key:value parser fallback
          for (const line of yamlContent.split('\n')) {
            const m = line.match(/^(\w+):\s*(.*)$/)
            if (m) workspace[m[1]] = m[2].trim()
          }
        }

        // Parse events.jsonl (streamed, memoised on the file's size+mtime fingerprint).
        const eventsFile = path.join(sessionDir, 'events.jsonl')
        const eventsFp = await fileFingerprint(eventsFile)
        let parsedEvents: ParsedEvents
        if (eventsFp === null) {
          parsedEvents = EMPTY_PARSED_EVENTS
          cacheEntry.eventsFp = null
          cacheEntry.events = undefined
        } else if (cacheEntry.events && cacheEntry.eventsFp === eventsFp) {
          parsedEvents = cacheEntry.events
        } else {
          const fresh = await parseEventsFile(eventsFile)
          if (fresh === null) {
            // Read failed part-way — use what the previous scan had (if anything) and leave
            // the cache untouched so the next scan retries.
            parsedEvents = cacheEntry.events ?? EMPTY_PARSED_EVENTS
          } else {
            parsedEvents = fresh
            cacheEntry.eventsFp = eventsFp
            cacheEntry.events = fresh
          }
        }

        const {
          turnCount,
          toolsUsed,
          copilotVersion,
          lastUserMessage,
          userMessages,
          hasCodeReviewAgent,
          agentTypes: agentTypesUsed,
          compactionModel,
          eventModelFallback,
          shutdownTokens,
          shutdownTokensTs,
          shutdownModel,
          baselineTokens,
        } = parsedEvents
        // Copied because the token derivation below sorts it in place; the cached parse
        // result must not be mutated.
        const compactionSnapshots = [...parsedEvents.compactionSnapshots]


        // Rewind snapshots + files modified — parsed once and memoised on the index's
        // size+mtime fingerprint, so unchanged sessions skip the read and JSON.parse.
        const rewindFile = path.join(sessionDir, 'rewind-snapshots', 'index.json')
        const rewindFp = await fileFingerprint(rewindFile)
        let parsedRewind: ParsedRewind
        if (rewindFp === null) {
          parsedRewind = { rewindSnapshots: [], filesModified: [] }
          cacheEntry.rewindFp = null
          cacheEntry.rewind = undefined
        } else if (cacheEntry.rewind && cacheEntry.rewindFp === rewindFp) {
          parsedRewind = cacheEntry.rewind
        } else {
          const rewindRaw = await readTextMaybe(rewindFile)
          parsedRewind = rewindRaw === null
            ? { rewindSnapshots: [], filesModified: [] }
            : parseRewindIndex(rewindRaw)
          cacheEntry.rewindFp = rewindFp
          cacheEntry.rewind = parsedRewind
        }
        const { rewindSnapshots, filesModified } = parsedRewind

        const createdAt: string = new Date(workspace.created_at || workspace.createdAt || Date.now()).toISOString()
        let updatedAt: string = new Date(workspace.updated_at || workspace.updatedAt || createdAt).toISOString()

        // Use events.jsonl mtime if newer — workspace.yaml updated_at can be stale.
        // Reuses the mtime already captured in the fingerprint rather than re-stat'ing.
        const evtsMtimeMs = eventsFp === null ? null : Number(eventsFp.split(':')[1])
        if (evtsMtimeMs !== null && Number.isFinite(evtsMtimeMs) && evtsMtimeMs > new Date(updatedAt).getTime()) {
          updatedAt = new Date(evtsMtimeMs).toISOString()
        }

        // Token usage resolution tiers:
        //   1. Legacy process-log Utilization history (richest — full per-request samples),
        //      only present for sessions still within the pre-1.0.70 log window.
        //   2. events.jsonl snapshots (uniform, un-pruned — the current source of truth since
        //      Copilot stopped emitting Utilization log lines): startup baseline (initial),
        //      compaction preCompaction peaks, and session.shutdown final occupancy.
        //   3. Persisted gridwatch.json snapshot (survives log pruning for legacy sessions).
        //   4. None.
        const sessionId: string = workspace.id || entry
        const metaRaw = await readTextMaybe(path.join(sessionDir, 'gridwatch.json'))
        let sessionMeta: Record<string, unknown> = {}
        if (metaRaw !== null) {
          try {
            const parsed = JSON.parse(metaRaw)
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              sessionMeta = parsed as Record<string, unknown>
            }
          } catch {
            // unreadable/corrupt — treat as empty, don't fail the session
          }
        }
        const tokenData = tokenIndex.index.get(sessionId)
        const storedStats = parseStoredTokenStats(sessionMeta)

        // Derive token stats from events.jsonl snapshots (tier 2).
        compactionSnapshots.sort((a, b) => a.ts.localeCompare(b.ts))
        const compactionPeak = compactionSnapshots.reduce((m, c) => Math.max(m, c.pre), 0)
        // Peak context occupancy = the highest snapshot we have. Context grows until compaction
        // (a local peak) then resets; a session that never compacts peaks at shutdown.
        const eventPeakTokens = Math.max(compactionPeak, shutdownTokens ?? 0)
        // Infer the context window from the model. The /0.8 fallback may only use a compaction
        // peak (which sits at the ~80% threshold); a shutdown occupancy can be at any level.
        const eventWindow = contextWindowForModel(compactionModel || shutdownModel || eventModelFallback)
          ?? (compactionPeak > 0 ? snapContextWindow(Math.round(compactionPeak / COMPACTION_THRESHOLD)) : undefined)
        const eventUtil = (tok: number): number => (eventWindow ? (tok / eventWindow) * 100 : 0)
        // Assemble a coarse timeline from the snapshots we have: startup baseline → each
        // compaction peak → final shutdown occupancy.
        const eventTokenHistory: TokenDataPoint[] = []
        if (baselineTokens !== undefined) {
          eventTokenHistory.push({ timestamp: createdAt, tokens: baselineTokens, utilisation: eventUtil(baselineTokens) })
        }
        for (const c of compactionSnapshots) {
          eventTokenHistory.push({ timestamp: c.ts, tokens: c.pre, utilisation: eventUtil(c.pre) })
        }
        if (shutdownTokens !== undefined) {
          eventTokenHistory.push({ timestamp: shutdownTokensTs || updatedAt, tokens: shutdownTokens, utilisation: eventUtil(shutdownTokens) })
        }
        eventTokenHistory.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        const eventCompactions: CompactionEvent[] = compactionSnapshots.map((c) => ({
          timestamp: c.ts,
          triggerUtilisation: eventUtil(c.pre),
          forced: false,
          messagesReplaced: c.messages,
          summary: c.summary,
        }))
        // Initial = startup baseline (system + tool-definition tokens); fall back to the first
        // point in the assembled history if the baseline snapshot is unavailable.
        const eventInitialTokens = baselineTokens ?? eventTokenHistory[0]?.tokens

        let tokenHistory: TokenDataPoint[]
        let peakTokens: number
        let peakUtilisation: number
        let compactions: CompactionEvent[]
        let contextWindow: number | undefined
        let initialTokens: number | undefined
        let initialUtilisation: number | undefined
        let tokenStatsCached = false

        if (tokenData && tokenData.tokenHistory.length > 0) {
          // Tier 1: legacy process-log Utilization history (full per-request samples).
          tokenHistory = tokenData.tokenHistory
          peakTokens = tokenData.peakTokens
          peakUtilisation = tokenData.peakUtilisation
          compactions = tokenData.compactions
          contextWindow = tokenData.contextWindow || undefined
          initialTokens = tokenData.tokenHistory[0]?.tokens
          initialUtilisation = tokenData.tokenHistory[0]?.utilisation
        } else if (eventPeakTokens > 0) {
          // Tier 2: events.jsonl snapshots (baseline + compactions + shutdown).
          tokenHistory = eventTokenHistory
          peakTokens = eventPeakTokens
          peakUtilisation = eventUtil(eventPeakTokens)
          contextWindow = eventWindow
          initialTokens = eventInitialTokens
          initialUtilisation = eventInitialTokens !== undefined ? eventUtil(eventInitialTokens) : undefined
          // Prefer log-derived compactions (they carry tokensSaved/forced/newMessages); fall
          // back to event-derived compactions once the process log has been pruned.
          compactions = tokenData && tokenData.compactions.length > 0 ? tokenData.compactions : eventCompactions
        } else if (storedStats) {
          // Tier 3: persisted snapshot (summary only — no per-sample history)
          tokenHistory = []
          peakTokens = storedStats.peakTokens
          peakUtilisation = storedStats.peakUtilisation
          compactions = []
          contextWindow = storedStats.contextWindow
          initialTokens = storedStats.initialTokens
          initialUtilisation = storedStats.initialUtilisation
          tokenStatsCached = true
        } else {
          tokenHistory = []
          peakTokens = 0
          peakUtilisation = 0
          compactions = []
        }

        // High-confidence "pruned" detection: logs exist, this session has no live log data,
        // no events.jsonl token snapshot, and no saved snapshot, and it predates the oldest
        // surviving log (~2-week rotation).
        const tokenLogPruned = (!tokenData || tokenData.tokenHistory.length === 0)
          && eventPeakTokens === 0
          && !storedStats
          && tokenIndex.logsAvailable
          && tokenIndex.oldestLogTs !== null
          && new Date(createdAt).getTime() < tokenIndex.oldestLogTs


        // Attach checkpoint markdown content to compaction events
        const checkpointsDir = path.join(sessionDir, 'checkpoints')
        if (compactions.length > 0) {
          let cpFiles: string[] = []
          try {
            cpFiles = (await fs.promises.readdir(checkpointsDir))
              .filter(f => f.endsWith('.md') && f !== 'index.md')
              .sort()
          } catch { /* ignore missing/unreadable checkpoints dir */ }
          for (let ci = 0; ci < compactions.length && ci < cpFiles.length; ci++) {
            const content = await readTextMaybe(path.join(checkpointsDir, cpFiles[ci]))
            if (content !== null) compactions[ci].checkpointContent = content
          }
        }

        // Detect research sessions
        const firstUserMsg = userMessages[0]?.content ?? ''
        const isResearch = firstUserMsg.startsWith('Researching: ')

        // Detect review sessions (code-review agent used)
        const isReview = hasCodeReviewAgent

        let researchReports: string[] = []
        try {
          const researchDir = path.join(sessionDir, 'research')
          researchReports = (await fs.promises.readdir(researchDir))
            .filter((f) => f.endsWith('.md'))
            .sort()
            .map((f) => path.join(researchDir, f))
        } catch { /* no research dir */ }

        return {
          id: workspace.id || entry,
          source: 'copilot',
          cwd: workspace.cwd || '',
          gitRoot: workspace.git_root || undefined,
          repository: workspace.repository || undefined,
          branch: workspace.branch || undefined,
          // Prefer GridWatch's own summary (legacy renames); fall back to Copilot's
          // session `name` so renames that Copilot persisted are still honoured.
          summary: workspace.summary || workspace.name || undefined,
          summaryCount: parseInt(workspace.summary_count || workspace.summaryCount || '0', 10) || 0,
          createdAt,
          updatedAt,
          turnCount,
          toolsUsed: Array.from(toolsUsed),
          copilotVersion,
          lastUserMessage,
          userMessages,
          tags: Array.isArray(sessionMeta.tags) ? (sessionMeta.tags as string[]) : [],
          notes: typeof sessionMeta.notes === 'string' ? sessionMeta.notes : '',
          pinned: sessionMeta.pinned === true,
          rewindSnapshots,
          filesModified,
          peakTokens,
          peakUtilisation,
          contextWindow,
          initialTokens,
          initialUtilisation,
          tokenLogPruned,
          tokenStatsCached,
          tokenHistory,
          compactions,
          isResearch,
          isReview,
          agentTypes: Array.from(agentTypesUsed),
          autoTags: [],
          userMessageCount: userMessages.length,
          researchReportCount: researchReports.length,
          researchReports,
          contextCost: await buildContextCost(
            workspace.git_root || workspace.cwd || undefined,
            contextCostCache,
          ),
        }
      } catch {
        return null
      }
    })

    const sessions = results.filter((s): s is SessionData => s !== null)
    if (sources.claude) sessions.push(...await scanClaudeSessions())

    // Apply directory-based auto-tag rules (derived, non-destructive).
    // Rules are read once per load and matched against each session's gitRoot ?? cwd.
    const autoTagRules = readAutoTagRules()
    if (autoTagRules.length > 0) {
      for (const s of sessions) {
        const dir = s.gitRoot || s.cwd
        if (!dir) continue
        const matched = new Set<string>()
        for (const rule of autoTagRules) {
          if (dirMatchesRule(dir, rule.path)) {
            for (const t of rule.tags) matched.add(t)
          }
        }
        // Exclude any tag already present manually so a tag never appears twice
        s.autoTags = Array.from(matched).filter((t) => !s.tags.includes(t))
      }
    }

    sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())

    // Persist token snapshots for the first page (most-recently-updated) sessions that have
    // resolved token data, so the numbers survive Copilot's log pruning. Snapshots that were
    // themselves loaded from a saved snapshot are skipped (no new information). Writes are
    // skipped when unchanged, serialised per session, and atomic — see persistTokenStats.
    for (let i = 0; i < Math.min(TOKEN_SNAPSHOT_LIMIT, sessions.length); i++) {
      const s = sessions[i]
      if (s.source !== 'copilot' || s.peakTokens <= 0 || s.tokenStatsCached) continue
      persistTokenStats(s.id, {
        peakTokens: s.peakTokens,
        peakUtilisation: s.peakUtilisation,
        contextWindow: s.contextWindow,
        initialTokens: s.initialTokens,
        initialUtilisation: s.initialUtilisation,
        compactions: s.compactions.length,
      })
    }

    // Only cache if nothing was mutated while this scan was running — otherwise we would
    // re-publish a pre-mutation snapshot with a fresh timestamp and hide the change for a
    // full cache TTL.
    if (generation === sessionsGeneration) {
      sessionsCache = { data: sessions, timestamp: Date.now() }
    }
    return sessions
  } catch {
    return []
  }
}

// ── Claude Code sessions (read-only) ──────────────────────────────────────────
// Parsed from ~/.claude/projects/<encoded-cwd>/<id>.jsonl, memoised on each transcript's
// size+mtime fingerprint like the Copilot events.jsonl parse. GridWatch never writes to
// these files, and tags/notes/pins/renames/archive/delete are not offered for them.

const claudeParseCache = new Map<string, { fp: string; parsed: ParsedClaudeSession }>()
// Session id -> transcript path, used to reveal a Claude session in the file manager.
const claudeTranscriptPaths = new Map<string, string>()

function isClaudeSession(sessionId: string): boolean {
  return claudeTranscriptPaths.has(sessionId)
}

// Archive or delete a Claude session's files. Refused while Claude Code reports the session
// as running, or if its transcript changed in the last minute (it may be mid-write).
const CLAUDE_RECENT_WRITE_MS = 60_000

async function claudeSessionFileAction(sessionId: string, action: 'archive' | 'delete'): Promise<{ ok: boolean; error?: string }> {
  const transcript = claudeTranscriptPaths.get(sessionId)
  if (!transcript) return { ok: false, error: 'Session not found' }
  const live = await liveClaudeSessionIds(path.join(claudeConfigDir(), 'sessions'), isPidAlive)
  const fp = await fileFingerprint(transcript)
  const mtimeMs = fp ? Number(fp.split(':')[1]) : NaN
  if (live.has(sessionId) || (Number.isFinite(mtimeMs) && Date.now() - mtimeMs < CLAUDE_RECENT_WRITE_MS)) {
    return { ok: false, error: 'Session is still running in Claude Code' }
  }
  const metaFile = sessionMetaPath(sessionId)
  const result = action === 'archive'
    ? await archiveClaudeSession(transcript, claudeProjectsDir(), path.join(claudeConfigDir(), 'projects-archived'))
    : await deleteClaudeSession(transcript)
  if (result.ok) {
    await fs.promises.rm(metaFile, { force: true }).catch(() => {})
    claudeTranscriptPaths.delete(sessionId)
  }
  return result
}

// Subagent usage is only needed in the detail view, so it is parsed on demand and memoised on
// the subagent files' names + size/mtime fingerprints.
const claudeSubagentCache = new Map<string, { key: string; data: SubagentUsage[] }>()

async function loadClaudeSubagents(sessionId: string): Promise<SubagentUsage[]> {
  const transcript = claudeTranscriptPaths.get(sessionId)
  if (!transcript) return []
  const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')
  let names: string[] = []
  try { names = (await fs.promises.readdir(dir)).sort() } catch { /* none */ }
  const key = (await Promise.all(names.map(async (n) => `${n}=${await fileFingerprint(path.join(dir, n))}`))).join('|')
  const cached = claudeSubagentCache.get(sessionId)
  if (cached && cached.key === key) return cached.data
  const data = names.length ? await parseClaudeSubagents(transcript, forEachLine) : []
  claudeSubagentCache.set(sessionId, { key, data })
  return data
}

// ── IPC: Settings → Claude Code ───────────────────────────────────────────────

ipcMain.handle('claude:get-settings', async (): Promise<ClaudeSettingsInfo> => {
  const dir = claudeConfigDir()
  const exists = async (p: string) => fs.promises.stat(p).then(() => true, () => false)
  const claudeSessions = (await loadAllSessions()).filter((s) => s.source === 'claude')
  const settings = await readClaudeCodeSettings(dir, os.homedir())
  return {
    dir,
    dirSource: claudeConfigDirSource(),
    dirExists: await exists(dir),
    sessionCount: claudeSessions.length,
    // Sessions are sorted newest first, so this is the most recently used Claude Code version.
    version: claudeSessions.find((s) => s.claudeVersion)?.claudeVersion,
    settingsFound: settings.found,
    model: settings.model,
    permissionMode: settings.permissionMode,
    additionalDirectories: await Promise.all(settings.additionalDirectories.map(async (p) => ({ path: p, exists: await exists(p) }))),
    metaDir: claudeMetaDir(),
    metaCount: await countClaudeMetaFiles(claudeMetaDir()),
  }
})

// Clears only GridWatch's own <uuid>.json files in claude-meta/; never Claude Code's files.
ipcMain.handle('claude:clear-meta', async (): Promise<{ ok: boolean; removed?: number; error?: string }> => {
  try {
    const { removed } = await clearClaudeMetaFiles(claudeMetaDir())
    invalidateSessionsCache()
    return { ok: true, removed }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

// Links the bundled, read-only gridwatch-claude launcher into ~/.local/bin, the way VS Code
// installs `code`. Never replaces a file or link that isn't GridWatch's own.
ipcMain.handle('claude:install-cli', async (): Promise<{ ok: boolean; path?: string; error?: string }> => {
  if (process.platform !== 'darwin') return { ok: false, error: 'The command line tool is macOS only.' }
  if (!app.isPackaged) return { ok: false, error: 'Install it from the packaged app. In development run: ELECTRON_RUN_AS_NODE=1 npx electron dist-electron/cli.js' }
  const target = path.join(process.resourcesPath, 'bin', 'gridwatch-claude')
  const binDir = path.join(os.homedir(), '.local', 'bin')
  const link = path.join(binDir, 'gridwatch-claude')
  try {
    const existing = await fs.promises.lstat(link).catch(() => null)
    if (existing) {
      const ours = existing.isSymbolicLink() && (await fs.promises.readlink(link)).endsWith(path.join('bin', 'gridwatch-claude'))
      if (!ours) return { ok: false, error: `${link} already exists and isn't GridWatch's. Remove it, then try again.` }
      await fs.promises.unlink(link)
    }
    await fs.promises.mkdir(binDir, { recursive: true })
    await fs.promises.symlink(target, link)
    return { ok: true, path: link }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('claude:set-dir', async (_e, dir: unknown): Promise<{ ok: boolean; error?: string }> => {
  let value: string | null = null
  if (dir !== null) {
    const v = await validateClaudeDir(dir)
    if (!v.ok) return { ok: false, error: v.error }
    value = v.dir
  }
  try {
    await fs.promises.mkdir(path.dirname(claudeSettingsPath), { recursive: true })
    await atomicWriteJsonAsync(claudeSettingsPath, value ? { claudeDir: value } : {})
  } catch (err) {
    return { ok: false, error: `Could not save the setting: ${(err as Error).message}` }
  }
  setClaudeConfigDirOverride(value)
  // Everything cached about Claude sessions came from the old folder.
  claudeParseCache.clear()
  claudeSubagentCache.clear()
  claudeTranscriptPaths.clear()
  invalidateSessionsCache()
  return { ok: true }
})

// ── IPC: Claude Code agent definitions (read-only) ────────────────────────────
// The renderer only ever sees opaque ids; this map, rebuilt on each listing, is the only way
// claude:get-agent-file resolves a file.
const claudeAgentFiles = new Map<string, string>()

ipcMain.handle('claude:get-agents', async (): Promise<ClaudeAgentDef[]> => {
  try {
    const claudeDir = claudeConfigDir()
    const agents = await listClaudeAgents({ claudeDir, projectRoots: await claudeProjectRoots(), plugins: await claudePluginRoots(claudeDir) })
    claudeAgentFiles.clear()
    return agents.map(({ filePath, ...def }) => {
      claudeAgentFiles.set(def.id, filePath)
      return def
    })
  } catch {
    return []
  }
})

ipcMain.handle('claude:get-agent-file', async (_e, id: unknown): Promise<string | null> => {
  const file = typeof id === 'string' ? claudeAgentFiles.get(id) : undefined
  return file ? readTextMaybe(file) : null
})

/** Project roots of every scanned Claude session (for project-level agents, skills, MCP). */
async function claudeProjectRoots(): Promise<string[]> {
  return (await loadAllSessions())
    .filter((s) => s.source === 'claude')
    .map((s) => s.gitRoot || s.cwd)
    .filter((r): r is string => !!r)
}

// ── IPC: Claude Code MCP servers (read-only; never started) ───────────────────
ipcMain.handle('claude:get-mcp-servers', async (): Promise<ClaudeMcpServer[]> => {
  try {
    const claudeDir = claudeConfigDir()
    return await listClaudeMcpServers({
      claudeJsonPath: claudeJsonPath(claudeDir, os.homedir()),
      projectRoots: await claudeProjectRoots(),
      plugins: await claudePluginRoots(claudeDir),
    })
  } catch {
    return []
  }
})

// ── IPC: Claude Code skills (read-only) ───────────────────────────────────────
const claudeSkillDirs = new Map<string, { dirPath: string; files: { name: string }[] }>()

ipcMain.handle('claude:get-skills', async (): Promise<ClaudeSkillDef[]> => {
  try {
    const claudeDir = claudeConfigDir()
    const skills = await listClaudeSkills({ claudeDir, projectRoots: await claudeProjectRoots(), plugins: await claudePluginRoots(claudeDir) })
    claudeSkillDirs.clear()
    return skills.map(({ dirPath, ...def }) => {
      claudeSkillDirs.set(def.id, { dirPath, files: def.files })
      return def
    })
  } catch {
    return []
  }
})

ipcMain.handle('claude:get-skill-file', async (_e, id: unknown, rel: unknown): Promise<string | null> => {
  const skill = typeof id === 'string' ? claudeSkillDirs.get(id) : undefined
  const file = skill ? resolveSkillFile(skill.dirPath, skill.files, rel) : null
  return file ? readTextMaybe(file) : null
})

// The desktop app's message cache forgets older messages, so GridWatch keeps its own copy.
// It is re-read only when the cache's files change, and one recording runs at a time.
let desktopCacheFp: string | null = null
let desktopRecording: Promise<void> | null = null
const desktopSeen = new Map<string, number>()
/** claude.ai project titles by channel id, for naming project-spawned sessions. */
let desktopProjects = new Map<string, string>()

function readDesktopInWorker(): Promise<{ messages: DesktopMessage[]; projects: DesktopProject[] }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'claude-desktop-worker.js'))
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) => { if (code !== 0) reject(new Error(`desktop worker exited with code ${code}`)) })
  })
}

function recordDesktopMessages(): void {
  if (desktopRecording) return
  desktopRecording = (async () => {
    const [cacheFp, storageFp] = await Promise.all([levelDbFingerprint(claudeDesktopCacheDir()), levelDbFingerprint(claudeDesktopLocalStorageDir())])
    // No desktop app (or never signed in): nothing to read, and nothing to say.
    if (cacheFp === null && storageFp === null) return
    const fp = `${cacheFp}#${storageFp}`
    if (fp === desktopCacheFp) return
    const { messages, projects } = await readDesktopInWorker()
    await recordMessages(desktopRecordFile(app.getPath('userData')), messages, desktopSeen)
    const titles = new Map(projects.map((p) => [p.id, p.title]))
    const renamed = titles.size !== desktopProjects.size || [...titles].some(([id, t]) => desktopProjects.get(id) !== t)
    desktopProjects = titles
    desktopCacheFp = fp
    if (renamed) invalidateSessionsCache()
  })()
    .catch((err) => console.error('[claude-desktop] recording failed:', err))
    .finally(() => { desktopRecording = null })
}

async function scanClaudeSessions(): Promise<SessionData[]> {
  recordDesktopMessages()
  const [transcripts, desktopSessions] = await Promise.all([listClaudeTranscripts(), readDesktopSessions()])
  const desktopByTranscript = new Map(desktopSessions.map((d) => [d.cliSessionId, d]))
  // CLAUDE.md files and project memory are shared by every session in a project, so read them
  // once per (cwd, project folder) per scan.
  const contextCostCache = new Map<string, Promise<{ items: ContextCostItem[]; totalTokens: number }>>()
  const claudeContextCost = (cwd: string, transcript: string) => {
    const key = `${cwd}|${path.dirname(transcript)}`
    let p = contextCostCache.get(key)
    if (!p) {
      p = claudeContextFiles({ claudeDir: claudeConfigDir(), cwd, transcriptPath: transcript }).then((files) => {
        const items = files.map((f) => ({ label: f.label, path: f.path, tokens: Math.round(f.chars / 4) }))
        return { items, totalTokens: items.reduce((t, i) => t + i.tokens, 0) }
      })
      contextCostCache.set(key, p)
    }
    return p
  }
  const live = new Set(transcripts.map((t) => t.id))
  for (const key of claudeParseCache.keys()) if (!live.has(key)) claudeParseCache.delete(key)
  for (const key of claudeSubagentCache.keys()) if (!live.has(key)) claudeSubagentCache.delete(key)
  claudeTranscriptPaths.clear()
  for (const t of transcripts) claudeTranscriptPaths.set(t.id, t.file)

  const results = await mapWithConcurrency(transcripts, SESSION_SCAN_CONCURRENCY, async ({ id, file }): Promise<SessionData | null> => {
    try {
      const fp = await fileFingerprint(file)
      if (fp === null) return null
      let parsed: ParsedClaudeSession
      const cached = claudeParseCache.get(id)
      if (cached && cached.fp === fp) {
        parsed = cached.parsed
      } else {
        const fresh = await parseClaudeTranscript(file, id, forEachLine)
        if (fresh === null) {
          if (!cached) return null
          parsed = cached.parsed
        } else {
          parsed = fresh
          claudeParseCache.set(id, { fp, parsed })
        }
      }
      // Transcripts holding only metadata (e.g. an aborted start) aren't worth listing.
      if (parsed.userMessages.length === 0 && parsed.peakTokens === 0) return null

      const mtimeMs = Number(fp.split(':')[1])
      const createdAt = new Date(parsed.createdAt || mtimeMs).toISOString()
      let updatedAt = new Date(parsed.updatedAt || createdAt).toISOString()
      if (Number.isFinite(mtimeMs) && mtimeMs > new Date(updatedAt).getTime()) updatedAt = new Date(mtimeMs).toISOString()
      const window = parsed.contextWindow
      const util = (n: number): number => (window ? (n / window) * 100 : 0)
      const lastGenuine = [...parsed.userMessages].reverse().find((m) => m.content.trim())?.content
      let metaRaw: unknown = null
      const metaText = await readTextMaybe(sessionMetaPath(id))
      if (metaText !== null) { try { metaRaw = JSON.parse(metaText) } catch { /* corrupt: treat as empty */ } }
      const meta = parseClaudeMeta(metaRaw)
      const desktop = desktopByTranscript.get(id)

      return {
        id,
        source: 'claude',
        desktop: desktop && (desktop.fromProject ? 'project' : 'chat'),
        cwd: parsed.cwd,
        branch: parsed.branch,
        summary: meta.title ?? parsed.title ?? desktop?.title
          ?? (desktop && parsed.userMessages[0] ? projectSessionTitle(parsed.userMessages[0].content, desktopProjects) : undefined),
        summaryCount: 0,
        createdAt,
        updatedAt,
        turnCount: parsed.userMessages.length,
        toolsUsed: parsed.toolsUsed,
        claudeVersion: parsed.claudeVersion,
        lastUserMessage: parsed.lastPrompt || lastGenuine,
        userMessages: parsed.userMessages,
        tags: meta.tags,
        autoTags: [],
        notes: meta.notes,
        pinned: meta.pinned,
        rewindSnapshots: [],
        filesModified: parsed.filesModified,
        peakTokens: parsed.peakTokens,
        peakUtilisation: util(parsed.peakTokens),
        contextWindow: window,
        contextWindowEstimated: parsed.contextWindowEstimated,
        cost: parsed.cost,
        initialTokens: parsed.initialTokens,
        initialUtilisation: parsed.initialTokens !== undefined ? util(parsed.initialTokens) : undefined,
        tokenLogPruned: false,
        tokenStatsCached: false,
        // Copies: callers (e.g. checkpoint attachment) must not mutate the cached parse.
        tokenHistory: parsed.tokenHistory,
        compactions: parsed.compactions.map((c) => ({ ...c })),
        isResearch: false,
        isReview: parsed.agentTypes.some((a) => /review/i.test(a)),
        agentTypes: parsed.agentTypes,
        userMessageCount: parsed.userMessages.length,
        researchReportCount: 0,
        researchReports: [],
        contextCost: await claudeContextCost(parsed.cwd, file),
      }
    } catch {
      return null
    }
  })
  return results.filter((s): s is SessionData => s !== null)
}

ipcMain.handle('sessions:get-all', async (): Promise<SessionData[]> => loadAllSessions())

// ── IPC: sessions:get-summaries ───────────────────────────────────────────────
// Lightweight endpoint that strips expensive detail fields from the cached data.
// The renderer uses this for the 30-second auto-refresh cycle instead of get-all.

function toSummary(s: SessionData): SessionSummary {
  return {
    id: s.id,
    source: s.source,
    desktop: s.desktop,
    cwd: s.cwd,
    gitRoot: s.gitRoot,
    repository: s.repository,
    branch: s.branch,
    summary: s.summary,
    summaryCount: s.summaryCount,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    turnCount: s.turnCount,
    toolsUsed: s.toolsUsed,
    copilotVersion: s.copilotVersion,
    claudeVersion: s.claudeVersion,
    lastUserMessage: s.lastUserMessage,
    tags: s.tags,
    autoTags: s.autoTags,
    notes: s.notes,
    pinned: s.pinned,
    peakTokens: s.peakTokens,
    peakUtilisation: s.peakUtilisation,
    contextWindow: s.contextWindow,
    contextWindowEstimated: s.contextWindowEstimated,
    cost: s.cost,
    initialTokens: s.initialTokens,
    initialUtilisation: s.initialUtilisation,
    tokenLogPruned: s.tokenLogPruned,
    tokenStatsCached: s.tokenStatsCached,
    isResearch: s.isResearch,
    isReview: s.isReview,
    agentTypes: s.agentTypes,
    userMessageCount: s.userMessageCount,
    researchReportCount: s.researchReportCount,
  }
}

ipcMain.handle('sessions:get-summaries', async (): Promise<SessionSummary[]> => {
  const sessions = await loadAllSessions()
  return sessions.map(toSummary)
})

// ── IPC: sessions:get-detail ──────────────────────────────────────────────────
// Returns expensive detail fields for a single session, sourced from the cache.

ipcMain.handle('sessions:get-detail', async (_event, sessionId: string): Promise<SessionDetail | null> => {
  if (!isValidSessionId(sessionId)) return null
  const sessions = await loadAllSessions()
  const session = sessions.find(s => s.id === sessionId)
  if (!session) return null
  return {
    userMessages: session.userMessages,
    tokenHistory: session.tokenHistory,
    compactions: session.compactions,
    rewindSnapshots: session.rewindSnapshots,
    filesModified: session.filesModified,
    researchReports: session.researchReports,
    contextCost: session.contextCost,
    subagents: session.source === 'claude' ? await loadClaudeSubagents(sessionId) : undefined,
  }
})

ipcMain.handle(
  'sessions:get-log-tokens',
  async (): Promise<DailyTokens[]> => {
    if (logTokensCache && Date.now() - logTokensCache.timestamp < LOG_TOKENS_CACHE_TTL) {
      return logTokensCache.data
    }
    try {
      // Aggregate the peak tokens/utilisation per calendar day and source across all sessions. Token
      // history is sourced from events.jsonl compaction snapshots (or legacy log samples) via
      // loadAllSessions, so this survives Copilot's process-log pruning and stays consistent
      // with the per-session numbers shown elsewhere.
      const sessions = await loadAllSessions()
      const map = new Map<string, DailyTokens>()
      let source: DailyTokens['source'] = 'copilot'

      const consider = (date: string, tokens: number, utilisation: number): void => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || tokens <= 0) return
        const key = `${date}|${source}`
        const existing = map.get(key)
        if (!existing || tokens > existing.tokens) map.set(key, { date, tokens, utilisation, source })
      }

      for (const s of sessions) {
        source = s.source
        const history = s.tokenHistory ?? []
        if (history.length > 0) {
          for (const p of history) consider((p.timestamp || '').slice(0, 10), p.tokens, p.utilisation)
        } else if (s.peakTokens > 0) {
          // Snapshot-only sessions (no per-sample history): attribute the peak to the last active day.
          consider((s.updatedAt || '').slice(0, 10), s.peakTokens, s.peakUtilisation)
        }
      }

      // The renderer re-aggregates by date after applying its source filter.
      const results = Array.from(map.values())
        .sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source))
      logTokensCache = { data: results, timestamp: Date.now() }
      return results
    } catch {
      return []
    }
  },
)

// ── Window lifecycle ──────────────────────────────────────────────────────────

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

app.on('activate', () => {
  if (app.isReady() && BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

// ── IPC: sessions:rename ──────────────────────────────────────────────────────

ipcMain.handle('sessions:rename', async (_event, sessionId: string, newSummary: string): Promise<boolean> => {
  invalidateSessionsCache()
  try {
    if (!isValidSessionId(sessionId)) return false
    if (isClaudeSession(sessionId)) {
      // Stored as a GridWatch title; the Claude transcript is never modified.
      const title = typeof newSummary === 'string' ? newSummary.replace(/[\r\n]+/g, ' ').trim() : ''
      if (!title || title.length > 1000) return false
      await mutateSessionMeta(sessionId, (meta) => ({ ...meta, title }))
      return true
    }
    const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
    const yamlPath = path.join(sessionDir, 'workspace.yaml')
    if (!fs.existsSync(yamlPath)) return false

    // Sanitise newlines to prevent YAML key injection
    const safeSummary = newSummary.replace(/[\r\n]+/g, ' ').trim()
    if (!safeSummary || safeSummary.length > 1000) return false

    const raw = fs.readFileSync(yamlPath, 'utf-8')

    // Write/update a YAML scalar field, quoting the value (JSON encoding is valid
    // YAML flow scalar) so colons/quotes in the title can't break the document.
    const setField = (text: string, key: string, value: string): string => {
      const re = new RegExp(`^${key}:.*$`, 'm')
      if (re.test(text)) return text.replace(re, `${key}: ${value}`)
      return text.trimEnd() + `\n${key}: ${value}\n`
    }

    let updated = raw
    // `name` + `user_named: true` mirror Copilot CLI's own user-rename mechanism so
    // the rename survives Copilot rewriting workspace.yaml on later activity.
    updated = setField(updated, 'name', JSON.stringify(safeSummary))
    updated = setField(updated, 'user_named', 'true')
    // Keep `summary` in sync for backward-compatible reads.
    updated = setField(updated, 'summary', JSON.stringify(safeSummary))
    fs.writeFileSync(yamlPath, updated, 'utf-8')
    return true
  } catch {
    return false
  }
})

// ── IPC: sessions:archive ─────────────────────────────────────────────────────

ipcMain.handle('sessions:archive', async (_event, sessionId: string): Promise<{ ok: boolean; error?: string }> => {
  invalidateSessionsCache()
  try {
    if (!isValidSessionId(sessionId)) return { ok: false, error: 'Invalid session ID' }
    if (isClaudeSession(sessionId)) return claudeSessionFileAction(sessionId, 'archive')
    const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
    if (!fs.existsSync(sessionDir)) return { ok: false, error: 'Session not found' }

    // Guard: refuse if session was active within last 2 minutes
    const yamlPath = path.join(sessionDir, 'workspace.yaml')
    if (fs.existsSync(yamlPath)) {
      const raw = fs.readFileSync(yamlPath, 'utf-8')
      const match = raw.match(/updated_at:\s*(.+)/)
      if (match) {
        const updatedAt = new Date(match[1].trim()).getTime()
        if (Date.now() - updatedAt < 2 * 60 * 1000) {
          return { ok: false, error: 'Cannot archive an active session' }
        }
      }
    }

    const archiveDir = path.join(os.homedir(), '.copilot', 'session-state-archived')
    if (!fs.existsSync(archiveDir)) fs.mkdirSync(archiveDir, { recursive: true })

    const dest = path.join(archiveDir, sessionId)
    fs.renameSync(sessionDir, dest)
    return { ok: true }
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : 'Unknown error' }
  }
})

// ── IPC: sessions:delete ──────────────────────────────────────────────────────

ipcMain.handle('sessions:delete', async (_event, sessionId: string): Promise<{ ok: boolean; error?: string }> => {
  invalidateSessionsCache()
  try {
    if (!isValidSessionId(sessionId)) return { ok: false, error: 'Invalid session ID' }
    if (isClaudeSession(sessionId)) return claudeSessionFileAction(sessionId, 'delete')
    const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
    if (!fs.existsSync(sessionDir)) return { ok: false, error: 'Session not found' }

    // Guard: refuse if session was active within last 2 minutes
    const yamlPath = path.join(sessionDir, 'workspace.yaml')
    if (fs.existsSync(yamlPath)) {
      const raw = fs.readFileSync(yamlPath, 'utf-8')
      const match = raw.match(/updated_at:\s*(.+)/)
      if (match) {
        const updatedAt = new Date(match[1].trim()).getTime()
        if (Date.now() - updatedAt < 2 * 60 * 1000) {
          return { ok: false, error: 'Cannot delete an active session' }
        }
      }
    }

    fs.rmSync(sessionDir, { recursive: true, force: true })
    return { ok: true }
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : 'Unknown error' }
  }
})

// ── IPC: sessions:set-tags ────────────────────────────────────────────────────

ipcMain.handle('sessions:set-tags', async (_e, sessionId: string, tags: string[]): Promise<boolean> => {
  invalidateSessionsCache()
  try {
    if (!isValidSessionId(sessionId)) return false
    if (!sessionExists(sessionId)) return false
    await mutateSessionMeta(sessionId, (meta) => ({ ...meta, tags }))
    return true
  } catch {
    return false
  }
})

// ── IPC: sessions:set-notes ───────────────────────────────────────────────────

ipcMain.handle('sessions:set-notes', async (_e, sessionId: string, notes: string): Promise<boolean> => {
  invalidateSessionsCache()
  try {
    if (!isValidSessionId(sessionId)) return false
    const safeNotes = typeof notes === 'string' ? notes.slice(0, 100_000) : ''
    if (!sessionExists(sessionId)) return false
    await mutateSessionMeta(sessionId, (meta) => ({ ...meta, notes: safeNotes }))
    return true
  } catch {
    return false
  }
})

// ── IPC: sessions:set-pinned ──────────────────────────────────────────────────

ipcMain.handle('sessions:set-pinned', async (_e, sessionId: string, pinned: boolean): Promise<boolean> => {
  invalidateSessionsCache()
  try {
    if (!isValidSessionId(sessionId)) return false
    if (!sessionExists(sessionId)) return false
    await mutateSessionMeta(sessionId, (meta) => ({ ...meta, pinned: pinned === true }))
    return true
  } catch {
    return false
  }
})

// ── IPC: sessions:get-context ─────────────────────────────────────────────────

ipcMain.handle('sessions:get-context', async (_e, sessionId: string): Promise<TransferContext> => {
  const empty: TransferContext = { plan: null, checkpoints: [], notes: '', tags: [], prompts: [] }
  if (!isValidSessionId(sessionId)) return empty
  if (isClaudeSession(sessionId)) {
    // Compaction summaries, recent prompts, and GridWatch's own notes/tags for the session.
    const session = (await loadAllSessions()).find((s) => s.id === sessionId)
    if (!session) return empty
    let metaRaw: unknown = null
    const metaText = await readTextMaybe(sessionMetaPath(sessionId))
    if (metaText !== null) { try { metaRaw = JSON.parse(metaText) } catch { /* corrupt: treat as empty */ } }
    return claudeTransferContext(session.compactions, session.userMessages.map((m) => m.content), parseClaudeMeta(metaRaw))
  }
  const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
  const result: TransferContext = { ...empty }
  if (!fs.existsSync(sessionDir)) return result

  // Read plan.md
  const planFile = path.join(sessionDir, 'plan.md')
  if (fs.existsSync(planFile)) {
    try { result.plan = fs.readFileSync(planFile, 'utf-8') } catch { /* ignore */ }
  }

  // Read checkpoint files
  const cpDir = path.join(sessionDir, 'checkpoints')
  if (fs.existsSync(cpDir)) {
    try {
      const files = fs.readdirSync(cpDir).filter(f => f.endsWith('.md') && f !== 'index.md').sort()
      for (const f of files) {
        try { result.checkpoints.push(fs.readFileSync(path.join(cpDir, f), 'utf-8')) } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  // Read gridwatch.json
  const metaFile = path.join(sessionDir, 'gridwatch.json')
  if (fs.existsSync(metaFile)) {
    try {
      const d = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
      result.tags = Array.isArray(d.tags) ? d.tags : []
      result.notes = typeof d.notes === 'string' ? d.notes : ''
    } catch { /* ignore */ }
  }

  return result
})

// ── IPC: sessions:write-transfer ──────────────────────────────────────────────

ipcMain.handle('sessions:write-transfer', async (_e, sessionId: string, content: string): Promise<string | null> => {
  try {
    if (!isValidSessionId(sessionId)) return null
    if (typeof content !== 'string' || content.length > MAX_TRANSFER_SIZE) return null
    const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
    if (!fs.existsSync(sessionDir)) return null
    const now = new Date()
    const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const filename = `transfer-${stamp}.md`
    fs.writeFileSync(path.join(sessionDir, filename), content, 'utf-8')
    return filename
  } catch {
    return null
  }
})

// ── IPC: sessions:list-transfers ──────────────────────────────────────────────

ipcMain.handle('sessions:list-transfers', async (_e, sessionId: string): Promise<{ name: string; date: string; size: number }[]> => {
  try {
    if (!isValidSessionId(sessionId)) return []
    const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
    if (!fs.existsSync(sessionDir)) return []
    return fs.readdirSync(sessionDir)
      .filter(f => f.startsWith('transfer-') && f.endsWith('.md'))
      .sort().reverse()
      .map(f => {
        const stat = fs.statSync(path.join(sessionDir, f))
        return { name: f, date: stat.mtime.toISOString(), size: stat.size }
      })
  } catch {
    return []
  }
})

// ── IPC: sessions:read-transfer ───────────────────────────────────────────────

ipcMain.handle('sessions:read-transfer', async (_e, sessionId: string, filename: string): Promise<string | null> => {
  try {
    if (!isValidSessionId(sessionId)) return null
    const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
    const filePath = path.join(sessionDir, filename)
    if (!filename.startsWith('transfer-') || !isPathWithin(filePath, sessionDir)) return null
    if (!fs.existsSync(filePath)) return null
    return fs.readFileSync(filePath, 'utf-8')
  } catch {
    return null
  }
})

// ── IPC: sessions:delete-transfer ─────────────────────────────────────────────

ipcMain.handle('sessions:delete-transfer', async (_e, sessionId: string, filename: string): Promise<boolean> => {
  try {
    if (!isValidSessionId(sessionId)) return false
    const sessionDir = path.join(os.homedir(), '.copilot', 'session-state', sessionId)
    const filePath = path.join(sessionDir, filename)
    if (!filename.startsWith('transfer-') || !isPathWithin(filePath, sessionDir)) return false
    if (!fs.existsSync(filePath)) return false
    fs.unlinkSync(filePath)
    return true
  } catch {
    return false
  }
})

// ── IPC: app:check-for-update ──────────────────────────────────────────────────

function checkForUpdate(): Promise<{ hasUpdate: boolean; latestVersion?: string; downloadUrl?: string }> {
  return new Promise((resolve) => {
    const pkgPath = path.join(process.env.APP_ROOT!, 'package.json')
    let currentVersion = '0.0.0'
    try {
      currentVersion = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version
    } catch { /* ignore */ }

    const options = {
      hostname: 'api.github.com',
      path: '/repos/abuxton/gridwatch/releases/latest',
      headers: { 'User-Agent': `GridWatch/${currentVersion}` },
    }

    https.get(options, (res) => {
      let data = ''
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString()
        if (data.length > MAX_TRANSFER_SIZE) { res.destroy(); resolve({ hasUpdate: false }) }
      })
      res.on('end', () => {
        try {
          const release = JSON.parse(data)
          const latestTag = (release.tag_name || '').replace(/^v/, '')
          if (!latestTag) return resolve({ hasUpdate: false })

          const current = currentVersion.split('.').map(Number)
          const latest = latestTag.split('.').map(Number)
          const hasUpdate = latest[0] > current[0] ||
            (latest[0] === current[0] && latest[1] > current[1]) ||
            (latest[0] === current[0] && latest[1] === current[1] && latest[2] > current[2])

          resolve({
            hasUpdate,
            latestVersion: latestTag,
            downloadUrl: release.html_url || `https://github.com/abuxton/gridwatch/releases/tag/v${latestTag}`,
          })
        } catch {
          resolve({ hasUpdate: false })
        }
      })
    }).on('error', () => resolve({ hasUpdate: false }))
  })
}

ipcMain.handle('app:check-for-update', async () => checkForUpdate())

ipcMain.handle('app:open-external', async (_e, url: string) => {
  if (typeof url !== 'string' || !url.startsWith('https://')) {
    throw new Error('Only HTTPS URLs are allowed')
  }
  await shell.openExternal(url)
})

ipcMain.handle('app:show-in-folder', async (_e, filePath: string) => {
  if (typeof filePath !== 'string') throw new Error('Invalid path')
  // Allowed: GridWatch's data folders, plus files inside a known session's project (e.g. the
  // "files modified" list). Roots come from the scan, never from the renderer.
  const roots = [
    path.join(os.homedir(), '.copilot'),
    claudeProjectsDir(),
    ...(sessionsCache?.data ?? []).map((s) => s.gitRoot || s.cwd).filter((r): r is string => !!r),
  ]
  if (!isRevealAllowed(filePath, roots, os.homedir())) throw new Error('Path outside allowed directory')
  shell.showItemInFolder(filePath)
})

ipcMain.handle('app:open-item-folder', async (_e, type: string, name: string) => {
  if (type === 'claude-meta') {
    const dir = claudeMetaDir()
    await fs.promises.mkdir(dir, { recursive: true })
    const err = await shell.openPath(dir)
    if (err) throw new Error(err)
    return
  }
  if (type === 'claude-session') {
    // Reveal the read-only transcript; only paths discovered by the last scan are allowed.
    const transcript = claudeTranscriptPaths.get(name)
    if (!transcript || !isPathWithin(transcript, claudeProjectsDir())) throw new Error('Unknown Claude session')
    shell.showItemInFolder(transcript)
    return
  }
  const copilotBase = path.join(os.homedir(), '.copilot')
  let target: string
  switch (type) {
    case 'session':
      target = path.join(copilotBase, 'session-state', name)
      break
    case 'skill': {
      const enabled = path.join(copilotBase, 'skills', name)
      const disabled = path.join(copilotBase, 'skills-disabled', name)
      target = fs.existsSync(enabled) ? enabled : disabled
      break
    }
    case 'mcp':
      target = path.join(copilotBase, 'mcp-config.json')
      break
    case 'lsp':
      target = path.join(copilotBase, 'lsp-config.json')
      break
    case 'agent':
      target = path.join(copilotBase, 'agents', `${name}.agent.md`)
      break
    case 'dirs':
      target = copilotConfigPath
      break
    default:
      throw new Error(`Unknown item type: ${type}`)
  }
  if (!isPathWithin(target, copilotBase)) throw new Error('Path outside allowed directory')
  if (type === 'mcp' || type === 'agent' || type === 'lsp' || type === 'dirs') {
    shell.showItemInFolder(target)
  } else {
    const err = await shell.openPath(target)
    if (err) throw new Error(err)
  }
})

// ── IPC: Settings → SOURCES ───────────────────────────────────────────────────

ipcMain.handle('app:get-sources', (): SourceSettings => ({ ...sourceSettings }))

ipcMain.handle('app:set-sources', async (_e, raw: unknown): Promise<{ ok: boolean; error?: string }> => {
  const v = validateSourceSettings(raw)
  if (!v.ok) return { ok: false, error: v.error }
  try {
    await fs.promises.mkdir(path.dirname(sourceSettingsPath), { recursive: true })
    await atomicWriteJsonAsync(sourceSettingsPath, v.value)
  } catch (err) {
    return { ok: false, error: `Could not save the setting: ${(err as Error).message}` }
  }
  sourceSettings = v.value
  invalidateSessionsCache()
  logTokensCache = null
  return { ok: true }
})

// ── IPC: window controls ───────────────────────────────────────────────────────

ipcMain.handle('app:get-platform', () => process.platform)

ipcMain.handle('window:minimize', () => {
  win?.minimize()
})

ipcMain.handle('window:maximize', () => {
  if (win?.isMaximized()) {
    win.unmaximize()
  } else {
    win?.maximize()
  }
})

ipcMain.handle('window:close', () => {
  win?.close()
})

// ── IPC: secure token storage ──────────────────────────────────────────────────

const TOKEN_FILE = path.join(os.homedir(), '.copilot', 'gridwatch-token.enc')
// Async safeStorage (#20). Tokens saved by earlier versions with the sync API still decrypt.
const githubToken = createSecretStore(TOKEN_FILE, safeStorage)

ipcMain.handle('app:save-token', async (_e, token: unknown): Promise<boolean> =>
  githubToken.save(typeof token === 'string' ? token : ''))

ipcMain.handle('app:load-token', async (): Promise<string> => githubToken.load())

ipcMain.handle('app:has-token', async (): Promise<boolean> => githubToken.has())

// ── IPC: AI provider (Settings → AI PROVIDER, #29) ────────────────────────────

const aiSettingsPath = path.join(app.getPath('userData'), 'gridwatch-ai.json')
let aiSettings: AiSettings = parseAiSettings(undefined)
try {
  aiSettings = parseAiSettings(JSON.parse(fs.readFileSync(aiSettingsPath, 'utf-8')))
} catch { /* no settings yet: GitHub Models */ }

// Encrypted like the GitHub token, on the async safeStorage API from the start.
const anthropicKey = createSecretStore(path.join(app.getPath('userData'), 'gridwatch-anthropic-key.enc'), safeStorage)

ipcMain.handle('ai:get-settings', async (): Promise<{ provider: AiProvider; hasAnthropicKey: boolean }> => ({
  provider: aiSettings.provider,
  hasAnthropicKey: await anthropicKey.has(),
}))

ipcMain.handle('ai:set-provider', async (_e, provider: unknown): Promise<{ ok: boolean; error?: string }> => {
  if (provider !== 'github' && provider !== 'anthropic') return { ok: false, error: 'Unknown provider' }
  try {
    await fs.promises.mkdir(path.dirname(aiSettingsPath), { recursive: true })
    await atomicWriteJsonAsync(aiSettingsPath, { provider })
  } catch (err) {
    return { ok: false, error: `Could not save the setting: ${(err as Error).message}` }
  }
  aiSettings = { provider }
  return { ok: true }
})

ipcMain.handle('ai:save-anthropic-key', async (_e, key: unknown): Promise<boolean> =>
  anthropicKey.save(typeof key === 'string' ? key.trim() : ''))

/**
 * A saved key wins. Without one, the SDK's own lookup applies: ANTHROPIC_API_KEY, then an
 * `ant auth login` sign-in. The key never leaves the main process.
 */
async function runAnthropic(system: string, user: string): Promise<unknown> {
  const key = await anthropicKey.load()
  let client: Anthropic
  try {
    client = key ? new Anthropic({ apiKey: key }) : new Anthropic()
  } catch (err) {
    throw new Error('No Anthropic credentials. Add an API key in Settings → AI PROVIDER, or run `ant auth login`.', { cause: err })
  }
  try {
    return await analyseWithAnthropic(client, system, user)
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error('Anthropic rejected the credentials. Check the API key in Settings, or run `ant auth login` again.', { cause: err })
    }
    if (err instanceof Anthropic.RateLimitError) throw new Error('Anthropic rate limit reached. Try again shortly.', { cause: err })
    if (err instanceof Anthropic.APIError) throw new Error(`Anthropic API error${err.status ? ` ${err.status}` : ''}: ${err.message}`, { cause: err })
    if (err instanceof Anthropic.AnthropicError && !key) {
      throw new Error('No Anthropic credentials. Add an API key in Settings → AI PROVIDER, or run `ant auth login`.', { cause: err })
    }
    throw err
  }
}

// ── IPC: insights:analyse ──────────────────────────────────────────────────

const INSIGHTS_SYSTEM_PROMPT = `You are an expert prompt engineering coach. You analyse prompts sent to GitHub Copilot CLI and provide actionable feedback.

You will receive an array of user messages from a single Copilot CLI session. Evaluate each prompt and the session overall.

Respond with ONLY valid JSON (no markdown fencing) in this exact structure:
{
  "overallScore": <1-10 integer>,
  "summary": "<2-3 sentence overall assessment>",
  "promptFeedback": [
    { "prompt": "<first 80 chars of the prompt>", "score": <1-10>, "feedback": "<1-2 sentence tip>" }
  ],
  "suggestions": ["<general tip 1>", "<general tip 2>", "<general tip 3>"]
}

Scoring guide:
- 9-10: Excellent — specific, includes context (file paths, errors, expected behaviour), right scope
- 7-8: Good — clear intent but could be more specific or include more context
- 5-6: Average — vague or overly broad, missing important context
- 3-4: Weak — ambiguous, could be interpreted multiple ways
- 1-2: Poor — single word or completely unclear

Focus on:
1. Specificity — does the prompt tell Copilot exactly what to do?
2. Context — are file paths, error messages, or constraints provided?
3. Scope — is the request appropriately sized (not too broad, not too trivial)?
4. Efficiency — could fewer turns achieve the same result?
5. Clarity — would another developer understand the intent?

Keep feedback concise and actionable. Max 5 suggestions.`

ipcMain.handle(
  'insights:analyse',
  async (_e, messages: string[]) => {
    // Truncate each message and cap total to fit within ~6K tokens (leaving room for system prompt + response)
    const MAX_MSGS = 30
    const MAX_CHARS_PER_MSG = 300
    const MAX_TOTAL_CHARS = 5000
    const trimmed = messages.slice(0, MAX_MSGS).map(m => m.length > MAX_CHARS_PER_MSG ? m.slice(0, MAX_CHARS_PER_MSG) + '…' : m)
    let totalChars = 0
    const capped: string[] = []
    for (const m of trimmed) {
      if (totalChars + m.length > MAX_TOTAL_CHARS) break
      capped.push(m)
      totalChars += m.length
    }

    const userContent = `Here are the user prompts from this session (${capped.length} of ${messages.length}):\n\n${capped.map((m, i) => `${i + 1}. ${m}`).join('\n\n')}`

    if (aiSettings.provider === 'anthropic') return runAnthropic(INSIGHTS_SYSTEM_PROMPT, userContent)

    // Read token internally — never exposed to renderer
    const token = await githubToken.load()
    if (!token) throw new Error('No GitHub token configured')

    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: INSIGHTS_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
        temperature: 0.3,
        max_tokens: 2000,
      })

      const req = https.request(
        {
          hostname: 'models.inference.ai.azure.com',
          path: '/chat/completions',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
        },
        (res) => {
          let data = ''
          res.on('data', (chunk: Buffer) => {
            data += chunk.toString()
            if (data.length > MAX_TRANSFER_SIZE) { res.destroy(); reject(new Error('Response too large')) }
          })
          res.on('end', () => {
            try {
              const json = JSON.parse(data)
              if (json.error) {
                reject(new Error(json.error.message || 'GitHub Models API error'))
                return
              }
              resolve(parseInsightJson(json.choices?.[0]?.message?.content || ''))
            } catch (err) {
              const msg = (err as Error).message
              reject(new Error(msg.startsWith('Failed to parse response') ? msg : `Failed to parse response: ${msg}`))
            }
          })
        },
      )
      req.on('error', (err) => reject(new Error(`GitHub Models request failed: ${err.message}`)))
      req.write(body)
      req.end()
    })
  },
)

// ── Skills IPC ────────────────────────────────────────────────────────────────

function isValidSkillName(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && name.length <= 100 && SKILL_NAME_PATTERN.test(name)
}

/** Stable hash of a normalised managed block, used to detect manual edits. */
function hashBlock(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

/** Validate + normalise an untrusted orchestration config from gridwatch.json. */
function parseOrchestration(raw: unknown): OrchestrationConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  if (o.isOrchestrator !== true) return undefined
  const mode = o.mode === 'parallel' ? 'parallel' : 'sequential'
  const outputDir = typeof o.outputDir === 'string' ? o.outputDir : ''
  const children: OrchestrationConfig['children'] = {}
  if (o.children && typeof o.children === 'object') {
    for (const [k, v] of Object.entries(o.children as Record<string, unknown>)) {
      if (PROTOTYPE_POLLUTION_KEYS.has(k) || !v || typeof v !== 'object') continue
      const c = v as Record<string, unknown>
      children[k] = {
        inputDir: typeof c.inputDir === 'string' ? c.inputDir : '',
        outputDir: typeof c.outputDir === 'string' ? c.outputDir : '',
        outputFile: typeof c.outputFile === 'string' ? c.outputFile : '',
      }
    }
  }
  return {
    isOrchestrator: true,
    mode,
    outputDir,
    runIdSource: typeof o.runIdSource === 'string' ? o.runIdSource : 'session',
    children,
    finalOutput: typeof o.finalOutput === 'string' ? o.finalOutput : undefined,
    schemaVersion: typeof o.schemaVersion === 'number' ? o.schemaVersion : 1,
    generatedHash: typeof o.generatedHash === 'string' ? o.generatedHash : undefined,
    generatedAt: typeof o.generatedAt === 'string' ? o.generatedAt : undefined,
  }
}

function parseSkillFrontmatter(raw: string): { displayName: string; description: string; license: string | undefined } {
  const result: { displayName: string; description: string; license: string | undefined } = { displayName: '', description: '', license: undefined }
  const match = raw.match(/^---\s*\n([\s\S]*?)\n---/)
  if (!match) return result
  const block = match[1]
  const nameMatch = block.match(/^name:\s*(.+)$/m)
  const descMatch = block.match(/^description:\s*(.+)$/m)
  const licMatch = block.match(/^license:\s*(.+)$/m)
  if (nameMatch) result.displayName = nameMatch[1].trim()
  if (descMatch) result.description = descMatch[1].trim()
  if (licMatch) result.license = licMatch[1].trim()
  return result
}

function scanSkillDir(dirPath: string, enabled: boolean): SkillData | null {
  const skillName = path.basename(dirPath)
  const skillMdPath = path.join(dirPath, 'SKILL.md')
  if (!fs.existsSync(skillMdPath)) return null

  let frontmatter = { displayName: skillName, description: '', license: undefined as string | undefined }
  try {
    const raw = fs.readFileSync(skillMdPath, 'utf-8')
    frontmatter = parseSkillFrontmatter(raw)
    if (!frontmatter.displayName) frontmatter.displayName = skillName
  } catch { /* use defaults */ }

  const files: SkillFile[] = []
  let latestMtime = 0
  let earliestBirth = Date.now()
  try {
    for (const fname of fs.readdirSync(dirPath)) {
      const fpath = path.join(dirPath, fname)
      const stat = fs.statSync(fpath)
      if (!stat.isFile()) continue
      files.push({ name: fname, path: fpath, size: stat.size, modifiedAt: stat.mtime.toISOString() })
      if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs
      const birth = stat.birthtimeMs || stat.mtimeMs
      if (birth < earliestBirth) earliestBirth = birth
    }
  } catch { /* skip unreadable */ }

  let tags: string[] = []
  let childSkills: string[] = []
  let linkedAgents: string[] = []
  let orchestration: OrchestrationConfig | undefined
  try {
    const metaFile = path.join(dirPath, 'gridwatch.json')
    if (fs.existsSync(metaFile)) {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
      if (Array.isArray(meta.tags)) tags = meta.tags
      if (Array.isArray(meta.childSkills)) childSkills = meta.childSkills.filter((s: unknown): s is string => typeof s === 'string')
      if (Array.isArray(meta.linkedAgents)) linkedAgents = meta.linkedAgents.filter((s: unknown): s is string => typeof s === 'string')
      orchestration = parseOrchestration(meta.orchestration)
    }
  } catch { /* ignore */ }

  // Compute the relationship between the stored config and the SKILL.md managed block.
  let orchestrationStatus: OrchestrationStatus = 'none'
  if (orchestration?.isOrchestrator) {
    try {
      const raw = fs.readFileSync(skillMdPath, 'utf-8')
      orchestrationStatus = computeOrchestrationStatus(raw, orchestration.generatedHash, hashBlock)
    } catch {
      orchestrationStatus = 'missing'
    }
  }

  // Estimate token count from total text content (~4 chars per token)
  let totalChars = 0
  for (const f of files) {
    try {
      totalChars += fs.readFileSync(f.path, 'utf-8').length
    } catch { /* skip unreadable */ }
  }
  const estimatedTokens = Math.round(totalChars / 4)

  return {
    name: skillName,
    displayName: frontmatter.displayName,
    description: frontmatter.description,
    license: frontmatter.license,
    files,
    enabled,
    createdAt: new Date(earliestBirth).toISOString(),
    modifiedAt: latestMtime ? new Date(latestMtime).toISOString() : new Date().toISOString(),
    tags,
    childSkills,
    linkedAgents,
    estimatedTokens,
    orchestration,
    orchestrationStatus,
  }
}

ipcMain.handle('skills:get-all', async (): Promise<SkillData[]> => {
  const skills: SkillData[] = []
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')

  for (const [dir, enabled] of [[enabledDir, true], [disabledDir, false]] as const) {
    if (!fs.existsSync(dir)) continue
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const skill = scanSkillDir(path.join(dir, entry.name), enabled)
        if (skill) skills.push(skill)
      }
    } catch { /* skip */ }
  }

  return skills.sort((a, b) => a.displayName.localeCompare(b.displayName))
})

ipcMain.handle('skills:get-file', async (_e, skillName: string, fileName: string): Promise<string | null> => {
  if (!isValidSkillName(skillName) || !fileName || typeof fileName !== 'string') return null
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')

  for (const base of [enabledDir, disabledDir]) {
    const filePath = path.join(base, skillName, fileName)
    if (!isPathWithin(filePath, path.join(base, skillName))) return null
    if (fs.existsSync(filePath)) {
      try { return fs.readFileSync(filePath, 'utf-8') } catch { return null }
    }
  }
  return null
})

ipcMain.handle('skills:save-file', async (_e, skillName: string, fileName: string, content: string): Promise<boolean> => {
  if (!isValidSkillName(skillName) || !fileName || typeof content !== 'string') return false
  if (!fileName.endsWith('.md') || content.length > 524_288) return false
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')

  for (const base of [enabledDir, disabledDir]) {
    const skillDir = path.join(base, skillName)
    const filePath = path.join(skillDir, fileName)
    if (!isPathWithin(filePath, skillDir)) return false
    if (fs.existsSync(skillDir)) {
      try { fs.writeFileSync(filePath, content, 'utf-8'); return true } catch { return false }
    }
  }
  return false
})

ipcMain.handle('skills:create', async (_e, name: string, description: string): Promise<{ ok: boolean; error?: string }> => {
  if (!isValidSkillName(name)) return { ok: false, error: 'Invalid skill name. Use lowercase letters, numbers, and hyphens only.' }
  const skillDir = path.join(os.homedir(), '.copilot', 'skills', name)
  if (fs.existsSync(skillDir)) return { ok: false, error: 'A skill with this name already exists.' }
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled', name)
  if (fs.existsSync(disabledDir)) return { ok: false, error: 'A disabled skill with this name already exists.' }

  const safeDescription = (description || 'TODO: Add a description').replace(/[\r\n]+/g, ' ').trim()
  const template = `---\nname: ${name}\ndescription: ${safeDescription}\n---\n\n# ${name}\n\nAdd your skill instructions here.\n`

  try {
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), template, 'utf-8')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:delete', async (_e, skillName: string): Promise<{ ok: boolean; error?: string }> => {
  if (!isValidSkillName(skillName)) return { ok: false, error: 'Invalid skill name' }
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills', skillName)
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled', skillName)
  const skillDir = fs.existsSync(enabledDir) ? enabledDir : fs.existsSync(disabledDir) ? disabledDir : null
  if (!skillDir) return { ok: false, error: 'Skill not found' }

  try {
    fs.rmSync(skillDir, { recursive: true, force: true })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:rename-folder', async (_e, skillName: string, newName: string): Promise<{ ok: boolean; error?: string }> => {
  if (!isValidSkillName(skillName)) return { ok: false, error: 'Invalid skill name' }
  if (!isValidSkillName(newName)) return { ok: false, error: 'Invalid new name. Use lowercase letters, numbers, and hyphens only.' }
  if (skillName === newName) return { ok: true }
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')

  const srcEnabled = path.join(enabledDir, skillName)
  const srcDisabled = path.join(disabledDir, skillName)
  const srcDir = fs.existsSync(srcEnabled) ? srcEnabled : fs.existsSync(srcDisabled) ? srcDisabled : null
  if (!srcDir) return { ok: false, error: 'Skill not found' }

  const baseDir = path.dirname(srcDir)
  const destDir = path.join(baseDir, newName)
  if (fs.existsSync(destDir)) return { ok: false, error: `A skill named "${newName}" already exists` }
  const otherBase = baseDir === enabledDir ? disabledDir : enabledDir
  if (fs.existsSync(path.join(otherBase, newName))) return { ok: false, error: `A skill named "${newName}" already exists` }

  try {
    fs.renameSync(srcDir, destDir)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:duplicate', async (_e, skillName: string, newName: string): Promise<{ ok: boolean; error?: string }> => {
  if (!isValidSkillName(skillName)) return { ok: false, error: 'Invalid source skill name' }
  if (!isValidSkillName(newName)) return { ok: false, error: 'Invalid new skill name. Use lowercase letters, numbers, and hyphens only.' }
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')

  const srcDir = fs.existsSync(path.join(enabledDir, skillName)) ? path.join(enabledDir, skillName)
    : fs.existsSync(path.join(disabledDir, skillName)) ? path.join(disabledDir, skillName) : null
  if (!srcDir) return { ok: false, error: 'Source skill not found' }

  const destDir = path.join(enabledDir, newName)
  if (fs.existsSync(destDir)) return { ok: false, error: 'A skill with this name already exists' }

  try {
    fs.cpSync(srcDir, destDir, { recursive: true })
    // Update name in frontmatter of the new SKILL.md
    const skillMd = path.join(destDir, 'SKILL.md')
    if (fs.existsSync(skillMd)) {
      const raw = fs.readFileSync(skillMd, 'utf-8')
      const updated = raw.replace(/^(name:\s*).+$/m, `$1${newName}`)
      fs.writeFileSync(skillMd, updated, 'utf-8')
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:set-tags', async (_e, skillName: string, tags: string[]): Promise<boolean> => {
  try {
    if (!isValidSkillName(skillName)) return false
    if (!Array.isArray(tags)) return false
    const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
    const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')
    const skillDir = fs.existsSync(path.join(enabledDir, skillName)) ? path.join(enabledDir, skillName)
      : fs.existsSync(path.join(disabledDir, skillName)) ? path.join(disabledDir, skillName) : null
    if (!skillDir) return false
    const metaFile = path.join(skillDir, 'gridwatch.json')
    let existing: Record<string, unknown> = {}
    if (fs.existsSync(metaFile)) {
      try { existing = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) } catch { /* ignore */ }
    }
    fs.writeFileSync(metaFile, JSON.stringify({ ...existing, tags }, null, 2), 'utf-8')
    return true
  } catch {
    return false
  }
})

ipcMain.handle('skills:set-relations', async (_e, skillName: string, childSkills: unknown, linkedAgents: unknown): Promise<boolean> => {
  try {
    if (!isValidSkillName(skillName)) return false
    if (!Array.isArray(childSkills) || !Array.isArray(linkedAgents)) return false

    const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
    const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')
    const skillDir = fs.existsSync(path.join(enabledDir, skillName)) ? path.join(enabledDir, skillName)
      : fs.existsSync(path.join(disabledDir, skillName)) ? path.join(disabledDir, skillName) : null
    if (!skillDir) return false

    const skillExists = (name: string): boolean =>
      fs.existsSync(path.join(enabledDir, name, 'SKILL.md')) || fs.existsSync(path.join(disabledDir, name, 'SKILL.md'))

    const agentsDir = path.join(os.homedir(), '.copilot', 'agents')
    const agentExists = (name: string): boolean =>
      fs.existsSync(path.join(agentsDir, `${name}.agent.md`))

    const readChildren = (name: string): string[] => {
      for (const base of [enabledDir, disabledDir]) {
        const meta = path.join(base, name, 'gridwatch.json')
        if (fs.existsSync(meta)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(meta, 'utf-8'))
            if (Array.isArray(parsed.childSkills)) {
              return parsed.childSkills.filter((s: unknown): s is string => typeof s === 'string')
            }
          } catch { /* ignore */ }
          return []
        }
      }
      return []
    }

    // Sanitise child skills: drop invalid names, self-references, non-existent
    // skills, and any link that would introduce a cycle. We sanitise rather
    // than reject so a single stale/missing entry can't block unrelated edits.
    const cleanChildren: string[] = []
    const createsCycle = (start: string): boolean => {
      const visited = new Set<string>()
      const stack = [start]
      while (stack.length) {
        const n = stack.pop() as string
        if (n === skillName) return true
        if (visited.has(n)) continue
        visited.add(n)
        const kids = n === skillName ? cleanChildren : readChildren(n)
        for (const k of kids) stack.push(k)
      }
      return false
    }
    for (const c of childSkills) {
      if (typeof c !== 'string' || !isValidSkillName(c)) continue
      if (c === skillName || cleanChildren.includes(c)) continue
      if (!skillExists(c)) continue
      if (createsCycle(c)) continue
      cleanChildren.push(c)
    }

    // Sanitise linked agents: drop invalid names and non-existent agents.
    const cleanAgents: string[] = []
    for (const a of linkedAgents) {
      if (typeof a !== 'string' || !isValidAgentName(a)) continue
      if (cleanAgents.includes(a) || !agentExists(a)) continue
      cleanAgents.push(a)
    }

    const metaFile = path.join(skillDir, 'gridwatch.json')
    let existing: Record<string, unknown> = {}
    if (fs.existsSync(metaFile)) {
      try { existing = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) } catch { /* ignore */ }
    }
    fs.writeFileSync(metaFile, JSON.stringify({ ...existing, childSkills: cleanChildren, linkedAgents: cleanAgents }, null, 2), 'utf-8')
    return true
  } catch {
    return false
  }
})

// Locate a skill directory across enabled/disabled bases.
function findSkillDir(skillName: string): string | null {
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills', skillName)
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled', skillName)
  return fs.existsSync(enabledDir) ? enabledDir : fs.existsSync(disabledDir) ? disabledDir : null
}

ipcMain.handle('skills:set-orchestration', async (_e, skillName: string, config: unknown): Promise<boolean> => {
  try {
    if (!isValidSkillName(skillName)) return false
    const skillDir = findSkillDir(skillName)
    if (!skillDir) return false

    const incoming = parseOrchestration(
      config && typeof config === 'object' ? { ...(config as object), isOrchestrator: true } : undefined,
    )
    if (!incoming) return false

    const metaFile = path.join(skillDir, 'gridwatch.json')
    let existing: Record<string, unknown> = {}
    if (fs.existsSync(metaFile)) {
      try { existing = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) } catch { /* ignore */ }
    }
    // Preserve provenance (generatedHash/At) — those are owned by the generate step, not the client.
    const prev = parseOrchestration(existing.orchestration)
    const merged: OrchestrationConfig = {
      ...incoming,
      generatedHash: prev?.generatedHash,
      generatedAt: prev?.generatedAt,
    }
    fs.writeFileSync(metaFile, JSON.stringify({ ...existing, orchestration: merged }, null, 2), 'utf-8')
    return true
  } catch {
    return false
  }
})

ipcMain.handle('skills:preview-orchestrator', async (_e, skillName: string): Promise<{ ok: boolean; block?: string; error?: string }> => {
  try {
    if (!isValidSkillName(skillName)) return { ok: false, error: 'Invalid skill name' }
    const skillDir = findSkillDir(skillName)
    if (!skillDir) return { ok: false, error: 'Skill not found' }
    const metaFile = path.join(skillDir, 'gridwatch.json')
    if (!fs.existsSync(metaFile)) return { ok: false, error: 'No orchestration config' }
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
    const config = parseOrchestration(meta.orchestration)
    if (!config) return { ok: false, error: 'Not an orchestrator' }
    const order: string[] = Array.isArray(meta.childSkills)
      ? meta.childSkills.filter((s: unknown): s is string => typeof s === 'string')
      : []
    const frontmatter = parseSkillFrontmatter(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8'))
    const inner = renderOrchestratorWorkflow(frontmatter.displayName || skillName, skillName, config, order)
    return { ok: true, block: buildManagedBlock(inner) }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:generate-orchestrator', async (_e, skillName: string): Promise<{ ok: boolean; status?: OrchestrationStatus; error?: string }> => {
  try {
    if (!isValidSkillName(skillName)) return { ok: false, error: 'Invalid skill name' }
    const skillDir = findSkillDir(skillName)
    if (!skillDir) return { ok: false, error: 'Skill not found' }
    const metaFile = path.join(skillDir, 'gridwatch.json')
    if (!fs.existsSync(metaFile)) return { ok: false, error: 'No orchestration config' }
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
    const config = parseOrchestration(meta.orchestration)
    if (!config) return { ok: false, error: 'Not an orchestrator' }
    const order: string[] = Array.isArray(meta.childSkills)
      ? meta.childSkills.filter((s: unknown): s is string => typeof s === 'string')
      : []

    const skillMdPath = path.join(skillDir, 'SKILL.md')
    if (!isPathWithin(skillMdPath, skillDir)) return { ok: false, error: 'Invalid path' }
    const existingMd = fs.existsSync(skillMdPath) ? fs.readFileSync(skillMdPath, 'utf-8') : ''
    const frontmatter = parseSkillFrontmatter(existingMd)
    const inner = renderOrchestratorWorkflow(frontmatter.displayName || skillName, skillName, config, order)
    const block = buildManagedBlock(inner)

    const merged = mergeManagedBlock(existingMd || `---\nname: ${skillName}\ndescription: Orchestrator skill\n---\n\n# ${skillName}\n`, block)
    if (!merged.ok) return { ok: false, status: 'broken', error: merged.reason }

    // Back up before writing so a bad regenerate is recoverable.
    if (existingMd) {
      try { fs.writeFileSync(`${skillMdPath}.bak`, existingMd, 'utf-8') } catch { /* non-fatal */ }
    }
    fs.writeFileSync(skillMdPath, merged.text, 'utf-8')

    // Persist provenance so we can later detect manual edits.
    const generatedHash = hashBlock(normaliseBlock(inner))
    const nextConfig: OrchestrationConfig = {
      ...config,
      generatedHash,
      generatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(metaFile, JSON.stringify({ ...meta, orchestration: nextConfig }, null, 2), 'utf-8')
    return { ok: true, status: 'in-sync' }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('app:pick-directory', async (): Promise<{ ok: boolean; path?: string; error?: string }> => {
  if (!win) return { ok: false, error: 'No window available' }
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Choose a folder',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (canceled || !filePaths.length) return { ok: false, error: 'Cancelled' }
    const selected = filePaths[0]
    if (!isValidDirPath(selected) || PROTOTYPE_POLLUTION_KEYS.has(selected)) {
      return { ok: false, error: 'Invalid directory path' }
    }
    return { ok: true, path: selected }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:toggle', async (_e, skillName: string): Promise<{ ok: boolean; error?: string }> => {
  if (!isValidSkillName(skillName)) return { ok: false, error: 'Invalid skill name' }
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')

  const enabledPath = path.join(enabledDir, skillName)
  const disabledPath = path.join(disabledDir, skillName)

  try {
    if (fs.existsSync(enabledPath)) {
      // Disable: move to skills-disabled
      if (!fs.existsSync(disabledDir)) fs.mkdirSync(disabledDir, { recursive: true })
      fs.renameSync(enabledPath, disabledPath)
    } else if (fs.existsSync(disabledPath)) {
      // Enable: move back to skills
      if (!fs.existsSync(enabledDir)) fs.mkdirSync(enabledDir, { recursive: true })
      fs.renameSync(disabledPath, enabledPath)
    } else {
      return { ok: false, error: 'Skill not found' }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:export', async (_e, skillName: string): Promise<{ ok: boolean; filePath?: string; error?: string }> => {
  if (!isValidSkillName(skillName)) return { ok: false, error: 'Invalid skill name' }
  const enabledDir = path.join(os.homedir(), '.copilot', 'skills')
  const disabledDir = path.join(os.homedir(), '.copilot', 'skills-disabled')

  const srcDir = fs.existsSync(path.join(enabledDir, skillName)) ? path.join(enabledDir, skillName)
    : fs.existsSync(path.join(disabledDir, skillName)) ? path.join(disabledDir, skillName) : null
  if (!srcDir) return { ok: false, error: 'Skill not found' }

  if (!win) return { ok: false, error: 'No window available' }
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: `${skillName}.zip`,
    filters: [{ name: 'Zip Archive', extensions: ['zip'] }],
  })
  if (canceled || !filePath) return { ok: false, error: 'Export cancelled' }

  try {
    const { execFileSync } = require('child_process') as typeof import('child_process')
    execFileSync('zip', ['-r', filePath, skillName], { cwd: path.dirname(srcDir) })
    return { ok: true, filePath }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('skills:import', async (): Promise<{ ok: boolean; name?: string; error?: string }> => {
  if (!win) return { ok: false, error: 'No window available' }

  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Import Skill',
    properties: ['openFile', 'openDirectory'],
    filters: [{ name: 'Skill files', extensions: ['md'] }],
  })
  if (canceled || !filePaths.length) return { ok: false, error: 'Import cancelled' }

  const selected = filePaths[0]
  const stat = fs.statSync(selected)

  if (stat.isDirectory()) {
    // Import a folder — must contain SKILL.md
    const skillMdPath = path.join(selected, 'SKILL.md')
    if (!fs.existsSync(skillMdPath)) return { ok: false, error: 'Selected folder does not contain a SKILL.md file' }

    const skillName = path.basename(selected).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '')
    if (!skillName) return { ok: false, error: 'Could not derive a valid skill name from the folder' }

    const destDir = path.join(os.homedir(), '.copilot', 'skills', skillName)
    if (fs.existsSync(destDir)) return { ok: false, error: `A skill named "${skillName}" already exists` }

    try {
      fs.cpSync(selected, destDir, { recursive: true })
      return { ok: true, name: skillName }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  } else {
    // Import a single .md file — derive skill name from filename, copy as SKILL.md
    const baseName = path.basename(selected, path.extname(selected))
    const skillName = baseName.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '')
    if (!skillName) return { ok: false, error: 'Could not derive a valid skill name from the filename' }

    const destDir = path.join(os.homedir(), '.copilot', 'skills', skillName)
    if (fs.existsSync(destDir)) return { ok: false, error: `A skill named "${skillName}" already exists` }

    try {
      fs.mkdirSync(destDir, { recursive: true })
      fs.copyFileSync(selected, path.join(destDir, 'SKILL.md'))
      return { ok: true, name: skillName }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  }
})

app.whenReady().then(() => {
  // Set macOS dock icon (BrowserWindow icon prop is ignored on macOS)
  if (process.platform === 'darwin' && app.dock) {
    const iconPath = path.join(process.env.VITE_PUBLIC ?? __dirname, 'icon.png')
    app.dock.setIcon(nativeImage.createFromPath(iconPath))
  }
  createWindow()
})

// ── MCP IPC ──────────────────────────────────────────────────

const mcpConfigPath = path.join(os.homedir(), '.copilot', 'mcp-config.json')
const mcpDisabledPath = path.join(os.homedir(), '.copilot', 'gridwatch-mcp-disabled.json')

// Persistent cache for MCP tool lists — backed by disk file
const mcpToolsCachePath = path.join(os.homedir(), '.copilot', 'gridwatch-mcp-tools-cache.json')
const mcpToolsCache = new Map<string, { tools: McpTool[]; timestamp: number }>()
const MCP_TOOLS_CACHE_TTL = 300_000 // 5 minutes — tools rarely change
let mcpToolsCacheLoaded = false

function loadToolsCacheFromDisk(): void {
  if (mcpToolsCacheLoaded) return
  mcpToolsCacheLoaded = true
  try {
    if (fs.existsSync(mcpToolsCachePath)) {
      const data = JSON.parse(fs.readFileSync(mcpToolsCachePath, 'utf-8')) as Record<string, { tools: McpTool[]; timestamp: number }>
      for (const [k, v] of Object.entries(data)) {
        mcpToolsCache.set(k, v)
      }
    }
  } catch { /* ignore corrupt cache */ }
}

function saveToolsCacheToDisk(): void {
  try {
    const obj: Record<string, { tools: McpTool[]; timestamp: number }> = {}
    for (const [k, v] of mcpToolsCache) obj[k] = v
    fs.writeFileSync(mcpToolsCachePath, JSON.stringify(obj, null, 2), 'utf-8')
  } catch { /* ignore write errors */ }
}

// Track whether a background refresh is already in progress
let mcpToolsRefreshing = false

// Shell metacharacters that have no legitimate use in a binary path
const SHELL_METACHAR_PATTERN = /[;|&`$()><]/

/** Spawn an MCP server and query its tool list via JSON-RPC over stdio */
function queryMcpTools(command: string, args: string[], env: Record<string, string>, timeoutMs = 15_000): Promise<McpTool[]> {
  return new Promise((resolve) => {
    const { spawn } = require('child_process') as typeof import('child_process')

    // Reject commands containing shell metacharacters
    if (!command || !command.trim() || SHELL_METACHAR_PATTERN.test(command)) {
      return resolve([])
    }

    // Resolve ${VAR} env references from process.env
    const resolvedEnv: Record<string, string | undefined> = { ...process.env }
    for (const [k, v] of Object.entries(env)) {
      const match = /^\$\{(.+)\}$/.exec(v)
      resolvedEnv[k] = match ? (process.env[match[1]] ?? '') : v
    }

    let proc: import('child_process').ChildProcess
    try {
      proc = spawn(command, args, { env: resolvedEnv as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      return resolve([])
    }

    let buffer = ''
    let initDone = false
    const tools: McpTool[] = []
    const timer = setTimeout(() => { try { proc.kill() } catch { /* process already exited */ } resolve(tools) }, timeoutMs)

    proc.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      let nl: number
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line)
          if (!initDone && msg.id === 1) {
            initDone = true
            const listReq = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n'
            proc.stdin?.write(listReq)
          } else if (msg.id === 2 && msg.result?.tools) {
            for (const t of msg.result.tools) {
              if (t.name) {
                tools.push({
                  name: t.name,
                  description: t.description ?? undefined,
                  inputSchema: t.inputSchema ?? undefined,
                })
              }
            }
            clearTimeout(timer)
            try { proc.kill() } catch { /* process already exited */ }
            resolve(tools)
          }
        } catch { /* not valid JSON yet */ }
      }
    })

    proc.on('error', () => { clearTimeout(timer); resolve(tools) })
    proc.on('exit', () => { clearTimeout(timer); resolve(tools) })

    const initReq = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'gridwatch', version: '1.0' } }
    }) + '\n'
    proc.stdin?.write(initReq)
  })
}

function parseMcpEntry(name: string, def: unknown, enabled: boolean): McpServerData {
  const d = def as Record<string, unknown>
  const envObj = (d.env ?? {}) as Record<string, string>
  const envVars: McpEnvVar[] = Object.entries(envObj).map(([k, v]) => ({
    name: k,
    isSecret: /token|secret|key|password/i.test(k) || /^\$\{/.test(v),
  }))
  return {
    name,
    type: 'local',
    command: (d.command as string) ?? undefined,
    args: (d.args as string[]) ?? undefined,
    envVars,
    tools: [],
    enabled,
  }
}

ipcMain.handle('mcp:get-servers', async (): Promise<McpServerData[]> => {
  if (mcpServersCache && Date.now() - mcpServersCache.timestamp < MCP_CACHE_TTL) {
    return mcpServersCache.data
  }
  try {
    const servers: McpServerData[] = []

    // Read enabled local MCP servers from mcp-config.json
    const serverEnvs = new Map<string, Record<string, string>>()
    if (fs.existsSync(mcpConfigPath)) {
      const raw = fs.readFileSync(mcpConfigPath, 'utf-8')
      const config = JSON.parse(raw)
      const mcpServers = config.mcpServers ?? config.servers ?? {}
      for (const [name, def] of Object.entries(mcpServers)) {
        servers.push(parseMcpEntry(name, def, true))
        const d = def as Record<string, unknown>
        if (d.env) serverEnvs.set(name, d.env as Record<string, string>)
      }
    }

    // Read disabled local MCP servers from gridwatch-mcp-disabled.json
    if (fs.existsSync(mcpDisabledPath)) {
      try {
        const raw = fs.readFileSync(mcpDisabledPath, 'utf-8')
        const disabled = JSON.parse(raw) as Record<string, unknown>
        for (const [name, def] of Object.entries(disabled)) {
          servers.push(parseMcpEntry(name, def, false))
        }
      } catch { /* ignore malformed disabled file */ }
    }

    // Apply disk-cached tools immediately (non-blocking)
    loadToolsCacheFromDisk()
    const serversNeedingRefresh: { server: McpServerData; env: Record<string, string> }[] = []
    for (const server of servers) {
      if (server.enabled && server.type === 'local' && server.command) {
        const cached = mcpToolsCache.get(server.name)
        if (cached) {
          server.tools = cached.tools
          server.toolCount = cached.tools.length
        }
        // Schedule refresh if cache is stale or missing
        if (!cached || Date.now() - cached.timestamp > MCP_TOOLS_CACHE_TTL) {
          serversNeedingRefresh.push({ server, env: serverEnvs.get(server.name) ?? {} })
        }
      }
    }

    // Trigger background refresh for stale tools (doesn't block response)
    if (serversNeedingRefresh.length > 0 && !mcpToolsRefreshing) {
      mcpToolsRefreshing = true
      Promise.all(
        serversNeedingRefresh.map(async ({ server, env }) => {
          const tools = await queryMcpTools(server.command!, server.args ?? [], env)
          if (tools.length > 0) {
            mcpToolsCache.set(server.name, { tools: tools.sort((a, b) => a.name.localeCompare(b.name)), timestamp: Date.now() })
          }
        })
      ).then(() => {
        saveToolsCacheToDisk()
        mcpServersCache = null // invalidate so next poll picks up fresh tools
      }).finally(() => { mcpToolsRefreshing = false })
    }

    // Scan most recent log for remote servers and connection times
    const logsDir = path.join(os.homedir(), '.copilot', 'logs')
    if (fs.existsSync(logsDir)) {
      const logFiles = fs.readdirSync(logsDir)
        .filter(f => f.startsWith('process-') && f.endsWith('.log'))
        .sort().reverse()

      const connectionTimes = new Map<string, number>()
      const seenRemote = new Set<string>()

      // Only scan the most recent log for remote servers and connection times
      if (logFiles[0]) {
        const logContent = await fs.promises.readFile(path.join(logsDir, logFiles[0]), 'utf-8')

        const remoteRe = /Starting remote MCP client for (\S+) with url: (\S+)/g
        let m: RegExpExecArray | null
        while ((m = remoteRe.exec(logContent)) !== null) {
          if (!seenRemote.has(m[1])) {
            seenRemote.add(m[1])
            servers.push({ name: m[1], type: 'remote', url: m[2], envVars: [], tools: [], enabled: true })
          }
        }

        const ideRe = /Connected to IDE MCP server: (.+)/g
        while ((m = ideRe.exec(logContent)) !== null) {
          const ideName = `ide-${m[1].split('(')[0].trim().toLowerCase().replace(/\s+/g, '-')}`
          if (!seenRemote.has(ideName)) {
            seenRemote.add(ideName)
            servers.push({ name: ideName, type: 'remote', url: m[1].trim(), envVars: [], tools: [], enabled: true })
          }
        }

        const connRe = /MCP client for (\S+) connected, took (\d+)ms/g
        while ((m = connRe.exec(logContent)) !== null) {
          connectionTimes.set(m[1], parseInt(m[2], 10))
        }

        // Assign connection times
        for (const server of servers) {
          const ct = connectionTimes.get(server.name)
          if (ct !== undefined) server.connectionTime = ct
        }
      }

      // For remote/IDE servers, fall back to log scanning for tool names
      const remoteServers = servers.filter(s => s.type === 'remote' && s.tools.length === 0)
      if (remoteServers.length > 0) {
        const allToolNames = new Set<string>()
        // Compiled once, not once per log file per server.
        const toolRes = remoteServers.map((rs) => new RegExp(
          `${rs.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[a-zA-Z_]+`,
          'g',
        ))
        for (const logFile of logFiles.slice(0, 10)) {
          const logContent = await fs.promises.readFile(path.join(logsDir, logFile), 'utf-8')
          for (const re of toolRes) {
            re.lastIndex = 0
            let tm: RegExpExecArray | null
            while ((tm = re.exec(logContent)) !== null) {
              allToolNames.add(tm[0])
            }
          }
        }
        for (const rs of remoteServers) {
          const prefix = rs.name + '-'
          const serverTools: McpTool[] = [...allToolNames]
            .filter(t => t.startsWith(prefix))
            .map(t => ({ name: t.slice(prefix.length) }))
            .sort((a, b) => a.name.localeCompare(b.name))
          rs.tools = serverTools
          rs.toolCount = serverTools.length
        }
      }
    }

    mcpServersCache = { data: servers, timestamp: Date.now() }
    return servers
  } catch {
    return []
  }
})

ipcMain.handle('mcp:show-config', async () => {
  if (fs.existsSync(mcpConfigPath)) {
    shell.showItemInFolder(mcpConfigPath)
  }
})

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

ipcMain.handle('mcp:toggle-server', async (_e, serverName: string): Promise<{ ok: boolean; enabled: boolean; error?: string }> => {
  try {
    if (typeof serverName !== 'string' || !serverName || PROTOTYPE_POLLUTION_KEYS.has(serverName)) {
      return { ok: false, enabled: false, error: 'Invalid server name' }
    }

    // Read current config
    const configRaw = fs.existsSync(mcpConfigPath) ? fs.readFileSync(mcpConfigPath, 'utf-8') : '{}'
    const config = JSON.parse(configRaw)
    const configKey = config.mcpServers ? 'mcpServers' : 'servers'
    const mcpServers: Record<string, unknown> = config[configKey] ?? {}

    // Read disabled store
    const disabledRaw = fs.existsSync(mcpDisabledPath) ? fs.readFileSync(mcpDisabledPath, 'utf-8') : '{}'
    const disabled: Record<string, unknown> = JSON.parse(disabledRaw)

    if (Object.prototype.hasOwnProperty.call(mcpServers, serverName)) {
      // Disable: move from config to disabled store
      disabled[serverName] = mcpServers[serverName]
      delete mcpServers[serverName]
      config[configKey] = mcpServers
      fs.writeFileSync(mcpConfigPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
      fs.writeFileSync(mcpDisabledPath, JSON.stringify(disabled, null, 2) + '\n', 'utf-8')
      mcpServersCache = null
      mcpToolsCache.delete(serverName)
      saveToolsCacheToDisk()
      return { ok: true, enabled: false }
    } else if (Object.prototype.hasOwnProperty.call(disabled, serverName)) {
      // Enable: move from disabled store back to config
      mcpServers[serverName] = disabled[serverName]
      delete disabled[serverName]
      config[configKey] = mcpServers
      fs.writeFileSync(mcpConfigPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
      if (Object.keys(disabled).length === 0) {
        if (fs.existsSync(mcpDisabledPath)) fs.unlinkSync(mcpDisabledPath)
      } else {
        fs.writeFileSync(mcpDisabledPath, JSON.stringify(disabled, null, 2) + '\n', 'utf-8')
      }
      mcpServersCache = null
      mcpToolsCache.delete(serverName)
      saveToolsCacheToDisk()
      return { ok: true, enabled: true }
    }

    return { ok: false, enabled: false, error: 'Server not found' }
  } catch (err) {
    return { ok: false, enabled: false, error: (err as Error).message }
  }
})

// ── Agents IPC ──────────────────────────────────────────────────────────

ipcMain.handle('agents:get-all', async (): Promise<CustomAgentData[]> => {
  const agentsDir = path.join(os.homedir(), '.copilot', 'agents')
  if (!fs.existsSync(agentsDir)) return []

  const agents: CustomAgentData[] = []
  try {
    for (const entry of fs.readdirSync(agentsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.agent.md')) continue
      const filePath = path.join(agentsDir, entry.name)
      const agentId = entry.name.replace(/\.agent\.md$/, '')

      let displayName = agentId
      let description = ''
      try {
        const content = fs.readFileSync(filePath, 'utf-8')
        const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---/)
        if (fmMatch && jsyaml) {
          const fm = jsyaml.load(fmMatch[1]) || {}
          if (typeof fm.name === 'string') displayName = fm.name
          if (typeof fm.description === 'string') description = fm.description
        }
      } catch { /* skip parse errors */ }

      const stat = fs.statSync(filePath)
      agents.push({
        name: agentId,
        displayName,
        description,
        files: [{
          name: entry.name,
          size: stat.size,
          modifiedAt: new Date(stat.mtimeMs).toISOString(),
        }],
        createdAt: new Date(stat.birthtimeMs).toISOString(),
        modifiedAt: new Date(stat.mtimeMs).toISOString(),
      })
    }
  } catch { /* skip */ }

  return agents.sort((a, b) => a.displayName.localeCompare(b.displayName))
})

const AGENT_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/
function isValidAgentName(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && name.length <= 100 && AGENT_NAME_PATTERN.test(name)
}

ipcMain.handle('agents:get-file', async (_e, agentName: string, fileName: string): Promise<string | null> => {
  if (!isValidAgentName(agentName) || typeof fileName !== 'string' || !fileName) return null
  const agentsDir = path.join(os.homedir(), '.copilot', 'agents')
  const expectedFile = `${agentName}.agent.md`
  if (fileName !== expectedFile) return null
  const filePath = path.join(agentsDir, expectedFile)
  if (!isPathWithin(filePath, agentsDir)) return null
  if (!fs.existsSync(filePath)) return null
  try {
    return fs.readFileSync(filePath, 'utf-8')
  } catch {
    return null
  }
})

// ── LSP IPC ─────────────────────────────────────────────────────────────

const lspConfigPath = path.join(os.homedir(), '.copilot', 'lsp-config.json')
const lspDisabledPath = path.join(os.homedir(), '.copilot', 'gridwatch-lsp-disabled.json')
let lspServersCache: { data: LspServerData[]; timestamp: number } | null = null
const LSP_CACHE_TTL = 10_000

function parseLspEntry(name: string, def: unknown, enabled: boolean): LspServerData {
  const d = def as Record<string, unknown>
  return {
    name,
    command: typeof d.command === 'string' ? d.command : '',
    args: Array.isArray(d.args) ? d.args.map(String) : [],
    fileExtensions: (typeof d.fileExtensions === 'object' && d.fileExtensions !== null)
      ? d.fileExtensions as Record<string, string> : {},
    enabled,
  }
}

ipcMain.handle('lsp:get-servers', async (): Promise<LspServerData[]> => {
  if (lspServersCache && Date.now() - lspServersCache.timestamp < LSP_CACHE_TTL) {
    return lspServersCache.data
  }
  try {
    const servers: LspServerData[] = []

    // Read enabled servers
    if (fs.existsSync(lspConfigPath)) {
      const raw = fs.readFileSync(lspConfigPath, 'utf-8')
      const config = JSON.parse(raw)
      const lspServers: Record<string, unknown> = config.lspServers ?? {}
      for (const [name, def] of Object.entries(lspServers)) {
        servers.push(parseLspEntry(name, def, true))
      }
    }

    // Read disabled servers
    if (fs.existsSync(lspDisabledPath)) {
      try {
        const raw = fs.readFileSync(lspDisabledPath, 'utf-8')
        const disabled: Record<string, unknown> = JSON.parse(raw)
        for (const [name, def] of Object.entries(disabled)) {
          servers.push(parseLspEntry(name, def, false))
        }
      } catch { /* ignore malformed disabled file */ }
    }

    const sorted = servers.sort((a, b) => a.name.localeCompare(b.name))
    lspServersCache = { data: sorted, timestamp: Date.now() }
    return sorted
  } catch {
    return []
  }
})

ipcMain.handle('lsp:toggle-server', async (_e, serverName: string): Promise<{ ok: boolean; enabled: boolean; error?: string }> => {
  try {
    if (typeof serverName !== 'string' || !serverName || PROTOTYPE_POLLUTION_KEYS.has(serverName)) {
      return { ok: false, enabled: false, error: 'Invalid server name' }
    }

    // Read current config
    const configRaw = fs.existsSync(lspConfigPath) ? fs.readFileSync(lspConfigPath, 'utf-8') : '{}'
    const config = JSON.parse(configRaw)
    const lspServers: Record<string, unknown> = config.lspServers ?? {}

    // Read disabled store
    const disabledRaw = fs.existsSync(lspDisabledPath) ? fs.readFileSync(lspDisabledPath, 'utf-8') : '{}'
    const disabled: Record<string, unknown> = JSON.parse(disabledRaw)

    if (Object.prototype.hasOwnProperty.call(lspServers, serverName)) {
      // Disable: move from config to disabled store
      disabled[serverName] = lspServers[serverName]
      delete lspServers[serverName]
      config.lspServers = lspServers
      fs.writeFileSync(lspConfigPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
      fs.writeFileSync(lspDisabledPath, JSON.stringify(disabled, null, 2) + '\n', 'utf-8')
      lspServersCache = null
      return { ok: true, enabled: false }
    } else if (Object.prototype.hasOwnProperty.call(disabled, serverName)) {
      // Enable: move from disabled store back to config
      lspServers[serverName] = disabled[serverName]
      delete disabled[serverName]
      config.lspServers = lspServers
      fs.writeFileSync(lspConfigPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
      if (Object.keys(disabled).length === 0) {
        if (fs.existsSync(lspDisabledPath)) fs.unlinkSync(lspDisabledPath)
      } else {
        fs.writeFileSync(lspDisabledPath, JSON.stringify(disabled, null, 2) + '\n', 'utf-8')
      }
      lspServersCache = null
      return { ok: true, enabled: true }
    }

    return { ok: false, enabled: false, error: 'Server not found' }
  } catch (err) {
    return { ok: false, enabled: false, error: (err as Error).message }
  }
})

// ── Allowed Directories IPC ──────────────────────────────────────────────────

const copilotConfigPath = path.join(os.homedir(), '.copilot', 'config.json')
let allowedDirsCache: { data: AllowedDirectory[]; timestamp: number } | null = null
const DIRS_CACHE_TTL = 10_000

/** Max permitted length for a directory path string */
const MAX_DIR_PATH_LENGTH = 4096

/** Characters that must not appear in a managed directory path */
const SHELL_METACHAR_IN_PATH = /[;|&`$()><\0%]/

function isValidDirPath(p: unknown): p is string {
  if (typeof p !== 'string') return false
  if (!p || p.length > MAX_DIR_PATH_LENGTH) return false
  if (SHELL_METACHAR_IN_PATH.test(p)) return false
  // Must be absolute
  if (!path.isAbsolute(p)) return false
  // Reject paths containing '..' segments (path traversal guard)
  const parts = p.split(/[\\/]/)
  if (parts.includes('..')) return false
  return true
}

/** Read the Copilot CLI config.json, stripping leading comments */
function readCopilotConfig(): Record<string, unknown> {
  if (!fs.existsSync(copilotConfigPath)) return {}
  try {
    const raw = fs.readFileSync(copilotConfigPath, 'utf-8')
    // config.json may have leading // comments — strip them before parsing
    const jsonStr = raw.replace(/^\s*\/\/[^\n]*\n/gm, '')
    const parsed = JSON.parse(jsonStr)
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as Record<string, unknown>
  } catch {
    return {}
  }
}

/** Write back to config.json preserving the leading comment */
function writeCopilotConfig(config: Record<string, unknown>): void {
  const comment = '// User settings belong in settings.json.\n// This file is managed automatically.\n'
  fs.writeFileSync(copilotConfigPath, comment + JSON.stringify(config, null, 2) + '\n', 'utf-8')
}

function readTrustedFolders(): string[] {
  const config = readCopilotConfig()
  const folders = config.trustedFolders
  if (!Array.isArray(folders)) return []
  return folders.filter((f): f is string => isValidDirPath(f))
}

function writeTrustedFolders(folders: string[]): void {
  const config = readCopilotConfig()
  config.trustedFolders = folders
  writeCopilotConfig(config)
}

ipcMain.handle('dirs:get-all', async (): Promise<AllowedDirectory[]> => {
  if (allowedDirsCache && Date.now() - allowedDirsCache.timestamp < DIRS_CACHE_TTL) {
    return allowedDirsCache.data
  }
  try {
    const folders = readTrustedFolders()
    const data: AllowedDirectory[] = folders.map((p) => ({
      path: p,
      addedAt: '',
      exists: fs.existsSync(p),
    }))
    allowedDirsCache = { data, timestamp: Date.now() }
    return data
  } catch {
    return []
  }
})

ipcMain.handle('dirs:add', async (): Promise<{ ok: boolean; directory?: AllowedDirectory; error?: string }> => {
  if (!win) return { ok: false, error: 'No window available' }
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Add Trusted Directory',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (canceled || !filePaths.length) return { ok: false, error: 'Cancelled' }

    const selected = filePaths[0]

    if (!isValidDirPath(selected)) {
      return { ok: false, error: 'Invalid directory path' }
    }
    if (PROTOTYPE_POLLUTION_KEYS.has(selected)) {
      return { ok: false, error: 'Invalid directory path' }
    }
    if (!fs.existsSync(selected)) {
      return { ok: false, error: 'Directory does not exist' }
    }
    const stat = fs.statSync(selected)
    if (!stat.isDirectory()) {
      return { ok: false, error: 'Selected path is not a directory' }
    }

    const existing = readTrustedFolders()
    if (existing.includes(selected)) {
      return { ok: false, error: 'Directory is already in the trusted list' }
    }

    writeTrustedFolders([...existing, selected])
    allowedDirsCache = null

    return {
      ok: true,
      directory: { path: selected, addedAt: '', exists: true },
    }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('dirs:remove', async (_e, dirPath: string): Promise<{ ok: boolean; error?: string }> => {
  try {
    if (!isValidDirPath(dirPath)) {
      return { ok: false, error: 'Invalid directory path' }
    }
    if (PROTOTYPE_POLLUTION_KEYS.has(dirPath)) {
      return { ok: false, error: 'Invalid directory path' }
    }

    const existing = readTrustedFolders()
    const next = existing.filter((p) => p !== dirPath)
    if (next.length === existing.length) {
      return { ok: false, error: 'Directory not found in trusted list' }
    }

    writeTrustedFolders(next)
    allowedDirsCache = null
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

// ── Auto-tag rules ────────────────────────────────────────────────────────────
// Directory → tags rules. Sessions whose gitRoot/cwd falls under a rule's
// directory are auto-tagged at load time (derived, never written to session files).

const autoTagRulesPath = path.join(os.homedir(), '.copilot', 'gridwatch-autotag-rules.json')

const MAX_TAG_LENGTH = 50

/** Normalise + validate a list of tag strings (lowercase, hyphenated, deduped). */
function sanitiseTags(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const out: string[] = []
  for (const raw of input) {
    if (typeof raw !== 'string') continue
    const t = raw.trim().toLowerCase().replace(/\s+/g, '-')
    if (!t || t.length > MAX_TAG_LENGTH) continue
    if (PROTOTYPE_POLLUTION_KEYS.has(t)) continue
    if (!out.includes(t)) out.push(t)
  }
  return out
}

/** Canonical form of a path for comparison — resolved, and case-folded on case-insensitive platforms. */
function canonicalPath(p: string): string {
  let r = path.resolve(p)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    r = r.toLowerCase()
  }
  return r
}

/** Path-boundary-safe, platform-aware match: dir equals rulePath or is a descendant. */
function dirMatchesRule(sessionDir: string, rulePath: string): boolean {
  try {
    const a = canonicalPath(sessionDir)
    const b = canonicalPath(rulePath)
    if (a === b) return true
    const rel = path.relative(b, a)
    // Descendant when the relative path is non-empty, not upward (`..`), and not absolute.
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
  } catch {
    return false
  }
}

function readAutoTagRules(): AutoTagRule[] {
  try {
    if (!fs.existsSync(autoTagRulesPath)) return []
    const parsed = JSON.parse(fs.readFileSync(autoTagRulesPath, 'utf-8'))
    const rules = parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>).rules
      : null
    if (!Array.isArray(rules)) return []
    const out: AutoTagRule[] = []
    for (const r of rules) {
      if (!r || typeof r !== 'object') continue
      const rule = r as Record<string, unknown>
      const p = rule.path
      if (!isValidDirPath(p) || PROTOTYPE_POLLUTION_KEYS.has(p)) continue
      const tags = sanitiseTags(rule.tags)
      if (tags.length === 0) continue
      // Fall back to a deterministic id (derived from the path) so hand-edited,
      // id-less rules remain stable across reads and can still be removed.
      const id = typeof rule.id === 'string' && rule.id
        ? rule.id
        : 'path-' + createHash('sha1').update(canonicalPath(p)).digest('hex').slice(0, 12)
      out.push({ id, path: p, tags })
    }
    return out
  } catch {
    return []
  }
}

function writeAutoTagRules(rules: AutoTagRule[]): void {
  fs.writeFileSync(autoTagRulesPath, JSON.stringify({ rules }, null, 2), 'utf-8')
}

ipcMain.handle('autotag:get-rules', async (): Promise<AutoTagRule[]> => {
  try {
    return readAutoTagRules()
  } catch {
    return []
  }
})

/** All tags currently in use (manual + auto) — powers the rule tag typeahead. */
ipcMain.handle('autotag:get-known-tags', async (): Promise<string[]> => {
  try {
    const sessions = await loadAllSessions()
    const set = new Set<string>()
    for (const s of sessions) {
      for (const t of s.tags ?? []) set.add(t)
      for (const t of s.autoTags ?? []) set.add(t)
    }
    return Array.from(set).sort()
  } catch {
    return []
  }
})

ipcMain.handle('autotag:pick-directory', async (): Promise<{ ok: boolean; path?: string; error?: string }> => {
  if (!win) return { ok: false, error: 'No window available' }
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Choose Directory for Auto-Tag Rule',
      properties: ['openDirectory'],
    })
    if (canceled || !filePaths.length) return { ok: false, error: 'Cancelled' }
    const selected = filePaths[0]
    if (!isValidDirPath(selected) || PROTOTYPE_POLLUTION_KEYS.has(selected)) {
      return { ok: false, error: 'Invalid directory path' }
    }
    return { ok: true, path: selected }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('autotag:add-rule', async (_e, dirPath: string, tags: string[]): Promise<{ ok: boolean; rule?: AutoTagRule; error?: string }> => {
  try {
    if (!isValidDirPath(dirPath) || PROTOTYPE_POLLUTION_KEYS.has(dirPath)) {
      return { ok: false, error: 'Invalid directory path' }
    }
    const cleanTags = sanitiseTags(tags)
    if (cleanTags.length === 0) {
      return { ok: false, error: 'Enter at least one tag' }
    }
    const existing = readAutoTagRules()
    if (existing.some((r) => canonicalPath(r.path) === canonicalPath(dirPath))) {
      return { ok: false, error: 'A rule for this directory already exists' }
    }
    const rule: AutoTagRule = { id: randomUUID(), path: dirPath, tags: cleanTags }
    writeAutoTagRules([...existing, rule])
    invalidateSessionsCache()
    return { ok: true, rule }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

ipcMain.handle('autotag:remove-rule', async (_e, id: string): Promise<{ ok: boolean; error?: string }> => {
  try {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'Invalid rule id' }
    const existing = readAutoTagRules()
    const next = existing.filter((r) => r.id !== id)
    if (next.length === existing.length) {
      return { ok: false, error: 'Rule not found' }
    }
    writeAutoTagRules(next)
    invalidateSessionsCache()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
})

