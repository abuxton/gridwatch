// Pure aggregation helpers shared by the Sessions, Tokens, Activity and Agents pages.

import type { SessionSource, SessionSummary } from '../types/session'

export type SourceFilterValue = 'all' | SessionSource

export function filterBySource<T extends { source: SessionSource }>(items: T[], f: SourceFilterValue): T[] {
  return f === 'all' ? items : items.filter((s) => s.source === f)
}

const SOURCE_ORDER: SessionSource[] = ['copilot', 'claude']

/** Which sources have at least one session, in a fixed order. */
export function sourcesPresent(sessions: { source: SessionSource }[]): SessionSource[] {
  const seen = new Set(sessions.map((s) => s.source))
  return SOURCE_ORDER.filter((s) => seen.has(s))
}

/**
 * The filter to actually apply. SourceFilter hides itself unless two sources have sessions, so
 * a saved default (or an earlier choice) must not keep filtering when it can't be seen or changed.
 * An unknown value (e.g. a corrupt saved setting) also means all.
 */
export function effectiveSourceFilter(value: SourceFilterValue, sessions: { source: SessionSource }[]): SourceFilterValue {
  if (value !== 'copilot' && value !== 'claude') return 'all'
  return sourcesPresent(sessions).length < 2 ? 'all' : value
}

/**
 * Total of Claude Code's recorded cost. Sessions without a recorded cost are counted as
 * missing data, never as $0. Copilot sessions have no cost data and are not counted.
 */
export function sumCost(sessions: SessionSummary[]): { totalUSD: number; withCost: number; withoutCost: number } {
  let totalUSD = 0
  let withCost = 0
  let withoutCost = 0
  for (const s of sessions) {
    if (s.source !== 'claude') continue
    const usd = s.cost?.totalCostUSD
    if (typeof usd === 'number') {
      totalUSD += usd
      withCost++
    } else {
      withoutCost++
    }
  }
  return { totalUSD, withCost, withoutCost }
}

/** Claude sessions grouped by the subagent types they used; most-used type first. */
export function claudeAgentGroups(sessions: SessionSummary[]): { type: string; sessions: SessionSummary[] }[] {
  const map = new Map<string, SessionSummary[]>()
  for (const s of sessions) {
    if (s.source !== 'claude') continue
    for (const t of s.agentTypes ?? []) {
      const list = map.get(t)
      if (list) list.push(s)
      else map.set(t, [s])
    }
  }
  return [...map.entries()]
    .map(([type, list]) => ({ type, sessions: list }))
    .sort((a, b) => b.sessions.length - a.sessions.length || a.type.localeCompare(b.type))
}

export function formatUSD(n: number): string {
  return `$${n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`
}

/** Sessions with at least one of the selected tags; all sessions when none are selected. */
export function filterByTags(sessions: SessionSummary[], selectedTags: Set<string>): SessionSummary[] {
  if (selectedTags.size === 0) return sessions
  return sessions.filter((s) => (s.tags ?? []).some((t) => selectedTags.has(t)))
}
