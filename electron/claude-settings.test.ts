import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeConfigDir, claudeConfigDirSource, setClaudeConfigDirOverride } from './claude-sessions'
import { parseGridwatchClaudeSettings, readClaudeCodeSettings, validateClaudeDir } from './claude-settings'

let tmp: string
const savedEnv = process.env.CLAUDE_CONFIG_DIR

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-claude-settings-'))
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  setClaudeConfigDirOverride(null)
  if (savedEnv === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedEnv
})

describe('claudeConfigDir precedence', () => {
  it('defaults to ~/.claude', () => {
    delete process.env.CLAUDE_CONFIG_DIR
    expect(claudeConfigDir()).toBe(path.join(os.homedir(), '.claude'))
    expect(claudeConfigDirSource()).toBe('default')
  })

  it('uses CLAUDE_CONFIG_DIR when set', () => {
    process.env.CLAUDE_CONFIG_DIR = '/env/claude'
    expect(claudeConfigDir()).toBe('/env/claude')
    expect(claudeConfigDirSource()).toBe('env')
  })

  it('prefers the GridWatch setting over the environment', () => {
    process.env.CLAUDE_CONFIG_DIR = '/env/claude'
    setClaudeConfigDirOverride('/setting/claude')
    expect(claudeConfigDir()).toBe('/setting/claude')
    expect(claudeConfigDirSource()).toBe('setting')
  })

  it('falls back again once the setting is cleared', () => {
    delete process.env.CLAUDE_CONFIG_DIR
    setClaudeConfigDirOverride('/setting/claude')
    setClaudeConfigDirOverride(null)
    expect(claudeConfigDirSource()).toBe('default')
  })
})

describe('readClaudeCodeSettings', () => {
  const write = (content: string) => fs.writeFileSync(path.join(tmp, 'settings.json'), content)

  it('reads model, permission mode and additional directories', async () => {
    write(JSON.stringify({
      model: 'opus',
      theme: 'dark',
      permissions: { defaultMode: 'acceptEdits', additionalDirectories: ['/abs/dir', '~/rel', 42, null], allow: ['Bash(ls)'] },
    }))
    expect(await readClaudeCodeSettings(tmp, '/home/dev')).toEqual({
      found: true,
      model: 'opus',
      permissionMode: 'acceptEdits',
      additionalDirectories: ['/abs/dir', '/home/dev/rel'],
    })
  })

  it('returns found=false and no values when the file is missing', async () => {
    expect(await readClaudeCodeSettings(tmp, '/home/dev')).toEqual({ found: false, additionalDirectories: [] })
  })

  it('treats corrupt JSON as not found', async () => {
    write('{bad')
    expect(await readClaudeCodeSettings(tmp, '/home/dev')).toEqual({ found: false, additionalDirectories: [] })
  })

  it('ignores values of the wrong type', async () => {
    write(JSON.stringify({ model: 5, permissions: { defaultMode: [], additionalDirectories: 'nope' } }))
    expect(await readClaudeCodeSettings(tmp, '/home/dev')).toEqual({ found: true, additionalDirectories: [] })
  })
})

describe('validateClaudeDir', () => {
  it('accepts an existing absolute folder', async () => {
    expect(await validateClaudeDir(tmp)).toEqual({ ok: true, dir: path.resolve(tmp) })
  })

  it.each([
    ['a file', () => { const f = path.join(tmp, 'f'); fs.writeFileSync(f, ''); return f }],
    ['a relative path', () => 'relative/dir'],
    ['a missing path', () => path.join(tmp, 'missing')],
    ['a non-string', () => 42],
  ])('rejects %s', async (_label, make) => {
    const r = await validateClaudeDir(make())
    expect(r.ok).toBe(false)
  })
})

describe('parseGridwatchClaudeSettings', () => {
  it('reads claudeDir', () => expect(parseGridwatchClaudeSettings({ claudeDir: '/x' })).toEqual({ claudeDir: '/x' }))
  it('drops an empty claudeDir', () => expect(parseGridwatchClaudeSettings({ claudeDir: '  ' })).toEqual({}))
  it('handles a non-object', () => expect(parseGridwatchClaudeSettings('nope')).toEqual({}))
})
