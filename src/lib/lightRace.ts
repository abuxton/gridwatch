// Light race (Activity page, #21): one racer per agent that ran on a chosen day. Pure helpers,
// kept apart from the canvas so they can be tested. Uses only SessionSummary data.

import type { SessionSummary, SessionSource } from '../types/session'

export const MAX_RACERS = 12

export type RacerKind = 'research' | 'review' | 'coding' | 'custom' | 'claudeMain' | 'claudeSub'

export interface Racer {
  id: string
  label: string
  source: SessionSource
  kind: RacerKind
  sessions: number
  tokens: number
  /** Latest updatedAt of the agent's sessions, in ms. */
  lastActive: number
  /** 0–1: 60% tokens (log scale), 25% session count, 15% recency, relative to the day's field. */
  score: number
}

/** Sessions created on a YYYY-MM-DD day (the heatmap's key). */
export function sessionsOnDay(sessions: SessionSummary[], day: string): SessionSummary[] {
  return sessions.filter((s) => (s.createdAt ?? '').slice(0, 10) === day)
}

/** The agent entries a session counts towards, as on the Agents page. */
function agentsOf(s: SessionSummary): { id: string; label: string; kind: RacerKind }[] {
  const types = s.agentTypes ?? []
  if (s.source === 'claude') {
    if (types.length === 0) return [{ id: 'claude:Claude Code', label: 'Claude Code', kind: 'claudeMain' }]
    return types.map((t) => ({ id: `claude:${t}`, label: t, kind: 'claudeSub' as const }))
  }
  const out: { id: string; label: string; kind: RacerKind }[] = [
    s.isResearch ? { id: 'copilot:research', label: 'Research', kind: 'research' }
      : s.isReview ? { id: 'copilot:code-review', label: 'Code Review', kind: 'review' }
        : { id: 'copilot:coding', label: 'Coding', kind: 'coding' },
  ]
  for (const t of types) {
    if (t === 'code-review') continue
    out.push({ id: `copilot:custom:${t}`, label: t, kind: 'custom' })
  }
  return out
}

export function buildRacers(sessions: SessionSummary[]): Racer[] {
  const map = new Map<string, Racer>()
  for (const s of sessions) {
    const updated = Date.parse(s.updatedAt ?? s.createdAt ?? '') || 0
    for (const a of agentsOf(s)) {
      const r = map.get(a.id) ?? { ...a, source: s.source, sessions: 0, tokens: 0, lastActive: 0, score: 0 }
      r.sessions += 1
      r.tokens += s.peakTokens || 0
      r.lastActive = Math.max(r.lastActive, updated)
      map.set(a.id, r)
    }
  }
  const racers = [...map.values()]
  if (racers.length === 0) return []
  const maxTokens = Math.log1p(Math.max(...racers.map((r) => r.tokens)))
  const maxSessions = Math.max(...racers.map((r) => r.sessions))
  const newest = Math.max(...racers.map((r) => r.lastActive))
  const oldest = Math.min(...racers.map((r) => r.lastActive))
  for (const r of racers) {
    const tok = maxTokens > 0 ? Math.log1p(r.tokens) / maxTokens : 0
    const ses = r.sessions / maxSessions
    const rec = newest > oldest ? (r.lastActive - oldest) / (newest - oldest) : 1
    r.score = 0.6 * tok + 0.25 * ses + 0.15 * rec
  }
  return racers
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, MAX_RACERS)
}

// ── Race plan ────────────────────────────────────────────────────────────────

export interface Point { x: number; y: number }

export interface Lane {
  racer: Racer
  top: number
  startX: number
  /** Pixels per second along x. */
  speed: number
  finishTime: number
  /** Trail corners, x never decreasing; vertical jogs share an x. */
  points: Point[]
}

export interface RacePlan {
  lanes: Lane[]
  laneHeight: number
  height: number
  startLineX: number
  finishX: number
  /** Seconds until the last racer finishes. */
  duration: number
}

const LANE_HEIGHT = 30
const MARGIN = 16

/** Small seeded PRNG (mulberry32) so a replay draws the same race. */
function rng(seed: string): () => number {
  let h = 1779033703 ^ seed.length
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  let a = h >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Lays out the race for a canvas `width` px wide. Higher-scoring racers get a small head start
 * and more speed, so the finishing order follows the score; the weaving is decoration only.
 */
export function planRace(racers: Racer[], width: number, seed: string): RacePlan {
  const startLineX = MARGIN
  const finishX = Math.max(width, 240) - MARGIN
  const track = finishX - startLineX
  // Lanes are shuffled by the seed so the favourite isn't always on top.
  const order = racers.map((_, i) => i)
  const shuffle = rng(`${seed}|lanes`)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(shuffle() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]]
  }
  const lanes = order.map((ri, i): Lane => {
    const racer = racers[ri]
    const top = i * LANE_HEIGHT
    const startX = startLineX + racer.score * 0.08 * track
    // The best score crosses the track in about 5 s, the worst in about 9 s.
    const speed = track / (9 - 4 * racer.score)
    const random = rng(`${seed}|${racer.id}`)
    const mid = top + LANE_HEIGHT / 2
    let y = mid
    let x = startX
    const points: Point[] = [{ x, y }]
    while (x < finishX) {
      x = Math.min(finishX, x + 30 + random() * 70)
      points.push({ x, y })
      if (x < finishX) {
        const offset = (random() < 0.5 ? -1 : 1) * (4 + random() * 6)
        y = Math.round(Math.min(top + LANE_HEIGHT - 5, Math.max(top + 5, mid + offset)))
        points.push({ x, y })
      }
    }
    return { racer, top, startX, speed, finishTime: (finishX - startX) / speed, points }
  })
  return {
    lanes,
    laneHeight: LANE_HEIGHT,
    height: lanes.length * LANE_HEIGHT,
    startLineX,
    finishX,
    duration: lanes.length ? Math.max(...lanes.map((l) => l.finishTime)) : 0,
  }
}

/** The racer's x after `t` seconds. */
export function progressAt(lane: Lane, plan: RacePlan, t: number): number {
  return Math.min(plan.finishX, lane.startX + lane.speed * Math.max(0, t))
}

// ── Colours ──────────────────────────────────────────────────────────────────

/** Linear mix of two #rrggbb colours; `amount` 0 keeps `a`, 1 gives `b`. */
export function mixHex(a: string, b: string, amount: number): string {
  const pa = parseInt(a.slice(1), 16)
  const pb = parseInt(b.slice(1), 16)
  const ch = (shift: number) => {
    const va = (pa >> shift) & 255
    const vb = (pb >> shift) & 255
    return Math.round(va + (vb - va) * amount).toString(16).padStart(2, '0')
  }
  return `#${ch(16)}${ch(8)}${ch(0)}`
}

export type RacePalette = Record<'cyan' | 'blue' | 'orange' | 'yellow' | 'purple' | 'text', string>

/**
 * Racer colours follow the Agents page badges: Research cyan, Code Review blue, Coding the text
 * colour, custom agents orange, Claude yellow. Claude subagents and extra custom agents cycle
 * through the palette and lighten on each pass so neighbours stay distinguishable.
 */
export function racerColors(racers: Racer[], p: RacePalette): string[] {
  const claudeCycle = [p.purple, p.yellow, p.orange, p.cyan, p.blue]
  let sub = 0
  let custom = 0
  return racers.map((r) => {
    switch (r.kind) {
      case 'research': return p.cyan
      case 'review': return p.blue
      case 'coding': return p.text
      case 'claudeMain': return p.yellow
      case 'custom': return mixHex(p.orange, '#ffffff', Math.min(0.6, 0.2 * custom++))
      case 'claudeSub': {
        const i = sub++
        return mixHex(claudeCycle[i % claudeCycle.length], '#ffffff', Math.min(0.6, 0.3 * Math.floor(i / claudeCycle.length)))
      }
    }
  })
}
