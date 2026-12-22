import { describe, expect, it } from 'vitest'
import { analyseWithAnthropic, parseAiSettings, parseInsightJson, type AnthropicLike } from './ai-provider'

describe('parseAiSettings', () => {
  it('defaults to GitHub Models for a missing or invalid file', () => {
    for (const raw of [undefined, null, 'x', [], {}, { provider: 'openai' }]) {
      expect(parseAiSettings(raw)).toEqual({ provider: 'github' })
    }
  })
  it('reads anthropic', () => expect(parseAiSettings({ provider: 'anthropic' })).toEqual({ provider: 'anthropic' }))
})

describe('parseInsightJson', () => {
  it('parses plain and fenced JSON the same way', () => {
    expect(parseInsightJson('{"summary":"s"}')).toEqual({ summary: 's' })
    expect(parseInsightJson('```json\n{"summary":"s"}\n```')).toEqual({ summary: 's' })
  })
  it('throws a readable error for non-JSON', () => {
    expect(() => parseInsightJson('nope')).toThrow(/Failed to parse response/)
  })
})

type Final = Awaited<ReturnType<ReturnType<AnthropicLike['beta']['messages']['stream']>['finalMessage']>>
function fakeClient(msg: Partial<Final>): AnthropicLike & { lastParams?: Record<string, unknown> } {
  const c: AnthropicLike & { lastParams?: Record<string, unknown> } = {
    beta: {
      messages: {
        stream: (params) => {
          c.lastParams = params as unknown as Record<string, unknown>
          return { finalMessage: async () => ({ content: [], stop_reason: 'end_turn', stop_details: null, ...msg }) as Final }
        },
      },
    },
  }
  return c
}

describe('analyseWithAnthropic', () => {
  it('sends the same prompts with claude-opus-5-5, streaming, and reads only text blocks', async () => {
    const client = fakeClient({
      content: [
        { type: 'thinking', thinking: '', signature: 'x' },
        { type: 'text', text: '{"overallScore":7,', citations: null },
        { type: 'text', text: '"summary":"ok"}', citations: null },
      ] as Final['content'],
    })
    expect(await analyseWithAnthropic(client, 'SYS', 'USER')).toEqual({ overallScore: 7, summary: 'ok' })
    expect(client.lastParams).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'SYS',
      messages: [{ role: 'user', content: 'USER' }],
      output_config: { effort: 'medium' },
      fallbacks: 'default',
      betas: ['server-side-fallback-2026-07-01'],
    })
    expect(client.lastParams).not.toHaveProperty('temperature')
  })

  it('reports a refusal with its category instead of reading the content', async () => {
    const client = fakeClient({
      stop_reason: 'refusal',
      stop_details: { type: 'refusal', category: 'cyber', explanation: 'no' } as Final['stop_details'],
      content: [{ type: 'text', text: '{"summary":"partial"}', citations: null }] as Final['content'],
    })
    await expect(analyseWithAnthropic(client, 'S', 'U')).rejects.toThrow(/declined.*cyber/)
  })

  it('reports a cut-off response', async () => {
    const client = fakeClient({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"sum', citations: null }] as Final['content'] })
    await expect(analyseWithAnthropic(client, 'S', 'U')).rejects.toThrow(/cut off/)
  })
})
