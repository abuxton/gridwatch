import { memo, useState } from 'react'
import type { ClaudeMcpServer } from '../types/mcp'
import styles from './ClaudeConfigView.module.css'

const SCOPE_LABEL: Record<ClaudeMcpServer['scope'], string> = { user: 'USER', local: 'LOCAL', project: 'PROJECT', plugin: 'PLUGIN' }
const SCOPE_HELP: Record<ClaudeMcpServer['scope'], string> = {
  user: 'All projects (~/.claude.json)',
  local: 'This project only, private to you (~/.claude.json)',
  project: "Shared in the project's .mcp.json",
  plugin: "Provided by a plugin's .mcp.json",
}

/** Read-only list of Claude Code MCP servers. Nothing here starts a server. */
function ClaudeMcpView({ servers }: { servers: ClaudeMcpServer[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = servers.find((s) => s.id === selectedId) ?? null

  return (
    <div className={styles.page}>
      <div className={styles.list}>
        <div className={styles.note}>
          Read-only. GridWatch doesn't start Claude Code's MCP servers, so tools aren't listed. Manage them with `claude mcp` or /mcp.
        </div>
        {servers.map((s) => (
          <button
            key={s.id}
            className={`${styles.card} ${selectedId === s.id ? styles.cardActive : ''}`}
            onClick={() => setSelectedId(s.id)}
          >
            <div className={styles.cardRow}>
              <span className={styles.cardName}>{s.name}</span>
              <span className={styles.badge}>{s.pluginName ? s.pluginName.toUpperCase() : SCOPE_LABEL[s.scope]}</span>
            </div>
            <div className={styles.cardDesc}>{s.type.toUpperCase()} · {s.url ?? s.command ?? '—'}</div>
          </button>
        ))}
      </div>

      <div className={styles.detail}>
        {!selected ? (
          <div className={styles.empty}>SELECT A SERVER</div>
        ) : (<>
          <div className={styles.title}>{selected.name}</div>
          <div className={styles.fields}>
            <span className={styles.key}>SCOPE</span><span>{SCOPE_LABEL[selected.scope]} · {SCOPE_HELP[selected.scope]}</span>
            {selected.pluginName && (<><span className={styles.key}>PLUGIN</span><span>{selected.pluginName}</span></>)}
            {selected.projectRoot && (<><span className={styles.key}>PROJECT</span><span>{selected.projectRoot}</span></>)}
            <span className={styles.key}>TYPE</span><span>{selected.type.toUpperCase()}</span>
            {selected.command && (<><span className={styles.key}>COMMAND</span><span>{[selected.command, ...selected.args].join(' ')}</span></>)}
            {selected.url && (<><span className={styles.key}>URL</span><span>{selected.url}</span></>)}
            {selected.envVars.length > 0 && (<>
              <span className={styles.key}>ENV</span>
              <span>
                {selected.envVars.map((v) => (
                  <div key={v.name}>{v.name}{v.isSecret && <span className={styles.secret}>SECRET</span>}</div>
                ))}
              </span>
            </>)}
            {selected.headerNames.length > 0 && (<>
              <span className={styles.key}>HEADERS</span>
              <span>{selected.headerNames.map((h) => <div key={h}>{h}</div>)}</span>
            </>)}
          </div>
          <div className={styles.note}>Values of environment variables and headers are never shown; secret-looking arguments and URL query values are masked.</div>
        </>)}
      </div>
    </div>
  )
}

export default memo(ClaudeMcpView)
