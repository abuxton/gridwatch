// GridWatch's own metadata for Claude Code sessions (tags, notes, pin, title).
//
// Claude transcripts are never written to, so this lives in GridWatch's app-data folder as
// <baseDir>/<sessionId>.json. No Electron imports, so it can be unit-tested.

import fs from 'node:fs'
import path from 'node:path'

export interface ClaudeMeta {
  tags: string[]
  notes: string
  pinned: boolean
  /** User-chosen title; overrides Claude's ai-title/custom-title. */
  title?: string
}

export function claudeMetaFile(baseDir: string, sessionId: string): string {
  return path.join(baseDir, `${sessionId}.json`)
}

/** Normalise whatever was stored; anything malformed falls back to empty defaults. */
export function parseClaudeMeta(raw: unknown): ClaudeMeta {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const title = typeof o.title === 'string' ? o.title.trim() : ''
  const meta: ClaudeMeta = {
    tags: Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === 'string') : [],
    notes: typeof o.notes === 'string' ? o.notes : '',
    pinned: o.pinned === true,
  }
  if (title) meta.title = title
  return meta
}

const META_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i

/** GridWatch's own metadata files are exactly <session uuid>.json. */
export function isClaudeMetaFileName(name: string): boolean {
  return META_FILE.test(name)
}

async function metaFiles(dir: string): Promise<string[]> {
  let entries: fs.Dirent[]
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { return [] }
  return entries.filter((e) => e.isFile() && isClaudeMetaFileName(e.name)).map((e) => path.join(dir, e.name))
}

export async function countClaudeMetaFiles(dir: string): Promise<number> {
  return (await metaFiles(dir)).length
}

/** Remove GridWatch's Claude metadata files; anything else in the folder is left alone. */
export async function clearClaudeMetaFiles(dir: string): Promise<{ removed: number }> {
  let removed = 0
  for (const f of await metaFiles(dir)) {
    try {
      await fs.promises.rm(f)
      removed++
    } catch { /* already gone */ }
  }
  return { removed }
}
