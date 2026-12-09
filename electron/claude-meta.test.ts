import { describe, expect, it } from 'vitest'
import { claudeMetaFile, parseClaudeMeta } from './claude-meta'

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
