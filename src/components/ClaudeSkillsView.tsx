import { memo, useEffect, useMemo, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { ClaudeSkillDef } from '../types/skill'
import styles from './ClaudeConfigView.module.css'

const SCOPE_LABEL: Record<ClaudeSkillDef['scope'], string> = { user: 'USER', synced: 'SYNCED', project: 'PROJECT', plugin: 'PLUGIN' }

function renderMarkdown(raw: string) {
  const body = raw.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '')
  const html = DOMPurify.sanitize(marked.parse(body, { async: false }) as string, {
    FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'textarea', 'select', 'button'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick'],
  })
  return <div className={styles.markdown} dangerouslySetInnerHTML={{ __html: html }} />
}

/** Read-only list of Claude Code skills (user, project and plugin). */
function ClaudeSkillsView({ skills }: { skills: ClaudeSkillDef[] }) {
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeFile, setActiveFile] = useState('SKILL.md')
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(false)

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return skills
    return skills.filter((s) => [s.name, s.description, s.pluginName ?? ''].some((v) => v.toLowerCase().includes(q)))
  }, [skills, search])
  const selected = skills.find((s) => s.id === selectedId) ?? null

  useEffect(() => {
    if (!selectedId) return
    setLoading(true)
    window.gridwatchAPI.getClaudeSkillFile(selectedId, activeFile)
      .then((c) => setContent(c ?? ''))
      .catch(() => setContent(''))
      .finally(() => setLoading(false))
  }, [selectedId, activeFile])

  const select = (id: string) => {
    setSelectedId(id)
    setActiveFile('SKILL.md')
  }

  return (
    <div className={styles.page}>
      <div className={styles.list}>
        <input
          className={styles.search}
          placeholder="SEARCH CLAUDE SKILLS…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className={styles.note}>Read-only. Manage Claude Code skills in Claude Code (/plugin, ~/.claude/skills).</div>
        {visible.length === 0 && <div className={styles.empty}>NO SKILLS FOUND</div>}
        {visible.map((s) => (
          <button
            key={s.id}
            className={`${styles.card} ${selectedId === s.id ? styles.cardActive : ''}`}
            onClick={() => select(s.id)}
          >
            <div className={styles.cardRow}>
              <span className={styles.cardName}>{s.name}</span>
              <span className={styles.badge}>{s.pluginName ? s.pluginName.toUpperCase() : SCOPE_LABEL[s.scope]}</span>
            </div>
            {s.description && <div className={styles.cardDesc}>{s.description}</div>}
          </button>
        ))}
      </div>

      <div className={styles.detail}>
        {!selected ? (
          <div className={styles.empty}>SELECT A SKILL</div>
        ) : (<>
          <div className={styles.title}>{selected.name}</div>
          {selected.description && <div className={styles.description}>{selected.description}</div>}
          <div className={styles.fields}>
            <span className={styles.key}>SCOPE</span><span>{SCOPE_LABEL[selected.scope]}</span>
            {selected.pluginName && (<><span className={styles.key}>PLUGIN</span><span>{selected.pluginName}</span></>)}
            {selected.projectRoot && (<><span className={styles.key}>PROJECT</span><span>{selected.projectRoot}</span></>)}
            <span className={styles.key}>SKILL.md</span><span>~{selected.estimatedTokens.toLocaleString()} tokens</span>
          </div>
          {selected.files.length > 1 && (
            <div className={styles.tabs}>
              {selected.files.map((f) => (
                <button
                  key={f.name}
                  className={`${styles.tab} ${activeFile === f.name ? styles.tabActive : ''}`}
                  onClick={() => setActiveFile(f.name)}
                >{f.name}</button>
              ))}
            </div>
          )}
          {loading ? (
            <div className={styles.empty}>LOADING…</div>
          ) : !content ? (
            <div className={styles.empty}>No content</div>
          ) : /\.(md|markdown)$/i.test(activeFile) ? (
            renderMarkdown(content)
          ) : (
            <pre className={styles.code}>{content}</pre>
          )}
        </>)}
      </div>
    </div>
  )
}

export default memo(ClaudeSkillsView)
