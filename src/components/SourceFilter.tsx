import { memo, useMemo } from 'react'
import type { SessionSource } from '../types/session'
import { sourcesPresent, type SourceFilterValue } from '../lib/sessionStats'
import styles from './SourceFilter.module.css'

interface Props {
  sessions: { source: SessionSource }[]
  value: SourceFilterValue
  onChange: (value: SourceFilterValue) => void
}

const OPTIONS: SourceFilterValue[] = ['all', 'copilot', 'claude']

/** ALL / COPILOT / CLAUDE toggle. Hidden when sessions come from only one source. */
function SourceFilter({ sessions, value, onChange }: Props) {
  const present = useMemo(() => sourcesPresent(sessions), [sessions])
  if (present.length < 2) return null
  return (
    <div className={styles.row} role="group" aria-label="Filter by CLI">
      {OPTIONS.map((o) => (
        <button
          key={o}
          className={`${styles.btn} ${value === o ? styles.btnActive : ''}`}
          onClick={() => onChange(o)}
          aria-pressed={value === o}
        >
          {o.toUpperCase()}
        </button>
      ))}
    </div>
  )
}

export default memo(SourceFilter)
