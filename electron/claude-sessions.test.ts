import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeContextWindow, listClaudeTranscripts, normaliseUserText, parseClaudeSubagents, parseClaudeTranscript, windowForModels, type ForEachLine, type ParsedClaudeSession } from './claude-sessions'
import { fixture, readLines } from './__fixtures__/claude/fixtures'

const ID = '00000000-0000-4000-8000-000000000001'

async function parse(name: string): Promise<ParsedClaudeSession> {
  const s = await parseClaudeTranscript(fixture(name), ID, readLines)
  expect(s).not.toBeNull()
  return s!
}

describe('parseClaudeTranscript', () => {
  it('extracts prompts, skipping meta and tool results, normalising slash commands', async () => {
    const s = await parse('basic.jsonl')
    expect(s.userMessages.map((m) => m.content)).toEqual(['hello', '/review 42'])
    expect(s.userMessages[0].model).toBe('claude-opus-5-5')
    expect(s.cwd).toBe('/home/dev/project')
    expect(s.branch).toBe('main')
  })

  it('prefers custom-title over ai-title', async () => {
    expect((await parse('basic.jsonl')).title).toBe('Renamed')
  })

  it('counts usage once per message id', async () => {
    const s = await parse('basic.jsonl')
    expect(s.tokenHistory.map((p) => p.tokens)).toEqual([1100, 2000])
    expect(s.peakTokens).toBe(2000)
    expect(s.initialTokens).toBe(1100)
  })

  it('uses the model table for the context window', async () => {
    const s = await parse('basic.jsonl')
    expect(s.models).toEqual(['claude-opus-5-5'])
    expect(s.contextWindow).toBe(1000000)
    expect(s.contextWindowEstimated).toBe(false)
  })

  it('collects tools, agents and edited files', async () => {
    const s = await parse('basic.jsonl')
    expect([...s.toolsUsed].sort()).toEqual(['Agent', 'Edit'])
    expect(s.agentTypes).toEqual(['Explore'])
    expect(s.filesModified).toEqual(['/home/dev/project/a.ts'])
  })

  it('records compactions with summary, manual trigger and 1M window above 200K', async () => {
    const s = await parse('compaction.jsonl')
    expect(s.contextWindow).toBe(1000000)
    expect(s.compactions).toHaveLength(1)
    expect(s.compactions[0]).toMatchObject({ forced: true, summary: 'Summary text', checkpointContent: 'Summary text' })
    expect(s.compactions[0].triggerUtilisation).toBeCloseTo(25)
  })

  it('reads cost from the last cost-state and sums per-request usage', async () => {
    const { cost } = await parse('cost.jsonl')
    expect(cost.totalCostUSD).toBe(0.5)
    expect(cost.apiDurationMs).toBe(1200)
    expect(cost.linesAdded).toBe(8)
    expect(cost.linesRemoved).toBe(2)
    expect(cost.outputTokens).toBe(150)
    expect(cost.inputTokens).toBe(30)
    expect(cost.cacheReadTokens).toBe(3000)
    expect(cost.cacheCreationTokens).toBe(5)
    expect(cost.byModel.map((m) => m.model)).toEqual(['claude-opus-5-5', 'claude-haiku-5-5'])
    expect(cost.byModel[0]).toMatchObject({ costUSD: 0.49, outputTokens: 150, cacheReadTokens: 3000 })
  })

  it('falls back to per-request usage when there is no cost-state', async () => {
    const { cost } = await parse('basic.jsonl')
    expect(cost.totalCostUSD).toBeUndefined()
    expect(cost.outputTokens).toBe(0)
    expect(cost.cacheReadTokens).toBe(1000)
    expect(cost.byModel).toEqual([{ model: 'claude-opus-5-5', inputTokens: 2010, outputTokens: 0, cacheReadTokens: 1000, cacheCreationTokens: 90 }])
  })

  it('handles metadata-only transcripts', async () => {
    const s = await parse('metadata-only.jsonl')
    expect(s.userMessages).toHaveLength(0)
    expect(s.peakTokens).toBe(0)
  })

  it('skips a truncated trailing line', async () => {
    expect((await parse('malformed.jsonl')).userMessages.map((m) => m.content)).toEqual(['ok'])
  })

  it('ignores sidechain lines', async () => {
    const s = await parse('sidechain.jsonl')
    expect(s.userMessages.map((m) => m.content)).toEqual(['main'])
    expect(s.peakTokens).toBe(0)
  })

  it('returns null when the read fails part-way', async () => {
    expect(await parseClaudeTranscript(fixture('basic.jsonl'), ID, async () => false)).toBeNull()
  })

  it('caps history at 400 points and keeps the peak', async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => JSON.stringify({
      type: 'assistant',
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      message: { id: `msg_${i}`, model: 'claude-opus-5-5', usage: { input_tokens: i === 517 ? 150000 : 1000 + i } },
    }))
    const inMemory: ForEachLine = async (_file, onLine) => {
      lines.forEach(onLine)
      return true
    }
    const s = (await parseClaudeTranscript('synthetic', ID, inMemory))!
    expect(s.tokenHistory).toHaveLength(400)
    expect(Math.max(...s.tokenHistory.map((p) => p.tokens))).toBe(150000)
  })
})

describe('normaliseUserText', () => {
  it.each([
    ['<system-reminder>x', null],
    ['  ', null],
    ['[Request interrupted by user]', null],
    ['hi', 'hi'],
  ])('%s', (input, expected) => {
    expect(normaliseUserText(input)).toBe(expected)
  })
})

describe('listClaudeTranscripts', () => {
  const UUID = '00000000-0000-4000-8000-0000000000aa'
  let tmp: string | undefined

  afterEach(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
    tmp = undefined
  })

  it('lists only top-level UUID-named .jsonl files', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-claude-'))
    const proj = path.join(tmp, '-home-dev-project')
    fs.mkdirSync(path.join(proj, UUID, 'subagents'), { recursive: true })
    fs.writeFileSync(path.join(proj, `${UUID}.jsonl`), '')
    fs.writeFileSync(path.join(proj, 'notes.jsonl'), '')
    fs.writeFileSync(path.join(proj, UUID, 'subagents', 'agent-1.jsonl'), '')
    expect((await listClaudeTranscripts(tmp)).map((t) => t.id)).toEqual([UUID])
  })

  it('returns [] for a missing directory', async () => {
    expect(await listClaudeTranscripts('/nonexistent-gridwatch-test-dir')).toEqual([])
  })
})

describe('claudeContextWindow', () => {
  it.each([
    ['claude-opus-5-5', 1000000],
    ['claude-haiku-4-5-20251001', 200000],
    ['claude-sonnet-4-5-20250929', 200000],
    ['claude-opus-4-8', 1000000],
    ['claude-3-7-sonnet-latest', 200000],
    ['gpt-5', undefined],
  ])('%s', (model, expected) => {
    expect(claudeContextWindow(model)).toBe(expected)
  })
})

describe('windowForModels', () => {
  it.each([
    [['claude-opus-5-5'], 2000, { window: 1000000, estimated: false }],
    [['claude-haiku-4-5'], 250000, { window: 1000000, estimated: true }],
    [['claude-next-9'], 50000, { window: 200000, estimated: true }],
    [['claude-next-9'], 300000, { window: 1000000, estimated: true }],
    [['claude-haiku-4-5', 'claude-opus-5-5'], 10, { window: 1000000, estimated: false }],
  ])('%j at %i tokens', (models, peak, expected) => {
    expect(windowForModels(models, peak)).toEqual(expected)
  })
})

describe('parseClaudeSubagents', () => {
  const SUB = 'sub/00000000-0000-4000-8000-000000000002.jsonl'

  it('lists subagents with type, description and usage, largest output first', async () => {
    const agents = await parseClaudeSubagents(fixture(SUB), readLines)
    expect(agents.map((a) => a.agentId)).toEqual(['a1', 'a2'])
    expect(agents[0]).toMatchObject({ type: 'Explore', description: 'Find files', model: 'claude-haiku-5-5', peakTokens: 12000, outputTokens: 40, toolCalls: 1 })
  })

  it('falls back to type "unknown" without a meta file', async () => {
    const agents = await parseClaudeSubagents(fixture(SUB), readLines)
    expect(agents[1]).toMatchObject({ agentId: 'a2', type: 'unknown', outputTokens: 5 })
  })

  it('keeps subagent tokens out of the parent session', async () => {
    const parent = (await parseClaudeTranscript(fixture(SUB), ID, readLines))!
    expect(parent.peakTokens).toBe(3000)
  })

  it('returns [] when there is no subagents folder', async () => {
    expect(await parseClaudeSubagents(fixture('basic.jsonl'), readLines)).toEqual([])
  })
})
