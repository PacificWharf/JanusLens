import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
    mkdirSync,
    mkdtempDisposableSync,
    readdirSync,
    readFileSync,
    statSync,
    utimesSync,
    writeFileSync
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import { fileLimit, listDirectory, readSource } from '../src/directory.ts'
import { compareFile, compareHistoricalFile } from '../src/git-diff.ts'
import {
    commitFiles,
    commitHistory,
    committedFile,
    gitDirectories,
    repositoryStatus
} from '../src/git-status.ts'
import { repositoryRoot } from '../src/repository.ts'
import { emptyRepository } from './repository.ts'

// Inspect the fixture directly. Running Git to take a snapshot could itself run helpers or
// refresh the index. Include .git so edits to HEAD, refs, logs and commit objects are visible.
const snapshot = (root: string) =>
    Object.fromEntries(
        readdirSync(root, { recursive: true, encoding: 'utf8' }).map((path) => {
            const file = join(root, path)
            const stat = statSync(file, { bigint: true })
            if (stat.isDirectory()) return [path, 'directory']
            const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
            return [path, { hash, mode: stat.mode, modified: stat.mtimeNs }]
        })
    )

describe('read-only repository inspection', () => {
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let root: string
    let head: string
    let before: ReturnType<typeof snapshot>
    const expectUnchanged = () => expect(snapshot(root)).toEqual(before)
    const path = 'src/example.cjs'
    const code = (version: string) =>
        `require('node:fs').writeFileSync(__filename + '.ran', '${version}')\n`
    const committed = code('HEAD')
    const staged = code('index')
    const working = code('local')

    beforeEach(() => {
        sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens inspection-'))
        root = emptyRepository(join(sandbox.path, 'test project'))
        const env = {
            ...Object.fromEntries(
                Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
            ),
            HOME: sandbox.path,
            XDG_CONFIG_HOME: sandbox.path,
            GIT_CONFIG_GLOBAL: devNull,
            GIT_CONFIG_NOSYSTEM: '1'
        }
        jest.replaceProperty(process, 'env', env)
        const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env })
        const put = (name: string, text: string) => writeFileSync(join(root, name), text)
        mkdirSync(join(root, 'src'))
        put('.gitattributes', '*.cjs diff=probe filter=single\nfiltered.txt filter=stream\n')
        put('.gitignore', 'ignored.txt\n')
        put('src/clean.txt', 'unchanged\n')
        put('src/filtered.txt', 'old\n')
        for (const content of [code('first'), committed]) {
            put(path, content)
            git('add', '-A', '--', '.')
            git(
                '-c',
                'user.name=JanusLens',
                '-c',
                'user.email=test@example.invalid',
                'commit',
                '-m',
                'fixture'
            )
        }
        head = readFileSync(join(root, '.git/refs/heads/main'), 'utf8').trim()
        put(path, staged)
        git('add', '-A', '--', '.')
        put(path, working)
        put('src/filtered.txt', 'new\n')
        put('src/ignored.txt', 'ignored\n')
        put('src/untracked.txt', 'untracked\n')

        // Same-size edits force Git to inspect the bytes. The unchanged file gives status
        // a stale timestamp it could refresh in the index if optional locks were enabled.
        for (const name of [path, 'src/filtered.txt', 'src/clean.txt']) {
            utimesSync(join(root, name), 1000000000, 1000000000)
        }

        // Arm the markers only after all intentional writes. Any invocation adds a file
        // to the snapshot, even when Git ignores the helper's output.
        put(
            '.git/config',
            [
                '[core]',
                'fsmonitor = echo fsmonitor >> helper-ran',
                '[filter "single"]',
                'clean = echo clean >> helper-ran',
                'required = true',
                '[filter "stream"]',
                'process = echo process >> helper-ran',
                'required = true',
                '[diff "probe"]',
                'command = echo diff >> helper-ran',
                'textconv = echo textconv >> helper-ran'
            ].join('\n')
        )
        mkdirSync(join(root, '.git/hooks'))
        writeFileSync(
            join(root, '.git/hooks/post-index-change'),
            '#!/bin/sh\necho hook >> helper-ran\n',
            { mode: 0o755 }
        )
        before = snapshot(root)
    })

    afterEach(() => sandbox.remove())

    test('discovers the working tree and locates Git metadata', async () => {
        expect(repositoryRoot(join(root, path))).toBe(root)
        expectUnchanged()
        const metadata = join(root, '.git')
        expect((await gitDirectories(root)).map(normalize)).toEqual([metadata, metadata])
        expectUnchanged()
    })

    test('reports staged and unstaged edits without running filters or refreshing the index', async () => {
        const status = await repositoryStatus(root)
        expect(status).toMatchObject({ branch: 'main', head })
        expect(status.files).toMatchObject([
            { path, staged: 'modified', unstaged: 'modified' },
            { path: 'src/filtered.txt', unstaged: 'modified' },
            { path: 'src/untracked.txt', untracked: true }
        ])
        expectUnchanged()
    })

    test('pages through history without running helpers or changing repository state', async () => {
        const first = await commitHistory(root, { limit: '1' })
        expect(first.commits).toMatchObject([{ hash: head, subject: 'fixture' }])
        expect(first.nextCursor).toEqual(expect.any(String))
        expectUnchanged()
        const last = await commitHistory(root, { cursor: first.nextCursor })
        expect(last.commits).toMatchObject([{ hash: first.commits?.[0].parents[0], parents: [] }])
        expect(last.nextCursor).toBeNull()
        expectUnchanged()
    })

    test('lists committed changes without running diff drivers or touching the index', async () => {
        const result = await commitFiles(root, head)
        expect(result.files).toEqual([{ path, change: 'modified', additions: 1, deletions: 1 }])
        expectUnchanged()
    })

    test('reads historical blobs without running helpers or including local changes', async () => {
        const result = await compareHistoricalFile(root, 'latest', { path }, () => false)
        expect(result).toMatchObject({
            path,
            target: head,
            state: 'text',
            before: code('first'),
            after: committed
        })
        expectUnchanged()
    })

    test('browses ignored and untracked files and reads repository code as text', async () => {
        const listing = await listDirectory(root, 'src')
        expect(listing.ignoreAvailable).toBe(true)
        expect(listing.entries).toContainEqual(
            expect.objectContaining({ name: 'ignored.txt', ignored: true })
        )
        expect(listing.entries).toContainEqual(
            expect.objectContaining({ name: 'untracked.txt', ignored: false })
        )
        expectUnchanged()
        expect(await readSource(root, path)).toMatchObject({ content: working })
        expectUnchanged()
    })

    test.each([
        ['working', committed, working],
        ['staged', committed, staged],
        ['unstaged', staged, working]
    ])('reads raw %s comparison versions without invoking helpers', async (mode, from, to) => {
        expect(await compareFile(root, path, mode)).toMatchObject({
            state: 'text',
            before: from,
            after: to
        })
        expectUnchanged()
    })

    test('checks the committed checkpoint baseline independently of staged and working edits', async () => {
        expect(await committedFile(root, path, fileLimit)).toEqual({
            head,
            bytes: Buffer.from(committed)
        })
        expectUnchanged()
        expect(await committedFile(root, 'src/untracked.txt', fileLimit)).toEqual({
            head,
            bytes: null
        })
        expectUnchanged()
    })

    test('leaves the repository intact when a requested comparison is missing', async () => {
        expect(await compareFile(root, 'src/missing.txt')).toMatchObject({ status: 404 })
        expectUnchanged()
    })
})
