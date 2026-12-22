import { describe, it, expect } from 'vitest'
import type { SessionSummary } from '../types/session'
import { buildRacers, simulateArena, sessionsOnDay, headIndex, mixHex, wallInset, MAX_RACERS, type Racer } from './lightRace'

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

function racer(id: string, score: number): Racer {
  return { id, label: id, source: 'claude', kind: 'claudeSub', sessions: 1, tokens: 1, lastActive: 0, score }
}

describe('simulateArena', () => {
  const field = [racer('a', 0.9), racer('b', 0.5), racer('c', 0.2), racer('d', 0.05)]

  it('is deterministic for a seed', () => {
    expect(simulateArena(field, 80, 50, 'seed')).toEqual(simulateArena(field, 80, 50, 'seed'))
  })

  it('moves one cell a tick, inside the arena except a crash cell', () => {
    const arena = simulateArena(field, 80, 50, '2026-12-22')
    for (const r of arena.riders) {
      r.path.forEach((c, k) => {
        if (k === 0) return
        const p = r.path[k - 1]
        expect(Math.abs(c.x - p.x) + Math.abs(c.y - p.y)).toBe(1)
        const lastCell = k === r.path.length - 1
        // Only a crash cell can be outside (a wall crash, possibly attributed as boxed in).
        if (!(lastCell && r.crashTick !== null)) {
          expect(c.x).toBeGreaterThanOrEqual(0)
          expect(c.y).toBeGreaterThanOrEqual(0)
          expect(c.x).toBeLessThan(80)
          expect(c.y).toBeLessThan(50)
        }
      })
    }
  })

  it('never has two riding racers in one cell', () => {
    const arena = simulateArena(field, 80, 50, 'x')
    for (let t = 0; t <= arena.ticks; t++) {
      const riding = arena.riders.filter((r) => r.crashTick === null || r.crashTick > t)
      const cells = riding.map((r) => { const c = r.path[headIndex(r, t)]; return `${c.x},${c.y}` })
      expect(new Set(cells).size).toBe(cells.length)
    }
  })

  it('ends with one rider left and unique places, the survivor first', () => {
    const arena = simulateArena(field, 60, 40, 'end')
    expect(arena.riders.map((r) => r.place).sort()).toEqual([1, 2, 3, 4])
    const riding = arena.riders.filter((r) => r.crashTick === null)
    expect(riding.length).toBeLessThanOrEqual(1)
    if (riding.length === 1) expect(riding[0].place).toBe(1)
    for (const r of arena.riders.filter((x) => x.crashTick !== null)) {
      expect(r.cause).not.toBeNull()
      if (r.cause && 'by' in r.cause) expect(field.map((f) => f.id)).toContain(r.cause.by)
    }
  })

  it('closing walls end even a crowded match', () => {
    const crowd = Array.from({ length: 8 }, (_, i) => racer(`r${i}`, 0.95))
    const arena = simulateArena(crowd, 72, 28, 'crowd')
    expect(arena.riders.filter((r) => r.crashTick === null).length).toBeLessThanOrEqual(1)
    expect(arena.ticks).toBeLessThan(300)
    expect(wallInset(arena, arena.wallStart - 1)).toBe(0)
    expect(wallInset(arena, arena.wallStart + arena.wallEvery * 3)).toBe(4)
  })

  it('a lone racer takes a short lap and wins', () => {
    const arena = simulateArena([racer('solo', 0.5)], 60, 40, 's')
    expect(arena.riders[0].place).toBe(1)
    expect(arena.ticks).toBeGreaterThan(0)
  })

  it('the higher score usually wins', () => {
    let strongWins = 0
    for (let i = 0; i < 40; i++) {
      const arena = simulateArena([racer('strong', 1), racer('weak', 0.05)], 72, 28, `seed-${i}`)
      if (arena.riders.find((r) => r.place === 1)?.racer.id === 'strong') strongWins++
    }
    // Chance alone would be 20 of 40.
    expect(strongWins).toBeGreaterThanOrEqual(26)
  })
})

describe('mixHex', () => {
  it('mixes towards white', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#00f5ff', '#ffffff', 0)).toBe('#00f5ff')
  })
})
