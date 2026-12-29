import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
    existsSync,
    mkdtempDisposableSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'
import { compareFile } from '../src/git-diff.ts'
import { repositoryStatus } from '../src/git-status.ts'
import { emptyRepository } from './repository.ts'

describe('read-only Git file comparisons', () => {
    const sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens diff-'))
    const root = emptyRepository(join(sandbox.path, 'project'))
    const unusual = process.platform === 'win32' ? '-雪 # test.txt' : ':-雪 #\t\n[abc] test.txt'
    const put = (path: string, contents: string | Buffer) =>
        writeFileSync(join(root, path), contents)
    const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
    )
    // Only initialize synthetic files in this disposable working tree. Ignore user Git settings.
    const git = (args: string[], input?: string) =>
        execFileSync('git', args, {
            cwd: root,
            input,
            env: {
                ...env,
                HOME: sandbox.path,
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: devNull
            }
        })
    const index = join(root, '.git', 'index')
    let snapshot: Buffer
    const base = 'first\nsecond\nthird\nfourth\n'
    const staged = `${base}more\n`
    const current = `${staged}last\n`
    beforeAll(() => {
        for (const path of [
            unusual,
            'mixed.ts',
            'old.txt',
            'deleted',
            'removed',
            'replaced',
            'conflict',
            'clean',
            'reverted'
        ])
            put(path, base)
        put('binary', Buffer.from([0, 1]))
        put('move only', 'same staged contents')
        put('move then edit', 'before editing')
        put('large', 'x'.repeat(1024 * 1024 + 1))
        put('.gitignore', 'private\n')
        git(['add', '-A', '--', '.'])
        git([
            '-c',
            'user.name=JanusLens',
            '-c',
            'user.email=test@example.invalid',
            'commit',
            '-m',
            'baseline'
        ])
        renameSync(join(root, 'old.txt'), join(root, 'new name.txt'))
        renameSync(join(root, 'move only'), join(root, 'moved'))
        renameSync(join(root, 'move then edit'), join(root, 'edited after staging'))
        put('new name.txt', staged)
        put('mixed.ts', staged)
        put('reverted', staged)
        put('new.ts', 'new\n')
        put('key-example', '-----BEGIN PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----\n')
        put('empty', '')
        unlinkSync(join(root, 'removed'))
        unlinkSync(join(root, 'replaced'))
        git(['add', '-A', '--', '.'])
        const blob = (value: string) =>
            createHash('sha1')
                .update(`blob ${Buffer.byteLength(value)}\0${value}`)
                .digest('hex')
        git(
            ['update-index', '--index-info'],
            [
                `0 ${'0'.repeat(40)}\tconflict`,
                `100644 ${blob(base)} 1\tconflict`,
                `100644 ${blob(staged)} 2\tconflict`,
                `100644 ${blob('new\n')} 3\tconflict`,
                ''
            ].join('\n')
        )
        put('mixed.ts', current)
        put('edited after staging', 'different on disk')
        put('new name.txt', current)
        put('new.ts', 'edited\n')
        put('key-example', 'removed key\n')
        put('reverted', base)
        put('replaced', current)
        put('private', 'ignored')
        put('untracked', '  new\r\n')
        put('binary', Buffer.from([0, 2]))
        put('large', 'small')
        put(unusual, current)
        unlinkSync(join(root, 'deleted'))
        put('.gitattributes', '*.ts diff=custom filter=custom\n')
        put(
            '.git/config',
            [
                '[diff "custom"]',
                'command = echo external > helper-ran',
                'textconv = echo textconv > helper-ran',
                '[filter "custom"]',
                'clean = echo clean > helper-ran',
                'required = true',
                '[core]',
                'fsmonitor = echo monitor > helper-ran'
            ].join('\n')
        )
        snapshot = readFileSync(index)
    })
    afterAll(() => sandbox.remove())

    test.each([
        ['mixed.ts', 'working', base, current],
        ['mixed.ts', 'staged', base, staged],
        ['mixed.ts', 'unstaged', staged, current],
        [unusual, 'working', base, current],
        ['new.ts', 'staged', null, 'new\n'],
        ['new.ts', 'unstaged', 'new\n', 'edited\n'],
        ['empty', 'working', null, ''],
        ['deleted', 'working', base, null],
        ['deleted', 'unstaged', base, null],
        ['removed', 'staged', base, null],
        ['removed', 'working', base, null],
        ['untracked', 'working', null, '  new\r\n'],
        ['untracked', 'unstaged', null, '  new\r\n'],
        ['replaced', 'working', base, current],
        ['replaced', 'unstaged', null, current],
        ['replaced', 'staged', base, null]
    ])('retrieves the selected versions of %s for %s', async (path, mode, before, after) => {
        expect(await compareFile(root, path, mode)).toMatchObject({
            path,
            mode,
            state: 'text',
            before,
            after
        })
    })
    test('prevents a staged private key from reaching either side of a comparison', async () => {
        for (const mode of ['staged', 'unstaged']) {
            await expect(compareFile(root, 'key-example', mode)).rejects.toThrow('Private keys')
        }
    })

    test('marks only unchanged staged renames as safe to filter', async () => {
        const { files } = await repositoryStatus(root)
        const renames = files.filter((file) => file.staged === 'renamed')
        expect(renames.map((file) => file.path)).toEqual(
            expect.arrayContaining(['moved', 'new name.txt', 'edited after staging'])
        )
        expect(renames.filter((file) => file.unchangedMove).map((file) => file.path)).toEqual([
            'moved'
        ])
    })
    test('uses the staged rename as the review target even after another edit', async () => {
        expect(await compareFile(root, 'edited after staging', 'staged')).toMatchObject({
            state: 'metadata',
            originalPath: 'move then edit',
            after: 'before editing'
        })
    })
    test('compares the old name only across a staged rename', async () => {
        const path = 'new name.txt'
        expect(await compareFile(root, path)).toMatchObject({
            originalPath: 'old.txt',
            before: base,
            after: current
        })
        expect(await compareFile(root, path, 'staged')).toMatchObject({
            originalPath: 'old.txt',
            before: base,
            after: staged
        })
        expect(await compareFile(root, path, 'unstaged')).toMatchObject({
            originalPath: undefined,
            before: staged,
            after: current
        })
    })
    test.each([
        ['clean', 'working', 'unchanged'],
        ['reverted', 'working', 'unchanged'],
        ['untracked', 'staged', 'unchanged'],
        ['removed', 'unstaged', 'unchanged'],
        ['private', 'working', 'ignored'],
        ['binary', 'working', 'binary'],
        ['conflict', 'staged', 'conflict'],
        ['conflict', 'unstaged', 'conflict'],
        ['conflict', 'working', 'conflict']
    ])('reports %s in %s mode without inventing text', async (path, mode, state) => {
        expect(await compareFile(root, path, mode)).toEqual({ path, mode, state })
    })
    test('rejects an oversized Git blob before returning its contents', async () => {
        expect(await compareFile(root, 'large')).toMatchObject({ status: 413 })
    })
    test('does not execute configured helpers, modify files or rewrite the index', async () => {
        await compareFile(root, 'mixed.ts')
        expect(existsSync(join(root, 'helper-ran'))).toBe(false)
        expect(readFileSync(index)).toEqual(snapshot)
        expect(readFileSync(join(root, 'mixed.ts'), 'utf8')).toBe(current)
    })
    test('compares an unborn index against an empty tree', async () => {
        const unborn = emptyRepository(join(sandbox.path, 'unborn'))
        writeFileSync(join(unborn, 'first.txt'), 'first')
        execFileSync('git', ['add', '-A', '--', '.'], {
            cwd: unborn,
            env: {
                ...env,
                HOME: sandbox.path,
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: devNull
            }
        })
        expect(await compareFile(unborn, 'first.txt', 'staged')).toMatchObject({
            before: null,
            after: 'first'
        })
    })
})
