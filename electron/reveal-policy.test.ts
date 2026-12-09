import { describe, expect, it } from 'vitest'
import { isRevealAllowed } from './reveal-policy'

const HOME = '/Users/dev'

describe('isRevealAllowed', () => {
  it('allows a file inside a root', () => {
    expect(isRevealAllowed('/Users/dev/proj/src/a.ts', ['/Users/dev/proj'], HOME)).toBe(true)
  })

  it('rejects a file outside every root', () => {
    expect(isRevealAllowed('/Users/dev/other/a.ts', ['/Users/dev/proj'], HOME)).toBe(false)
  })

  it('rejects ../ traversal out of a root', () => {
    expect(isRevealAllowed('/Users/dev/proj/../../etc/passwd', ['/Users/dev/proj'], HOME)).toBe(false)
  })

  it('rejects a sibling folder that shares a name prefix', () => {
    expect(isRevealAllowed('/Users/dev/proj2/a.ts', ['/Users/dev/proj'], HOME)).toBe(false)
  })

  it('ignores a root equal to the home folder', () => {
    expect(isRevealAllowed('/Users/dev/secret.txt', [HOME], HOME)).toBe(false)
  })

  it('ignores the filesystem root and ancestors of home', () => {
    expect(isRevealAllowed('/etc/hosts', ['/'], HOME)).toBe(false)
    expect(isRevealAllowed('/Users/other/a.ts', ['/Users'], HOME)).toBe(false)
  })

  it('rejects the root folder itself', () => {
    expect(isRevealAllowed('/Users/dev/proj', ['/Users/dev/proj'], HOME)).toBe(false)
  })
})
