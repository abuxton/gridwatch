// gridwatch-claude: read-only command line access to the Claude desktop app's data, so a Claude
// Code session in a terminal can see desktop sessions, projects and recent messages.
// It never writes anything. Run by bin/gridwatch-claude with GridWatch's Electron as Node.

import { parseArgs } from 'node:util'
import fs from 'node:fs'
import readline from 'node:readline'
import {
  claudeDesktopDir, desktopRecordFile, mergeMessages, projectSessionTitle, readCachedMessages, readDesktopSessions, readProjects, readRecordedMessages,
  type DesktopMessage, type DesktopProject,
} from './claude-desktop'
import { listClaudeTranscripts } from './claude-sessions'

const HELP = `gridwatch-claude: read-only access to Claude desktop app data

Usage:
  gridwatch-claude sessions [--limit N]                      Code-tab sessions, newest first
  gridwatch-claude projects                                  Projects the app remembers
  gridwatch-claude messages [--project NAME|ID] [--limit N]  Latest project messages, oldest first

Options:
  --json      Print JSON instead of text
  --limit N   How many to show (default 20)

Messages come from the desktop app's cache plus what GridWatch has recorded while running,
so a message is missing if neither has seen it.`

const fmt = (iso?: string) => (iso ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : '?')

/** The first user prompt in a transcript, read only as far as needed. */
async function firstPrompt(file: string): Promise<string | undefined> {
  const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (!line.includes('"type":"user"')) continue
      try {
        const content = JSON.parse(line)?.message?.content
        const text = typeof content === 'string' ? content
          : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => String(b.text)).join('\n') : ''
        if (text.trim()) return text
      } catch { /* not JSON */ }
    }
  } catch { /* unreadable transcript */ } finally {
    lines.close()
  }
  return undefined
}

function findProject(projects: DesktopProject[], query: string): DesktopProject {
  const q = query.toLowerCase()
  const exact = projects.filter((p) => p.id === query || p.title.toLowerCase() === q)
  const matches = exact.length ? exact : projects.filter((p) => p.title.toLowerCase().includes(q))
  if (matches.length === 1) return matches[0]
  const list = projects.map((p) => `  ${p.title} (${p.id})`).join('\n')
  throw new Error(`${matches.length ? 'More than one' : 'No'} project matches "${query}". Projects:\n${list}`)
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      limit: { type: 'string', default: '20' },
      project: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const limit = Number(values.limit)
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a whole number above 0')
  const print = (data: unknown, text: () => string) => console.log(values.json ? JSON.stringify(data, null, 2) : text())

  const command = values.help ? 'help' : positionals[0]
  if (['sessions', 'projects', 'messages'].includes(command ?? '') && !fs.existsSync(claudeDesktopDir())) {
    console.error(`No Claude desktop app data found in ${claudeDesktopDir()}.`)
    return 0
  }

  switch (command) {
    case 'sessions': {
      const [sessions, transcripts, projects] = await Promise.all([readDesktopSessions(), listClaudeTranscripts(), readProjects()])
      const files = new Map(transcripts.map((t) => [t.id, t.file]))
      const titles = new Map(projects.map((p) => [p.id, p.title]))
      const rows = await Promise.all(sessions.slice(0, limit).map(async (s) => {
        const transcript = files.get(s.cliSessionId)
        const prompt = !s.title && transcript ? await firstPrompt(transcript) : undefined
        return { ...s, title: s.title ?? (prompt && projectSessionTitle(prompt, titles)), kind: s.fromProject ? 'project' : 'chat', transcript }
      }))
      print(rows, () => rows.map((s) =>
        `${fmt(s.lastActivityAt)}  [${s.kind}] ${s.title ?? '(untitled)'}${s.starred ? ' ★' : ''}${s.archived ? ' [archived]' : ''}\n  cwd: ${s.cwd ?? '?'}\n  transcript: ${s.transcript ?? '(not found)'}`).join('\n'))
      return 0
    }
    case 'projects': {
      const projects = await readProjects()
      print(projects, () => projects.map((p) => `${p.title}  (${p.id})`).join('\n'))
      return 0
    }
    case 'messages': {
      const [projects, cached, recorded] = await Promise.all([readProjects(), readCachedMessages(), readRecordedMessages(desktopRecordFile())])
      let messages: DesktopMessage[] = mergeMessages(recorded, cached)
      if (values.project) {
        const project = findProject(projects, values.project)
        messages = messages.filter((m) => m.channelId === project.id)
      }
      const titles = new Map(projects.map((p) => [p.id, p.title]))
      const rows = messages.slice(-limit).map((m) => ({ ...m, project: titles.get(m.channelId), from: m.authorAgentId ? 'claude' : 'person' }))
      print(rows, () => rows.map((m) => `## ${fmt(m.createdAt)} · ${m.project ?? m.channelId} · ${m.from}\n\n${m.body}\n`).join('\n'))
      return 0
    }
    case 'help':
    case undefined:
      console.log(HELP)
      return 0
    default:
      console.error(`Unknown command "${positionals[0]}".\n\n${HELP}`)
      return 2
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code },
  (err: unknown) => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1 },
)
