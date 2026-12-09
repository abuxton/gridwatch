// Archive / delete Claude Code session files, and detect sessions that are still running.
// No Electron imports, so it can be unit-tested against temp folders.
//
// A session is <projectsDir>/<encoded-cwd>/<id>.jsonl plus an optional <id>/ folder
// (subagents, tool results). Both always move or go together.

import fs from 'node:fs'
import path from 'node:path'

type Result = { ok: boolean; error?: string }

/** True if a process with this pid exists (EPERM means it exists but isn't ours). */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Session ids Claude Code reports as running: ~/.claude/sessions/<pid>.json files whose pid is
 * alive. Only the `pid` and `sessionId` fields are read; nothing else in those files is used.
 */
export async function liveClaudeSessionIds(sessionsDir: string, isAlive: (pid: number) => boolean): Promise<Set<string>> {
  const live = new Set<string>()
  let names: string[]
  try {
    names = (await fs.promises.readdir(sessionsDir)).filter((n) => n.endsWith('.json'))
  } catch {
    return live
  }
  for (const name of names) {
    try {
      const d = JSON.parse(await fs.promises.readFile(path.join(sessionsDir, name), 'utf-8'))
      if (typeof d?.sessionId === 'string' && typeof d?.pid === 'number' && isAlive(d.pid)) live.add(d.sessionId)
    } catch { /* corrupt or unreadable — ignore */ }
  }
  return live
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.promises.lstat(p)
    return true
  } catch {
    return false
  }
}

async function move(from: string, to: string): Promise<void> {
  try {
    await fs.promises.rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    // Different volume: copy then remove.
    await fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false })
    await fs.promises.rm(from, { recursive: true, force: true })
  }
}

/** Move a session to <archiveDir>/<encoded-cwd>/, keeping the same layout. Never overwrites. */
export async function archiveClaudeSession(transcript: string, projectsDir: string, archiveDir: string): Promise<Result> {
  const rel = path.relative(path.resolve(projectsDir), path.resolve(transcript))
  const parts = rel.split(path.sep)
  if (rel.startsWith('..') || path.isAbsolute(rel) || parts.length !== 2 || !parts[1].endsWith('.jsonl')) {
    return { ok: false, error: 'Transcript is not inside the Claude projects folder' }
  }
  if (!(await exists(transcript))) return { ok: false, error: 'Session not found' }
  const folder = transcript.replace(/\.jsonl$/, '')
  const targetDir = path.join(archiveDir, parts[0])
  const targetFile = path.join(targetDir, parts[1])
  const targetFolder = targetFile.replace(/\.jsonl$/, '')
  if ((await exists(targetFile)) || (await exists(targetFolder))) {
    return { ok: false, error: 'An archived copy of this session already exists' }
  }
  try {
    await fs.promises.mkdir(targetDir, { recursive: true })
    await move(transcript, targetFile)
    if (await exists(folder)) {
      try {
        await move(folder, targetFolder)
      } catch (err) {
        await move(targetFile, transcript).catch(() => {}) // put the transcript back
        throw err
      }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `Archive failed: ${(err as Error).message}` }
  }
}

/** Permanently remove a session's transcript and its folder. */
export async function deleteClaudeSession(transcript: string): Promise<Result> {
  if (!(await exists(transcript))) return { ok: false, error: 'Session not found' }
  try {
    await fs.promises.rm(transcript, { force: true })
    await fs.promises.rm(transcript.replace(/\.jsonl$/, ''), { recursive: true, force: true })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `Delete failed: ${(err as Error).message}` }
  }
}
