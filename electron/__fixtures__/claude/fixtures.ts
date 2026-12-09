import fs from 'node:fs'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { ForEachLine } from '../../claude-sessions'

/** Absolute path of a fixture transcript in this directory. */
export function fixture(name: string): string {
  return fileURLToPath(new URL(name, import.meta.url))
}

/** Plain streaming ForEachLine for tests (main.ts has its own with error handling). */
export const readLines: ForEachLine = async (file, onLine) => {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf-8'), crlfDelay: Infinity })
  for await (const line of rl) onLine(line)
  return true
}
