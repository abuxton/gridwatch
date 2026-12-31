// ── Claude desktop app data (read-only) ───────────────────────────────────────
//
// The Claude desktop app keeps three things on disk that GridWatch can use:
//   • Code-tab sessions: <desktop>/claude-code-sessions/<account>/<org>/local_<id>.json. Each one
//     names the Claude Code transcript (cliSessionId) that GridWatch already lists.
//   • claude.ai project names: the renderer's Local Storage (a LevelDB folder).
//   • A cache of recently loaded project messages: the renderer's IndexedDB (a LevelDB folder).
//     Values there are Chromium IndexedDB records: a small wrapper, often Snappy-compressed,
//     around a Blink envelope and a V8-serialised object.
//
// All of it is internal to the desktop app and changes between releases, so everything here is
// parsed defensively and a record that can't be read is skipped. Nothing is ever written to the
// desktop app's folders; LevelDB files are only read, never locked. The cache only holds what the
// app has loaded recently, so it is a partial view, not a full history.
//
// This module has no Electron imports so the CLI and the tests can use it.

import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

export function claudeDesktopDir(): string {
  return path.join(os.homedir(), 'Library', 'Application Support', 'Claude')
}

export function claudeDesktopLocalStorageDir(desktopDir = claudeDesktopDir()): string {
  return path.join(desktopDir, 'Local Storage', 'leveldb')
}

export function claudeDesktopCacheDir(desktopDir = claudeDesktopDir()): string {
  return path.join(desktopDir, 'IndexedDB', 'https_claude.ai_0.indexeddb.leveldb')
}

/** Where GridWatch keeps its record of desktop messages; `userData` is GridWatch's app-data folder. */
export function desktopRecordFile(userData = path.join(os.homedir(), 'Library', 'Application Support', 'GridWatch')): string {
  return path.join(userData, 'claude-desktop', 'messages.jsonl')
}

// ── Snappy (raw block format, decompress only) ────────────────────────────────

function readVarint(b: Uint8Array, pos: number): [number, number] {
  let result = 0
  let mul = 1
  for (let i = 0; i < 10; i++) {
    if (pos >= b.length) throw new Error('truncated varint')
    const c = b[pos++]
    result += (c & 0x7f) * mul
    if (c < 0x80) return [result, pos]
    mul *= 128
  }
  throw new Error('varint too long')
}

const MAX_SNAPPY_OUTPUT = 64 * 1024 * 1024

export function snappyUncompress(b: Uint8Array): Buffer {
  const [len, start] = readVarint(b, 0)
  let pos = start
  if (len > MAX_SNAPPY_OUTPUT) throw new Error('snappy output too large')
  const out = Buffer.allocUnsafe(len)
  let o = 0
  while (pos < b.length) {
    const tag = b[pos++]
    const kind = tag & 3
    if (kind === 0) {
      let n = tag >> 2
      if (n >= 60) {
        const bytes = n - 59
        if (pos + bytes > b.length) throw new Error('truncated literal length')
        n = 0
        for (let i = 0; i < bytes; i++) n += b[pos + i] * 2 ** (8 * i)
        pos += bytes
      }
      n += 1
      if (pos + n > b.length || o + n > len) throw new Error('literal out of range')
      out.set(b.subarray(pos, pos + n), o)
      pos += n
      o += n
      continue
    }
    let n: number
    let offset: number
    if (kind === 1) {
      if (pos >= b.length) throw new Error('truncated copy')
      n = ((tag >> 2) & 7) + 4
      offset = ((tag >> 5) << 8) | b[pos++]
    } else {
      const bytes = kind === 2 ? 2 : 4
      if (pos + bytes > b.length) throw new Error('truncated copy')
      n = (tag >> 2) + 1
      offset = 0
      for (let i = 0; i < bytes; i++) offset += b[pos + i] * 2 ** (8 * i)
      pos += bytes
    }
    if (offset === 0 || offset > o || o + n > len) throw new Error('copy out of range')
    // Byte by byte: copies may overlap their own output (run-length style).
    for (let i = 0; i < n; i++, o++) out[o] = out[o - offset]
  }
  if (o !== len) throw new Error('snappy length mismatch')
  return out
}

// ── LevelDB (tables and write-ahead log) ──────────────────────────────────────

interface Versioned { seq: number; value: Buffer | null }

function* blockEntries(blk: Buffer): Generator<[Buffer, Buffer]> {
  if (blk.length < 4) return
  const restarts = blk.readUInt32LE(blk.length - 4)
  const end = blk.length - 4 - 4 * restarts
  let pos = 0
  let key = Buffer.alloc(0)
  while (pos < end) {
    let shared: number, nonShared: number, valueLen: number
    ;[shared, pos] = readVarint(blk, pos)
    ;[nonShared, pos] = readVarint(blk, pos)
    ;[valueLen, pos] = readVarint(blk, pos)
    if (shared > key.length || pos + nonShared + valueLen > end) throw new Error('bad block entry')
    key = Buffer.concat([key.subarray(0, shared), blk.subarray(pos, pos + nonShared)])
    pos += nonShared
    yield [key, blk.subarray(pos, pos + valueLen)]
    pos += valueLen
  }
}

function readBlock(file: Buffer, handle: Uint8Array): Buffer {
  const [offset, p] = readVarint(handle, 0)
  const [size] = readVarint(handle, p)
  if (offset + size + 1 > file.length) throw new Error('block out of range')
  const data = file.subarray(offset, offset + size)
  const type = file[offset + size]
  if (type === 0) return data
  if (type === 1) return snappyUncompress(data)
  throw new Error(`unsupported block compression ${type}`)
}

function readTable(file: Buffer, put: (key: Buffer, seq: number, value: Buffer | null) => void): void {
  if (file.length < 48) throw new Error('table too short')
  const footer = file.subarray(file.length - 48)
  let [, p] = readVarint(footer, 0) // metaindex offset
  ;[, p] = readVarint(footer, p) // metaindex size
  const index = readBlock(file, footer.subarray(p))
  for (const [, handle] of blockEntries(index)) {
    for (const [ikey, value] of blockEntries(readBlock(file, handle))) {
      if (ikey.length < 8) continue
      const trailer = ikey.readBigUInt64LE(ikey.length - 8)
      put(ikey.subarray(0, ikey.length - 8), Number(trailer >> 8n), (trailer & 0xffn) === 1n ? value : null)
    }
  }
}

const LOG_BLOCK = 32768

function readLog(file: Buffer, put: (key: Buffer, seq: number, value: Buffer | null) => void): void {
  const records: Buffer[] = []
  let parts: Buffer[] = []
  let pos = 0
  while (pos + 7 <= file.length) {
    const left = LOG_BLOCK - (pos % LOG_BLOCK)
    if (left < 7) { pos += left; continue }
    const len = file.readUInt16LE(pos + 4)
    const type = file[pos + 6]
    // A torn tail (the app is still writing) ends the log.
    if (pos + 7 + len > file.length) break
    const frag = file.subarray(pos + 7, pos + 7 + len)
    pos += 7 + len
    if (type === 1) records.push(frag)
    else if (type === 2) parts = [frag]
    else if (type === 3) parts.push(frag)
    else if (type === 4) { parts.push(frag); records.push(Buffer.concat(parts)); parts = [] }
  }
  for (const r of records) {
    if (r.length < 12) continue
    let seq = Number(r.readBigUInt64LE(0))
    const count = r.readUInt32LE(8)
    let p = 12
    try {
      for (let i = 0; i < count && p < r.length; i++, seq++) {
        const tag = r[p++]
        let kl: number
        ;[kl, p] = readVarint(r, p)
        const key = r.subarray(p, p + kl)
        p += kl
        if (tag === 1) {
          let vl: number
          ;[vl, p] = readVarint(r, p)
          if (p + vl > r.length) break
          put(key, seq, r.subarray(p, p + vl))
          p += vl
        } else {
          put(key, seq, null)
        }
      }
    } catch { /* a malformed batch: keep the records read so far */ }
  }
}

/** Fingerprint of a LevelDB folder (names, sizes, mtimes), to skip re-reading unchanged data. */
export async function levelDbFingerprint(dir: string): Promise<string | null> {
  try {
    const names = (await fs.readdir(dir)).filter((n) => /\.(ldb|log)$/.test(n)).sort()
    const parts = await Promise.all(names.map(async (n) => {
      const st = await fs.stat(path.join(dir, n))
      return `${n}:${st.size}:${st.mtimeMs}`
    }))
    return parts.join('|')
  } catch {
    return null
  }
}

/** The live value for each key in a LevelDB folder. Unreadable files are skipped. */
export async function readLevelDb(dir: string): Promise<Map<string, Buffer>> {
  const latest = new Map<string, Versioned>()
  const put = (key: Buffer, seq: number, value: Buffer | null) => {
    const k = key.toString('latin1')
    const cur = latest.get(k)
    // Copy values out so a whole file buffer isn't kept alive by one small slice.
    if (!cur || seq >= cur.seq) latest.set(k, { seq, value: value && Buffer.from(value) })
  }
  const names = await fs.readdir(dir).catch(() => [] as string[])
  for (const n of names) {
    if (!/\.(ldb|log)$/.test(n)) continue
    try {
      const file = await fs.readFile(path.join(dir, n))
      if (n.endsWith('.ldb')) readTable(file, put)
      else readLog(file, put)
    } catch { /* a missing, compacted or damaged file: use the others */ }
  }
  const out = new Map<string, Buffer>()
  for (const [k, v] of latest) if (v.value) out.set(k, v.value)
  return out
}

// ── V8 serialised values (the subset the desktop app writes) ──────────────────

const MAX_DEPTH = 200

export function deserializeV8(b: Buffer, start = 0): unknown {
  let pos = start
  const refs: unknown[] = []
  const varint = () => { const [v, p] = readVarint(b, pos); pos = p; return v }
  const bytes = (n: number) => {
    if (pos + n > b.length) throw new Error('truncated value')
    const s = b.subarray(pos, pos + n)
    pos += n
    return s
  }
  const zigzag = () => { const v = varint(); return v % 2 ? -(v + 1) / 2 : v / 2 }
  const header = () => {
    // A Blink envelope (version, optional trailer-offset tag) can precede the V8 header.
    while (b[pos] === 0xff) {
      pos++
      varint()
      if (b[pos] === 0xfe) pos += 13
    }
  }
  const read = (depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new Error('value nested too deeply')
    let tag = bytes(1)[0]
    while (tag === 0x00) tag = bytes(1)[0] // padding
    switch (String.fromCharCode(tag)) {
      case '_': return undefined
      case '0': return null
      case 'T': return true
      case 'F': return false
      case 'I': return zigzag()
      case 'U': return varint()
      case 'N': return bytes(8).readDoubleLE(0)
      case '"': return bytes(varint()).toString('latin1')
      case 'c': return bytes(varint()).toString('utf16le')
      case 'S': return bytes(varint()).toString('utf8')
      case '^': return refs[varint()]
      case 'D': { const d = new Date(bytes(8).readDoubleLE(0)); refs.push(d); return d }
      case 'o': {
        const obj: Record<string, unknown> = {}
        refs.push(obj)
        while (b[pos] !== 0x7b /* { */) {
          const key = read(depth + 1)
          obj[String(key)] = read(depth + 1)
        }
        pos++
        varint()
        return obj
      }
      case 'A': {
        const n = varint()
        if (n > b.length) throw new Error('array too long')
        const arr: unknown[] = []
        refs.push(arr)
        for (let i = 0; i < n; i++) {
          if (b[pos] === 0x2d /* - hole */) { pos++; arr.push(undefined); continue }
          arr.push(read(depth + 1))
        }
        while (b[pos] !== 0x24 /* $ */) { read(depth + 1); read(depth + 1) } // extra properties
        pos++
        varint()
        varint()
        return arr
      }
      case 'a': {
        const n = varint()
        if (n > b.length) throw new Error('array too long')
        const arr: unknown[] = []
        refs.push(arr)
        while (b[pos] !== 0x40 /* @ */) {
          const key = read(depth + 1)
          const value = read(depth + 1)
          const i = Number(key)
          if (Number.isInteger(i) && i >= 0 && i < n) arr[i] = value
        }
        pos++
        varint()
        varint()
        return arr
      }
      default:
        throw new Error(`unsupported V8 tag 0x${tag.toString(16)}`)
    }
  }
  header()
  return read(0)
}

/** Decodes a Chromium IndexedDB record value into the stored JS value, or null if it isn't one. */
export function decodeIndexedDbValue(v: Buffer): unknown {
  // Chromium marks a Snappy-compressed value with 0xFF 0x11 0x02 before the compressed stream.
  const marker = v.indexOf(Buffer.from([0xff, 0x11, 0x02]))
  if (marker !== -1) {
    try { return deserializeV8(snappyUncompress(v.subarray(marker + 3))) } catch { /* not compressed after all */ }
  }
  // Uncompressed: the V8 header is 0xFF <version> then the first value, usually an object.
  for (let i = v.indexOf(0xff); i !== -1 && i < 256; i = v.indexOf(0xff, i + 1)) {
    if (v[i + 1] >= 13 && v[i + 1] <= 16 && v[i + 2] === 0x6f /* o */) {
      try { return deserializeV8(v, i) } catch { return null }
    }
  }
  return null
}

// ── Messages, projects and sessions ───────────────────────────────────────────

export interface DesktopMessage {
  id: string
  channelId: string
  createdAt: string
  body: string
  /** The agent that wrote it, when the record says; otherwise the message came from a person. */
  authorAgentId?: string
}

function collectMessages(value: unknown, out: Map<string, DesktopMessage>, depth = 0): void {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const v of value) collectMessages(v, out, depth + 1)
    return
  }
  const o = value as Record<string, unknown>
  if (typeof o.id === 'string' && typeof o.channel_id === 'string' && typeof o.created_at === 'string' && typeof o.body === 'string') {
    out.set(o.id, {
      id: o.id,
      channelId: o.channel_id,
      createdAt: o.created_at,
      body: o.body,
      authorAgentId: typeof o.author_agent_id === 'string' ? o.author_agent_id : undefined,
    })
  }
  for (const v of Object.values(o)) collectMessages(v, out, depth + 1)
}

/** Messages in the desktop app's claude.ai cache, oldest first. */
export async function readCachedMessages(desktopDir = claudeDesktopDir()): Promise<DesktopMessage[]> {
  const db = await readLevelDb(claudeDesktopCacheDir(desktopDir))
  const out = new Map<string, DesktopMessage>()
  // No text pre-filter: Snappy can split a field name across a back-reference.
  for (const v of db.values()) collectMessages(decodeIndexedDbValue(v), out)
  return [...out.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export interface DesktopProject { id: string; title: string }

function localStorageText(v: Buffer): string {
  // Chromium Local Storage values start with 0 (UTF-16LE) or 1 (Latin-1).
  return v[0] === 0 ? v.subarray(1).toString('utf16le') : v.subarray(1).toString('latin1')
}

function collectProjects(value: unknown, out: Map<string, string>, depth = 0): void {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) { for (const v of value) collectProjects(v, out, depth + 1); return }
  const o = value as Record<string, unknown>
  if (o.kind === 'epitaxy-project' && typeof o.key === 'string' && typeof o.title === 'string') {
    out.set(o.key.replace(/^epitaxy-project:/, ''), o.title)
  }
  for (const v of Object.values(o)) collectProjects(v, out, depth + 1)
}

/** Project names the desktop app remembers (its recents list), by channel id. */
export async function readProjects(desktopDir = claudeDesktopDir()): Promise<DesktopProject[]> {
  const db = await readLevelDb(claudeDesktopLocalStorageDir(desktopDir))
  const out = new Map<string, string>()
  for (const v of db.values()) {
    if (!v.includes('epitaxy-project')) continue
    try { collectProjects(JSON.parse(localStorageText(v)), out) } catch { /* not JSON */ }
  }
  return [...out].map(([id, title]) => ({ id, title }))
}

export interface DesktopSession {
  id: string
  cliSessionId: string
  /** Unset when the app only has its placeholder ("Local session (from a project)"). */
  title?: string
  cwd?: string
  model?: string
  createdAt?: string
  lastActivityAt?: string
  starred: boolean
  archived: boolean
  /** Spawned from a claude.ai project thread, rather than started directly in the Code tab. */
  fromProject: boolean
}

const iso = (v: unknown): string | undefined => (typeof v === 'number' && Number.isFinite(v) ? new Date(v).toISOString() : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

export function parseDesktopSession(raw: unknown): DesktopSession | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const id = str(o.sessionId)
  const cliSessionId = str(o.cliSessionId)
  if (!id || !cliSessionId) return null
  return {
    id,
    cliSessionId,
    // Every title is marked "auto", good or not, so only the placeholder's wording identifies it.
    title: /^Local session\b/.test(str(o.title) ?? '') ? undefined : str(o.title),
    cwd: str(o.cwd),
    model: str(o.model),
    createdAt: iso(o.createdAt),
    lastActivityAt: iso(o.lastActivityAt),
    starred: o.isStarred === true,
    archived: o.isArchived === true,
    fromProject: (o.remoteControlSpawn as { projectThreadChild?: unknown } | undefined)?.projectThreadChild === true,
  }
}

const TITLE_MAX = 80
const XML_ENTITIES = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' }

/**
 * A title for a project-spawned session from its first prompt. Projects start these sessions with
 * <wake …><project id="chan_…"><message from="human">text</message> or
 * <relay …><cited id="cmsg_…" author="user">text</cited>. A message id starts with its channel
 * id's 24 characters, so `projects` (channel id → title) names the project either way.
 */
export function projectSessionTitle(prompt: string, projects: Map<string, string>): string | undefined {
  if (!prompt.startsWith('<relay') && !prompt.startsWith('<wake')) return undefined
  const channel = /<project id="chan_(\w+)"/.exec(prompt)?.[1] ?? /cmsg_(\w{24})/.exec(prompt)?.[1]
  const project = channel ? projects.get(`chan_${channel}`) : undefined
  let text = /<(cited|message)\b[^>]*(?:author="user"|from="human")[^>]*>([\s\S]*?)<\/\1>/.exec(prompt)?.[2]
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&(quot|apos|lt|gt|amp);/g, (_, e: keyof typeof XML_ENTITIES) => XML_ENTITIES[e])
    .replace(/\s+/g, ' ').trim()
  if (text && text.length > TITLE_MAX) text = `${text.slice(0, TITLE_MAX - 1)}…`
  if (project && text) return `${project}: ${text}`
  return project ?? text
}

/** Code-tab sessions the desktop app has recorded, newest activity first. */
export async function readDesktopSessions(desktopDir = claudeDesktopDir()): Promise<DesktopSession[]> {
  const root = path.join(desktopDir, 'claude-code-sessions')
  const out: DesktopSession[] = []
  const list = (dir: string) => fs.readdir(dir).catch(() => [] as string[])
  for (const account of await list(root)) {
    for (const org of await list(path.join(root, account))) {
      const dir = path.join(root, account, org)
      for (const f of (await list(dir)).filter((n) => /^local_.*\.json$/.test(n))) {
        try {
          const s = parseDesktopSession(JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')))
          if (s) out.push(s)
        } catch { /* half-written or not JSON: skip */ }
      }
    }
  }
  return out.sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''))
}

// ── GridWatch's own record of messages (the cache forgets; this doesn't) ──────

/** Messages GridWatch has recorded, the latest version of each, oldest first. */
export async function readRecordedMessages(file: string): Promise<DesktopMessage[]> {
  let text: string
  try { text = await fs.readFile(file, 'utf8') } catch { return [] }
  const out = new Map<string, DesktopMessage>()
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const m = JSON.parse(line) as DesktopMessage
      if (typeof m.id === 'string' && typeof m.channelId === 'string' && typeof m.body === 'string') out.set(m.id, m)
    } catch { /* torn last line */ }
  }
  return [...out.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** Cached and recorded messages merged; the cached copy wins as it is the newest. */
export function mergeMessages(recorded: DesktopMessage[], cached: DesktopMessage[]): DesktopMessage[] {
  const out = new Map<string, DesktopMessage>()
  for (const m of recorded) out.set(m.id, m)
  for (const m of cached) out.set(m.id, m)
  return [...out.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}

/**
 * Appends messages that are new or changed to GridWatch's record file. `seen` maps message id to
 * a body hash, so after the first call only ids are kept in memory, never the bodies.
 */
export async function recordMessages(file: string, messages: DesktopMessage[], seen: Map<string, number>): Promise<number> {
  if (seen.size === 0) for (const m of await readRecordedMessages(file)) seen.set(m.id, hash(m.body))
  const lines: string[] = []
  for (const m of messages) {
    const h = hash(m.body)
    if (seen.get(m.id) === h) continue
    seen.set(m.id, h)
    lines.push(JSON.stringify(m))
  }
  if (lines.length) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.appendFile(file, lines.join('\n') + '\n', 'utf8')
  }
  return lines.length
}
