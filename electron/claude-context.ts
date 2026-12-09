// Builds the Transfer page context for a Claude Code session. No Electron imports, so it can be
// unit-tested. Claude has no per-session plan file; its compaction summaries play the role of
// Copilot's checkpoints, and recent prompts give the target session something to go on even
// when the source never compacted.

import type { TransferContext } from '../src/types/session'
import type { ClaudeMeta } from './claude-meta'

const MAX_PROMPTS = 20
const MAX_PROMPT_CHARS = 2000

export function claudeTransferContext(
  compactions: { checkpointContent?: string }[],
  prompts: string[],
  meta: ClaudeMeta,
): TransferContext {
  return {
    plan: null,
    checkpoints: compactions.map((c) => c.checkpointContent ?? '').filter((c) => c.trim() !== ''),
    notes: meta.notes,
    tags: meta.tags,
    prompts: prompts
      .slice(-MAX_PROMPTS)
      .map((p) => (p.length > MAX_PROMPT_CHARS ? `${p.slice(0, MAX_PROMPT_CHARS - 1)}…` : p)),
  }
}
