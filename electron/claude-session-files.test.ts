import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { archiveClaudeSession, deleteClaudeSession, isPidAlive, liveClaudeSessionIds } from './claude-session-files'

const ID = '00000000-0000-4000-8000-0000000000bb'
const DEAD_PID = 2 ** 22 + 12345
let tmp: string
let projects: string
let archive: string
let transcript: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-claude-files-'))
  projects = path.join(tmp, 'projects')
  archive = path.join(tmp, 'projects-archived')
  const proj = path.join(projects, '-home-dev-project')
  fs.mkdirSync(path.join(proj, ID, 'subagents'), { recursive: true })
  transcript = path.join(proj, `${ID}.jsonl`)
  fs.writeFileSync(transcript, '{}\n')
  fs.writeFileSync(path.join(proj, ID, 'subagents', 'agent-x.jsonl'), '{}\n')
})

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('isPidAlive', () => {
  it('is true for this process and false for a pid that does not exist', () => {
    expect(isPidAlive(process.pid)).toBe(true)
    expect(isPidAlive(DEAD_PID)).toBe(false)
  })
})

describe('liveClaudeSessionIds', () => {
  it('returns ids whose pid is alive, skipping dead pids and corrupt files', async () => {
    const dir = path.join(tmp, 'sessions')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ pid: 1, sessionId: 'live-id', peerToken: 'secret' }))
    fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ pid: 2, sessionId: 'dead-id' }))
    fs.writeFileSync(path.join(dir, '3.json'), '{bad')
    fs.writeFileSync(path.join(dir, '4.key'), 'not json')
    const ids = await liveClaudeSessionIds(dir, (pid) => pid === 1)
    expect([...ids]).toEqual(['live-id'])
  })

  it('returns an empty set when the folder is missing', async () => {
    expect((await liveClaudeSessionIds(path.join(tmp, 'nope'), () => true)).size).toBe(0)
  })
})

describe('archiveClaudeSession', () => {
  it('moves the transcript and its folder under the archive, keeping the project folder name', async () => {
    expect(await archiveClaudeSession(transcript, projects, archive)).toEqual({ ok: true })
    expect(fs.existsSync(transcript)).toBe(false)
    expect(fs.existsSync(path.join(projects, '-home-dev-project', ID))).toBe(false)
    expect(fs.existsSync(path.join(archive, '-home-dev-project', `${ID}.jsonl`))).toBe(true)
    expect(fs.existsSync(path.join(archive, '-home-dev-project', ID, 'subagents', 'agent-x.jsonl'))).toBe(true)
  })

  it('refuses when the archived copy already exists, leaving the source in place', async () => {
    fs.mkdirSync(path.join(archive, '-home-dev-project'), { recursive: true })
    fs.writeFileSync(path.join(archive, '-home-dev-project', `${ID}.jsonl`), 'older')
    const r = await archiveClaudeSession(transcript, projects, archive)
    expect(r.ok).toBe(false)
    expect(fs.existsSync(transcript)).toBe(true)
  })

  it('refuses a transcript outside the projects folder', async () => {
    const r = await archiveClaudeSession(path.join(tmp, `${ID}.jsonl`), projects, archive)
    expect(r.ok).toBe(false)
  })
})

describe('deleteClaudeSession', () => {
  it('removes the transcript and its folder', async () => {
    expect(await deleteClaudeSession(transcript)).toEqual({ ok: true })
    expect(fs.existsSync(transcript)).toBe(false)
    expect(fs.existsSync(path.join(projects, '-home-dev-project', ID))).toBe(false)
  })

  it('fails for a missing transcript', async () => {
    fs.rmSync(transcript)
    expect((await deleteClaudeSession(transcript)).ok).toBe(false)
  })
})
