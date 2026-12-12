import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeContextFiles, claudePluginRoots, listClaudeAgents, parseAgentFrontmatter } from './claude-config'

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

describe('claudePluginRoots', () => {
  const claude = () => path.join(tmp, 'claude')
  const touch = (rel: string, mtimeSec: number) => {
    const p = path.join(tmp, rel)
    fs.utimesSync(p, mtimeSec, mtimeSec)
  }

  it('lists installed plugins and the newest copy of each synced plugin, ignoring catalogues', async () => {
    const installRoot = path.join(tmp, 'claude/plugins/cache/mkt/swift-lsp/1.0.0')
    fs.mkdirSync(installRoot, { recursive: true })
    put('claude/plugins/installed_plugins.json', JSON.stringify({
      version: 2,
      plugins: {
        'swift-lsp@mkt': [{ scope: 'user', installPath: installRoot }],
        'gone@mkt': [{ scope: 'user', installPath: path.join(tmp, 'missing') }],
      },
    }))
    put('claude/plugins/synced/org/p1/.codex-plugin/plugin.json', JSON.stringify({ name: 'superpowers' }))
    put('claude/plugins/synced/org/p1~g2/.claude-plugin/plugin.json', JSON.stringify({ name: 'superpowers' }))
    touch('claude/plugins/synced/org/p1', 1000)
    touch('claude/plugins/synced/org/p1~g2', 2000)
    put('claude/plugins/synced/org/p2/skills/x/SKILL.md', 'no manifest')
    put('claude/plugins/marketplaces/mkt/plugins/other/.claude-plugin/plugin.json', JSON.stringify({ name: 'other' }))

    const roots = await claudePluginRoots(claude())
    expect(roots).toEqual([
      { name: 'p2', root: path.join(tmp, 'claude/plugins/synced/org/p2'), kind: 'synced' },
      { name: 'superpowers', root: path.join(tmp, 'claude/plugins/synced/org/p1~g2'), kind: 'synced' },
      { name: 'swift-lsp', root: installRoot, kind: 'installed' },
    ])
  })

  it('copes with a missing or corrupt registry', async () => {
    expect(await claudePluginRoots(claude())).toEqual([])
    put('claude/plugins/installed_plugins.json', '{bad')
    expect(await claudePluginRoots(claude())).toEqual([])
  })
})

describe('parseAgentFrontmatter', () => {
  it('reads quoted single-line values', () => {
    expect(parseAgentFrontmatter('---\nname: "reviewer"\ndescription: \'Reviews code\'\ntools: Read\n---\nBody', 'file'))
      .toEqual({ name: 'reviewer', description: 'Reviews code' })
  })

  it('falls back to the file name without frontmatter', () => {
    expect(parseAgentFrontmatter('# Just markdown', 'my-agent')).toEqual({ name: 'my-agent', description: '' })
  })

  it('takes the first line of a multi-line description', () => {
    expect(parseAgentFrontmatter('---\nname: a\ndescription: |\n  First line\n  Second line\n---\n', 'f'))
      .toEqual({ name: 'a', description: 'First line' })
  })
})

describe('listClaudeAgents', () => {
  it('lists user, project and plugin agents with opaque ids, deduping project roots', async () => {
    put('claude/agents/helper.md', '---\nname: helper\ndescription: Helps\n---\n')
    put('repo/.claude/agents/db.md', '---\ndescription: Database expert\n---\n')
    put('plug/agents/writer.md', '---\nname: writer\n---\n')
    put('repo/.claude/agents/notes.txt', 'not an agent')

    const agents = await listClaudeAgents({
      claudeDir: path.join(tmp, 'claude'),
      projectRoots: [path.join(tmp, 'repo'), path.join(tmp, 'repo', '.')],
      plugins: [{ name: 'docs-kit', root: path.join(tmp, 'plug') }],
    })
    expect(agents.map((a) => [a.scope, a.name, a.description, a.pluginName, a.fileName])).toEqual([
      ['user', 'helper', 'Helps', undefined, 'helper.md'],
      ['project', 'db', 'Database expert', undefined, 'db.md'],
      ['plugin', 'writer', '', 'docs-kit', 'writer.md'],
    ])
    expect(agents[1].projectRoot).toBe(path.join(tmp, 'repo'))
    expect(new Set(agents.map((a) => a.id)).size).toBe(3)
    for (const a of agents) {
      expect(a.id).not.toContain('/')
      expect(a.filePath).toBe(path.join(
        a.scope === 'user' ? path.join(tmp, 'claude') : a.scope === 'project' ? path.join(tmp, 'repo', '.claude') : path.join(tmp, 'plug'),
        'agents', a.fileName,
      ))
    }
  })
})
