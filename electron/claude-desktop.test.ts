import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import {
  snappyUncompress, deserializeV8, decodeIndexedDbValue, readLevelDb, parseDesktopSession,
  readDesktopSessions, readRecordedMessages, recordMessages, mergeMessages, type DesktopMessage,
  projectSessionTitle, readCachedMessages, readProjects, levelDbFingerprint, claudeDesktopCacheDir,
} from './claude-desktop'

const varint = (n: number): number[] => {
  const out: number[] = []
  while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128) }
  out.push(n)
  return out
}

/** A valid Snappy stream made of one literal (no compressor needed). */
const literalSnappy = (b: Buffer): Buffer => {
  const n = b.length - 1
  return Buffer.concat([Buffer.from(varint(b.length)), Buffer.from([61 << 2, n & 0xff, n >> 8]), b])
}

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'gw-desktop-'))

describe('snappyUncompress', () => {
  it('expands literals and overlapping copies', () => {
    // "abc" literal, then copy 6 bytes from offset 3.
    expect(snappyUncompress(Buffer.from([9, 0x08, 0x61, 0x62, 0x63, 0x09, 0x03])).toString()).toBe('abcabcabc')
  })
  it('handles long literals', () => {
    const text = Buffer.from('x'.repeat(1000))
    expect(snappyUncompress(literalSnappy(text)).equals(text)).toBe(true)
  })
  it('rejects a copy before the start and a short stream', () => {
    expect(() => snappyUncompress(Buffer.from([4, 0x09, 0x05]))).toThrow()
    expect(() => snappyUncompress(Buffer.from([9, 0x08, 0x61, 0x62, 0x63]))).toThrow()
  })
})

describe('deserializeV8', () => {
  it('reads what V8 itself writes', () => {
    const value = {
      id: 'cmsg_1', n: 42, neg: -7, big: 2 ** 40, f: 1.5, t: true, nul: null,
      text: 'East Grinstead', wide: 'café ☕', list: [1, 'two', { three: 3 }], nested: { a: { b: [] } },
    }
    expect(deserializeV8(v8.serialize(value))).toEqual(value)
  })
  it('resolves repeated objects and keeps array holes', () => {
    const shared = { x: 1 }
    const out = deserializeV8(v8.serialize({ a: shared, b: shared, holes: [1, , 3] })) as { a: object; b: object; holes: unknown[] } // eslint-disable-line no-sparse-arrays
    expect(out.b).toBe(out.a)
    expect(out.holes.length).toBe(3)
    expect(out.holes[2]).toBe(3)
  })
  it('rejects tags it does not know', () => {
    expect(() => deserializeV8(v8.serialize(new Map([[1, 2]])))).toThrow(/unsupported/)
  })
})

describe('decodeIndexedDbValue', () => {
  const obj = { id: 'cmsg_1', channel_id: 'chan_1', created_at: '2026-12-31T08:49:16Z', body: 'hello' }
  const blink = Buffer.concat([Buffer.from([0xff, 0x15, 0xfe]), Buffer.alloc(12), v8.serialize(obj)])
  it('unwraps a Snappy-compressed Chromium record', () => {
    const v = Buffer.concat([Buffer.from([0x0a, 0x02, 0x00, 0x00, 0xcd, 0x0f, 0xff, 0x11, 0x02]), literalSnappy(blink)])
    expect(decodeIndexedDbValue(v)).toEqual(obj)
  })
  it('reads an uncompressed record and gives null for anything else', () => {
    expect(decodeIndexedDbValue(Buffer.concat([Buffer.from([0x0a, 0x00]), blink]))).toEqual(obj)
    expect(decodeIndexedDbValue(Buffer.from('not a record'))).toBeNull()
  })
})

describe('readLevelDb', () => {
  const internalKey = (key: string, seq: number, type: number) => {
    const trailer = Buffer.alloc(8)
    trailer.writeBigUInt64LE((BigInt(seq) << 8n) | BigInt(type))
    return Buffer.concat([Buffer.from(key), trailer])
  }
  const block = (entries: [Buffer, Buffer][]) => {
    const parts = entries.map(([k, v]) => Buffer.concat([Buffer.from([0, ...varint(k.length), ...varint(v.length)]), k, v]))
    const restarts = Buffer.alloc(8) // one restart at 0, count 1
    restarts.writeUInt32LE(1, 4)
    return Buffer.concat([...parts, restarts])
  }
  const table = (entries: [Buffer, Buffer][]) => {
    const data = block(entries)
    const dataWithTrailer = Buffer.concat([data, Buffer.alloc(5)]) // type 0 (none) + crc
    const index = block([[entries[entries.length - 1][0], Buffer.from([...varint(0), ...varint(data.length)])]])
    const indexOffset = dataWithTrailer.length
    const footer = Buffer.alloc(48)
    Buffer.from([0, 0, ...varint(indexOffset), ...varint(index.length)]).copy(footer)
    return Buffer.concat([dataWithTrailer, index, Buffer.alloc(5), footer])
  }
  const log = (seq: number, puts: [string, string | null][]) => {
    const head = Buffer.alloc(12)
    head.writeBigUInt64LE(BigInt(seq))
    head.writeUInt32LE(puts.length, 8)
    const body = Buffer.concat([head, ...puts.map(([k, v]) => Buffer.from(v === null
      ? [0, ...varint(k.length), ...Buffer.from(k)]
      : [1, ...varint(k.length), ...Buffer.from(k), ...varint(v.length), ...Buffer.from(v)]))])
    const rec = Buffer.alloc(7)
    rec.writeUInt16LE(body.length, 4)
    rec[6] = 1 // FULL
    return Buffer.concat([rec, body])
  }

  it('keeps the newest version of each key across tables and the log, and honours deletes', async () => {
    const dir = await tmpDir()
    await fs.writeFile(path.join(dir, '000001.ldb'), table([
      [internalKey('a', 1, 1), Buffer.from('old')],
      [internalKey('b', 2, 1), Buffer.from('kept')],
      [internalKey('c', 3, 1), Buffer.from('gone')],
    ]))
    // A torn tail after the last record must not break the read.
    await fs.writeFile(path.join(dir, '000002.log'), Buffer.concat([log(10, [['a', 'new'], ['c', null]]), Buffer.from([1, 2, 3, 4, 0xff, 0x7f, 1])]))
    const db = await readLevelDb(dir)
    expect(Object.fromEntries([...db].map(([k, v]) => [k, v.toString()]))).toEqual({ a: 'new', b: 'kept' })
  })
  it('gives an empty map for a missing folder', async () => {
    expect((await readLevelDb('/no/such/dir')).size).toBe(0)
  })
})

describe('desktop sessions', () => {
  it('parses a session file and ignores ones without a transcript id', () => {
    expect(parseDesktopSession({
      sessionId: 'local_1', cliSessionId: 'abc', title: 'Plan kitchen', titleSource: 'auto',
      cwd: '/src', createdAt: 0, lastActivityAt: 1000, isStarred: true,
    })).toMatchObject({ id: 'local_1', cliSessionId: 'abc', title: 'Plan kitchen', lastActivityAt: '1970-01-01T00:00:01.000Z', starred: true, archived: false })
    expect(parseDesktopSession({ sessionId: 'local_2' })).toBeNull()
    expect(parseDesktopSession({ sessionId: 'local_3', cliSessionId: 'x', title: 'Local session (from a project)' })?.title).toBeUndefined()
  })
  it('reads every account and org folder, newest first, skipping bad files', async () => {
    const dir = await tmpDir()
    const org = path.join(dir, 'claude-code-sessions', 'acct', 'org')
    await fs.mkdir(org, { recursive: true })
    await fs.writeFile(path.join(org, 'local_a.json'), JSON.stringify({ sessionId: 'local_a', cliSessionId: 'a', lastActivityAt: 1 }))
    await fs.writeFile(path.join(org, 'local_b.json'), JSON.stringify({ sessionId: 'local_b', cliSessionId: 'b', lastActivityAt: 2 }))
    await fs.writeFile(path.join(org, 'local_c.json'), '{half')
    await fs.writeFile(path.join(org, 'scheduled-tasks.json'), '{}')
    expect((await readDesktopSessions(dir)).map((s) => s.cliSessionId)).toEqual(['b', 'a'])
  })
})

describe('project sessions', () => {
  const projects = new Map([['chan_01TQVDFcKU2C3p9gpiNWJNSm', 'Ideation']])
  const relay = (user: string) => `<relay from="coordinator" reason="spawn">
  <cited id="cmsg_01TQVDFcKU2C3p9gpiNWJNSmFzMi82gYuoZC9AfSFdnzxh" author="user" at="2026-12-29T16:45:02Z">
      ${user}
  </cited>
  <cited id="cmsg_01TQVDFcKU2C3p9gpiNWJNSm2U4K" author="coordinator">Both pieces of work are done.</cited>`

  it('names the project and the first thing the person asked', () => {
    expect(projectSessionTitle(relay('can you look at   my open repos'), projects)).toBe('Ideation: can you look at my open repos')
  })
  it('shortens long requests, and copes with an unknown project or no cited request', () => {
    expect(projectSessionTitle(relay('x'.repeat(200)), projects)).toBe(`Ideation: ${'x'.repeat(79)}…`)
    expect(projectSessionTitle(relay('hello'), new Map())).toBe('hello')
    expect(projectSessionTitle(relay('i&#39;ve &quot;done&quot; A &amp; B'), new Map())).toBe('i\'ve "done" A & B')
    expect(projectSessionTitle('<relay><project id="chan_01TQVDFcKU2C3p9gpiNWJNSm" type="project">', projects)).toBe('Ideation')
  })
  it('reads a wake prompt from a project mention', () => {
    const wake = `<wake reason="mention" current-time="2026-12-30T08:36:41Z">
  <project id="chan_01TQVDFcKU2C3p9gpiNWJNSm" type="project">
    <message trigger="true" from="human" id="cmsg_01TQVDFcKU2C3p9gpiNWJNSmYG2a">you can delete them</message>
  </project>
</wake>`
    expect(projectSessionTitle(wake, projects)).toBe('Ideation: you can delete them')
  })
  it('leaves ordinary prompts alone', () => {
    expect(projectSessionTitle('fix the build', projects)).toBeUndefined()
  })
  it('reads the project flag from the session file', () => {
    expect(parseDesktopSession({ sessionId: 'l', cliSessionId: 'c', remoteControlSpawn: { projectThreadChild: true } })?.fromProject).toBe(true)
    expect(parseDesktopSession({ sessionId: 'l', cliSessionId: 'c' })?.fromProject).toBe(false)
  })
})

describe('no desktop app installed', () => {
  it('reads nothing and throws nothing', async () => {
    const dir = '/no/such/Claude'
    expect(await readDesktopSessions(dir)).toEqual([])
    expect(await readCachedMessages(dir)).toEqual([])
    expect(await readProjects(dir)).toEqual([])
    expect(await levelDbFingerprint(claudeDesktopCacheDir(dir))).toBeNull()
  })
})

describe('recorded messages', () => {
  const msg = (id: string, body: string, createdAt = '2026-12-31T00:00:00Z'): DesktopMessage => ({ id, channelId: 'chan_1', createdAt, body })

  it('appends only new or changed messages and reads back the latest version', async () => {
    const file = path.join(await tmpDir(), 'claude-desktop', 'messages.jsonl')
    const seen = new Map<string, number>()
    expect(await recordMessages(file, [msg('1', 'draft'), msg('2', 'b')], seen)).toBe(2)
    expect(await recordMessages(file, [msg('1', 'draft'), msg('2', 'b')], seen)).toBe(0)
    expect(await recordMessages(file, [msg('1', 'final')], seen)).toBe(1)
    // A fresh process (empty `seen`) picks up what is already recorded.
    expect(await recordMessages(file, [msg('2', 'b')], new Map())).toBe(0)
    await fs.appendFile(file, '{"torn')
    expect((await readRecordedMessages(file)).map((m) => m.body)).toEqual(['final', 'b'])
  })
  it('merges with the cache winning and sorts oldest first', () => {
    const merged = mergeMessages([msg('1', 'old', '2026-01-02'), msg('2', 'kept', '2026-01-01')], [msg('1', 'new', '2026-01-02')])
    expect(merged.map((m) => m.body)).toEqual(['kept', 'new'])
  })
})
