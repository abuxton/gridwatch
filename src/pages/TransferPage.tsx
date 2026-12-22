import { useState, useMemo, memo } from 'react'
import type { SessionSummary, TransferContext, UserMessage } from '../types/session'
import SessionPicker from '../components/SessionPicker'
import { buildTransferMarkdown, hasTransferContent } from '../lib/transferContent'
import styles from './TransferPage.module.css'

interface Props {
  sessions: SessionSummary[]
}

function TransferPage({ sessions }: Props) {
  // Any session can be the source; transfers are written into Copilot session folders, so only
  // Copilot sessions can be the target.
  const targets = useMemo(() => sessions.filter((s) => s.source === 'copilot'), [sessions])
  const [source, setSource] = useState<SessionSummary | null>(null)
  const [target, setTarget] = useState<SessionSummary | null>(null)
  const [context, setContext] = useState<TransferContext | null>(null)
  const [sourceMessages, setSourceMessages] = useState<UserMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [transferred, setTransferred] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSourceSelect = async (s: SessionSummary | null) => {
    setSource(s)
    setContext(null)
    setSourceMessages([])
    setTransferred(false)
    setError(null)
    if (!s) return
    setLoading(true)
    try {
      const [ctx, detail] = await Promise.all([
        window.gridwatchAPI.getContext(s.id),
        window.gridwatchAPI.getSessionDetail(s.id),
      ])
      setContext(ctx)
      if (detail) setSourceMessages(detail.userMessages)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const handleTargetSelect = (s: SessionSummary | null) => {
    setTarget(s)
    setTransferred(false)
    setError(null)
  }

  const hasContent = context !== null && hasTransferContent(context)

  const transferPlan = async () => {
    if (!source || !target || !context) return
    setError(null)
    setTransferred(false)

    const markdown = buildTransferMarkdown(
      source.summary || source.id.slice(0, 12),
      new Date().toISOString().slice(0, 10),
      context,
    )

    try {
      const filename = await window.gridwatchAPI.writeTransfer(target.id, markdown)
      if (filename) {
        // Merge tags
        if (context.tags.length > 0) {
          const targetSession = targets.find(s => s.id === target.id)
          const merged = Array.from(new Set([...(targetSession?.tags ?? []), ...context.tags]))
          await window.gridwatchAPI.setTags(target.id, merged)
        }
        setTransferred(true)
      } else {
        setError('Failed to write to target session')
      }
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const generateAndTransfer = async () => {
    if (!source || !target || !context) return
    // GitHub Models needs a saved token. Anthropic can also use ANTHROPIC_API_KEY or an
    // `ant auth login` sign-in, which only the request itself can check.
    const ai = await window.gridwatchAPI.getAiSettings()
    if (ai.provider === 'github' && !(await window.gridwatchAPI.hasToken())) {
      setError('No GitHub token set. Go to Settings → GitHub Personal Access Token to add one, or choose Anthropic under AI PROVIDER.')
      return
    }

    setGenerating(true)
    setError(null)
    setTransferred(false)

    // Gather all source text for summarisation
    const sourceText: string[] = []
    if (context.plan) sourceText.push(`Plan:\n${context.plan}`)
    for (const cp of context.checkpoints) sourceText.push(`Checkpoint:\n${cp}`)
    if (sourceMessages.length > 0) sourceText.push(`User prompts:\n${sourceMessages.map(m => m.content).join('\n')}`)
    if (context.notes) sourceText.push(`Notes:\n${context.notes}`)

    try {
      const res = await window.gridwatchAPI.analyseSession([
        `You are a session context summariser. Condense the following coding-assistant session context (Claude Code or GitHub Copilot CLI) into a clear, actionable brief that can prime a new session. Focus on: what was being built, key decisions made, current state, and next steps. Output as markdown.\n\n${sourceText.join('\n\n---\n\n')}`,
      ])
      // The analyse endpoint returns InsightResult, but we sent a custom prompt
      // so the response may be in the summary field or we need to handle differently
      // Instead, let's use a dedicated approach — write the summary directly
      const summary = res.summary || 'No summary generated'
      const content = [
        `> AI-generated context from session: **${source.summary || source.id.slice(0, 12)}**`,
        `> Generated: ${new Date().toISOString().slice(0, 10)}`,
        '',
        summary,
      ].join('\n')

      const filename = await window.gridwatchAPI.writeTransfer(target.id, content)
      if (filename) setTransferred(true)
      else setError('Failed to write to target session')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className={styles.page}>
      <div className={styles.pageTitle}>TRANSFER</div>
      <div className={styles.subtitle}>
        Transfer context from one session to another — copy plans, checkpoints, notes, and tags, or generate an AI summary.
      </div>

      <div className={styles.pickersGrid}>
        {/* Source */}
        <div className={styles.pickerSection}>
          <div className={styles.pickerLabel}>SOURCE SESSION</div>
          <SessionPicker
            sessions={sessions}
            selected={source}
            onSelect={handleSourceSelect}
            placeholder="Search source session…"
          />
          {source?.source === 'claude' && (
            <div className={styles.actionInfo}>
              Claude Code session: includes compaction summaries and recent prompts.
            </div>
          )}
        </div>

        <div className={styles.arrow}>→</div>

        {/* Target */}
        <div className={styles.pickerSection}>
          <div className={styles.pickerLabel}>TARGET SESSION</div>
          <SessionPicker
            sessions={targets}
            selected={target}
            onSelect={handleTargetSelect}
            placeholder="Search target session…"
          />
        </div>
      </div>

      {/* Loading */}
      {loading && (
        <div className={styles.statusPanel}>Loading source context…</div>
      )}

      {/* Source context preview */}
      {context && source && !loading && (
        <div className={styles.contextPanel}>
          <div className={styles.contextTitle}>SOURCE CONTEXT</div>

          <div className={styles.contextGrid}>
            <div className={`${styles.contextItem} ${context.plan ? styles.contextAvailable : styles.contextEmpty}`}>
              <span className={styles.contextIcon}>📄</span>
              <span>Plan</span>
              <span className={styles.contextStatus}>{context.plan ? `${context.plan.length} chars` : 'None'}</span>
            </div>
            <div className={`${styles.contextItem} ${context.checkpoints.length > 0 ? styles.contextAvailable : styles.contextEmpty}`}>
              <span className={styles.contextIcon}>🔖</span>
              <span>Checkpoints</span>
              <span className={styles.contextStatus}>{context.checkpoints.length || 'None'}</span>
            </div>
            <div className={`${styles.contextItem} ${sourceMessages.length > 0 ? styles.contextAvailable : styles.contextEmpty}`}>
              <span className={styles.contextIcon}>💬</span>
              <span>Prompts</span>
              <span className={styles.contextStatus}>{sourceMessages.length || 'None'}</span>
            </div>
            <div className={`${styles.contextItem} ${context.notes ? styles.contextAvailable : styles.contextEmpty}`}>
              <span className={styles.contextIcon}>📝</span>
              <span>Notes</span>
              <span className={styles.contextStatus}>{context.notes ? 'Yes' : 'None'}</span>
            </div>
            <div className={`${styles.contextItem} ${context.tags.length > 0 ? styles.contextAvailable : styles.contextEmpty}`}>
              <span className={styles.contextIcon}>🏷️</span>
              <span>Tags</span>
              <span className={styles.contextStatus}>{context.tags.length ? context.tags.join(', ') : 'None'}</span>
            </div>
          </div>

          {/* Transfer actions */}
          {target && hasContent && (
            <div className={styles.actions}>
              <div className={styles.actionCard}>
                <button className={styles.transferBtn} onClick={transferPlan} disabled={generating}>
                  📋 COPY CONTEXT
                </button>
                <div className={styles.actionInfo}>
                  Copies the raw plan, checkpoints, notes, and tags verbatim from the source session into the target (plus recent prompts for Claude sources). No API key required.
                </div>
              </div>
              <div className={styles.actionCard}>
                <button className={styles.transferBtn} onClick={generateAndTransfer} disabled={generating}>
                  {generating ? 'GENERATING…' : '⚡ AI SUMMARY'}
                </button>
                <div className={styles.actionInfo}>
                  Uses AI to condense the source context into a short, actionable brief. Requires a GitHub token configured in Settings.
                </div>
              </div>
            </div>
          )}

          {target && !hasContent && (
            <div className={styles.statusPanel}>
              No transferable content found in source session.
            </div>
          )}

          {!target && hasContent && (
            <div className={styles.statusPanel}>
              Select a target session to transfer context.
            </div>
          )}
        </div>
      )}

      {/* Same session warning */}
      {source && target && source.id === target.id && (
        <div className={styles.errorPanel}>⚠ Source and target are the same session.</div>
      )}

      {/* Error */}
      {error && <div className={styles.errorPanel}>⚠ {error}</div>}

      {/* Success */}
      {transferred && (
        <div className={styles.successPanel}>
          ✓ Context transferred to <strong>{target?.summary || target?.id.slice(0, 12)}</strong>
        </div>
      )}
    </div>
  )
}

export default memo(TransferPage)
