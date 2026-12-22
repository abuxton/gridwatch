// An encrypted file holding one secret (the GitHub token, and later the Anthropic key), using
// Electron's async safeStorage API (#20). The sync API is deprecated in Electron 45 and due to
// be removed in 46. Electron documents that data written by encryptString can be read by
// decryptStringAsync, so existing files keep working. When Electron reports shouldReEncrypt,
// the value is written back in the current format.
//
// safeStorage is passed in rather than imported, so this can be unit-tested without Electron.

import fs from 'node:fs'
import path from 'node:path'

export interface AsyncSafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plainText: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

export interface SecretStore {
  /** Encrypts and saves the value; an empty value deletes the file. False if it couldn't. */
  save(value: string): Promise<boolean>
  /** The stored value, or '' if there is none or it can't be decrypted. */
  load(): Promise<string>
  /** Whether a value is stored and encryption is available to read it. */
  has(): Promise<boolean>
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    await fs.promises.writeFile(tmp, data, { mode: 0o600 })
    await fs.promises.rename(tmp, file)
  } catch (err) {
    await fs.promises.rm(tmp, { force: true })
    throw err
  }
}

export function createSecretStore(file: string, storage: AsyncSafeStorage): SecretStore {
  const available = () => storage.isAsyncEncryptionAvailable().catch(() => false)
  const exists = () => fs.promises.stat(file).then((s) => s.isFile(), () => false)

  return {
    async save(value) {
      try {
        if (!(await available())) return false
        if (!value) {
          await fs.promises.rm(file, { force: true })
          return true
        }
        await writeAtomic(file, await storage.encryptStringAsync(value))
        return true
      } catch {
        return false
      }
    },

    async load() {
      try {
        if (!(await available())) return ''
        const encrypted = await fs.promises.readFile(file)
        const { result, shouldReEncrypt } = await storage.decryptStringAsync(encrypted)
        if (shouldReEncrypt && result) {
          // Best effort: the value was read, so a failed rewrite mustn't lose it.
          try { await writeAtomic(file, await storage.encryptStringAsync(result)) } catch { /* keep old file */ }
        }
        return result
      } catch {
        return ''
      }
    },

    async has() {
      return (await available()) && (await exists())
    },
  }
}
