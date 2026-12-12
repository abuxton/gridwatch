import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeMetaFile, clearClaudeMetaFiles, countClaudeMetaFiles, isClaudeMetaFileName, parseClaudeMeta } from './claude-meta'

const ID = '00000000-0000-4000-8000-000000000001'
const EMPTY = { tags: [], notes: '', pinned: false }

describe('claudeMetaFile', () => {
  it('puts one JSON file per session in the base folder', () => {
    expect(claudeMetaFile('/base', ID)).toBe(`/base/${ID}.json`)
  })
})

describe('parseClaudeMeta', () => {
  it('keeps valid fields, drops non-string tags and trims the title', () => {
    expect(parseClaudeMeta({ tags: ['a', 1, 'b'], notes: 'n', pinned: true, title: ' T ' }))
      .toEqual({ tags: ['a', 'b'], notes: 'n', pinned: true, title: 'T' })
  })

  it.each([[null], ['{bad'], [[1, 2]], [42]])('returns defaults for %j', (raw) => {
    expect(parseClaudeMeta(raw)).toEqual(EMPTY)
  })

  it('treats an empty title as no title', () => {
    expect(parseClaudeMeta({ title: '   ' }).title).toBeUndefined()
  })

  it('only accepts pinned === true', () => {
    expect(parseClaudeMeta({ pinned: 'yes' }).pinned).toBe(false)
  })
})

describe('clearing Claude metadata', () => {
  const ID2 = '00000000-0000-4000-8000-000000000002'

  it('recognises only <uuid>.json', () => {
    expect(isClaudeMetaFileName(`${ID}.json`)).toBe(true)
    expect(isClaudeMetaFileName(`${ID}.json.tmp-1-2`)).toBe(false)
    expect(isClaudeMetaFileName('x.json')).toBe(false)
    expect(isClaudeMetaFileName('notes.txt')).toBe(false)
  })

  it('counts and removes GridWatch files, leaving everything else', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-claude-meta-'))
    try {
      for (const f of [`${ID}.json`, `${ID2}.json`, 'notes.txt', 'x.json', `${ID}.json.tmp-123-456`]) fs.writeFileSync(path.join(dir, f), '{}')
      fs.mkdirSync(path.join(dir, `${ID2}.json.d`))
      expect(await countClaudeMetaFiles(dir)).toBe(2)
      expect(await clearClaudeMetaFiles(dir)).toEqual({ removed: 2 })
      expect(fs.readdirSync(dir).sort()).toEqual([`${ID}.json.tmp-123-456`, `${ID2}.json.d`, 'notes.txt', 'x.json'].sort())
      expect(await countClaudeMetaFiles(dir)).toBe(0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('treats a missing folder as empty', async () => {
    const missing = path.join(os.tmpdir(), 'gw-claude-meta-missing-xyz')
    expect(await countClaudeMetaFiles(missing)).toBe(0)
    expect(await clearClaudeMetaFiles(missing)).toEqual({ removed: 0 })
  })
})
