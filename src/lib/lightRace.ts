// Light race (Activity page, #21): one racer per agent that ran on a chosen day, in a
// last-one-riding arena. Pure helpers,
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

// ── Arena ────────────────────────────────────────────────────────────────────
// Last one riding wins. Every racer moves one cell per tick and leaves a trail; hitting a wall,
// any trail or another racer head-on is a crash, and a crashed racer's trail is cleared. The
// day's data sets skill, not speed: a higher score looks further ahead before turning and
// steers to cut across the nearest rival's path, so strong racers box weak ones in.

export interface Cell { x: number; y: number }

/**
 * `boxed`: hit a wall or its own trail inside a sealed pocket whose edge is mostly `by`'s trail,
 * so `by` forced the crash.
 */
export type CrashCause = { kind: 'wall' } | { kind: 'self' } | { kind: 'trail' | 'headOn' | 'boxed'; by: string }

export interface ArenaRider {
  racer: Racer
  /** Position at each tick; path[0] is the start. Ends at the crash cell, or the last tick. */
  path: Cell[]
  /** Tick of the crash; null if still riding at the end. */
  crashTick: number | null
  cause: CrashCause | null
  /** 1 is the winner. Crashing later places higher; ties go to the higher score. */
  place: number
}

export interface Arena {
  cols: number
  rows: number
  /** Sudden death: from this tick the walls close in one cell every `wallEvery` ticks. */
  wallStart: number
  wallEvery: number
  /** Ticks simulated; the last frame to draw. */
  ticks: number
  riders: ArenaRider[]
}

const DIRS: Cell[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }]
/** A lone racer gets a short lap; a field stops here if several are still riding. */
const SOLO_TICKS = 160
const MAX_TICKS = 1500
const WALL_START = 600
const WALL_EVERY = 5

/** How far the walls have closed in by `tick`. */
export function wallInset(arena: Pick<Arena, 'wallStart' | 'wallEvery'>, tick: number): number {
  return tick < arena.wallStart ? 0 : Math.floor((tick - arena.wallStart) / arena.wallEvery) + 1
}

/** Even spread round the arena, inset from the walls, each facing the centre. */
function startCells(n: number, cols: number, rows: number): { cell: Cell; dir: number }[] {
  const inset = 4
  const w = cols - 2 * inset
  const h = rows - 2 * inset
  const perimeter = 2 * (w + h)
  return Array.from({ length: n }, (_, i) => {
    let d = ((i + 0.5) / n) * perimeter
    let cell: Cell
    if (d < w) cell = { x: inset + Math.floor(d), y: inset }
    else if ((d -= w) < h) cell = { x: inset + w - 1, y: inset + Math.floor(d) }
    else if ((d -= h) < w) cell = { x: inset + w - 1 - Math.floor(d), y: inset + h - 1 }
    else { d -= w; cell = { x: inset, y: inset + h - 1 - Math.floor(d) } }
    const dx = cols / 2 - cell.x
    const dy = rows / 2 - cell.y
    const dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3)
    return { cell, dir }
  })
}

/** Whose trail most of the pocket round `start` is walled by, if the pocket is sealed. */
function boxer(start: Cell, self: number, owner: Int16Array, cols: number, rows: number): number | null {
  const limit = 1500
  const seen = new Set<number>([start.y * cols + start.x])
  const queue = [start]
  const edge = new Map<number, number>()
  for (let q = 0; q < queue.length; q++) {
    if (seen.size > limit) return null
    for (const d of DIRS) {
      const c = { x: queue[q].x + d.x, y: queue[q].y + d.y }
      if (c.x < 0 || c.y < 0 || c.x >= cols || c.y >= rows) continue
      const k = c.y * cols + c.x
      if (seen.has(k)) continue
      const o = owner[k]
      if (o === -1) { seen.add(k); queue.push(c) } else if (o !== self) edge.set(o, (edge.get(o) ?? 0) + 1)
    }
  }
  let best: number | null = null
  for (const [o, n] of edge) if (best === null || n > (edge.get(best) ?? 0)) best = o
  return best
}

/** Free cells reachable from `start`, counted up to `limit`. */
function space(start: Cell, blocked: (c: Cell) => boolean, limit: number): number {
  const seen = new Set<number>([start.y * 10000 + start.x])
  const queue = [start]
  for (let q = 0; q < queue.length && seen.size < limit; q++) {
    for (const d of DIRS) {
      const c = { x: queue[q].x + d.x, y: queue[q].y + d.y }
      const k = c.y * 10000 + c.x
      if (seen.has(k) || blocked(c)) continue
      seen.add(k)
      queue.push(c)
    }
  }
  return seen.size
}

export function simulateArena(racers: Racer[], cols: number, rows: number, seed: string): Arena {
  const random = rng(`${seed}|arena`)
  const owner = new Int16Array(cols * rows).fill(-1)
  const at = (c: Cell) => c.y * cols + c.x
  let inset = 0
  const outside = (c: Cell) => c.x < inset || c.y < inset || c.x >= cols - inset || c.y >= rows - inset
  const blocked = (c: Cell) => outside(c) || owner[at(c)] !== -1

  // Lanes round the arena are shuffled by the seed so the favourite doesn't always start top-left.
  const slots = startCells(racers.length, cols, rows)
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]]
  }
  const riders = racers.map((racer, i) => {
    owner[at(slots[i].cell)] = i
    return { racer, path: [slots[i].cell], dir: slots[i].dir, crashTick: null as number | null, cause: null as CrashCause | null }
  })
  const alive = () => riders.filter((r) => r.crashTick === null)
  const cap = racers.length === 1 ? SOLO_TICKS : MAX_TICKS

  let tick = 0
  while (tick < cap && alive().length > (racers.length === 1 ? 0 : 1)) {
    tick++
    inset = racers.length > 1 ? wallInset({ wallStart: WALL_START, wallEvery: WALL_EVERY }, tick) : 0
    const riding = alive()
    // Cells each rider could enter next tick: moving into one risks a head-on.
    const reach = new Map<number, number[]>()
    riding.forEach((o, j) => {
      const oh = o.path[o.path.length - 1]
      for (const d of [o.dir, (o.dir + 3) % 4, (o.dir + 1) % 4]) {
        const c = { x: oh.x + DIRS[d].x, y: oh.y + DIRS[d].y }
        if (outside(c)) continue
        const list = reach.get(at(c))
        if (list) list.push(j)
        else reach.set(at(c), [j])
      }
    })
    // Choose moves.
    const moves = riding.map((r, i) => {
      const head = r.path[r.path.length - 1]
      const s = r.racer.score
      const lookahead = Math.round(40 + s * s * 560)
      // The nearest rival, and a point just ahead of it to cut across.
      let target: Cell | null = null
      let best = Infinity
      for (const o of riding) {
        if (o === r) continue
        const oh = o.path[o.path.length - 1]
        const dist = Math.abs(oh.x - head.x) + Math.abs(oh.y - head.y)
        if (dist < best) {
          best = dist
          const lead = 2 + Math.round(dist / 4)
          target = { x: oh.x + DIRS[o.dir].x * lead, y: oh.y + DIRS[o.dir].y * lead }
        }
      }
      const options = [r.dir, (r.dir + 3) % 4, (r.dir + 1) % 4]
      let choice = r.dir
      let bestValue = -Infinity
      for (const d of options) {
        const next = { x: head.x + DIRS[d].x, y: head.y + DIRS[d].y }
        if (blocked(next)) continue
        let value = space(next, blocked, lookahead) * 10
        // Skilled riders keep out of a rival's reach and cut in further ahead instead.
        if ((reach.get(at(next)) ?? []).some((j) => j !== i)) value -= 40 + s * 2000
        if (target) value -= (Math.abs(target.x - next.x) + Math.abs(target.y - next.y)) * s * 6
        // Hugging walls and trails fills space efficiently, which wins endgames.
        value += DIRS.filter((d2) => blocked({ x: next.x + d2.x, y: next.y + d2.y })).length * s * 4
        // Skilled riders read the closing walls and make for the middle.
        if (racers.length > 1 && tick > WALL_START - 150) value -= (Math.abs(next.x - cols / 2) + Math.abs(next.y - rows / 2)) * s * s * 8
        if (d === r.dir) value += 2
        value += random() * (1 + (1 - s) * 8)
        if (value > bestValue) { bestValue = value; choice = d }
      }
      return choice
    })
    // Resolve: walls, trails, and two heads into one cell.
    const targets = riding.map((r, i) => {
      const head = r.path[r.path.length - 1]
      r.dir = moves[i]
      return { x: head.x + DIRS[moves[i]].x, y: head.y + DIRS[moves[i]].y }
    })
    const crashed: number[] = []
    riding.forEach((r, i) => {
      const c = targets[i]
      const self = riders.indexOf(r)
      const sharer = targets.findIndex((t, j) => j !== i && t.x === c.x && t.y === c.y)
      const boxedBy = () => {
        const b = boxer(r.path[r.path.length - 1], self, owner, cols, rows)
        return b === null ? null : riders[b].racer.id
      }
      if (outside(c) || owner[at(c)] === self) {
        const by = boxedBy()
        r.cause = by ? { kind: 'boxed', by } : { kind: outside(c) ? 'wall' : 'self' }
      } else if (owner[at(c)] !== -1) r.cause = { kind: 'trail', by: riders[owner[at(c)]].racer.id }
      else if (sharer !== -1) r.cause = { kind: 'headOn', by: riding[sharer].racer.id }
      else return
      r.path.push(c)
      r.crashTick = tick
      crashed.push(self)
    })
    riding.forEach((r, i) => {
      if (r.crashTick === null) {
        r.path.push(targets[i])
        owner[at(targets[i])] = riders.indexOf(r)
      }
    })
    // A crashed racer's trail goes with it.
    for (const self of crashed) owner.forEach((o, k) => { if (o === self) owner[k] = -1 })
  }

  const order = [...riders].sort((a, b) =>
    (b.crashTick ?? Infinity) - (a.crashTick ?? Infinity) || b.racer.score - a.racer.score)
  return {
    cols,
    rows,
    wallStart: racers.length > 1 ? WALL_START : Infinity,
    wallEvery: WALL_EVERY,
    ticks: tick,
    riders: riders.map((r) => ({ racer: r.racer, path: r.path, crashTick: r.crashTick, cause: r.cause, place: order.indexOf(r) + 1 })),
  }
}

/** The rider's position index at `tick` (clamped to its path). */
export function headIndex(rider: ArenaRider, tick: number): number {
  return Math.max(0, Math.min(rider.path.length - 1, Math.floor(tick)))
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
