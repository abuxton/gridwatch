import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeContextFiles, claudePluginRoots, listClaudeAgents, listClaudeSkills, parseAgentFrontmatter, resolveSkillFile } from './claude-config'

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

describe('listClaudeSkills', () => {
  it('lists user, project and plugin skills with files and token estimates', async () => {
    put('claude/skills/drawing/SKILL.md', '---\nname: drawing\ndescription: Draws things\n---\n' + 'x'.repeat(400))
    put('claude/skills/drawing/references/tips.md', 'tips')
    put('claude/skills/.hidden/SKILL.md', 'hidden')
    put('claude/skills/no-skill-file/README.md', 'not a skill')
    put('repo/.claude/skills/deploy/SKILL.md', 'Deploy steps without frontmatter')
    put('plug/skills/planning/SKILL.md', '---\ndescription: Plans work\n---\n')

    const skills = await listClaudeSkills({
      claudeDir: path.join(tmp, 'claude'),
      projectRoots: [path.join(tmp, 'repo')],
      plugins: [{ name: 'superpowers', root: path.join(tmp, 'plug') }],
    })
    expect(skills.map((k) => [k.scope, k.name, k.description, k.pluginName])).toEqual([
      ['user', 'drawing', 'Draws things', undefined],
      ['project', 'deploy', '', undefined],
      ['plugin', 'planning', 'Plans work', 'superpowers'],
    ])
    expect(skills[0].files.map((f) => f.name)).toEqual(['SKILL.md', path.join('references', 'tips.md')])
    expect(skills[0].estimatedTokens).toBe(Math.round(skills[0].files[0].size / 4))
    expect(skills[1].projectRoot).toBe(path.join(tmp, 'repo'))
    expect(skills[0].dirPath).toBe(path.join(tmp, 'claude/skills/drawing'))
    expect(new Set(skills.map((k) => k.id)).size).toBe(3)
  })

  it('follows symlinked skill folders', async () => {
    put('shared/skills/act/SKILL.md', '---\nname: act\ndescription: Runs actions\n---\n')
    fs.mkdirSync(path.join(tmp, 'claude/skills'), { recursive: true })
    fs.symlinkSync(path.join(tmp, 'shared/skills/act'), path.join(tmp, 'claude/skills/act'))
    const skills = await listClaudeSkills({ claudeDir: path.join(tmp, 'claude'), projectRoots: [], plugins: [] })
    expect(skills.map((k) => [k.scope, k.name, k.files.map((f) => f.name)])).toEqual([['user', 'act', ['SKILL.md']]])
  })

  it('lists skills synced from claude.ai under skills/synced/<org>/, skipping dot-folders', async () => {
    put('claude/skills/synced/org-1/deep-research/SKILL.md', '---\nname: deep-research\n---\n')
    put('claude/skills/synced/.bucket-org-1/stale/SKILL.md', 'stale copy')
    const skills = await listClaudeSkills({ claudeDir: path.join(tmp, 'claude'), projectRoots: [], plugins: [] })
    expect(skills.map((k) => [k.scope, k.name])).toEqual([['synced', 'deep-research']])
  })

  it('lists at most 50 files per skill', async () => {
    put('claude/skills/big/SKILL.md', 'big')
    for (let i = 0; i < 60; i++) put(`claude/skills/big/f${String(i).padStart(2, '0')}.md`, 'x')
    const [big] = await listClaudeSkills({ claudeDir: path.join(tmp, 'claude'), projectRoots: [], plugins: [] })
    expect(big.files).toHaveLength(50)
    expect(big.files[0].name).toBe('SKILL.md')
  })
})

describe('resolveSkillFile', () => {
  const dir = '/skills/drawing'
  const files = [{ name: 'SKILL.md' }, { name: path.join('references', 'tips.md') }]
  it('resolves a listed file', () => {
    expect(resolveSkillFile(dir, files, path.join('references', 'tips.md'))).toBe(path.join(dir, 'references', 'tips.md'))
  })
  it.each([['../secret'], ['/etc/passwd'], ['other.md'], [42], ['references/../../x']])('rejects %j', (rel) => {
    expect(resolveSkillFile(dir, files, rel)).toBeNull()
  })
})
