// Finds Claude Code's configuration on disk: context files (CLAUDE.md, project memory), plugin
// folders, and agent definitions. Read-only, and no Electron imports, so it can be unit-tested.

import fs from 'node:fs'
import path from 'node:path'

async function readNonEmpty(p: string): Promise<string | null> {
  try {
    const text = await fs.promises.readFile(p, 'utf-8')
    return text.trim() ? text : null
  } catch {
    return null
  }
}

/** Every folder from the filesystem root down to `dir`, inclusive. */
function ancestors(dir: string): string[] {
  const out: string[] = []
  let cur = path.resolve(dir)
  for (;;) {
    out.unshift(cur)
    const parent = path.dirname(cur)
    if (parent === cur) return out
    cur = parent
  }
}

/**
 * Files Claude Code loads into a session's context, in load order: the user CLAUDE.md, then
 * CLAUDE.md / CLAUDE.local.md / .claude/CLAUDE.md in each folder from the root down to the
 * session's cwd, then the project's memory index (next to the transcript). Missing and empty
 * files are left out; a file reached two ways is listed once.
 */
export async function claudeContextFiles(opts: {
  claudeDir: string
  cwd: string
  transcriptPath: string
}): Promise<{ label: string; path: string; chars: number }[]> {
  const candidates: { label: string; path: string }[] = [
    { label: 'CLAUDE.md (user)', path: path.join(opts.claudeDir, 'CLAUDE.md') },
  ]
  if (opts.cwd) {
    for (const dir of ancestors(opts.cwd)) {
      for (const rel of ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')]) {
        candidates.push({ label: `${rel} · ${dir}`, path: path.join(dir, rel) })
      }
    }
  }
  candidates.push({
    label: 'MEMORY.md (project memory)',
    path: path.join(path.dirname(opts.transcriptPath), 'memory', 'MEMORY.md'),
  })

  const seen = new Set<string>()
  const out: { label: string; path: string; chars: number }[] = []
  for (const c of candidates) {
    const resolved = path.resolve(c.path)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    const text = await readNonEmpty(resolved)
    if (text !== null) out.push({ label: c.label, path: resolved, chars: text.length })
  }
  return out
}
