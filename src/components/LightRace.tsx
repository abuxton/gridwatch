import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionSummary } from '../types/session'
import { buildRacers, planRace, progressAt, racerColors, type Lane, type RacePalette, type RacePlan } from '../lib/lightRace'
import styles from './LightRace.module.css'

interface Props {
  /** YYYY-MM-DD; also seeds the race so a replay looks the same. */
  day: string
  /** Sessions created on `day`; read when the race opens. */
  sessions: SessionSummary[]
  onClose: () => void
}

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

/** Draws the trail of `lane` up to x. Vertical jogs appear when the racer reaches their x. */
function drawTrail(ctx: CanvasRenderingContext2D, lane: Lane, x: number) {
  const pts = lane.points
  ctx.beginPath()
  ctx.moveTo(pts[0].x, pts[0].y)
  let head = pts[0]
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1]
    const q = pts[i]
    if (q.x <= x) {
      ctx.lineTo(q.x, q.y)
      head = q
    } else {
      if (q.y === p.y && p.x < x) {
        ctx.lineTo(x, p.y)
        head = { x, y: p.y }
      }
      break
    }
  }
  ctx.stroke()
  return head
}

function drawFrame(ctx: CanvasRenderingContext2D, plan: RacePlan, colors: string[], palette: ReturnType<typeof readPalette>, width: number, t: number) {
  ctx.clearRect(0, 0, width, plan.height)

  // Grid floor.
  ctx.strokeStyle = palette.grid
  ctx.globalAlpha = 0.35
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let gx = 0.5; gx < width; gx += 15) { ctx.moveTo(gx, 0); ctx.lineTo(gx, plan.height) }
  for (let gy = 0.5; gy < plan.height; gy += 15) { ctx.moveTo(0, gy); ctx.lineTo(width, gy) }
  ctx.stroke()
  ctx.globalAlpha = 1

  // Start and finish lines.
  ctx.strokeStyle = palette.dim
  ctx.setLineDash([3, 4])
  ctx.beginPath()
  ctx.moveTo(plan.startLineX + 0.5, 0)
  ctx.lineTo(plan.startLineX + 0.5, plan.height)
  ctx.stroke()
  ctx.setLineDash([])
  for (let y = 0; y < plan.height; y += 6) {
    ctx.fillStyle = (y / 6) % 2 === 0 ? palette.text : palette.grid
    ctx.fillRect(plan.finishX, y, 4, 6)
  }

  // Trails and heads.
  plan.lanes.forEach((lane, i) => {
    const color = colors[i]
    const x = progressAt(lane, plan, t)
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.lineJoin = 'miter'
    ctx.shadowColor = color
    ctx.shadowBlur = 8
    const head = drawTrail(ctx, lane, x)
    ctx.shadowBlur = 14
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(head.x - 3, head.y - 3, 6, 6)
    ctx.shadowBlur = 0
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
  const [places, setPlaces] = useState<Map<string, number>>(new Map())
  const reduced = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, [])

  const plan = useMemo(() => planRace(racers, width, day), [racers, width, day])
  const finishOrder = useMemo(
    () => new Map([...plan.lanes].sort((a, b) => a.finishTime - b.finishTime).map((l, i) => [l.racer.id, i + 1])),
    [plan],
  )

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
    if (!canvas || width === 0 || plan.lanes.length === 0) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = plan.height * dpr
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const palette = readPalette()
    const colors = racerColors(plan.lanes.map((l) => l.racer), palette)

    if (reduced) {
      drawFrame(ctx, plan, colors, palette, width, plan.duration)
      setPlaces(finishOrder)
      return
    }

    setPlaces(new Map())
    let frame = 0
    let done = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = (now - start) / 1000
      drawFrame(ctx, plan, colors, palette, width, t)
      const crossed = plan.lanes.filter((l) => l.finishTime <= t).length
      if (crossed !== done) {
        done = crossed
        setPlaces(new Map([...finishOrder].filter(([, place]) => place <= crossed)))
      }
      if (t < plan.duration) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [plan, width, run, reduced, finishOrder])

  const laneColors = useMemo(() => racerColors(plan.lanes.map((l) => l.racer), readPalette()), [plan])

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
        One racer per agent that ran this day. Speed and head start come from tokens, session count and how recently it ran.
      </div>
      {racers.length === 0 ? (
        <div className={styles.empty}>NO SESSIONS THIS DAY</div>
      ) : (
        <div className={styles.track}>
          <div className={styles.names}>
            {plan.lanes.map((lane, i) => (
              <div key={lane.racer.id} className={styles.name} style={{ height: plan.laneHeight, color: laneColors[i] }}
                title={`${lane.racer.label}: ${lane.racer.sessions} session${lane.racer.sessions === 1 ? '' : 's'}, ${lane.racer.tokens.toLocaleString()} peak tokens`}>
                <span className={styles.nameLabel}>{lane.racer.label}</span>
                <span className={`${styles.source} ${lane.racer.source === 'claude' ? styles.sourceClaude : ''}`}>{lane.racer.source === 'claude' ? 'CLAUDE' : 'COPILOT'}</span>
                <span className={styles.meta}>{lane.racer.sessions}× · {formatTokens(lane.racer.tokens)}</span>
              </div>
            ))}
          </div>
          <div ref={wrapRef} className={styles.canvasWrap}>
            <canvas ref={canvasRef} className={styles.canvas} style={{ height: plan.height }} role="img"
              aria-label={`Light race for ${day}: ${[...finishOrder].map(([id, p]) => `${placeLabel(p)} ${plan.lanes.find((l) => l.racer.id === id)?.racer.label}`).join(', ')}`} />
          </div>
          <div className={styles.places}>
            {plan.lanes.map((lane) => {
              const place = places.get(lane.racer.id)
              return (
                <div key={lane.racer.id} className={`${styles.place} ${place === 1 ? styles.placeFirst : ''}`} style={{ height: plan.laneHeight }}>
                  {place ? placeLabel(place) : ''}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
