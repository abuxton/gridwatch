import { useState, useEffect, useCallback, useRef, Component, lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import type { SessionSummary } from './types/session'
import styles from './App.module.css'
import logoWordmark from './assets/logo-wordmark.svg'
import logoWordmarkPrograms from './assets/logo-wordmark-programs.svg'
import SessionsPage from './pages/SessionsPage'
import SettingsPage from './pages/SettingsPage'
import { loadSettings, applySettings } from './lib/appSettings'
import InsightsPage from './pages/InsightsPage'
import TransferPage from './pages/TransferPage'
import McpPage from './pages/McpPage'
import LspPage from './pages/LspPage'
// Pages carrying heavy dependencies are code-split so they stay out of the initial bundle:
// Recharts (Tokens/Activity), marked + dompurify (Skills/Agents), and the graph renderer.
const TokensPage = lazy(() => import('./pages/TokensPage'))
const ActivityPage = lazy(() => import('./pages/ActivityPage'))
const SkillsPage = lazy(() => import('./pages/SkillsPage'))
const AgentsPage = lazy(() => import('./pages/AgentsPage'))
const SkillGraphPage = lazy(() => import('./pages/SkillGraphPage'))
import type { AppSettings } from './lib/appSettings'

// Error boundary to catch render errors in page components
interface EBState { error: Error | null }
class PageErrorBoundary extends Component<{ children: ReactNode }, EBState> {
  state: EBState = { error: null }
  static getDerivedStateFromError(error: Error): EBState { return { error } }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, color: '#ff6600', fontFamily: 'inherit' }}>
          <div style={{ fontSize: 14, letterSpacing: 2, marginBottom: 12 }}>RENDER ERROR</div>
          <pre style={{ fontSize: 11, color: '#c0e8ff', whiteSpace: 'pre-wrap' }}>
            {this.state.error.message}
          </pre>
        </div>
      )
    }
    return this.props.children
  }
}

interface NavItem {
  id: string
  label: string
  icon: string
}

const NAV_ITEMS: NavItem[] = [
  { id: 'sessions', label: 'SESSIONS', icon: '◈' },
  { id: 'tokens', label: 'TOKENS', icon: '◬' },
  { id: 'activity', label: 'ACTIVITY', icon: '◫' },
  { id: 'skills', label: 'SKILLS', icon: '✦' },
  { id: 'graph', label: 'SKILLS GRAPH', icon: '⌬' },
  { id: 'mcp', label: 'MCP', icon: '⧈' },
  { id: 'lsp', label: 'LSP', icon: '⬡' },
  { id: 'agents', label: 'AGENTS', icon: '◎' },
  { id: 'insights', label: 'INSIGHTS', icon: '⚡' },
  { id: 'transfer', label: 'TRANSFER', icon: '⇄' },
  { id: 'settings', label: 'SETTINGS', icon: '⚙' },
]

// Shallow equality over the fields that drive the UI. Cheap enough to run on every poll
// (323 sessions) and avoids a full re-render tree when the data is unchanged.
function summariesEqual(a: SessionSummary[], b: SessionSummary[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x.id !== y.id
      || x.updatedAt !== y.updatedAt
      || x.summary !== y.summary
      || x.pinned !== y.pinned
      || x.notes !== y.notes
      || x.turnCount !== y.turnCount
      || x.peakTokens !== y.peakTokens
      || x.tags.length !== y.tags.length
      || x.autoTags.length !== y.autoTags.length
      || x.tags.some((t, j) => t !== y.tags[j])
      || x.autoTags.some((t, j) => t !== y.autoTags[j])) {
      return false
    }
  }
  return true
}

function App() {
  const [activePage, setActivePage] = useState('sessions')
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [update, setUpdate] = useState<{ latestVersion: string; downloadUrl: string } | null>(null)
  const [platform, setPlatform] = useState<string>('darwin')
  const [focusAgent, setFocusAgent] = useState<string | null>(null)
  const [focusSkill, setFocusSkill] = useState<string | null>(null)
  const [appSettings, setAppSettings] = useState<AppSettings>(() => {
    const s = loadSettings()
    applySettings(s)
    return s
  })

  const navigateToAgent = useCallback((agentName: string) => {
    setFocusAgent(agentName)
    setActivePage('agents')
  }, [])

  const navigateToSkill = useCallback((skillName: string) => {
    setFocusSkill(skillName)
    setActivePage('skills')
  }, [])

  const clearFocusAgent = useCallback(() => setFocusAgent(null), [])
  const clearFocusSkill = useCallback(() => setFocusSkill(null), [])

  const [refreshKey, setRefreshKey] = useState(0)

  const loadInFlight = useRef(false)
  const loadPending = useRef(false)

  // Stable across renders so memo()'d pages aren't invalidated on every App render.
  const load = useCallback(() => {
    if (loadInFlight.current) {
      // Coalesce rather than drop: `load` is also the post-mutation refresh (rename, tags,
      // pin), and silently discarding it would leave the change invisible until the next poll.
      loadPending.current = true
      return
    }
    loadInFlight.current = true
    window.gridwatchAPI.getSessionSummaries().then((data) => {
      // Replace the array only when something actually changed. A fresh array identity on
      // every poll invalidated every useMemo([sessions]) in every page, causing a full
      // recompute-and-re-render pulse every 30 seconds even when nothing had changed.
      setSessions((prev) => (summariesEqual(prev, data) ? prev : data))
      setLoading(false)
    }).catch(() => setLoading(false)).finally(() => {
      loadInFlight.current = false
      if (loadPending.current) {
        loadPending.current = false
        load()
      }
    })
  }, [])

  useEffect(() => {
    load()
    // Skip polling while the window is hidden — a background window doesn't need fresh data
    // and the scan is expensive. Refresh immediately when it becomes visible again.
    const tick = () => { if (!document.hidden) load() }
    const interval = setInterval(tick, 30_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [load])

  // Skills / MCP / LSP / Agents data only changes on user action or external edits, so it is
  // refreshed on a much slower cadence than the session poll. Re-fetching it every 30s
  // re-spawned MCP server processes and re-read logs for no benefit.
  useEffect(() => {
    const interval = setInterval(() => {
      if (!document.hidden) setRefreshKey((k) => k + 1)
    }, 300_000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    window.gridwatchAPI.getPlatform().then(setPlatform).catch(() => {})
  }, [])

  // Check for updates on startup
  useEffect(() => {
    window.gridwatchAPI.checkForUpdate().then((result) => {
      if (result.hasUpdate && result.latestVersion && result.downloadUrl) {
        setUpdate({ latestVersion: result.latestVersion, downloadUrl: result.downloadUrl })
      }
    }).catch(() => {})
  }, [])

  const pageFallback = <div className={styles.loading}>LOADING…</div>

  const renderPage = () => {
    if (loading) {
      return <div className={styles.loading}>LOADING SESSIONS…</div>
    }
    switch (activePage) {
      case 'sessions': return <SessionsPage sessions={sessions} onSessionRenamed={load} />
      case 'tokens': return <Suspense fallback={pageFallback}><TokensPage sessions={sessions} /></Suspense>
      case 'activity': return <Suspense fallback={pageFallback}><ActivityPage sessions={sessions} lightRace={appSettings.lightRace} /></Suspense>
      case 'skills': return <Suspense fallback={pageFallback}><SkillsPage refreshKey={refreshKey} onNavigateToAgent={navigateToAgent} focusSkill={focusSkill} onFocusHandled={clearFocusSkill} /></Suspense>
      case 'graph': return <Suspense fallback={<div className={styles.loading}>LOADING GRAPH…</div>}><SkillGraphPage refreshKey={refreshKey} onNavigateToSkill={navigateToSkill} onNavigateToAgent={navigateToAgent} /></Suspense>
      case 'mcp': return <McpPage refreshKey={refreshKey} />
      case 'lsp': return <LspPage refreshKey={refreshKey} />
      case 'agents': return <Suspense fallback={pageFallback}><AgentsPage sessions={sessions} refreshKey={refreshKey} focusAgent={focusAgent} onFocusHandled={clearFocusAgent} /></Suspense>
      case 'insights': return <InsightsPage sessions={sessions} />
      case 'transfer': return <TransferPage sessions={sessions} />
      case 'settings': return <SettingsPage settings={appSettings} onChange={setAppSettings} onSessionsChanged={load} />
      default: return null
    }
  }

  return (
    <div className={styles.app}>
      <div className={`${styles.titlebar} ${platform !== 'darwin' ? styles.titlebarWindows : ''}`}>
        <img src={appSettings.theme === 'programs' ? logoWordmarkPrograms : logoWordmark} alt="GridWatch" />
        {platform !== 'darwin' && (
          <div className={styles.windowControls}>
            <button className={styles.windowControlBtn} onClick={() => window.gridwatchAPI.windowMinimize()} title="Minimise">
              <svg width="10" height="1" viewBox="0 0 10 1"><rect fill="currentColor" width="10" height="1" /></svg>
            </button>
            <button className={styles.windowControlBtn} onClick={() => window.gridwatchAPI.windowMaximize()} title="Maximise">
              <svg width="10" height="10" viewBox="0 0 10 10"><rect fill="none" stroke="currentColor" strokeWidth="1" x="0.5" y="0.5" width="9" height="9" /></svg>
            </button>
            <button className={`${styles.windowControlBtn} ${styles.windowControlBtnClose}`} onClick={() => window.gridwatchAPI.windowClose()} title="Close">
              <svg width="10" height="10" viewBox="0 0 10 10"><path fill="currentColor" d="M1 0L0 1l4 4-4 4 1 1 4-4 4 4 1-1-4-4 4-4-1-1-4 4z" /></svg>
            </button>
          </div>
        )}
      </div>
      {update && (
        <div className={styles.updateBanner}>
          <span>⬆ GridWatch v{update.latestVersion} is available</span>
          <button
            className={styles.updateBtn}
            onClick={() => window.gridwatchAPI.openExternal(update.downloadUrl)}
          >DOWNLOAD</button>
          <button
            className={styles.updateDismiss}
            onClick={() => setUpdate(null)}
          >×</button>
        </div>
      )}
      <div className={styles.body}>
        <nav className={styles.sidebar}>
          <div className={styles.sidebarTop}>
            {NAV_ITEMS.filter((i) => i.id !== 'settings').map((item) => (
              <div
                key={item.id}
                className={`${styles.navItem} ${activePage === item.id ? styles.navItemActive : ''}`}
                onClick={() => setActivePage(item.id)}
              >
                <span className={styles.navIcon}>{item.icon}</span>
                {item.label}
              </div>
            ))}
          </div>
          <div className={styles.sidebarBottom}>
            <div className={styles.sidebarFooter}>
              <span>v{__APP_VERSION__} — GRIDWATCH</span>
              <button className={styles.refreshBtn} onClick={load} title="Refresh sessions">↻</button>
            </div>
            <div
              className={`${styles.navItem} ${activePage === 'settings' ? styles.navItemActive : ''}`}
              onClick={() => setActivePage('settings')}
            >
              <span className={styles.navIcon}>⚙</span>
              SETTINGS
            </div>
          </div>
        </nav>
        <main className={styles.content}>
          <PageErrorBoundary key={activePage}>
            {renderPage()}
          </PageErrorBoundary>
        </main>
      </div>
    </div>
  )
}

export default App
