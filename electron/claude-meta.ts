// GridWatch's own metadata for Claude Code sessions (tags, notes, pin, title).
//
// Claude transcripts are never written to, so this lives in GridWatch's app-data folder as
// <baseDir>/<sessionId>.json. No Electron imports, so it can be unit-tested.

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
