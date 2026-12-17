import { afterEach, beforeEach, expect, jest, test } from '@jest/globals'
import { LogBuffer } from '../src/log-buffer.ts'

const timestamp = '2026-12-17T18:00:00.123Z'
const prefix = `${timestamp} INFO  `
const limit = 1024 * 1024

beforeEach(() => {
    jest.useFakeTimers({ now: new Date(timestamp) })
})

afterEach(() => {
    jest.useRealTimers()
})

test('timestamps entries when appended and aligns all three severities', () => {
    const log = new LogBuffer()
    expect(log.recent()).toEqual([])
    log.append('INFO', 'Started')
    jest.advanceTimersByTime(1000)
    log.append('WARN', 'Repository unavailable')
    log.append('ERROR', 'Watcher failed')
    expect(log.recent()).toEqual([
        '2026-12-17T18:00:00.123Z INFO  Started',
        '2026-12-17T18:00:01.123Z WARN  Repository unavailable',
        '2026-12-17T18:00:01.123Z ERROR Watcher failed'
    ])
})

test('keeps independent histories and returns snapshots that cannot change the buffer', () => {
    const first = new LogBuffer()
    const second = new LogBuffer()
    first.append('INFO', 'first')
    const snapshot = first.recent()
    first.append('INFO', 'second')
    expect(snapshot).toEqual([`${prefix}first`])
    snapshot.pop()
    expect(first.recent(0)).toEqual([])
    expect(first.recent(1)).toEqual([`${prefix}second`])
    expect(first.recent(10000)).toEqual([`${prefix}first`, `${prefix}second`])
    expect(second.recent()).toEqual([])
})

test('rejects invalid counts without disturbing retained entries', () => {
    const log = new LogBuffer()
    log.append('INFO', 'retained')
    for (const count of [-1, 1.5, NaN, Infinity]) {
        expect(() => log.recent(count)).toThrow(RangeError)
    }
    expect(log.recent()).toEqual([`${prefix}retained`])
})

test('closing releases history and prevents late callbacks from restoring it', () => {
    const log = new LogBuffer()
    log.append('INFO', 'Started')
    log.close()
    log.append('ERROR', 'Late callback')
    expect(log.recent()).toEqual([])
})

test('retains the latest 1,000 entries in order across repeated wraparound', () => {
    const log = new LogBuffer()
    for (let i = 0; i <= 2000; i++) log.append('INFO', String(i))
    expect(log.recent()).toEqual(Array.from({ length: 1000 }, (_, i) => prefix + (1001 + i)))
    expect(log.recent(3)).toEqual([`${prefix}1998`, `${prefix}1999`, `${prefix}2000`])
})

test('counts UTF-8 bytes including formatting and keeps an exact 1 MiB fit', () => {
    const log = new LogBuffer()
    const first = 'café ☕'
    const remaining = limit - Buffer.byteLength(prefix + first + prefix)
    const second = 'x'.repeat(remaining)
    log.append('INFO', first)
    log.append('INFO', second)
    expect(log.recent()).toEqual([prefix + first, prefix + second])

    log.append('INFO', 'next')
    expect(log.recent()).toEqual([prefix + second, `${prefix}next`])
})

test('evicts multiple old entries, then evicts the large entry when one byte over budget', () => {
    const log = new LogBuffer()
    log.append('INFO', 'first')
    log.append('INFO', 'second')
    const large = 'x'.repeat(limit - Buffer.byteLength(`${prefix + prefix}é`) + 1)
    log.append('INFO', large)
    expect(log.recent()).toEqual([prefix + large])
    log.append('INFO', 'é')
    expect(log.recent()).toEqual([`${prefix}é`])
})

test('truncates only oversized entries and includes the marker in the limit', () => {
    const log = new LogBuffer()
    const exact = 'x'.repeat(limit - Buffer.byteLength(prefix))
    log.append('INFO', exact)
    expect(log.recent()).toEqual([prefix + exact])
    log.append('INFO', `${exact}x`)
    const [entry] = log.recent()
    expect(Buffer.byteLength(entry)).toBe(limit)
    expect(entry.endsWith(' [truncated]')).toBe(true)
    log.append('INFO', 'recovered')
    expect(log.recent()).toEqual([`${prefix}recovered`])
})

test('stops before a partial UTF-8 character when truncating', () => {
    const log = new LogBuffer()
    const marker = ' [truncated]'
    const room = limit - Buffer.byteLength(prefix + marker)
    const text = 'x'.repeat(room - 2)
    log.append('INFO', text + '😀'.repeat(10))
    expect(log.recent()).toEqual([prefix + text + marker])
})
