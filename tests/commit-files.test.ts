import * as childProcess from 'node:child_process'
import { promisify } from 'node:util'
import { beforeEach, expect, jest, test } from '@jest/globals'

// Simulate commit headers that ordinary linear fixtures cannot produce.
const git = jest.fn<(...args: unknown[]) => Promise<{ stdout: string | Buffer }>>()
jest.unstable_mockModule('node:child_process', () => ({
    ...childProcess,
    execFile: Object.assign(jest.fn(), { [promisify.custom]: git })
}))
const { commitFiles } = await import('../src/git-status.ts')
const { compareHistoricalFile } = await import('../src/git-diff.ts')
const hash = 'a'.repeat(40)
const parent = 'b'.repeat(40)
const other = 'c'.repeat(40)
const tree = 'd'.repeat(40)
const unavailable = Object.assign(new Error('bad object'), { code: 128 })

beforeEach(() => {
    git.mockReset().mockResolvedValueOnce({ stdout: hash })
})

test('compares a merge against only the first parent', async () => {
    git.mockResolvedValueOnce({
        stdout: `tree ${tree}\nparent ${parent}\nparent ${other}\n\nmessage\n`
    }).mockResolvedValueOnce({ stdout: Buffer.alloc(0) })
    expect(await commitFiles('fixture', hash)).toEqual({ hash, parent, files: [] })
    const args = git.mock.calls[2][1] as string[]
    expect(args).toContain('diff-tree')
    expect(args.slice(-3)).toEqual([parent, hash, '--'])
    expect(args).not.toContain(other)
})

test('reports an unavailable parent without retrying against an empty tree', async () => {
    git.mockResolvedValueOnce({ stdout: `tree ${tree}\nparent ${parent}\n\nmessage\n` })
        .mockRejectedValueOnce(unavailable)
        .mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 1 }))
    expect(await commitFiles('fixture', hash)).toEqual({
        status: 409,
        error: expect.stringContaining('Parent commit unavailable')
    })
    expect(git.mock.calls[3][1]).toEqual(expect.arrayContaining(['cat-file', '-e', parent]))
    expect(git).toHaveBeenCalledTimes(4)
})

test('preserves other Git failures when the parent is available', async () => {
    git.mockResolvedValueOnce({ stdout: `tree ${tree}\nparent ${parent}\n\nmessage\n` })
        .mockRejectedValueOnce(unavailable)
        .mockResolvedValueOnce({ stdout: '' })
    await expect(commitFiles('fixture', hash)).rejects.toBe(unavailable)
})

test('uses the first merge parent and skips line counts when retrieving a file', async () => {
    git.mockResolvedValueOnce({
        stdout: `tree ${tree}\nparent ${parent}\nparent ${other}\n\nmerge\n`
    })
        .mockResolvedValueOnce({
            stdout: Buffer.from(`:000000 100644 ${'0'.repeat(40)} ${tree} A\0new\0`)
        })
        .mockResolvedValueOnce({ stdout: '4\n' })
        .mockResolvedValueOnce({ stdout: Buffer.from('text') })
    const result = await compareHistoricalFile('fixture', 'latest', { path: 'new' }, () => false)
    expect(result).toMatchObject({ target: hash, base: parent, before: null, after: 'text' })
    const args = git.mock.calls[2][1] as string[]
    expect(args.slice(-3)).toEqual([parent, hash, '--'])
    expect(args).not.toContain('--numstat')
})

test('keeps a missing parent distinct from an added file', async () => {
    git.mockResolvedValueOnce({ stdout: `tree ${tree}\nparent ${parent}\n\nmessage\n` })
        .mockRejectedValueOnce(unavailable)
        .mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 1 }))
    const result = await compareHistoricalFile('fixture', hash, { path: 'file' }, () => false)
    expect(result).toMatchObject({ status: 409, error: expect.stringContaining('Parent commit') })
})

test.each(['120000', '160000'])('never reads historical mode %s as a file', async (mode) => {
    git.mockResolvedValueOnce({ stdout: `tree ${tree}\n\nmessage\n` }).mockResolvedValueOnce({
        stdout: Buffer.from(`:000000 ${mode} ${'0'.repeat(40)} ${other} A\0entry\0`)
    })
    const result = await compareHistoricalFile('fixture', hash, { path: 'entry' }, () => false)
    expect(result).toMatchObject({ state: 'unsupported' })
    expect(git).toHaveBeenCalledTimes(3)
})
