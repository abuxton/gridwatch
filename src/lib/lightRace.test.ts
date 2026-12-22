import { describe, it, expect } from 'vitest'
import type { SessionSummary } from '../types/session'
import { buildRacers, planRace, sessionsOnDay, progressAt, mixHex, MAX_RACERS } from './lightRace'

function s(over: Partial<SessionSummary>): SessionSummary {
  return {
    id: Math.random().toString(36).slice(2), source: 'copilot', cwd: '/x', summaryCount: 0,
    createdAt: '2026-12-22T10:00:00Z', updatedAt: '2026-12-22T11:00:00Z', turnCount: 1, toolsUsed: [],
    tags: [], autoTags: [], notes: '', pinned: false, peakTokens: 1000, peakUtilisation: 1,
    tokenLogPruned: false, isResearch: false, isReview: false, agentTypes: [], userMessageCount: 1,
    researchReportCount: 0, ...over,
  }
}

describe('sessionsOnDay', () => {
  it('keeps sessions created on that date', () => {
    const list = [s({ createdAt: '2026-12-22T01:00:00Z' }), s({ createdAt: '2026-12-21T23:00:00Z' })]
    expect(sessionsOnDay(list, '2026-12-22')).toHaveLength(1)
  })
})

describe('buildRacers', () => {
  it('makes one racer per agent across both sources', () => {
    const racers = buildRacers([
      s({ isResearch: true }),
      s({ isReview: true, agentTypes: ['code-review'] }),
      s({}),
      s({ agentTypes: ['my-custom'] }),
      s({ source: 'claude', agentTypes: ['Explore', 'general-purpose'] }),
      s({ source: 'claude', agentTypes: [] }),
    ])
    expect(racers.map((r) => r.id).sort()).toEqual([
      'claude:Claude Code', 'claude:Explore', 'claude:general-purpose',
      'copilot:code-review', 'copilot:coding', 'copilot:custom:my-custom', 'copilot:research',
    ])
    expect(racers.find((r) => r.id === 'claude:Explore')?.source).toBe('claude')
  })

  it('sums tokens and sessions per agent and ranks by weighted score', () => {
    const racers = buildRacers([
      s({ source: 'claude', agentTypes: ['Explore'], peakTokens: 900_000 }),
      s({ source: 'claude', agentTypes: ['Explore'], peakTokens: 100_000 }),
      s({ peakTokens: 5_000 }),
    ])
    const explore = racers.find((r) => r.id === 'claude:Explore')!
    expect(explore.sessions).toBe(2)
    expect(explore.tokens).toBe(1_000_000)
    expect(racers[0].id).toBe('claude:Explore')
    expect(racers[0].score).toBeGreaterThan(racers[racers.length - 1].score)
    for (const r of racers) {
      expect(r.score).toBeGreaterThanOrEqual(0)
      expect(r.score).toBeLessThanOrEqual(1)
    }
  })

  it('caps the field and returns nothing for an empty day', () => {
    expect(buildRacers([])).toEqual([])
    const many = Array.from({ length: MAX_RACERS + 5 }, (_, i) => s({ source: 'claude', agentTypes: [`t${i}`] }))
    expect(buildRacers(many)).toHaveLength(MAX_RACERS)
  })
})

describe('planRace', () => {
  const racers = buildRacers([
    s({ source: 'claude', agentTypes: ['Explore'], peakTokens: 900_000 }),
    s({ isResearch: true, peakTokens: 50_000 }),
    s({ peakTokens: 1_000 }),
  ])

  it('is deterministic for a seed', () => {
    expect(planRace(racers, 600, 'seed')).toEqual(planRace(racers, 600, 'seed'))
  })

  it('finishes in score order, and every path runs left to right inside its lane', () => {
    const plan = planRace(racers, 600, '2026-12-22')
    const order = [...plan.lanes].sort((a, b) => a.finishTime - b.finishTime).map((l) => l.racer.id)
    expect(order).toEqual(racers.map((r) => r.id))
    for (const lane of plan.lanes) {
      const xs = lane.points.map((p) => p.x)
      expect(xs).toEqual([...xs].sort((a, b) => a - b))
      expect(xs[xs.length - 1]).toBe(plan.finishX)
      for (const p of lane.points) {
        expect(p.y).toBeGreaterThanOrEqual(lane.top)
        expect(p.y).toBeLessThanOrEqual(lane.top + plan.laneHeight)
      }
    }
    expect(plan.duration).toBe(Math.max(...plan.lanes.map((l) => l.finishTime)))
  })

  it('progressAt clamps between the head start and the finish', () => {
    const plan = planRace(racers, 600, 'x')
    const lane = plan.lanes[0]
    expect(progressAt(lane, plan, 0)).toBe(lane.startX)
    expect(progressAt(lane, plan, plan.duration + 10)).toBe(plan.finishX)
  })
})

describe('mixHex', () => {
  it('mixes towards white', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#00f5ff', '#ffffff', 0)).toBe('#00f5ff')
  })
})
