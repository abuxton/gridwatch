import { describe, expect, it } from 'vitest'
import type { TransferContext } from '../types/session'
import { buildTransferMarkdown, hasTransferContent } from './transferContent'

const EMPTY: TransferContext = { plan: null, checkpoints: [], notes: '', tags: [], prompts: [] }

describe('buildTransferMarkdown', () => {
  it('produces the same markdown as before for a Copilot context', () => {
    const ctx: TransferContext = { plan: 'PLAN', checkpoints: ['CP1', 'CP2'], notes: 'NOTES', tags: ['a', 'b'], prompts: [] }
    expect(buildTransferMarkdown('My session', '2026-12-09', ctx)).toBe(
      [
        '> Transferred from session: **My session**',
        '> Date: 2026-12-09',
        '',
        '## Source Plan\n',
        'PLAN',
        '',
        '## Session History\n',
        'CP1',
        '',
        'CP2',
        '',
        '## Notes\n',
        'NOTES',
        '',
        '## Tags\n\na, b',
      ].join('\n'),
    )
  })

  it('adds a numbered Recent Prompts section after the session history', () => {
    const md = buildTransferMarkdown('S', '2026-12-09', { ...EMPTY, checkpoints: ['CP'], prompts: ['first', 'second'], notes: 'N' })
    expect(md).toContain('## Recent Prompts\n\n1. first\n2. second\n')
    expect(md.indexOf('## Session History')).toBeLessThan(md.indexOf('## Recent Prompts'))
    expect(md.indexOf('## Recent Prompts')).toBeLessThan(md.indexOf('## Notes'))
  })

  it('indents multi-line prompts so the list stays intact', () => {
    const md = buildTransferMarkdown('S', '2026-12-09', { ...EMPTY, prompts: ['line one\nline two'] })
    expect(md).toContain('1. line one\n   line two')
  })
})

describe('hasTransferContent', () => {
  it('is false when everything is empty', () => expect(hasTransferContent(EMPTY)).toBe(false))
  it('is true with only prompts', () => expect(hasTransferContent({ ...EMPTY, prompts: ['p'] })).toBe(true))
  it('is true with only notes', () => expect(hasTransferContent({ ...EMPTY, notes: 'n' })).toBe(true))
  it('is false with only tags, as before', () => expect(hasTransferContent({ ...EMPTY, tags: ['t'] })).toBe(false))
})
