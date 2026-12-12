import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeContextFiles } from './claude-config'

let tmp: string
const put = (rel: string, content: string) => {
  const p = path.join(tmp, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  return p
}

beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gw-claude-config-'))) })
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('claudeContextFiles', () => {
  it('finds user, ancestor, project and memory files in load order', async () => {
    put('claude/CLAUDE.md', 'user rules')
    put('src/CLAUDE.md', 'parent rules')
    put('src/app/CLAUDE.md', 'project rules')
    put('src/app/.claude/CLAUDE.md', 'dot-claude rules')
    put('src/app/CLAUDE.local.md', 'local')
    put('src/app/EMPTY/CLAUDE.md', '')
    const transcript = put('claude/projects/-src-app/sess.jsonl', '{}')
    put('claude/projects/-src-app/memory/MEMORY.md', 'memory index')

    const files = await claudeContextFiles({
      claudeDir: path.join(tmp, 'claude'),
      cwd: path.join(tmp, 'src/app'),
      transcriptPath: transcript,
    })
    expect(files.map((f) => f.label)).toEqual([
      'CLAUDE.md (user)',
      `CLAUDE.md · ${path.join(tmp, 'src')}`,
      `CLAUDE.md · ${path.join(tmp, 'src/app')}`,
      `CLAUDE.local.md · ${path.join(tmp, 'src/app')}`,
      `.claude/CLAUDE.md · ${path.join(tmp, 'src/app')}`,
      'MEMORY.md (project memory)',
    ])
    expect(files[0]).toMatchObject({ path: path.join(tmp, 'claude/CLAUDE.md'), chars: 10 })
  })

  it('skips empty files and returns [] when nothing exists', async () => {
    put('src/app/CLAUDE.md', '')
    const files = await claudeContextFiles({
      claudeDir: path.join(tmp, 'claude'),
      cwd: path.join(tmp, 'src/app'),
      transcriptPath: path.join(tmp, 'claude/projects/x/sess.jsonl'),
    })
    expect(files).toEqual([])
  })

  it('does not list the user file twice when the home folder is an ancestor', async () => {
    // claudeDir sits inside an ancestor of cwd, so <ancestor>/.claude/CLAUDE.md is the same file.
    put('.claude/CLAUDE.md', 'user rules')
    const files = await claudeContextFiles({
      claudeDir: path.join(tmp, '.claude'),
      cwd: path.join(tmp, 'proj'),
      transcriptPath: path.join(tmp, '.claude/projects/p/s.jsonl'),
    })
    expect(files.map((f) => f.label)).toEqual(['CLAUDE.md (user)'])
  })
})
