import { useState, useMemo, useEffect, memo } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { claudeAgentGroups, filterBySource } from '../lib/sessionStats'
import type { SessionSummary } from '../types/session'
import type { ClaudeAgentDef, CustomAgentData } from '../types/agent'
import styles from './AgentsPage.module.css'

const MAX_VISIBLE_SESSIONS = 5

interface BuiltInAgent {
  kind: 'built-in'
  id: string
  displayName: string
  description: string
  badge: 'research' | 'review' | 'coding' | 'claude'
  sessions: SessionSummary[]
}

interface CustomAgent {
  kind: 'custom'
  id: string
  displayName: string
  description: string
  badge: 'custom'
  sessions: SessionSummary[]
  data: CustomAgentData
}

/** A Claude Code agent definition file (user, project or plugin), linked to the sessions that ran it. */
interface ClaudeDefAgent {
  kind: 'claudeDef'
  id: string
  displayName: string
  description: string
  badge: 'claude'
  sessions: SessionSummary[]
  def: ClaudeAgentDef
}

type AgentType = BuiltInAgent | CustomAgent | ClaudeDefAgent

const CLAUDE_SCOPE_LABEL: Record<ClaudeAgentDef['scope'], string> = { user: 'User', project: 'Project', plugin: 'Plugin' }

/** Build the fixed list of built-in agent types from session data */
function buildBuiltInAgents(sessions: SessionSummary[]): BuiltInAgent[] {
  const research = sessions.filter(s => s.isResearch)
  const review = sessions.filter(s => s.isReview)
  const coding = sessions.filter(s => !s.isResearch && !s.isReview)

  return [
    {
      kind: 'built-in',
      id: 'research',
      displayName: 'Research',
      description: 'Sessions handled by the Research agent, triggered when a prompt starts with "Researching:". Produces markdown research reports.',
      badge: 'research',
      sessions: research,
    },
    {
      kind: 'built-in',
      id: 'code-review',
      displayName: 'Code Review',
      description: 'Sessions that invoked the code-review agent, detected via the agent_type field in events.jsonl.',
      badge: 'review',
      sessions: review,
    },
    {
      kind: 'built-in',
      id: 'coding',
      displayName: 'Coding',
      description: 'Standard Copilot coding sessions — the default agent for writing, editing, and refactoring code.',
      badge: 'coding',
      sessions: coding,
    },
  ]
}

/**
 * Claude entries: one per agent definition file (linked to Claude sessions that ran an agent of
 * that name), plus one per subagent type that has no definition (Explore, general-purpose, …).
 */
function buildClaudeAgents(sessions: SessionSummary[], defs: ClaudeAgentDef[]): (BuiltInAgent | ClaudeDefAgent)[] {
  const groups = claudeAgentGroups(sessions)
  const byType = new Map(groups.map((g) => [g.type.toLowerCase(), g.sessions]))
  const defined = new Set(defs.map((d) => d.name.toLowerCase()))
  const defEntries: ClaudeDefAgent[] = defs.map((def) => ({
    kind: 'claudeDef',
    id: `claude-def-${def.id}`,
    displayName: def.name,
    description: def.description || 'Claude Code agent — no description provided.',
    badge: 'claude',
    sessions: byType.get(def.name.toLowerCase()) ?? [],
    def,
  }))
  return [...defEntries, ...buildClaudeSubagentTypes(groups.filter((g) => !defined.has(g.type.toLowerCase())))]
}

/** One entry per Claude Code subagent type without a definition file. */
function buildClaudeSubagentTypes(groups: { type: string; sessions: SessionSummary[] }[]): BuiltInAgent[] {
  return groups.map(({ type, sessions: list }) => ({
    kind: 'built-in',
    id: `claude-${type}`,
    displayName: type,
    description: `Claude Code subagent type used in ${list.length} session${list.length === 1 ? '' : 's'}.`,
    badge: 'claude',
    sessions: list,
  }))
}

/** Build custom agent entries from the agents directory scan, linking matching sessions */
function buildCustomAgents(customAgents: CustomAgentData[], sessions: SessionSummary[]): CustomAgent[] {
  return customAgents.map(agent => {
    const name = agent.name.toLowerCase()
    const displayName = agent.displayName.toLowerCase()
    const matched = sessions.filter(s =>
      (s.agentTypes ?? []).some(t => {
        const tLower = t.toLowerCase()
        return tLower === name || tLower === displayName
      })
    )
    return {
      kind: 'custom',
      id: `custom-${agent.name}`,
      displayName: agent.displayName,
      description: agent.description || 'Custom agent — no description provided.',
      badge: 'custom' as const,
      sessions: matched,
      data: agent,
    }
  })
}

/** Format a date as a relative "N days ago" string */
function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  const months = Math.floor(days / 30)
  return `${months}mo ago`
}

function badgeLabel(badge: AgentType['badge']): string {
  switch (badge) {
    case 'research': return 'RESEARCH'
    case 'review': return 'REVIEW'
    case 'coding': return 'CODING'
    case 'custom': return 'CUSTOM'
    case 'claude': return 'CLAUDE'
  }
}

/** Strip YAML frontmatter before rendering markdown */
function stripFrontmatter(raw: string): string {
  return raw.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '')
}

function renderMarkdown(raw: string) {
  const body = stripFrontmatter(raw)
  const html = DOMPurify.sanitize(marked.parse(body, { async: false }) as string, {
    FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'textarea', 'select', 'button'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick'],
  })
  return <div className={styles.markdownView} dangerouslySetInnerHTML={{ __html: html }} />
}

interface AgentsPageProps {
  sessions: SessionSummary[]
  refreshKey: number
  focusAgent?: string | null
  onFocusHandled?: () => void
}

function AgentsPage({ sessions, refreshKey, focusAgent, onFocusHandled }: AgentsPageProps) {
  const [selected, setSelected] = useState<AgentType | null>(null)
  const [sessionSearch, setSessionSearch] = useState('')
  const [customAgents, setCustomAgents] = useState<CustomAgentData[]>([])
  const [claudeDefs, setClaudeDefs] = useState<ClaudeAgentDef[]>([])
  const [activeFile, setActiveFile] = useState('')
  const [fileContent, setFileContent] = useState('')
  const [fileLoading, setFileLoading] = useState(false)
  const [showAllSessions, setShowAllSessions] = useState(false)

  useEffect(() => {
    window.gridwatchAPI.getCustomAgents()
      .then(setCustomAgents)
      .catch(() => setCustomAgents([]))
    window.gridwatchAPI.getClaudeAgents()
      .then(setClaudeDefs)
      .catch(() => setClaudeDefs([]))
  }, [refreshKey])

  // Load the definition file when a Claude agent is selected
  const selectedClaudeDefId = selected?.kind === 'claudeDef' ? selected.def.id : null
  useEffect(() => {
    if (!selectedClaudeDefId) return
    setFileLoading(true)
    window.gridwatchAPI.getClaudeAgentFile(selectedClaudeDefId)
      .then((content) => setFileContent(content ?? ''))
      .catch(() => setFileContent(''))
      .finally(() => setFileLoading(false))
  }, [selectedClaudeDefId])

  // Load file content when a custom agent file is selected
  const selectedKind = selected?.kind
  const customAgentName = selected?.kind === 'custom' ? selected.data.name : null
  useEffect(() => {
    if (!customAgentName || !activeFile) {
      if (selectedKind !== 'claudeDef') setFileContent('')
      return
    }
    setFileLoading(true)
    window.gridwatchAPI.getAgentFile(customAgentName, activeFile)
      .then((content) => setFileContent(content ?? ''))
      .catch(() => setFileContent(''))
      .finally(() => setFileLoading(false))
  }, [customAgentName, activeFile, selectedKind])

  const agentTypes = useMemo(() => {
    // Built-in and custom agents are Copilot concepts; Claude sessions are listed under their
    // subagent types instead of being counted as Copilot "Coding" sessions.
    const copilot = filterBySource(sessions, 'copilot')
    const builtIn = buildBuiltInAgents(copilot)
    const custom = buildCustomAgents(customAgents, copilot)
    return [...builtIn, ...custom, ...buildClaudeAgents(sessions, claudeDefs)]
  }, [sessions, customAgents, claudeDefs])

  // Precomputed here rather than in the render loop, where it allocated and parsed two Date
  // objects per session per agent card on every render. ISO timestamps compare correctly as
  // strings, so no Date parsing is needed at all.
  const lastUsedByAgent = useMemo(() => {
    const map = new Map<string, string>()
    for (const agent of agentTypes) {
      let latest = ''
      for (const s of agent.sessions) {
        if ((s.updatedAt ?? '') > latest) latest = s.updatedAt ?? ''
      }
      if (latest) map.set(agent.id, latest)
    }
    return map
  }, [agentTypes])

  // Keep selection in sync when sessions/agents update
  const selectedId = selected?.id
  const syncedSelected = useMemo(() => {
    if (!selectedId) return null
    return agentTypes.find((a: AgentType) => a.id === selectedId) ?? null
  }, [agentTypes, selectedId])

  const handleSelect = (agent: AgentType) => {
    setSelected(agent)
    setSessionSearch('')
    setShowAllSessions(false)
    if (agent.kind === 'custom' && agent.data.files.length > 0) {
      const agentMd = agent.data.files.find(f => f.name === 'AGENT.md')
      setActiveFile(agentMd ? agentMd.name : agent.data.files[0].name)
    } else {
      setActiveFile('')
    }
  }

  const displayedAgent = syncedSelected

  // When navigated to from another page (e.g. a skill's linked-agent chip),
  // select the matching custom agent once it has loaded, then clear the request.
  useEffect(() => {
    if (!focusAgent) return
    const target = agentTypes.find((a) => a.kind === 'custom' && a.data.name === focusAgent)
    if (target) {
      handleSelect(target)
      onFocusHandled?.()
    }
  }, [focusAgent, agentTypes, onFocusHandled])

  const agentSessions = displayedAgent?.sessions
  const filteredSessions = useMemo(() => {
    if (!agentSessions || agentSessions.length === 0) return []
    const q = sessionSearch.toLowerCase()
    return agentSessions
      .filter((s: SessionSummary) =>
        !q ||
        (s.summary ?? '').toLowerCase().includes(q) ||
        (s.repository ?? '').toLowerCase().includes(q) ||
        (s.branch ?? '').toLowerCase().includes(q)
      )
      .sort((a: SessionSummary, b: SessionSummary) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
  }, [agentSessions, sessionSearch])

  // Stats derived from the selected agent's sessions
  const stats = useMemo(() => {
    if (!agentSessions || agentSessions.length === 0) return null
    const sorted = [...agentSessions].sort(
      (a: SessionSummary, b: SessionSummary) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    )
    const totalTurns = agentSessions.reduce((sum: number, s: SessionSummary) => sum + s.turnCount, 0)
    const totalMessages = agentSessions.reduce((sum: number, s: SessionSummary) => sum + s.userMessageCount, 0)
    const totalReports = agentSessions.reduce((sum: number, s: SessionSummary) => sum + s.researchReportCount, 0)
    return {
      count: agentSessions.length,
      lastUsed: sorted[0].updatedAt,
      totalTurns,
      totalMessages,
      totalReports,
      avgTurns: Math.round(totalTurns / agentSessions.length),
    }
  }, [agentSessions])

  return (
    <div className={styles.container}>
      {/* ── List panel ── */}
      <div className={styles.listPanel}>
        <div className={styles.listHeader}>
          <span className={styles.listTitle}>AGENTS</span>
          <span className={styles.listCount}>{agentTypes.length}</span>
        </div>

        {agentTypes.map((agent: AgentType) => (
          <div
            key={agent.id}
            className={`${styles.agentCard} ${displayedAgent?.id === agent.id ? styles.agentCardActive : ''}`}
            onClick={() => handleSelect(agent)}
          >
            <div className={styles.agentCardRow}>
              <span className={styles.agentName}>{agent.displayName}</span>
              <span className={`${styles.typeBadge} ${styles[`badge_${agent.badge}`]}`}>
                {badgeLabel(agent.badge)}
              </span>
            </div>
            <div className={styles.agentMeta}>
              {agent.kind !== 'custom' ? (
                <>
                  <span className={styles.sessionCount}>{agent.sessions.length} sessions</span>
                  {lastUsedByAgent.has(agent.id) && (
                    <span className={styles.lastUsed}>
                      {relativeTime(lastUsedByAgent.get(agent.id)!)}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span className={styles.sessionCount}>{agent.data.files.length} files</span>
                  <span className={styles.lastUsed}>{relativeTime(agent.data.modifiedAt)}</span>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* ── Detail panel ── */}
      <div className={styles.detailPanel}>
        {displayedAgent ? (
          <>
            <div className={styles.detailHeader}>
              <div className={styles.detailTitle}>{displayedAgent.displayName}</div>
              <span className={`${styles.typeBadge} ${styles[`badge_${displayedAgent.badge}`]}`}>
                {badgeLabel(displayedAgent.badge)}
              </span>
              {displayedAgent.kind === 'custom' && (
                <button
                  className={styles.openFolderBtn}
                  onClick={() => void window.gridwatchAPI.openItemFolder('agent', displayedAgent.data.name).catch(() => {})}
                  title="Open agent file"
                  aria-label="Open agent file location"
                >⊞</button>
              )}
            </div>

            <div className={styles.description}>{displayedAgent.description}</div>

            {/* Overview for built-in agents */}
            {displayedAgent.kind !== 'custom' && stats && (
              <div className={styles.section}>
                <div className={styles.sectionTitle}>OVERVIEW</div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Sessions</span>
                  <span className={styles.fieldValue}>{stats.count}</span>
                </div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Last used</span>
                  <span className={styles.fieldValue}>{relativeTime(stats.lastUsed)}</span>
                </div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Total turns</span>
                  <span className={styles.fieldValue}>{stats.totalTurns.toLocaleString()}</span>
                </div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Total messages</span>
                  <span className={styles.fieldValue}>{stats.totalMessages.toLocaleString()}</span>
                </div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Avg turns/session</span>
                  <span className={styles.fieldValue}>{stats.avgTurns}</span>
                </div>
                {displayedAgent.badge === 'research' && stats.totalReports > 0 && (
                  <div className={styles.fieldRow}>
                    <span className={styles.fieldLabel}>Research reports</span>
                    <span className={styles.fieldValue}>{stats.totalReports}</span>
                  </div>
                )}
              </div>
            )}

            {/* Overview for custom agents */}
            {displayedAgent.kind === 'custom' && (
              <div className={styles.section}>
                <div className={styles.sectionTitle}>DETAILS</div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Folder</span>
                  <span className={styles.fieldValue}>{displayedAgent.data.name}</span>
                </div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Created</span>
                  <span className={styles.fieldValue}>{relativeTime(displayedAgent.data.createdAt)}</span>
                </div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Last modified</span>
                  <span className={styles.fieldValue}>{relativeTime(displayedAgent.data.modifiedAt)}</span>
                </div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Files</span>
                  <span className={styles.fieldValue}>{displayedAgent.data.files.length}</span>
                </div>
              </div>
            )}

            {/* Details and definition file for Claude agents */}
            {displayedAgent.kind === 'claudeDef' && (<>
              <div className={styles.section}>
                <div className={styles.sectionTitle}>DETAILS</div>
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Scope</span>
                  <span className={styles.fieldValue}>{CLAUDE_SCOPE_LABEL[displayedAgent.def.scope]}</span>
                </div>
                {displayedAgent.def.pluginName && (
                  <div className={styles.fieldRow}>
                    <span className={styles.fieldLabel}>Plugin</span>
                    <span className={styles.fieldValue}>{displayedAgent.def.pluginName}</span>
                  </div>
                )}
                {displayedAgent.def.projectRoot && (
                  <div className={styles.fieldRow}>
                    <span className={styles.fieldLabel}>Project</span>
                    <span className={styles.fieldValue}>{displayedAgent.def.projectRoot}</span>
                  </div>
                )}
                <div className={styles.fieldRow}>
                  <span className={styles.fieldLabel}>Last modified</span>
                  <span className={styles.fieldValue}>{relativeTime(displayedAgent.def.modifiedAt)}</span>
                </div>
              </div>
              <div className={styles.section}>
                <div className={styles.sectionTitle}>{displayedAgent.def.fileName}</div>
                {fileLoading ? (
                  <div className={styles.emptyState}>LOADING…</div>
                ) : fileContent ? (
                  <div className={styles.fileContent}>{renderMarkdown(fileContent)}</div>
                ) : (
                  <div className={styles.emptyState}>No content</div>
                )}
              </div>
            </>)}

            {/* File viewer for custom agents */}
            {displayedAgent.kind === 'custom' && displayedAgent.data.files.length > 0 && (
              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  FILES ({displayedAgent.data.files.length})
                </div>

                <div className={styles.fileTabs}>
                  {displayedAgent.data.files.map((f) => (
                    <button
                      key={f.name}
                      className={`${styles.fileTab} ${activeFile === f.name ? styles.fileTabActive : ''}`}
                      onClick={() => setActiveFile(f.name)}
                    >
                      {f.name}
                    </button>
                  ))}
                </div>

                {fileLoading ? (
                  <div className={styles.emptyState}>LOADING…</div>
                ) : fileContent ? (
                  <div className={styles.fileContent}>
                    {(activeFile.endsWith('.md') || activeFile.endsWith('.markdown'))
                      ? renderMarkdown(fileContent)
                      : <pre className={styles.codeBlock}>{fileContent}</pre>
                    }
                  </div>
                ) : (
                  <div className={styles.emptyState}>No content</div>
                )}
              </div>
            )}

            {/* Sessions list */}
            {displayedAgent.sessions.length > 0 && (
              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  SESSIONS ({displayedAgent.sessions.length})
                </div>

                {displayedAgent.sessions.length > 6 && (
                  <input
                    className={styles.searchInput}
                    type="text"
                    placeholder="Filter sessions…"
                    value={sessionSearch}
                    onChange={(e) => setSessionSearch(e.target.value)}
                  />
                )}

                {filteredSessions.length === 0 && (
                  <div className={styles.emptyState}>
                    {sessionSearch ? `No sessions match "${sessionSearch}"` : 'No sessions for this agent'}
                  </div>
                )}

                {(showAllSessions ? filteredSessions : filteredSessions.slice(0, MAX_VISIBLE_SESSIONS)).map((s: SessionSummary) => (
                  <div key={s.id} className={styles.sessionRow}>
                    <div className={styles.sessionRowTop}>
                      <span className={styles.sessionSummary}>
                        {s.summary || s.lastUserMessage || s.id.slice(0, 8)}
                      </span>
                      <span className={styles.sessionTime}>{relativeTime(s.updatedAt)}</span>
                    </div>
                    <div className={styles.sessionRowMeta}>
                      {s.repository && (
                        <span className={styles.sessionRepo}>{s.repository}</span>
                      )}
                      <span className={styles.sessionTurns}>{s.turnCount} turns</span>
                      {s.researchReportCount > 0 && (
                        <span className={styles.reportsBadge}>{s.researchReportCount} reports</span>
                      )}
                    </div>
                  </div>
                ))}

                {filteredSessions.length > MAX_VISIBLE_SESSIONS && (
                  <button
                    className={styles.showMoreBtn}
                    onClick={() => setShowAllSessions(v => !v)}
                  >
                    {showAllSessions
                      ? 'SHOW LESS'
                      : `SHOW ALL ${filteredSessions.length} SESSIONS`
                    }
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <div className={styles.emptyDetail}>
            <div className={styles.emptyIcon}>◎</div>
            <div className={styles.emptyLabel}>Select an agent to view details</div>
          </div>
        )}
      </div>
    </div>
  )
}

export default memo(AgentsPage)
