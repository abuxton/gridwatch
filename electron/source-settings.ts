// Which session sources GridWatch scans (<userData>/gridwatch-sources.json). No Electron
// imports, so it can be unit-tested. A source that is off is never read from disk.

export interface SourceSettings {
  copilot: boolean
  claude: boolean
}

export const DEFAULT_SOURCE_SETTINGS: SourceSettings = { copilot: true, claude: true }

/** Lenient read of the saved file: anything missing or invalid means on. Never both off. */
export function parseSourceSettings(raw: unknown): SourceSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const s: SourceSettings = {
    copilot: typeof o.copilot === 'boolean' ? o.copilot : true,
    claude: typeof o.claude === 'boolean' ? o.claude : true,
  }
  return s.copilot || s.claude ? s : { ...DEFAULT_SOURCE_SETTINGS }
}

/** Strict check of a value from the renderer before it is saved. */
export function validateSourceSettings(raw: unknown): { ok: true; value: SourceSettings } | { ok: false; error: string } {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!o || typeof o.copilot !== 'boolean' || typeof o.claude !== 'boolean') {
    return { ok: false, error: 'Invalid source settings' }
  }
  if (!o.copilot && !o.claude) return { ok: false, error: 'At least one source must stay on' }
  return { ok: true, value: { copilot: o.copilot, claude: o.claude } }
}
