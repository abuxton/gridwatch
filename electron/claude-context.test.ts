import { describe, expect, it } from 'vitest'
import { claudeTransferContext } from './claude-context'

const META = { tags: ['t1'], notes: 'some notes', pinned: false }

describe('claudeTransferContext', () => {
  it('uses compaction summaries as checkpoints, skipping empty ones', () => {
    const ctx = claudeTransferContext([{ checkpointContent: 'first' }, {}, { checkpointContent: '' }, { checkpointContent: 'second' }], [], META)
    expect(ctx.checkpoints).toEqual(['first', 'second'])
    expect(ctx.plan).toBeNull()
  })

  it('takes notes and tags from GridWatch metadata', () => {
    const ctx = claudeTransferContext([], [], META)
    expect(ctx.notes).toBe('some notes')
    expect(ctx.tags).toEqual(['t1'])
  })

  it('keeps the last 20 prompts', () => {
    const prompts = Array.from({ length: 25 }, (_, i) => `p${i}`)
    const ctx = claudeTransferContext([], prompts, META)
    expect(ctx.prompts).toHaveLength(20)
    expect(ctx.prompts[0]).toBe('p5')
    expect(ctx.prompts[19]).toBe('p24')
  })

  it('cuts prompts longer than 2,000 characters', () => {
    const ctx = claudeTransferContext([], ['x'.repeat(2500), 'short'], META)
    expect(ctx.prompts[0]).toHaveLength(2000)
    expect(ctx.prompts[0].endsWith('…')).toBe(true)
    expect(ctx.prompts[1]).toBe('short')
  })
})
