import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSecretStore, type AsyncSafeStorage } from './secret-store'

// A stand-in for Electron's safeStorage: "encrypts" by prefixing, and can report that a
// stored value should be re-encrypted (as Electron does for data from the old sync API).
function fakeStorage(opts: { available?: boolean; reEncrypt?: boolean } = {}): AsyncSafeStorage & { encrypts: number } {
  const s = {
    encrypts: 0,
    isAsyncEncryptionAvailable: async () => opts.available ?? true,
    encryptStringAsync: async (t: string) => { s.encrypts++; return Buffer.from(`enc2:${t}`) },
    decryptStringAsync: async (b: Buffer) => ({
      result: b.toString().replace(/^enc\d:/, ''),
      shouldReEncrypt: opts.reEncrypt ?? b.toString().startsWith('enc1:'),
    }),
  }
  return s
}

let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-secret-'))
  file = path.join(dir, 'sub', 'token.enc')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('createSecretStore', () => {
  it('round-trips a value, creating the folder', async () => {
    const store = createSecretStore(file, fakeStorage())
    expect(await store.save('ghp_x')).toBe(true)
    expect(fs.readFileSync(file, 'utf-8')).toBe('enc2:ghp_x')
    expect(await store.load()).toBe('ghp_x')
    expect(await store.has()).toBe(true)
  })

  it('loads as empty when there is no file', async () => {
    const store = createSecretStore(file, fakeStorage())
    expect(await store.load()).toBe('')
    expect(await store.has()).toBe(false)
  })

  it('deletes the file when saving an empty value', async () => {
    const store = createSecretStore(file, fakeStorage())
    await store.save('ghp_x')
    expect(await store.save('')).toBe(true)
    expect(fs.existsSync(file)).toBe(false)
    expect(await store.save('')).toBe(true) // already gone is fine
  })

  it('refuses to save, and reports nothing stored, when encryption is unavailable', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'enc2:old')
    const store = createSecretStore(file, fakeStorage({ available: false }))
    expect(await store.save('ghp_x')).toBe(false)
    expect(await store.load()).toBe('')
    expect(await store.has()).toBe(false)
    expect(fs.readFileSync(file, 'utf-8')).toBe('enc2:old')
  })

  it('still reads a value written by the old sync API, and re-encrypts it', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'enc1:legacy')
    const storage = fakeStorage()
    const store = createSecretStore(file, storage)
    expect(await store.load()).toBe('legacy')
    expect(storage.encrypts).toBe(1)
    expect(fs.readFileSync(file, 'utf-8')).toBe('enc2:legacy')
    expect(await store.load()).toBe('legacy')
    expect(storage.encrypts).toBe(1)
  })

  it('returns empty for a file it cannot decrypt', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'x')
    const store = createSecretStore(file, { ...fakeStorage(), decryptStringAsync: async () => { throw new Error('bad') } })
    expect(await store.load()).toBe('')
  })
})
