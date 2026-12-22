import { describe, expect, it } from 'vitest'
import { parseSourceSettings, validateSourceSettings } from './source-settings'

describe('parseSourceSettings', () => {
  it('defaults both sources on for a missing or malformed file', () => {
    for (const raw of [undefined, null, 'x', [], {}, { copilot: 'no', claude: 0 }]) {
      expect(parseSourceSettings(raw)).toEqual({ copilot: true, claude: true })
    }
  })

  it('reads explicit booleans', () => {
    expect(parseSourceSettings({ copilot: false, claude: true })).toEqual({ copilot: false, claude: true })
    expect(parseSourceSettings({ claude: false })).toEqual({ copilot: true, claude: false })
  })

  it('never returns both off: a saved file with both off falls back to both on', () => {
    expect(parseSourceSettings({ copilot: false, claude: false })).toEqual({ copilot: true, claude: true })
  })
})

describe('validateSourceSettings', () => {
  it('accepts any combination with at least one source on', () => {
    expect(validateSourceSettings({ copilot: true, claude: false })).toEqual({ ok: true, value: { copilot: true, claude: false } })
  })

  it('rejects both off', () => {
    expect(validateSourceSettings({ copilot: false, claude: false })).toEqual({ ok: false, error: 'At least one source must stay on' })
  })

  it('rejects anything that is not two booleans', () => {
    expect(validateSourceSettings({ copilot: true })).toMatchObject({ ok: false })
    expect(validateSourceSettings(null)).toMatchObject({ ok: false })
  })
})
