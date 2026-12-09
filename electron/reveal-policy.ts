// Which paths "show in folder" may reveal. No Electron imports, so it can be unit-tested.

import path from 'node:path'

function isStrictlyInside(file: string, root: string): boolean {
  const rel = path.relative(root, file)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * True when `filePath` sits strictly inside one of `roots`. Roots that are the filesystem
 * root, the home folder, or an ancestor of the home folder are ignored, so a session started
 * in `~` can't be used to reveal arbitrary files.
 */
export function isRevealAllowed(filePath: string, roots: string[], homeDir: string): boolean {
  const file = path.resolve(filePath)
  const home = path.resolve(homeDir)
  return roots.some((r) => {
    const root = path.resolve(r)
    if (root === path.parse(root).root || root === home || isStrictlyInside(home, root)) return false
    return isStrictlyInside(file, root)
  })
}
