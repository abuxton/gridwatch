// Finds Claude Code's configuration on disk: context files (CLAUDE.md, project memory), plugin
// folders, and agent definitions. Read-only, and no Electron imports, so it can be unit-tested.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ClaudeAgentDef } from '../src/types/agent'
import type { ClaudeSkillDef } from '../src/types/skill'
import type { ClaudeMcpServer } from '../src/types/mcp'

async function readNonEmpty(p: string): Promise<string | null> {
  try {
    const text = await fs.promises.readFile(p, 'utf-8')
    return text.trim() ? text : null
  } catch {
    return null
  }
}

/** Every folder from the filesystem root down to `dir`, inclusive. */
function ancestors(dir: string): string[] {
  const out: string[] = []
  let cur = path.resolve(dir)
  for (;;) {
    out.unshift(cur)
    const parent = path.dirname(cur)
    if (parent === cur) return out
    cur = parent
  }
}

/**
 * Files Claude Code loads into a session's context, in load order: the user CLAUDE.md, then
 * CLAUDE.md / CLAUDE.local.md / .claude/CLAUDE.md in each folder from the root down to the
 * session's cwd, then the project's memory index (next to the transcript). Missing and empty
 * files are left out; a file reached two ways is listed once.
 */
export async function claudeContextFiles(opts: {
  claudeDir: string
  cwd: string
  transcriptPath: string
}): Promise<{ label: string; path: string; chars: number }[]> {
  const candidates: { label: string; path: string }[] = [
    { label: 'CLAUDE.md (user)', path: path.join(opts.claudeDir, 'CLAUDE.md') },
  ]
  if (opts.cwd) {
    for (const dir of ancestors(opts.cwd)) {
      for (const rel of ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')]) {
        candidates.push({ label: `${rel} · ${dir}`, path: path.join(dir, rel) })
      }
    }
  }
  candidates.push({
    label: 'MEMORY.md (project memory)',
    path: path.join(path.dirname(opts.transcriptPath), 'memory', 'MEMORY.md'),
  })

  const seen = new Set<string>()
  const out: { label: string; path: string; chars: number }[] = []
  for (const c of candidates) {
    const resolved = path.resolve(c.path)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    const text = await readNonEmpty(resolved)
    if (text !== null) out.push({ label: c.label, path: resolved, chars: text.length })
  }
  return out
}

// ── Plugins ───────────────────────────────────────────────────────────────────

export interface PluginRoot { name: string; root: string; kind: 'installed' | 'synced' }

async function isDir(p: string): Promise<boolean> {
  return fs.promises.stat(p).then((st) => st.isDirectory(), () => false)
}

async function readJson(p: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.promises.readFile(p, 'utf-8'))
  } catch {
    return undefined
  }
}

/**
 * Plugins Claude Code has installed: entries in plugins/installed_plugins.json, plus plugins
 * synced from an organisation under plugins/synced/<org>/<plugin>/ (only the newest copy of
 * each). plugins/cache and plugins/marketplaces are catalogues, not installs, and are ignored.
 */
export async function claudePluginRoots(claudeDir: string): Promise<PluginRoot[]> {
  const pluginsDir = path.join(claudeDir, 'plugins')
  const out: PluginRoot[] = []

  const registry = await readJson(path.join(pluginsDir, 'installed_plugins.json'))
  const plugins = registry && typeof registry === 'object' ? (registry as { plugins?: unknown }).plugins : undefined
  if (plugins && typeof plugins === 'object') {
    for (const [key, installs] of Object.entries(plugins as Record<string, unknown>)) {
      for (const inst of Array.isArray(installs) ? installs : [installs]) {
        const root = inst && typeof inst === 'object' ? (inst as { installPath?: unknown }).installPath : undefined
        if (typeof root === 'string' && (await isDir(root))) out.push({ name: key.split('@')[0], root, kind: 'installed' })
      }
    }
  }

  const newestByName = new Map<string, { root: string; mtime: number }>()
  const syncedDir = path.join(pluginsDir, 'synced')
  let orgs: string[] = []
  try { orgs = await fs.promises.readdir(syncedDir) } catch { /* none */ }
  for (const org of orgs) {
    const entries = await fs.promises.readdir(path.join(syncedDir, org)).catch(() => null)
    if (!entries) continue
    for (const entry of entries) {
      const root = path.join(syncedDir, org, entry)
      if (!(await isDir(root))) continue
      let name = entry
      for (const manifest of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json']) {
        const m = await readJson(path.join(root, manifest))
        const n = m && typeof m === 'object' ? (m as { name?: unknown }).name : undefined
        if (typeof n === 'string' && n.trim()) { name = n; break }
      }
      const mtime = (await fs.promises.stat(root)).mtimeMs
      const prev = newestByName.get(name)
      if (!prev || mtime > prev.mtime) newestByName.set(name, { root, mtime })
    }
  }
  for (const [name, { root }] of newestByName) out.push({ name, root, kind: 'synced' })

  return out.sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root))
}

// ── Agents ────────────────────────────────────────────────────────────────────

const unquote = (v: string) => v.trim().replace(/^(['"])(.*)\1$/, '$2').trim()

/** Name and description from YAML frontmatter; simple `key: value` lines only. */
export function parseAgentFrontmatter(content: string, fallbackName: string): { name: string; description: string } {
  const fm = content.match(/^---\s*\n([\s\S]*?)\n---/)
  let name = ''
  let description = ''
  if (fm) {
    const lines = fm[1].split('\n')
    lines.forEach((line, i) => {
      const m = line.match(/^(name|description):\s*(.*)$/)
      if (!m) return
      let value = unquote(m[2])
      // Block scalar (| or >): use the first indented line.
      if (/^[|>][-+]?$/.test(value)) value = unquote(lines[i + 1] ?? '')
      if (m[1] === 'name') name = value
      else description = value
    })
  }
  return { name: name || fallbackName, description }
}

/** Agent files from the user folder, each project's .claude/agents, and each plugin's agents/. */
export async function listClaudeAgents(opts: {
  claudeDir: string
  projectRoots: string[]
  plugins: { name: string; root: string }[]
}): Promise<(ClaudeAgentDef & { filePath: string })[]> {
  const sources: { dir: string; scope: ClaudeAgentDef['scope']; pluginName?: string; projectRoot?: string }[] = [
    { dir: path.join(opts.claudeDir, 'agents'), scope: 'user' },
  ]
  const seenRoots = new Set<string>()
  for (const r of opts.projectRoots) {
    const root = path.resolve(r)
    if (seenRoots.has(root)) continue
    seenRoots.add(root)
    sources.push({ dir: path.join(root, '.claude', 'agents'), scope: 'project', projectRoot: root })
  }
  for (const p of opts.plugins) sources.push({ dir: path.join(p.root, 'agents'), scope: 'plugin', pluginName: p.name })

  const out: (ClaudeAgentDef & { filePath: string })[] = []
  const seenFiles = new Set<string>()
  for (const src of sources) {
    const files = await fs.promises.readdir(src.dir).catch(() => null)
    if (!files) continue
    const names = files.filter((n) => n.endsWith('.md')).sort()
    for (const fileName of names) {
      const filePath = path.join(src.dir, fileName)
      if (seenFiles.has(filePath)) continue
      seenFiles.add(filePath)
      try {
        const st = await fs.promises.stat(filePath)
        if (!st.isFile()) continue
        const { name, description } = parseAgentFrontmatter(await fs.promises.readFile(filePath, 'utf-8'), fileName.replace(/\.md$/, ''))
        out.push({
          id: createHash('sha1').update(filePath).digest('hex').slice(0, 16),
          name,
          description,
          scope: src.scope,
          pluginName: src.pluginName,
          projectRoot: src.projectRoot,
          fileName,
          size: st.size,
          modifiedAt: new Date(st.mtimeMs).toISOString(),
          filePath,
        })
      } catch { /* unreadable file */ }
    }
  }
  return out
}

// ── Skills ────────────────────────────────────────────────────────────────────

const MAX_SKILL_FILES = 50

/** Files under a skill folder (relative paths, dot-entries skipped), SKILL.md first, capped. */
async function skillFiles(dir: string): Promise<{ name: string; size: number }[]> {
  const found: { name: string; size: number }[] = []
  const walk = async (rel: string): Promise<void> => {
    let entries: fs.Dirent[]
    try { entries = await fs.promises.readdir(path.join(dir, rel), { withFileTypes: true }) } catch { return }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || found.length > MAX_SKILL_FILES * 4) continue
      const childRel = rel ? path.join(rel, e.name) : e.name
      // stat (not the Dirent) so symlinked files and folders are followed.
      let st: fs.Stats
      try { st = await fs.promises.stat(path.join(dir, childRel)) } catch { continue }
      if (st.isDirectory()) await walk(childRel)
      else if (st.isFile()) found.push({ name: childRel, size: st.size })
    }
  }
  await walk('')
  found.sort((a, b) => (a.name === 'SKILL.md' ? -1 : b.name === 'SKILL.md' ? 1 : a.name.localeCompare(b.name)))
  return found.slice(0, MAX_SKILL_FILES)
}

/** Skills from the user folder, each project's .claude/skills, and each plugin's skills/. */
export async function listClaudeSkills(opts: {
  claudeDir: string
  projectRoots: string[]
  plugins: { name: string; root: string }[]
}): Promise<(ClaudeSkillDef & { dirPath: string })[]> {
  const sources: { dir: string; scope: ClaudeSkillDef['scope']; pluginName?: string; projectRoot?: string }[] = [
    { dir: path.join(opts.claudeDir, 'skills'), scope: 'user' },
  ]
  const seenRoots = new Set<string>()
  for (const r of opts.projectRoots) {
    const root = path.resolve(r)
    if (seenRoots.has(root)) continue
    seenRoots.add(root)
    sources.push({ dir: path.join(root, '.claude', 'skills'), scope: 'project', projectRoot: root })
  }
  for (const p of opts.plugins) sources.push({ dir: path.join(p.root, 'skills'), scope: 'plugin', pluginName: p.name })
  // Skills synced from claude.ai live one level down: skills/synced/<org>/<skill>/.
  const syncedRoot = path.join(opts.claudeDir, 'skills', 'synced')
  let syncedOrgs: string[] = []
  try { syncedOrgs = (await fs.promises.readdir(syncedRoot)).filter((n) => !n.startsWith('.')).sort() } catch { /* none */ }
  sources.splice(1, 0, ...syncedOrgs.map((org) => ({ dir: path.join(syncedRoot, org), scope: 'synced' as const })))

  const out: (ClaudeSkillDef & { dirPath: string })[] = []
  const seenDirs = new Set<string>()
  for (const src of sources) {
    let entries: fs.Dirent[]
    try { entries = await fs.promises.readdir(src.dir, { withFileTypes: true }) } catch { continue }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const dirPath = path.join(src.dir, e.name)
      // isDir follows symlinks: user skills are often links into a shared skills folder.
      if (e.name.startsWith('.') || !(await isDir(dirPath))) continue
      if (seenDirs.has(dirPath)) continue
      seenDirs.add(dirPath)
      const skillMd = path.join(dirPath, 'SKILL.md')
      let content: string
      let mtimeMs: number
      try {
        content = await fs.promises.readFile(skillMd, 'utf-8')
        mtimeMs = (await fs.promises.stat(skillMd)).mtimeMs
      } catch {
        continue // a folder without SKILL.md isn't a skill
      }
      const { name, description } = parseAgentFrontmatter(content, e.name)
      out.push({
        id: createHash('sha1').update(dirPath).digest('hex').slice(0, 16),
        name,
        description,
        scope: src.scope,
        pluginName: src.pluginName,
        projectRoot: src.projectRoot,
        files: await skillFiles(dirPath),
        estimatedTokens: Math.round(content.length / 4),
        modifiedAt: new Date(mtimeMs).toISOString(),
        dirPath,
      })
    }
  }
  return out
}

/** Absolute path of a listed skill file, or null for anything not in the listing. */
export function resolveSkillFile(dirPath: string, files: { name: string }[], rel: unknown): string | null {
  if (typeof rel !== 'string' || path.isAbsolute(rel)) return null
  if (!files.some((f) => f.name === rel)) return null
  const full = path.resolve(dirPath, rel)
  const back = path.relative(dirPath, full)
  return back.startsWith('..') || path.isAbsolute(back) ? null : full
}

// ── MCP servers ───────────────────────────────────────────────────────────────
// Read-only. GridWatch never starts these servers: a project's .mcp.json comes from whatever
// repository was cloned, so running it would execute arbitrary commands.

const MASK = '••••'
const SECRET_NAME = /token|secret|key|password|auth/i
const CREDENTIAL = /^(sk-|ghp_|gho_|ghs_|ghu_|xox[abprs]-|glpat-|AKIA)|^[A-Za-z0-9_-]{32,}$/

/** Mask secret-looking command-line values. */
export function maskMcpArgs(args: string[]): string[] {
  let maskNext = false
  return args.map((arg) => {
    if (maskNext) {
      maskNext = false
      return MASK
    }
    const kv = arg.match(/^(-{1,2}[^=]+)=(.*)$/)
    if (kv) return SECRET_NAME.test(kv[1]) ? `${kv[1]}=${MASK}` : arg
    if (/^-{1,2}\S/.test(arg)) {
      maskNext = SECRET_NAME.test(arg)
      return arg
    }
    return CREDENTIAL.test(arg) ? MASK : arg
  })
}

/** Drop user info and mask every query value; unparseable URLs are masked entirely. */
export function maskUrl(raw: string): string {
  let u: URL
  try { u = new URL(raw) } catch { return MASK }
  const keys = [...new Set([...u.searchParams.keys()])]
  return `${u.origin}${u.pathname}${keys.length ? `?${keys.map((k) => `${k}=${MASK}`).join('&')}` : ''}`
}

/** Where Claude Code keeps .claude.json: ~/.claude.json for the default folder, else inside it. */
export function claudeJsonPath(claudeDir: string, homeDir: string): string {
  return path.resolve(claudeDir) === path.join(path.resolve(homeDir), '.claude')
    ? path.join(homeDir, '.claude.json')
    : path.join(claudeDir, '.claude.json')
}

function toServer(
  name: string,
  raw: unknown,
  where: { scope: ClaudeMcpServer['scope']; projectRoot?: string; pluginName?: string; key: string },
): ClaudeMcpServer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const d = raw as Record<string, unknown>
  const url = typeof d.url === 'string' ? d.url : undefined
  const type: ClaudeMcpServer['type'] = d.type === 'sse' ? 'sse' : d.type === 'stdio' ? 'stdio' : url || d.type === 'http' ? 'http' : 'stdio'
  const env = d.env && typeof d.env === 'object' ? (d.env as Record<string, unknown>) : {}
  const headers = d.headers && typeof d.headers === 'object' ? (d.headers as Record<string, unknown>) : {}
  return {
    id: createHash('sha1').update(`${where.scope}|${where.key}|${name}`).digest('hex').slice(0, 16),
    name,
    scope: where.scope,
    projectRoot: where.projectRoot,
    pluginName: where.pluginName,
    type,
    command: typeof d.command === 'string' ? d.command : undefined,
    args: maskMcpArgs(Array.isArray(d.args) ? d.args.filter((a): a is string => typeof a === 'string') : []),
    url: url ? maskUrl(url) : undefined,
    envVars: Object.entries(env).map(([k, v]) => ({
      name: k,
      isSecret: SECRET_NAME.test(k) || (typeof v === 'string' && (CREDENTIAL.test(v) || v.startsWith('${'))),
    })),
    headerNames: Object.keys(headers),
  }
}

function serverMap(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

/** MCP servers from .claude.json (user and local scope), projects' .mcp.json, and plugins. */
export async function listClaudeMcpServers(opts: {
  claudeJsonPath: string
  projectRoots: string[]
  plugins: { name: string; root: string }[]
}): Promise<ClaudeMcpServer[]> {
  const out: ClaudeMcpServer[] = []
  const add = (servers: Record<string, unknown>, where: Parameters<typeof toServer>[2]) => {
    for (const [name, def] of Object.entries(servers)) {
      const s = toServer(name, def, where)
      if (s) out.push(s)
    }
  }

  // .claude.json also holds account data: only the two mcpServers locations are read from it.
  const cj = serverMap(await readJson(opts.claudeJsonPath))
  add(serverMap(cj.mcpServers), { scope: 'user', key: 'user' })
  for (const [projectPath, proj] of Object.entries(serverMap(cj.projects))) {
    add(serverMap(serverMap(proj).mcpServers), { scope: 'local', projectRoot: projectPath, key: projectPath })
  }

  const seenRoots = new Set<string>()
  for (const r of opts.projectRoots) {
    const root = path.resolve(r)
    if (seenRoots.has(root)) continue
    seenRoots.add(root)
    add(serverMap(serverMap(await readJson(path.join(root, '.mcp.json'))).mcpServers), { scope: 'project', projectRoot: root, key: root })
  }

  for (const p of opts.plugins) {
    const raw = serverMap(await readJson(path.join(p.root, '.mcp.json')))
    add(raw.mcpServers ? serverMap(raw.mcpServers) : raw, { scope: 'plugin', pluginName: p.name, key: p.root })
  }
  return out
}
