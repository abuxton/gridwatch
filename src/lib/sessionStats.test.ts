import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '../types/session'
import { claudeAgentGroups, effectiveSourceFilter, filterBySource, filterByTags, sourcesPresent, sumCost, type SourceFilterValue } from './sessionStats'

let n = 0
function session(over: Partial<SessionSummary>): SessionSummary {
  n++
  return {
    id: `s${n}`, source: 'copilot', cwd: '/p', summaryCount: 0, createdAt: '', updatedAt: '',
    turnCount: 0, toolsUsed: [], tags: [], autoTags: [], notes: '', pinned: false,
    peakTokens: 0, peakUtilisation: 0, tokenLogPruned: false, isResearch: false, isReview: false,
    agentTypes: [], userMessageCount: 0, researchReportCount: 0,
    ...over,
  }
}
const cost = (usd?: number) => ({ totalCostUSD: usd, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, byModel: [] })

describe('filterBySource', () => {
  const items = [session({ source: 'copilot' }), session({ source: 'claude' })]
  it('keeps everything for all', () => expect(filterBySource(items, 'all')).toHaveLength(2))
  it('keeps only the chosen source', () => {
    expect(filterBySource(items, 'claude').map((s) => s.source)).toEqual(['claude'])
  })
})

describe('filterByTags', () => {
  const items = [session({ tags: ['a', 'b'] }), session({ tags: ['c'] }), session({ tags: [] })]
  it('keeps everything when no tag is selected', () => expect(filterByTags(items, new Set())).toHaveLength(3))
  it('keeps sessions with any selected tag', () => {
    expect(filterByTags(items, new Set(['b', 'c'])).map((s) => s.tags)).toEqual([['a', 'b'], ['c']])
  })
})

describe('effectiveSourceFilter', () => {
  const both = [session({ source: 'copilot' }), session({ source: 'claude' })]
  it('keeps the chosen filter when both sources have sessions', () => {
    expect(effectiveSourceFilter('claude', both)).toBe('claude')
    expect(effectiveSourceFilter('all', both)).toBe('all')
  })
  it('falls back to all when only one source has sessions, so a hidden filter never filters', () => {
    expect(effectiveSourceFilter('claude', [session({ source: 'copilot' })])).toBe('all')
    expect(effectiveSourceFilter('copilot', [])).toBe('all')
  })
  it('treats an unknown saved value as all', () => {
    expect(effectiveSourceFilter('bogus' as SourceFilterValue, both)).toBe('all')
  })
})

describe('sourcesPresent', () => {
  it('lists the sources in a fixed order', () => {
    expect(sourcesPresent([session({ source: 'claude' }), session({ source: 'copilot' })])).toEqual(['copilot', 'claude'])
  })
  it('returns one source when only one exists', () => {
    expect(sourcesPresent([session({ source: 'copilot' })])).toEqual(['copilot'])
  })
})

describe('sumCost', () => {
  it('sums Claude cost and counts sessions with and without data', () => {
    const r = sumCost([
      session({ source: 'claude', cost: cost(1.25) }),
      session({ source: 'claude', cost: cost(0.5) }),
      session({ source: 'claude', cost: cost(undefined) }),
      session({ source: 'claude' }),
      session({ source: 'copilot' }),
    ])
    expect(r).toEqual({ totalUSD: 1.75, withCost: 2, withoutCost: 2 })
  })
  it('is all zero for no sessions', () => {
    expect(sumCost([])).toEqual({ totalUSD: 0, withCost: 0, withoutCost: 0 })
  })
})

describe('claudeAgentGroups', () => {
  it('groups Claude sessions by subagent type, most used first, ignoring Copilot sessions', () => {
    const a = session({ source: 'claude', agentTypes: ['Explore', 'web-fetch'] })
    const b = session({ source: 'claude', agentTypes: ['web-fetch'] })
    const c = session({ source: 'claude', agentTypes: [] })
    const d = session({ source: 'copilot', agentTypes: ['Explore'] })
    const groups = claudeAgentGroups([a, b, c, d])
    expect(groups.map((g) => [g.type, g.sessions.map((s) => s.id)])).toEqual([
      ['web-fetch', [a.id, b.id]],
      ['Explore', [a.id]],
    ])
  })
})
