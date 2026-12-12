import { memo, useState, type ReactNode } from 'react'
import styles from './SourceFilter.module.css'

interface Props {
  /** Number of Claude items; the switch only appears when there are some. */
  claudeCount: number
  copilot: ReactNode
  claude: ReactNode
}

/**
 * COPILOT / CLAUDE switch for pages whose Copilot view stays as it is and whose Claude view is a
 * separate read-only component (Skills, MCP). With no Claude items, the Copilot view renders
 * exactly as before, with no extra row.
 */
function SourcePageSwitch({ claudeCount, copilot, claude }: Props) {
  const [source, setSource] = useState<'copilot' | 'claude'>('copilot')
  if (claudeCount === 0) return <>{copilot}</>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <div className={styles.row} role="group" aria-label="Choose CLI" style={{ padding: '8px 12px 0' }}>
        {(['copilot', 'claude'] as const).map((o) => (
          <button
            key={o}
            className={`${styles.btn} ${source === o ? styles.btnActive : ''}`}
            onClick={() => setSource(o)}
            aria-pressed={source === o}
          >
            {o === 'claude' ? `CLAUDE (${claudeCount})` : 'COPILOT'}
          </button>
        ))}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>{source === 'copilot' ? copilot : claude}</div>
    </div>
  )
}

export default memo(SourcePageSwitch)
