import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionSummary } from '../types/session'
import { buildRacers, headIndex, racerColors, simulateArena, wallInset, type Arena, type ArenaRider, type RacePalette } from '../lib/lightRace'
import styles from './LightRace.module.css'

interface Props {
  /** YYYY-MM-DD; also seeds the arena so a replay plays out the same. */
  day: string
  /** Sessions created on `day`; read when the race opens. */
  sessions: SessionSummary[]
  onClose: () => void
}

const ROWS = 48
const MAX_COLS = 200
const TICKS_PER_SECOND = 45
/** Ticks a crash flash lasts. */
const BURST = 14

function readPalette(): RacePalette & { grid: string; dim: string } {
  const s = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback
  return {
    cyan: v('--tron-cyan', '#00f5ff'),
    blue: v('--tron-blue', '#0080ff'),
    orange: v('--tron-orange', '#ff6600'),
    yellow: v('--tron-yellow', '#f0c040'),
    purple: v('--tron-purple', '#b266ff'),
    text: v('--tron-text', '#c0e8ff'),
    dim: v('--tron-text-dim', '#4a7a9b'),
    grid: v('--tron-border', '#1a2a4a'),
  }
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

function placeLabel(n: number): string {
  const suffix = n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'
  return `${n}${suffix}`
}

function describeCrash(r: ArenaRider, labels: Map<string, string>): string {
  const c = r.cause
  if (!c) return ''
  switch (c.kind) {
    case 'wall': return 'hit the wall'
    case 'self': return 'hit its own trail'
    case 'trail': return `hit ${labels.get(c.by)}'s trail`
    case 'boxed': return `boxed in by ${labels.get(c.by)}`
    case 'headOn': return `head-on with ${labels.get(c.by)}`
  }
}

function drawFrame(ctx: CanvasRenderingContext2D, arena: Arena, colors: string[], palette: ReturnType<typeof readPalette>, cell: number, tick: number) {
  const w = arena.cols * cell
  const h = arena.rows * cell
  ctx.clearRect(0, 0, w, h)

  // Grid floor and arena wall.
  ctx.strokeStyle = palette.grid
  ctx.globalAlpha = 0.35
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let gx = 0; gx <= arena.cols; gx += 4) { ctx.moveTo(gx * cell + 0.5, 0); ctx.lineTo(gx * cell + 0.5, h) }
  for (let gy = 0; gy <= arena.rows; gy += 4) { ctx.moveTo(0, gy * cell + 0.5); ctx.lineTo(w, gy * cell + 0.5) }
  ctx.stroke()
  ctx.globalAlpha = 1
  // Sudden death: shade the closed-off border and draw the wall where it now stands.
  const inset = Math.min(wallInset(arena, tick), Math.floor(Math.min(arena.cols, arena.rows) / 2))
  if (inset > 0) {
    const ix = inset * cell
    ctx.fillStyle = palette.grid
    ctx.globalAlpha = 0.6
    ctx.fillRect(0, 0, w, ix)
    ctx.fillRect(0, h - ix, w, ix)
    ctx.fillRect(0, ix, ix, h - 2 * ix)
    ctx.fillRect(w - ix, ix, ix, h - 2 * ix)
    ctx.globalAlpha = 1
    ctx.strokeStyle = palette.orange
    ctx.shadowColor = palette.orange
    ctx.shadowBlur = 10
    ctx.lineWidth = 2
    ctx.strokeRect(ix, ix, w - 2 * ix, h - 2 * ix)
    ctx.shadowBlur = 0
  } else {
    ctx.strokeStyle = palette.dim
    ctx.lineWidth = 1
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1)
  }

  const centre = (i: number) => i * cell + cell / 2
  arena.riders.forEach((r, i) => {
    const color = colors[i]
    const crashed = r.crashTick !== null && tick >= r.crashTick
    const since = crashed ? tick - (r.crashTick as number) : 0
    // A crashed rider's trail flickers out over the burst, as it is cleared from the arena.
    if (crashed && since >= BURST) return
    const end = headIndex(r, tick)
    ctx.globalAlpha = crashed ? Math.max(0, 1 - since / BURST) * (since % 4 < 2 ? 1 : 0.4) : 1
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(2, cell * 0.45)
    ctx.lineJoin = 'miter'
    ctx.lineCap = 'square'
    ctx.shadowColor = color
    ctx.shadowBlur = 8
    ctx.beginPath()
    ctx.moveTo(centre(r.path[0].x), centre(r.path[0].y))
    for (let k = 1; k <= end; k++) ctx.lineTo(centre(r.path[k].x), centre(r.path[k].y))
    ctx.stroke()
    const head = r.path[end]
    if (!crashed) {
      ctx.shadowBlur = 14
      ctx.fillStyle = '#ffffff'
      const size = Math.max(4, cell * 0.9)
      ctx.fillRect(centre(head.x) - size / 2, centre(head.y) - size / 2, size, size)
    } else {
      // Crash flash: an expanding ring at the impact cell.
      ctx.shadowBlur = 16
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(centre(head.x), centre(head.y), cell * (1 + since * 0.6), 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.shadowBlur = 0
    ctx.globalAlpha = 1
  })
}

export default function LightRace({ day, sessions, onClose }: Props) {
  // Set once when the race opens (the panel is keyed by day): the 30-second session refresh
  // must not restart a race in progress or wipe a finished one. REPLAY reuses the same field.
  const [racers] = useState(() => buildRacers(sessions))
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(0)
  const [run, setRun] = useState(0)
  const [tick, setTick] = useState(0)
  const reduced = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, [])

  const cols = Math.min(MAX_COLS, Math.max(40, Math.floor(width / 9)))
  const arena = useMemo(() => (width > 0 && racers.length ? simulateArena(racers, cols, ROWS, day) : null), [racers, cols, day, width])
  const cell = arena ? width / arena.cols : 0
  const labels = useMemo(() => new Map(racers.map((r) => [r.id, r.label])), [racers])
  const colors = useMemo(() => (arena ? racerColors(arena.riders.map((r) => r.racer), readPalette()) : []), [arena])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !arena) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = arena.cols * cell * dpr
    canvas.height = arena.rows * cell * dpr
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const palette = readPalette()
    const last = arena.ticks + BURST

    if (reduced) {
      drawFrame(ctx, arena, colors, palette, cell, last)
      setTick(last)
      return
    }

    let frame = 0
    let shown = -1
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(last, Math.floor(((now - start) / 1000) * TICKS_PER_SECOND))
      drawFrame(ctx, arena, colors, palette, cell, t)
      // The results list only changes when someone crashes, so only re-render then.
      const crashes = arena.riders.filter((r) => r.crashTick !== null && r.crashTick <= t).length
      if (crashes !== shown || t === last) { shown = crashes; setTick(t) }
      if (t < last) frame = requestAnimationFrame(step)
    }
    setTick(0)
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [arena, cell, colors, run, reduced])

  const finished = !!arena && tick >= arena.ticks
  const standings = arena ? [...arena.riders].sort((a, b) => a.place - b.place) : []

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <div className={styles.title}>LIGHT RACE · {day}</div>
        <div className={styles.actions}>
          {!reduced && <button className={styles.btn} onClick={() => setRun((r) => r + 1)}>↻ REPLAY</button>}
          <button className={styles.btn} onClick={onClose} aria-label="Close light race">✕ CLOSE</button>
        </div>
      </div>
      <div className={styles.note}>
        Last one riding wins. One racer per agent that ran this day; tokens, session count and recency set its skill, so stronger agents look further ahead and cut rivals off. If it drags on, the walls close in.
      </div>
      {racers.length === 0 ? (
        <div className={styles.empty}>NO SESSIONS THIS DAY</div>
      ) : (
        <>
          <div ref={wrapRef} className={styles.canvasWrap}>
            <canvas ref={canvasRef} className={styles.canvas} style={{ height: arena ? arena.rows * cell : 0 }} role="img"
              aria-label={`Light race for ${day}: ${standings.map((r) => `${placeLabel(r.place)} ${r.racer.label}`).join(', ')}`} />
          </div>
          <div className={styles.riders}>
            {arena && arena.riders.map((r, i) => {
              const out = r.crashTick !== null && tick >= r.crashTick
              const won = finished && r.place === 1
              return (
                <div key={r.racer.id} className={`${styles.rider} ${out ? styles.riderOut : ''} ${won ? styles.riderWon : ''}`}
                  title={`${r.racer.label}: ${r.racer.sessions} session${r.racer.sessions === 1 ? '' : 's'}, ${r.racer.tokens.toLocaleString()} peak tokens`}>
                  <span className={styles.swatch} style={{ background: colors[i], boxShadow: `0 0 6px ${colors[i]}` }} />
                  <span className={styles.nameLabel} style={{ color: colors[i] }}>{r.racer.label}</span>
                  <span className={`${styles.source} ${r.racer.source === 'claude' ? styles.sourceClaude : ''}`}>{r.racer.source === 'claude' ? 'CLAUDE' : 'COPILOT'}</span>
                  <span className={styles.meta}>{r.racer.sessions}× · {formatTokens(r.racer.tokens)}</span>
                  <span className={styles.status}>
                    {won ? 'WINNER' : out ? `${placeLabel(r.place)} · ${describeCrash(r, labels)}` : finished ? placeLabel(r.place) : 'RIDING'}
                  </span>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
