// Builds the markdown the Transfer page writes into a target session. Kept pure so the Copilot
// output can be pinned by a test while Claude sources add their recent prompts.

import type { TransferContext } from '../types/session'

/** Same rule as before for Copilot (plan, checkpoints or notes), plus prompts for Claude sources. */
export function hasTransferContent(ctx: TransferContext): boolean {
  return Boolean(ctx.plan || ctx.checkpoints.length > 0 || ctx.notes || ctx.prompts.length > 0)
}

export function buildTransferMarkdown(sourceLabel: string, date: string, ctx: TransferContext): string {
  const parts: string[] = []
  parts.push(`> Transferred from session: **${sourceLabel}**`)
  parts.push(`> Date: ${date}`)
  parts.push('')

  if (ctx.plan) {
    parts.push('## Source Plan\n')
    parts.push(ctx.plan)
    parts.push('')
  }
  if (ctx.checkpoints.length > 0) {
    parts.push('## Session History\n')
    for (const cp of ctx.checkpoints) {
      parts.push(cp)
      parts.push('')
    }
  }
  if (ctx.prompts.length > 0) {
    parts.push('## Recent Prompts\n')
    ctx.prompts.forEach((p, i) => {
      // Indent continuation lines so a multi-line prompt stays inside its list item.
      parts.push(`${i + 1}. ${p.split('\n').join('\n   ')}`)
    })
    parts.push('')
  }
  if (ctx.notes) {
    parts.push('## Notes\n')
    parts.push(ctx.notes)
    parts.push('')
  }
  if (ctx.tags.length > 0) {
    parts.push(`## Tags\n\n${ctx.tags.join(', ')}`)
  }
  return parts.join('\n')
}
