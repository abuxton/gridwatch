// Reads the handful of Claude Code settings GridWatch shows, and validates GridWatch's own
// Claude data folder setting. No Electron imports, so it can be unit-tested.
//
// Only `model`, `permissions.defaultMode` and `permissions.additionalDirectories` are read from
// <claude dir>/settings.json. settings.local.json is never opened, and nothing is written.

import fs from 'node:fs'
import path from 'node:path'

export interface ClaudeCodeSettings {
  found: boolean
  model?: string
  permissionMode?: string
  additionalDirectories: string[]
}

export async function readClaudeCodeSettings(claudeDir: string, homeDir: string): Promise<ClaudeCodeSettings> {
  let raw: unknown
  try {
    raw = JSON.parse(await fs.promises.readFile(path.join(claudeDir, 'settings.json'), 'utf-8'))
  } catch {
    return { found: false, additionalDirectories: [] }
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const perms = o.permissions && typeof o.permissions === 'object' ? (o.permissions as Record<string, unknown>) : {}
  const result: ClaudeCodeSettings = { found: true, additionalDirectories: [] }
  if (typeof o.model === 'string' && o.model) result.model = o.model
  if (typeof perms.defaultMode === 'string' && perms.defaultMode) result.permissionMode = perms.defaultMode
  if (Array.isArray(perms.additionalDirectories)) {
    result.additionalDirectories = perms.additionalDirectories
      .filter((d): d is string => typeof d === 'string' && d.trim() !== '')
      .map((d) => (d === '~' ? homeDir : d.startsWith('~/') ? path.join(homeDir, d.slice(2)) : d))
  }
  return result
}

/** The Claude data folder setting must be an absolute path to an existing folder. */
export async function validateClaudeDir(dir: unknown): Promise<{ ok: true; dir: string } | { ok: false; error: string }> {
  if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: 'Choose a folder' }
  if (!path.isAbsolute(dir)) return { ok: false, error: 'The folder path must be absolute' }
  try {
    if (!(await fs.promises.stat(dir)).isDirectory()) return { ok: false, error: 'That path is not a folder' }
  } catch {
    return { ok: false, error: 'Folder not found' }
  }
  return { ok: true, dir: path.resolve(dir) }
}

/** GridWatch's own Claude settings file (<userData>/gridwatch-claude-settings.json). */
export function parseGridwatchClaudeSettings(raw: unknown): { claudeDir?: string } {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return typeof o.claudeDir === 'string' && o.claudeDir.trim() ? { claudeDir: o.claudeDir } : {}
}
