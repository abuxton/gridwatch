// The AI provider for Insights and Transfer summaries (#29): GitHub Models (the original) or
// Anthropic. Both get the same system and user prompts, and both responses go through
// parseInsightJson, so the output is the same whichever provider is chosen.
//
// No Electron imports; the Anthropic client is passed in, so this can be unit-tested.

import type { BetaMessage, BetaMessageStreamParams } from '@anthropic-ai/sdk/resources/beta/messages/messages'

export type AiProvider = 'github' | 'anthropic'

export interface AiSettings {
  provider: AiProvider
}

export const ANTHROPIC_MODEL = 'claude-opus-5-5'

/** GridWatch's AI settings file (<userData>/gridwatch-ai.json). Anything invalid means GitHub Models. */
export function parseAiSettings(raw: unknown): AiSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return { provider: o.provider === 'anthropic' ? 'anthropic' : 'github' }
}

/** The model's reply as JSON, with any markdown code fence removed. */
export function parseInsightJson(content: string): unknown {
  const cleaned = content.replace(/^```(?:json)?\n?/g, '').replace(/\n?```$/g, '').trim()
  try {
    return JSON.parse(cleaned)
  } catch (err) {
    throw new Error(`Failed to parse response: ${(err as Error).message}`, { cause: err })
  }
}

/** The part of the SDK client this module uses. */
export type AnthropicLike = {
  beta: {
    messages: {
      stream(params: BetaMessageStreamParams): { finalMessage(): Promise<BetaMessage> }
    }
  }
}

export async function analyseWithAnthropic(client: AnthropicLike, system: string, user: string): Promise<unknown> {
  // Streamed so a long prompt can't hit the HTTP timeout; finalMessage() collects the result.
  // Claude Opus 5.5 rejects temperature, and its thinking is always on: effort sets the depth.
  // Server-side fallbacks re-run a declined request on a fallback model within the same call.
  const message = await client.beta.messages
    .stream({
      model: ANTHROPIC_MODEL,
      max_tokens: 16000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    })
    .finalMessage()

  // Check why it stopped before reading the content.
  if (message.stop_reason === 'refusal') {
    const details = message.stop_details
    const category = details?.type === 'refusal' ? details.category : null
    throw new Error(`Claude declined this request${category ? ` (${category})` : ''}.`)
  }
  if (message.stop_reason === 'max_tokens') {
    throw new Error('The response was cut off before it finished. Try a session with fewer prompts.')
  }

  const text = message.content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
  return parseInsightJson(text)
}
