import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import {
    chmodSync,
    linkSync,
    mkdirSync,
    mkdtempDisposableSync,
    readdirSync,
    readFileSync,
    renameSync,
    symlinkSync,
    unlinkSync,
    writeFileSync
} from 'node:fs'
import { createServer, get, type Server } from 'node:http'
import { get as httpsGet, type RequestOptions } from 'node:https'
import { type AddressInfo, Server as NetServer } from 'node:net'
import os, { devNull, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buffer as readBuffer, text as readText } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import type { Express } from 'express'
import metadata from '../package.json' with { type: 'json' }
import { initializeCertificates } from '../src/certificate-store.ts'
import { certificateDirectory, configPath } from '../src/config.ts'
import { LogBuffer } from '../src/log-buffer.ts'
import { startServer } from '../src/server.ts'
import { emptyRepository } from './repository.ts'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

describe('Express development server', () => {
    const host = '127.0.0.1'
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let env: NodeJS.ProcessEnv
    let file: string
    let listener: Server | undefined

    beforeEach(() => {
        sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens server-'))
        env = {
            HOME: sandbox.path,
            USERPROFILE: sandbox.path,
            XDG_CONFIG_HOME: join(sandbox.path, 'xdg'),
            APPDATA: join(sandbox.path, 'Roaming')
        }
        file = configPath(process.platform, env, sandbox.path)
        mkdirSync(dirname(file), { recursive: true })
    })

    afterEach(async () => {
        await listener?.[Symbol.asyncDispose]()
        listener = undefined
        sandbox.remove()
    })

    // Ask the OS for a loopback port. Keep it open until the test needs to release it.
    const reservePort = async () => {
        listener = createServer().listen(0, host)
        await once(listener, 'listening')
        const { port } = listener.address() as AddressInfo
        writeFileSync(file, JSON.stringify({ host, port }))
        return port
    }

    const serveRepositories = async (tracked: string[]) => {
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        writeFileSync(file, JSON.stringify({ host, port, secure: false, tracked }))
        listener = await startServer(file)
        return `http://${host}:${port}/api/repositories`
    }

    const repositories = async (url: string) => {
        const response = await fetch(url)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        return (await response.json()) as { id: string; available: boolean }[]
    }

    const fileEndpoint = async (root: string) => {
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        return `${url}/${entry.id}/file`
    }

    test('keeps the private certificate directory out of every repository view', async () => {
        const root = emptyRepository(dirname(file))
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const base = `${url}/${entry.id}`
        // Provision after startup, as an upgrade could do while a server is already running.
        await initializeCertificates(file)
        const directory = join(root, 'certificates')
        const tree = await (await fetch(`${base}/tree`)).json()
        expect(tree.entries.map((item: { name: string }) => item.name)).toEqual(['config.json'])
        expect(await (await fetch(`${base}/status`)).text()).not.toContain('certificates/')
        expect((await fetch(`${base}/tree?path=certificates`)).status).toBe(403)
        for (const route of ['file', 'image', 'versions', 'diff']) {
            for (const name of ['ca.key', 'ca.crt', 'server.key', 'server.crt']) {
                const response = await fetch(`${base}/${route}?path=certificates%2F${name}`)
                expect(response.status).toBe(403)
                expect(await response.text()).not.toContain('PRIVATE KEY')
            }
        }
        linkSync(join(directory, 'ca.key'), join(root, 'alias'))
        for (const route of ['file', 'versions', 'diff']) {
            expect((await fetch(`${base}/${route}?path=alias`)).status).toBe(400)
        }
        mkdirSync(join(root, 'other', 'certificates'), { recursive: true })
        writeFileSync(join(root, 'other', 'certificates', 'notes'), 'ordinary content')
        expect((await fetch(`${base}/file?path=other/certificates/notes`)).status).toBe(200)
    })

    test('serves ignored images as bounded, sandboxed resources under the current root', async () => {
        const root = emptyRepository(join(sandbox.path, 'project'))
        mkdirSync(join(root, 'images'))
        writeFileSync(join(root, '.gitignore'), 'images/\n')
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>'
        writeFileSync(join(root, 'images', 'a #.svg'), svg)
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const endpoint = `${url}/${entry.id}/image?path=images%2Fa%20%23.svg`
        const response = await fetch(endpoint)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toContain('image/svg+xml')
        expect(response.headers.get('content-security-policy')).toContain(
            "sandbox; default-src 'none'"
        )
        expect(response.headers.get('content-disposition')).toBe('attachment')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.text()).toBe(svg)
        writeFileSync(file, '{}')
        expect((await fetch(endpoint)).status).toBe(404)
    })

    test('rejects unsafe, missing, mislabelled and oversized image references', async () => {
        const root = emptyRepository(join(sandbox.path, 'project'))
        const outside = join(sandbox.path, 'private')
        mkdirSync(outside)
        writeFileSync(join(outside, 'a.gif'), 'GIF89a')
        symlinkSync(outside, join(root, 'link'), 'junction')
        writeFileSync(join(root, 'fake.png'), '<html>not an image</html>')
        writeFileSync(join(root, 'huge.png'), Buffer.alloc(1024 * 1024 + 1))
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const image = (path: string) =>
            fetch(`${url}/${entry.id}/image?path=${encodeURIComponent(path)}`)
        for (const path of ['.git/HEAD', '../private/a.gif', 'link/a.gif', '/invalid', '']) {
            expect((await image(path)).status).toBe(400)
        }
        expect((await image('missing.gif')).status).toBe(404)
        expect((await image('fake.png')).status).toBe(415)
        expect((await image('huge.png')).status).toBe(413)
    })

    test('restricts comparisons to safe paths and fixed modes under a currently tracked ID', async () => {
        const root = emptyRepository(join(sandbox.path, 'diff project'))
        writeFileSync(join(root, 'a #.ts'), 'hello\n')
        writeFileSync(join(root, 'large'), 'a'.repeat(1024 * 1024 + 1))
        const outside = join(sandbox.path, 'outside')
        mkdirSync(outside)
        writeFileSync(join(outside, 'file'), 'private')
        symlinkSync(outside, join(root, 'link'), 'junction')
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const endpoint = `${url}/${entry.id}/diff`
        const requestUrl = `${endpoint}?path=a%20%23.ts`
        const response = await fetch(requestUrl)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({
            path: 'a #.ts',
            mode: 'working',
            state: 'text',
            before: null,
            after: 'hello\n',
            contentId: digest('hello\n'),
            modeChanged: false
        })
        expect(await (await fetch(`${requestUrl}&mode=staged`)).json()).toMatchObject({
            state: 'unchanged'
        })
        for (const query of [
            '',
            '?path=../outside/file',
            '?path=link/file',
            '?path=.git/HEAD',
            '?path=/etc/passwd',
            '?path=a&path=b',
            '?path=a&mode=HEAD~1',
            '?path=a&mode=staged&mode=working'
        ]) {
            expect((await fetch(`${endpoint}${query}`)).status).toBe(400)
        }
        expect((await fetch(`${endpoint}?path=large`)).status).toBe(413)
        expect((await fetch(`${endpoint}?path=gone`)).status).toBe(404)
        writeFileSync(file, '{}')
        expect((await fetch(requestUrl)).status).toBe(404)
    })

    const stageFixture = (root: string) => {
        const options = {
            cwd: root,
            env: {
                ...Object.fromEntries(
                    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
                ),
                HOME: sandbox.path,
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: devNull
            }
        }
        execFileSync('git', ['add', '-A', '--', '.'], options)
        return options
    }

    const commitFixture = (root: string) => {
        const options = stageFixture(root)
        execFileSync(
            'git',
            [
                '-c',
                'user.name=JanusLens',
                '-c',
                'user.email=test@example.invalid',
                'commit',
                '-m',
                'fixture'
            ],
            options
        )
        return readFileSync(join(root, '.git/refs/heads/main'), 'utf8').trim()
    }

    test('pairs exact unstaged moves and renames in status and both working comparisons', async () => {
        const root = emptyRepository(join(sandbox.path, 'moves'))
        const name = process.platform === 'win32' ? '雪 #.txt' : '雪 #\n.txt'
        const moves = [
            ['original.txt', name, 'unchanged\n'],
            ['blank', 'lib/blank', ''],
            ['old.bin', 'lib/new.bin', Buffer.from([0, 255, 1])]
        ] as const
        for (const [from, , content] of moves) writeFileSync(join(root, from), content)
        commitFixture(root)
        const index = readFileSync(join(root, '.git/index'))
        mkdirSync(join(root, 'lib'))
        for (const [from, to] of moves) renameSync(join(root, from), join(root, to))
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const base = `${url}/${entry.id}`
        const { files } = await (await fetch(`${base}/status`)).json()
        expect(files).toHaveLength(moves.length)
        for (const [originalPath, path, content] of moves) {
            expect(files).toContainEqual({
                originalPath,
                path,
                staged: null,
                unstaged: 'renamed',
                unchangedMove: true,
                untracked: false,
                conflicted: false
            })
            const diff = async (mode: string) =>
                (await fetch(`${base}/diff?${new URLSearchParams({ path, mode })}`)).json()
            for (const mode of ['working', 'unstaged'])
                expect(await diff(mode)).toEqual({
                    mode,
                    path,
                    originalPath,
                    state: 'metadata',
                    modeChanged: false,
                    ...(typeof content === 'string' && {
                        after: content,
                        contentId: digest(content)
                    })
                })
            expect(await diff('staged')).toEqual({ mode: 'staged', path, state: 'unchanged' })
        }
        // Windows keeps Git's index mode because it has no POSIX execute bit.
        const modeChanged = process.platform !== 'win32'
        if (modeChanged) chmodSync(join(root, 'lib/blank'), 0o755)
        const status = await (await fetch(`${base}/status`)).json()
        expect(status.files).toContainEqual(
            expect.objectContaining({
                path: 'lib/blank',
                originalPath: 'blank',
                unchangedMove: !modeChanged
            })
        )
        expect(await (await fetch(`${base}/diff?path=lib/blank`)).json()).toMatchObject({
            state: 'metadata',
            modeChanged,
            after: '',
            contentId: digest('')
        })
        expect(readFileSync(join(root, '.git/index'))).toEqual(index)
    })

    test('leaves ambiguous, edited, ignored, oversized and redirected moves unpaired', async () => {
        const root = emptyRepository(join(sandbox.path, 'ambiguous'))
        const put = (path: string, content: string) => writeFileSync(join(root, path), content)
        put('one', 'same')
        put('two', 'same')
        put('original', 'copied')
        put('edited', 'line\n')
        put('private', 'ignored')
        put('.gitignore', 'ignored\n')
        put('large', 'x'.repeat(1024 * 1024 + 1))
        put('old', 'linked')
        commitFixture(root)
        for (const path of ['one', 'two', 'original', 'edited', 'old']) unlinkSync(join(root, path))
        renameSync(join(root, 'private'), join(root, 'ignored'))
        renameSync(join(root, 'large'), join(root, 'big'))
        put('destination', 'same')
        put('copy1', 'copied')
        put('copy2', 'copied')
        put('different', 'line\r\n')
        const outside = join(sandbox.path, 'outside')
        writeFileSync(outside, 'linked')
        if (process.platform !== 'win32') symlinkSync(outside, join(root, 'link'))
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const endpoint = `${url}/${entry.id}`
        const { files } = await (await fetch(`${endpoint}/status`)).json()
        expect(
            files.filter((item: { unstaged: string }) => item.unstaged === 'deleted')
        ).toHaveLength(7)
        expect(files).not.toContainEqual(
            expect.objectContaining({ originalPath: expect.any(String) })
        )
        expect(await (await fetch(`${endpoint}/diff?path=copy1`)).json()).toMatchObject({
            before: null,
            after: 'copied'
        })
    })

    test('pages through current history and rejects stale cursors after a commit', async () => {
        const root = emptyRepository(join(sandbox.path, 'history project'))
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const endpoint = `${url}/${entry.id}/history`
        const read = async (query = '') => {
            const response = await fetch(endpoint + query)
            expect(response.status).toBe(200)
            expect(response.headers.get('cache-control')).toBe('no-store')
            return response.json()
        }
        expect(await read()).toEqual({ head: null, commits: [], nextCursor: null })
        const commit = (text: string) => {
            writeFileSync(join(root, 'tracked'), text)
            return commitFixture(root)
        }
        const first = commit('first')
        const second = commit('second')
        const third = commit('third')
        const page = await read('?limit=2')
        expect(page.head).toBe(third)
        expect(page.commits).toEqual(
            [third, second].map((hash, index) => ({
                hash,
                parents: [index === 0 ? second : first],
                author: 'JanusLens',
                date: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
                subject: 'fixture',
                message: 'fixture\n'
            }))
        )
        expect(page.nextCursor).toEqual(expect.any(String))
        const next = `?cursor=${encodeURIComponent(page.nextCursor)}&limit=1`
        expect(await read(next)).toMatchObject({
            head: third,
            commits: [{ hash: first, parents: [] }],
            nextCursor: null
        })
        const latest = commit('fourth')
        const stale = await fetch(endpoint + next)
        expect(stale.status).toBe(409)
        expect(await stale.json()).toMatchObject({ error: expect.stringContaining('HEAD changed') })
        expect(await read()).toMatchObject({
            head: latest,
            commits: [latest, third, second, first].map((hash) => ({ hash })),
            nextCursor: null
        })
        writeFileSync(file, '{}')
        expect((await fetch(endpoint)).status).toBe(404)
    })

    test('rejects invalid history parameters, arbitrary revisions and unavailable roots', async () => {
        const root = emptyRepository(join(sandbox.path, 'repository'))
        const url = await serveRepositories([root, join(sandbox.path, 'missing')])
        const [entry, missing] = await repositories(url)
        const endpoint = `${url}/${entry.id}/history`
        for (const query of [
            'limit=',
            'limit=0',
            'limit=101',
            'limit=-1',
            'limit=1.5',
            'limit=1&limit=2',
            'cursor=',
            'cursor=--all',
            'cursor=HEAD:1',
            'cursor=abc:1',
            `cursor=${'a'.repeat(40)}:0`,
            `cursor=${'a'.repeat(64)}:9999999999`,
            'cursor=x&cursor=y',
            'revision=HEAD~1',
            'path=../other'
        ]) {
            expect((await fetch(`${endpoint}?${query}`)).status).toBe(400)
        }
        expect((await fetch(`${url}/unknown/history`)).status).toBe(404)
        expect((await fetch(`${url}/${missing.id}/history`)).status).toBe(409)
        writeFileSync(join(root, '.git/config'), 'invalid private config')
        const failure = await fetch(endpoint)
        expect(failure.status).toBe(500)
        expect(await failure.json()).toEqual({
            error: 'Git history failed. Check the working tree and server permissions.'
        })
    })

    test('compares a genuine first commit against an empty tree', async () => {
        const root = emptyRepository(join(sandbox.path, 'first commit'))
        writeFileSync(join(root, 'empty'), '')
        writeFileSync(join(root, 'lines'), 'one\ntwo\n')
        writeFileSync(join(root, 'picture'), '\0image')
        commitFixture(root)
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const history = `${url}/${entry.id}/history`
        const { head } = await (await fetch(history)).json()
        const response = await fetch(`${history}/${head}/files`)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            hash: head,
            parent: null,
            files: [
                { path: 'empty', change: 'added', additions: 0, deletions: 0 },
                { path: 'lines', change: 'added', additions: 2, deletions: 0 },
                { path: 'picture', change: 'added', additions: null, deletions: null }
            ]
        })
    })

    test('lists just the selected commit with rename paths, counts and binary changes', async () => {
        const root = emptyRepository(join(sandbox.path, 'file list'))
        const put = (name: string, text: string) => writeFileSync(join(root, name), text)
        const originalPath = process.platform === 'win32' ? 'old name' : ' old\nname'
        const path = process.platform === 'win32' ? '-new 雪' : '-new\t雪'
        put(originalPath, 'one\ntwo\nthree\n')
        put('deleted', 'delete\nme\n')
        put('modified', 'before\n')
        put('binary', '\0before')
        commitFixture(root)
        renameSync(join(root, originalPath), join(root, path))
        put(path, 'one\ntwo\nfour\n')
        unlinkSync(join(root, 'deleted'))
        put('empty', '')
        put('modified', 'after\nmore\n')
        put('binary', '\0after')
        commitFixture(root)
        put('later', 'later commit\n')
        commitFixture(root)
        put('modified', 'working copy\n')

        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const history = `${url}/${entry.id}/history`
        const { commits } = await (await fetch(history)).json()
        const response = await fetch(`${history}/${commits[1].hash}/files`)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        const result = await response.json()
        expect(result.hash).toBe(commits[1].hash)
        expect(result.parent).toBe(commits[2].hash)
        expect(result.files).toHaveLength(5)
        expect(result.files).toEqual(
            expect.arrayContaining([
                { path, originalPath, change: 'renamed', additions: 1, deletions: 1 },
                { path: 'deleted', change: 'deleted', additions: 0, deletions: 2 },
                { path: 'empty', change: 'added', additions: 0, deletions: 0 },
                { path: 'modified', change: 'modified', additions: 2, deletions: 1 },
                { path: 'binary', change: 'modified', additions: null, deletions: null }
            ])
        )
    })

    test('lists net changes between two commits in either direction', async () => {
        const root = emptyRepository(join(sandbox.path, 'net'))
        const put = (name: string, text: string) => writeFileSync(join(root, name), text)
        put('old', 'original\n')
        put('restored', 'same')
        const first = commitFixture(root)
        renameSync(join(root, 'old'), join(root, 'new name'))
        put('restored', 'temporary')
        put('added', 'one\n')
        commitFixture(root)
        put('restored', 'same')
        put('added', 'one\ntwo\n')
        const last = commitFixture(root)
        put('added', 'working copy')
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const files = async (base: string, target: string) => {
            const response = await fetch(`${url}/${entry.id}/history/${target}/files?base=${base}`)
            expect(response.status).toBe(200)
            return response.json()
        }
        expect(await files(first, last)).toEqual({
            hash: last,
            base: first,
            files: [
                { path: 'added', change: 'added', additions: 2, deletions: 0 },
                {
                    path: 'new name',
                    originalPath: 'old',
                    change: 'renamed',
                    additions: 0,
                    deletions: 0
                }
            ]
        })
        expect(await files(last, first)).toEqual({
            hash: first,
            base: last,
            files: [
                { path: 'added', change: 'deleted', additions: 0, deletions: 2 },
                {
                    path: 'old',
                    originalPath: 'new name',
                    change: 'renamed',
                    additions: 0,
                    deletions: 0
                }
            ]
        })
        expect(await files(first, first)).toEqual({ hash: first, base: first, files: [] })
    })

    test('compares latest, selected and explicit commits in the requested direction', async () => {
        const root = emptyRepository(join(sandbox.path, 'versions'))
        const path = process.platform === 'win32' ? '-雪 #.ts' : ':(glob)\t雪\n*.ts'
        const commit = (text: string) => {
            writeFileSync(join(root, path), text)
            return commitFixture(root)
        }
        const firstText = '\ufefffirst\r\n'
        const first = commit(firstText)
        const second = commit('second')
        const third = commit('third\n')
        writeFileSync(join(root, path), 'unseen')
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const diff = async (target: string, base?: string) => {
            const query = new URLSearchParams({ path })
            if (base) query.set('base', base)
            const response = await fetch(`${url}/${entry.id}/history/${target}/diff?${query}`)
            expect(response.status).toBe(200)
            expect(response.headers.get('cache-control')).toBe('no-store')
            expect(response.headers.get('x-content-type-options')).toBe('nosniff')
            expect(response.headers.get('content-security-policy')).toContain('sandbox')
            return response.json()
        }
        expect(await diff('latest')).toMatchObject({
            mode: 'history',
            target: third,
            base: second,
            path,
            state: 'text',
            before: 'second',
            after: 'third\n',
            contentId: digest('third\n')
        })
        expect(await diff(first)).toMatchObject({
            target: first,
            base: null,
            change: 'added',
            before: null,
            after: firstText
        })
        expect(await diff(second)).toMatchObject({
            target: second,
            base: first,
            before: firstText,
            after: 'second'
        })
        expect(await diff(third, first)).toMatchObject({
            target: third,
            base: first,
            before: firstText,
            after: 'third\n'
        })
        expect(await diff(first, third)).toMatchObject({
            target: first,
            base: third,
            before: 'third\n',
            after: firstText
        })
        expect(await diff(second, second)).toMatchObject({ state: 'unchanged' })
    })

    test('distinguishes historical renames, deletions, empty files and binary data', async () => {
        const root = emptyRepository(join(sandbox.path, 'changes'))
        const put = (path: string, text: string) => writeFileSync(join(root, path), text)
        const before = 'one\ntwo\nthree\n'
        put('old', before)
        put('moved', 'identical')
        put('gone', 'removed\n')
        put('clean', 'clean')
        commitFixture(root)
        renameSync(join(root, 'old'), join(root, 'new name'))
        put('new name', `${before}extra\n`)
        renameSync(join(root, 'moved'), join(root, 'same'))
        unlinkSync(join(root, 'gone'))
        put('empty', '')
        put('binary', '\0image')
        commitFixture(root)
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const read = async (path: string) => {
            const response = await fetch(
                `${url}/${entry.id}/history/latest/diff?path=${encodeURIComponent(path)}`
            )
            expect(response.status).toBe(200)
            return response.json()
        }
        expect(await read('new name')).toMatchObject({
            change: 'renamed',
            originalPath: 'old',
            before,
            after: `${before}extra\n`
        })
        expect(await read('same')).toMatchObject({ state: 'metadata', originalPath: 'moved' })
        expect(await read('gone')).toMatchObject({
            change: 'deleted',
            before: 'removed\n',
            after: null,
            contentId: null
        })
        expect(await read('empty')).toMatchObject({ before: null, after: '' })
        expect(await read('clean')).toMatchObject({ state: 'unchanged' })
        const binary = await read('binary')
        expect(binary.state).toBe('binary')
        expect(binary).not.toHaveProperty('after')
        expect(binary).not.toHaveProperty('before')
    })

    test('enforces the size and private key limits on both historical versions', async () => {
        const root = emptyRepository(join(sandbox.path, 'limits'))
        writeFileSync(join(root, 'large'), 'x'.repeat(1024 * 1024 + 1))
        writeFileSync(
            join(root, 'key'),
            '-----BEGIN PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----\n'
        )
        const first = commitFixture(root)
        writeFileSync(join(root, 'large'), 'small')
        writeFileSync(join(root, 'key'), 'removed')
        const second = commitFixture(root)
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        for (const target of [first, second]) {
            const endpoint = `${url}/${entry.id}/history/${target}/diff?path=`
            expect((await fetch(`${endpoint}large`)).status).toBe(413)
            const key = await fetch(`${endpoint}key`)
            expect(key.status).toBe(400)
            expect(await key.text()).not.toContain('PRIVATE KEY')
        }
    })

    test('excludes the certificate directory before pairing unstaged moves', async () => {
        const root = emptyRepository(dirname(file))
        const store = join(root, 'certificates')
        mkdirSync(store)
        writeFileSync(join(store, 'protected'), 'first')
        writeFileSync(join(root, 'visible'), 'second')
        commitFixture(root)
        renameSync(join(store, 'protected'), join(root, 'outgoing'))
        renameSync(join(root, 'visible'), join(store, 'incoming'))
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const base = `${url}/${entry.id}`
        const status = await (await fetch(`${base}/status`)).json()
        expect(JSON.stringify(status)).not.toContain('certificates/')
        expect(status.files).toContainEqual(
            expect.objectContaining({ path: 'visible', unstaged: 'deleted' })
        )
        expect(status.files).toContainEqual(
            expect.objectContaining({ path: 'outgoing', untracked: true })
        )
        expect(await (await fetch(`${base}/diff?path=outgoing`)).json()).toMatchObject({
            before: null,
            after: 'first'
        })
    })

    test('hides both sides of historical renames across the certificate boundary', async () => {
        const root = emptyRepository(dirname(file))
        const store = join(root, 'certificates')
        mkdirSync(store)
        writeFileSync(join(store, 'private'), 'private fixture')
        writeFileSync(join(root, 'incoming'), 'another fixture')
        commitFixture(root)
        renameSync(join(store, 'private'), join(root, 'outgoing'))
        renameSync(join(root, 'incoming'), join(store, 'hidden'))
        writeFileSync(join(root, 'visible'), 'ordinary file')
        commitFixture(root)
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const history = `${url}/${entry.id}/history`
        const { head } = await (await fetch(history)).json()
        const response = await fetch(`${history}/${head}/files`)
        expect(response.status).toBe(200)
        expect((await response.json()).files).toEqual([
            { path: 'visible', change: 'added', additions: 1, deletions: 0 }
        ])
        for (const path of ['outgoing', 'certificates/hidden']) {
            expect((await fetch(`${history}/${head}/diff?path=${path}`)).status).toBe(403)
        }
    })

    test('rejects revision expressions and commits outside the configured history', async () => {
        const root = emptyRepository(join(sandbox.path, 'allowed'))
        const other = emptyRepository(join(sandbox.path, 'other'))
        writeFileSync(join(other, 'other'), 'private\n')
        commitFixture(other)
        const hash = readFileSync(join(other, '.git/refs/heads/main'), 'utf8').trim()
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const history = `${url}/${entry.id}/history`
        const endpoint = `${history}/${hash}/files`
        const diff = `${history}/latest/diff`
        expect((await fetch(`${diff}?path=working`)).status).toBe(404)
        expect((await fetch(endpoint)).status).toBe(404)
        writeFileSync(join(root, 'working'), 'here\n')
        const current = commitFixture(root)
        const files = `${history}/${current}/files`
        expect((await fetch(`${files}?base=${hash}`)).status).toBe(404)
        expect((await fetch(`${files}?base=${current}&base=${current}`)).status).toBe(400)
        expect((await fetch(endpoint)).status).toBe(404)
        expect((await fetch(`${diff}?path=missing`)).status).toBe(404)
        expect((await fetch(`${diff}?path=working&base=${hash}`)).status).toBe(404)
        expect((await fetch(`${history}/${hash}/diff?path=working`)).status).toBe(404)
        for (const revision of ['HEAD', 'HEAD~1', '--all', hash.slice(0, 7), `${hash}^`]) {
            expect((await fetch(`${files}?base=${revision}`)).status).toBe(400)
            expect((await fetch(`${history}/${revision}/files`)).status).toBe(400)
            expect((await fetch(`${history}/${revision}/diff?path=working`)).status).toBe(400)
            expect((await fetch(`${diff}?path=working&base=${revision}`)).status).toBe(400)
        }
        for (const query of [
            '',
            'path=../other',
            'path=.git/HEAD',
            'path=/etc/passwd',
            'path=a&path=b',
            'path=a&base=&base=',
            'path=a&originalPath=b'
        ]) {
            expect((await fetch(`${diff}?${query}`)).status).toBe(400)
        }
        expect((await fetch(`${endpoint}?revision=HEAD`)).status).toBe(400)
        writeFileSync(file, '{}')
        expect((await fetch(endpoint)).status).toBe(404)
        expect((await fetch(`${diff}?path=working`)).status).toBe(404)
    })

    test('reports bounded working and HEAD identifiers for literal paths without accepting revisions', async () => {
        const root = emptyRepository(join(sandbox.path, 'versions'))
        const path = process.platform === 'win32' ? 'x #.ts' : ':(glob)file\n*.ts'
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const endpoint = `${url}/${entry.id}/versions?path=`
        const read = async (name: string, head = true) => {
            const response = await fetch(
                `${endpoint}${encodeURIComponent(name)}${head ? '&head=1' : ''}`
            )
            expect(response.status).toBe(200)
            return response.json()
        }
        const put = (name: string, text: string) => writeFileSync(join(root, name), text)
        put(path, 'A')
        put('.gitignore', 'private\n')
        put('private', 'secret')
        put('large', 'x'.repeat(1024 * 1024 + 1))
        expect(await read(path)).toEqual({ path, working: digest('A') })
        commitFixture(root)
        put(path, 'B')
        const first = await read(path)
        expect(first).toEqual({
            path,
            head: expect.any(String),
            working: digest('B'),
            committed: digest('A')
        })
        expect(await read(path, false)).toEqual({ path, working: digest('B') })
        expect(await read('large')).toEqual({ path: 'large', head: first.head })
        expect(await read('private')).toEqual({
            path: 'private',
            working: digest('secret'),
            head: first.head,
            committed: null
        })
        put('extra', '')
        expect(await read('extra')).toMatchObject({ working: digest(''), committed: null })
        commitFixture(root)
        put(path, 'C')
        const next = await read(path)
        expect(next).toMatchObject({ working: digest('C'), committed: digest('B') })
        expect(next.head).not.toBe(first.head)
        expect(await read('absent')).toMatchObject({ working: null, committed: null })
        symlinkSync(sandbox.path, join(root, 'link'), 'junction')
        for (const invalid of ['link/private', '../file', '.git/HEAD', '/absolute', '']) {
            expect((await fetch(`${endpoint}${encodeURIComponent(invalid)}&head=1`)).status).toBe(
                400
            )
        }
    })

    // Wait for an explicit result. Chromium virtual time can expire before IndexedDB opens.
    const chromium = process.env.JANUSLENS_CHROMIUM
    if (chromium) {
        const runBrowser = async (base: string, script: string, flags: string[] = []) => {
            const app = listener!
                .listeners('request')
                .find((handler) => 'get' in handler) as Express
            const result = Promise.withResolvers<string>()
            app.get('/result', (request, response) => {
                response.end()
                result.resolve(String(request.query.value))
            })
            app.get('/test', (_request, response) =>
                response.send(`
                <iframe src="/" width="1024"></iframe>
                <script>
                const finish = value => fetch('/result?value=' + encodeURIComponent(value))
                window.onerror = message => finish(message)
                window.onunhandledrejection = event => finish(event.reason)
                ${script}
                </script>`)
            )
            const browser = spawn(
                chromium,
                [
                    '--headless',
                    '--disable-background-networking',
                    '--no-first-run',
                    ...flags,
                    `--user-data-dir=${join(sandbox.path, 'browser')}`,
                    `${base}/test`
                ],
                { stdio: 'ignore' }
            )
            const closed = once(browser, 'close')
            const timer = setTimeout(
                () => result.reject(new Error('Browser did not finish')),
                10000
            )
            try {
                expect(await Promise.race([result.promise, closed])).toBe('passed')
            } finally {
                clearTimeout(timer)
                browser.kill()
                await closed
            }
        }
        test('keeps only the offline screen and reconnects to the live HTTPS workspace', async () => {
            const port = await reservePort()
            await listener?.[Symbol.asyncDispose]()
            listener = await startServer(file)
            // Drop only the test navigation. Keep the real status and recovery routes online.
            listener.prependListener('request', (request) => {
                if (request.url === '/?offline') request.socket.destroy()
            })
            // Pin this fixture's ephemeral public key in the disposable browser profile.
            const cert = new X509Certificate(
                readFileSync(join(certificateDirectory(file), 'server.crt'))
            )
            const key = cert.publicKey.export({ format: 'der', type: 'spki' })
            const pin = createHash('sha256').update(key).digest('base64')
            await runBrowser(
                `https://${host}:${port}`,
                `
                const frame = document.querySelector('iframe')
                const find = selector => frame.contentDocument?.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await navigator.serviceWorker.ready
                    await wait(() => frames[0].navigator.serviceWorker.controller)
                    frame.src = '/?offline'
                    await wait(() => find('#address')?.textContent === location.origin)
                    if (!find('header svg') || !find('h2').textContent.includes('Server unavailable'))
                        throw Error('Incomplete fallback')
                    find('button').click()
                    await wait(() => find('#connection')?.textContent === 'Connected')
                    await fetch('/api/repositories')
                    const paths = []
                    for (const name of await caches.keys()) {
                        const cache = await caches.open(name)
                        for (const request of await cache.keys()) paths.push(new URL(request.url).pathname)
                    }
                    if (paths.join() !== '/offline.html') throw Error('Unexpected cache: ' + paths)
                    finish('passed')
                }
                run()
                `,
                [`--ignore-certificate-errors-spki-list=${pin}`]
            )
        }, 15000)

        test('keeps the filename and review controls visible while moving tools into drawers', async () => {
            const root = emptyRepository(join(sandbox.path, 'workspace'))
            const other = emptyRepository(join(sandbox.path, 'other'))
            const directory = 'a long directory name '.repeat(4).trim()
            mkdirSync(join(root, directory))
            writeFileSync(join(root, directory, 'sample.ts'), 'const sample = true')
            const base = new URL(await serveRepositories([root, other])).origin
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 320
                frame.height = 640
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#files [data-file]') && find('#sidebar').inert)
                    if (find('header h1').textContent !== 'workspace' ||
                        find('#header-branch').textContent !== 'main · No commits yet' ||
                        frame.contentDocument.title !== 'workspace — JanusLens')
                        throw Error('Incorrect repository header or title')
                    find('#toggle').click()
                    if (!find('#sidebar-branch').offsetWidth || find('#sidebar-branch').textContent !== 'main')
                        throw Error('Missing sidebar branch')
                    find('#changes-mode').click()
                    find('#files [data-file]').click()
                    const trail = find('#breadcrumb')
                    await wait(() => find('#code .line') && trail.scrollLeft > 0)
                    if (frame.contentDocument.title !== 'sample.ts — workspace — JanusLens')
                        throw Error('Incorrect file title')
                    if (find('#code').style.fontSize !== '14px') throw Error('Unexpected default code size')
                    if (!find('#sidebar').inert || !find('#file-navigation').hidden ||
                        trail.textContent.trim() !== '${directory}/sample.ts' ||
                        trail.scrollWidth - trail.clientWidth - trail.scrollLeft > 1 ||
                        !find('#mark-reviewed').offsetWidth || find('main').scrollWidth > 320)
                        throw Error('Narrow file header')
                    find('#more').click()
                    if (!find('#larger').offsetWidth) throw Error('Missing overflow controls')
                    find('#larger').click()
                    find('#more').click()
                    find('#gear').click()
                    if (!find('#settings').open || find('#settings-size').textContent !== '15' ||
                        !find('#refresh').offsetWidth) throw Error('Missing settings')
                    find('#refresh').click()
                    await wait(() => !find('#settings').open && find('#code .line'))
                    find('#view-diff').click()
                    await wait(() => find('#diff .addition'))
                    const modes = find('#comparison-options')
                    find('#comparison').click()
                    await wait(() => modes.matches(':popover-open'))
                    if (!find('#checkpoint-option').hidden || modes.scrollWidth > modes.clientWidth ||
                        modes.getBoundingClientRect().right > 320) throw Error('Narrow comparison menu')
                    modes.querySelector('[value="staged"]').click()
                    await wait(() => find('#file-message').textContent.includes('No changes'))
                    if (find('#comparison-name').textContent !== 'Staged' || modes.matches(':popover-open'))
                        throw Error('Incorrect staged selection')
                    find('#comparison').click()
                    modes.querySelector('[value="unstaged"]').click()
                    await wait(() => find('#diff .addition') && find('#comparison-name').textContent === 'Unstaged')
                    find('#view-source').click()
                    await wait(() => find('#code .line'))
                    frame.width = 1280
                    await wait(() => find('#more').hidden && find('#copy').offsetWidth)
                    if (find('#code').style.fontSize !== '15px') throw Error('Lost code size')
                    for (let i = 0; i < 6; i++) find('#smaller').click()
                    find('#gear').click()
                    find('#settings-smaller').click()
                    if (find('#code').style.fontSize !== '8px' || find('#diff').style.fontSize !== '8px' ||
                        !find('#smaller').disabled || !find('#settings-smaller').disabled ||
                        localStorage['januslens.fontSize'] !== '8') throw Error('Incorrect minimum code size')
                    const picker = find('#repositories')
                    picker.click()
                    const list = find('#repository-options')
                    await wait(() => list.matches(':popover-open') && list.contains(frame.contentDocument.activeElement))
                    if (list.querySelector('[aria-selected="true"] strong').textContent !== 'workspace' ||
                        !list.querySelector('small').textContent.endsWith('workspace'))
                        throw Error('Incorrect repository details')
                    list.querySelector('button:last-child strong').click()
                    await wait(() => find('#sidebar-name').textContent === 'other')
                    if (find('header h1').textContent !== 'other' ||
                        frame.contentDocument.title !== 'other — JanusLens')
                        throw Error('Stale title after repository switch')
                    if (find('#settings').open) throw Error('Settings stayed open')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('updates read-only server information and restart indicators without disturbing the workspace', async () => {
            const root = emptyRepository(join(sandbox.path, 'workspace'))
            writeFileSync(join(root, 'sample.ts'), 'const sample = true')
            const base = new URL(await serveRepositories([root])).origin
            const original = readFileSync(file, 'utf8')
            const app = listener!.listeners('request')[0] as Express
            app.get('/edit/:change', (request, response) => {
                const { change } = request.params
                const saved = JSON.parse(original)
                if (change === 'listener') {
                    saved.host = 'localhost'
                    saved.port = 9000
                    saved.secure = true
                }
                if (change === 'tracking') saved.tracked.push(join(sandbox.path, 'unavailable'))
                writeFileSync(file, change === 'invalid' ? '{' : JSON.stringify(saved))
                response.end()
            })
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 320
                frame.height = 640
                const find = id => frame.contentDocument.getElementById(id)
                const wait = async ready => {
                    const start = performance.now()
                    while (!ready()) {
                        if (performance.now() - start > 4000) throw Error('Timed out waiting for ' + ready)
                        await new Promise(resolve => setTimeout(resolve, 25))
                    }
                }
                const run = async () => {
                    await wait(() => find('connection')?.textContent === 'Connected' && find('files').querySelector('button'))
                    find('toggle').click()
                    find('changes-mode').click()
                    find('files').querySelector('button').click()
                    await wait(() => find('code').querySelector('.line'))
                    const line = find('code').querySelector('.line')
                    const selected = find('repositories').value
                    find('gear').click()
                    find('settings-larger').click()
                    const trigger = find('open-server-info')
                    const info = find('server-info')
                    const indicator = find('restart-indicator')
                    const back = () => {
                        if (info.open || !find('settings').open || frame.contentDocument.activeElement !== trigger)
                            throw Error('Did not return to Settings')
                    }
                    await fetch('/edit/listener')
                    await wait(() => !indicator.hidden)
                    trigger.click()
                    await wait(() => !find('server-details').hidden)
                    if (!info.open || info.querySelector('input,select,button:not(.icon)') ||
                        find('info-version').textContent !== 'v${metadata.version}' ||
                        find('server-connection').textContent !== 'Connected' ||
                        !find('server-uptime').textContent.endsWith('s') ||
                        find('server-count').textContent !== '1' || !find('server-override').hidden ||
                        find('active-host').textContent !== '${host}' || find('saved-host').textContent !== 'localhost' ||
                        find('active-port').textContent !== location.port || find('saved-port').textContent !== '9000' ||
                        find('active-secure').textContent !== 'HTTP' || find('saved-secure').textContent !== 'HTTPS' ||
                        find('restart-needed').hidden || info.querySelectorAll('.pending').length !== 3)
                        throw Error('Incorrect server information')
                    for (const width of [280, 320, 390, 1280]) {
                        frame.width = width
                        await wait(() => frames[0].innerWidth === width)
                        if (info.scrollWidth > info.clientWidth || trigger.scrollWidth > trigger.clientWidth)
                            throw Error('Overflow at ' + width)
                    }
                    await fetch('/edit/tracking')
                    await wait(() => find('server-count').textContent === '2')
                    if (!indicator.hidden || !find('restart-needed').hidden || info.querySelector('.pending'))
                        throw Error('Tracking should not require restart')
                    await fetch('/edit/invalid')
                    await wait(() => !find('server-error').hidden)
                    if (find('active-port').textContent !== location.port || find('saved-port').textContent !== '—' ||
                        find('server-count').textContent !== '—' || !indicator.hidden)
                        throw Error('Incorrect unavailable settings')
                    frames[0].dispatchEvent(new Event('pagehide'))
                    if (find('server-connection').textContent !== 'Disconnected') throw Error('Stale connection')
                    await fetch('/edit/restore')
                    frames[0].dispatchEvent(new Event('pageshow'))
                    await wait(() => find('server-connection').textContent === 'Connected' &&
                        find('server-error').hidden && find('server-count').textContent === '1')
                    find('close-server-info').click()
                    back()
                    trigger.click()
                    info.click()
                    back()
                    trigger.click()
                    info.requestClose()
                    back()
                    if (find('repositories').value !== selected || find('code').querySelector('.line') !== line ||
                        localStorage['januslens.fontSize'] !== '15') throw Error('Changed workspace')
                    finish('passed')
                }
                run()
                `
            )
        }, 15000)

        test('ticks uptime locally, pauses offline and resyncs after a server restart', async () => {
            const base = new URL(await serveRepositories([])).origin
            await runBrowser(
                base,
                `
                const frame = frames[0]
                const find = id => frame.document.getElementById(id)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('connection')?.textContent === 'Connected')
                    const request = frame.fetch.bind(frame)
                    let seconds = 59
                    let reads = 0
                    frame.fetch = async (url, options) => {
                        if (url !== '/api/status') return request(url, options)
                        reads++
                        const status = await (await request(url, options)).json()
                        return Response.json({...status, uptime: seconds})
                    }
                    find('gear').click()
                    find('open-server-info').click()
                    const uptime = find('server-uptime')
                    await wait(() => uptime.textContent === '59s')
                    const initialReads = reads
                    await wait(() => uptime.textContent === '1m 0s')
                    if (reads !== initialReads) throw Error('Uptime polled the server')
                    const checkPaused = async () => {
                        const last = uptime.textContent
                        await new Promise(resolve => setTimeout(resolve, 1100))
                        if (uptime.textContent !== last) throw Error('Uptime kept ticking')
                    }
                    frame.dispatchEvent(new Event('pagehide'))
                    await checkPaused()
                    seconds = 2
                    frame.dispatchEvent(new Event('pageshow'))
                    await wait(() => uptime.textContent === '2s')
                    await wait(() => uptime.textContent === '3s')
                    find('close-server-info').click()
                    await checkPaused()
                    finish('passed')
                }
                run()
                `
            )
        }, 15000)

        test('shows a temporary HTTP override with no repositories and ignores superseded settings', async () => {
            const port = await reservePort()
            await listener?.[Symbol.asyncDispose]()
            listener = await startServer(file, { secure: false })
            await runBrowser(
                `http://${host}:${port}`,
                `
                const frame = frames[0]
                const find = id => frame.document.getElementById(id)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('connection')?.textContent === 'Connected')
                    const request = frame.fetch.bind(frame)
                    let release
                    frame.fetch = async (url, options) => {
                        if (url === '/api/config' && !release)
                            return new Promise(resolve => { release = () => resolve(Response.error()) })
                        return request(url, options)
                    }
                    find('gear').click()
                    await wait(() => !find('restart-indicator').hidden)
                    if (release) throw Error('Read full configuration before opening dialog')
                    find('open-server-info').click()
                    await wait(() => release)
                    find('close-server-info').click()
                    find('open-server-info').click()
                    await wait(() => !find('server-details').hidden)
                    release()
                    await new Promise(resolve => setTimeout(resolve, 50))
                    if (find('server-override').hidden || find('restart-needed').hidden ||
                        find('server-count').textContent !== '0' || !find('server-error').hidden ||
                        find('server-info').querySelector('.pending')?.id !== 'saved-secure')
                        throw Error('Lost temporary override or showed obsolete response')
                    finish('passed')
                }
                run()
                `
            )
        }, 15000)

        test('steps through Changes in Source, Rendered and Diff without wrapping or reopening the drawer', async () => {
            const root = emptyRepository(join(sandbox.path, 'navigation'))
            writeFileSync(join(root, 'a.ts'), 'const first = 1')
            writeFileSync(join(root, 'b notes.md'), '# Second')
            writeFileSync(join(root, 'c.md'), '# Third')
            writeFileSync(join(root, 'd.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
            const base = new URL(await serveRepositories([root])).origin
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 390
                frame.height = 640
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#files li') && find('#sidebar').inert)
                    find('#toggle').click()
                    find('#changes-mode').click()
                    find('#files button').click()
                    await wait(() => find('#code .line'))
                    const previous = find('#previous-file')
                    const next = find('#next-file')
                    if (!previous.disabled || next.disabled || !next.offsetWidth)
                        throw Error('Incorrect first file controls')
                    next.click()
                    await wait(() => find('#markdown h1')?.textContent === 'Second')
                    if (!find('#sidebar').inert || previous.disabled || next.disabled ||
                        find('#files [aria-current="true"]').dataset.file !== 'b notes.md')
                        throw Error('Lost selection or reopened drawer')
                    for (const width of [280, 320, 337, 390, 401, 480, 768, 1280]) {
                        frame.width = width
                        await wait(() => frames[0].innerWidth === width && find('#more').hidden === (width === 1280))
                        const tools = find('#tools')
                        if (tools.scrollWidth > tools.clientWidth || !find('#mark-reviewed').offsetWidth ||
                            !previous.offsetWidth || !next.offsetWidth)
                            throw Error('Toolbar does not fit at ' + width)
                    }
                    find('#view-source').click()
                    next.click()
                    await wait(() => find('#code').textContent.includes('Third'))
                    find('#view-diff').click()
                    await wait(() => find('#diff .addition'))
                    find('#comparison').click()
                    find('#comparison-options [value="unstaged"]').click()
                    await wait(() => find('#diff .addition'))
                    next.click()
                    await wait(() => find('#diff').textContent.includes('<svg'))
                    if (!next.disabled || previous.disabled || find('#comparison').value !== 'unstaged')
                        throw Error('Lost comparison or wrapped past the last file')
                    previous.click()
                    previous.click()
                    await wait(() => find('#diff').textContent.includes('Second'))
                    if (find('#file-name').textContent !== 'b notes.md' ||
                        find('#comparison').value !== 'unstaged' || find('#sidebar').inert ||
                        find('#review-status').dataset.review !== 'Unreviewed')
                        throw Error('Incorrect file after rapid navigation')
                    finish('passed')
                }
                run()
            `,
                ['--touch-events=enabled']
            )
        }, 15000)

        test('visits a staged deletion and its untracked replacement as one navigation stop', async () => {
            const root = emptyRepository(join(sandbox.path, 'recreated'))
            writeFileSync(join(root, 'a.ts'), 'original')
            commitFixture(root)
            unlinkSync(join(root, 'a.ts'))
            stageFixture(root)
            writeFileSync(join(root, 'a.ts'), 'replacement')
            writeFileSync(join(root, 'b.ts'), 'second')
            const base = new URL(await serveRepositories([root])).origin
            await runBrowser(
                base,
                `
                const find = selector => frames[0].document.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#files button'))
                    find('#changes-mode').click()
                    find('#files [data-file="a.ts"]').click()
                    await wait(() => find('#code').textContent.includes('replacement'))
                    const previous = find('#previous-file')
                    const next = find('#next-file')
                    if (!previous.disabled || next.value !== 'b.ts')
                        throw Error('Recreated file points back to itself')
                    next.click()
                    await wait(() => find('#code').textContent.includes('second'))
                    if (!next.disabled || previous.value !== 'a.ts')
                        throw Error('Incorrect last file after a replacement')
                    previous.click()
                    await wait(() => find('#code').textContent.includes('replacement'))
                    if (!previous.disabled || next.value !== 'b.ts')
                        throw Error('Incorrect reverse navigation')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('skips reviewed files in both directions and restores navigation when a file changes', async () => {
            const root = emptyRepository(join(sandbox.path, 'reviewed changes'))
            writeFileSync(join(root, 'old.ts'), 'unchanged')
            commitFixture(root)
            renameSync(join(root, 'old.ts'), join(root, 'moved.ts'))
            for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts'])
                writeFileSync(join(root, name), name)
            const base = new URL(await serveRepositories([root])).origin
            const app = listener!.listeners('request')[0] as Express
            app.get('/edit-reviewed', (_request, response) => {
                writeFileSync(join(root, 'b.ts'), 'edited')
                response.end()
            })
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 390
                frame.height = 640
                const find = selector => frames[0].document.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#files button') && find('#sidebar').inert &&
                        find('#connection').textContent === 'Connected')
                    find('#toggle').click()
                    find('#changes-mode').click()
                    const filter = find('#hide-reviewed')
                    const mark = find('#mark-reviewed')
                    const previous = find('#previous-file')
                    const next = find('#next-file')
                    const review = async name => {
                        if (find('#file-name').textContent !== name) throw Error('Expected ' + name)
                        await wait(() => !mark.disabled && find('#code .line'))
                        const line = find('#code .line')
                        mark.click()
                        await wait(() => find('#review-status').dataset.review === 'Reviewed')
                        if (line !== find('#code .line')) throw Error('Review advanced the document')
                    }
                    find('#hide-moves').click()
                    filter.click()
                    find('#files [data-file="b.ts"]').click()
                    await review('b.ts')
                    if (previous.disabled || next.disabled) throw Error('Lost neighbors of hidden file')
                    next.click()
                    await review('c.ts')
                    previous.click()
                    await review('a.ts')
                    if (!previous.disabled || next.disabled) throw Error('Wrong boundary after review')
                    next.click()
                    await review('d.ts')
                    const line = find('#code .line')
                    if (previous.offsetWidth || next.offsetWidth) throw Error('Arrows on an empty list')
                    frame.width = 1280
                    await wait(() => !find('#sidebar').inert)
                    filter.click()
                    if (!previous.offsetWidth || previous.value !== 'c.ts' || !next.disabled)
                        throw Error('Navigation did not return with the list')
                    filter.click()
                    if (previous.offsetWidth || next.offsetWidth || find('#code .line') !== line)
                        throw Error('Filtering changed the document or left arrows visible')
                    await fetch('/edit-reviewed')
                    await wait(() => !find('#files [data-file="b.ts"]').parentElement.hidden)
                    if (!previous.offsetWidth || previous.disabled || !next.disabled ||
                        find('#code .line') !== line) throw Error('Live update disrupted navigation')
                    previous.click()
                    await wait(() => find('#diff .addition'))
                    if (find('#file-name').textContent !== 'b.ts' || previous.offsetWidth ||
                        next.offsetWidth) throw Error('Expected only the newly edited file')
                    find('#hide-moves').click()
                    if (previous.value !== 'moved.ts' || !next.disabled)
                        throw Error('Expected only the move before the edited file')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('pages through History and refreshes on commit without disturbing the open file', async () => {
            const root = emptyRepository(join(sandbox.path, 'history'))
            const commit = (value: string) => {
                writeFileSync(join(root, 'file.txt'), value)
                return commitFixture(root)
            }
            const first = commit('first')
            commit('second')
            const third = commit('third')
            const base = new URL(await serveRepositories([root])).origin
            const app = listener!.listeners('request')[0] as Express
            app.get('/new-commit', (_request, response) => response.send(commit('fourth')))
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.height = 560
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#tree [data-file]') && find('#connection').textContent === 'Connected')
                    find('#tree [data-file]').click()
                    await wait(() => find('#code .line'))
                    const original = find('#code .line')
                    const request = frames[0].fetch.bind(frames[0])
                    let pages = 0
                    // Exercise the real cursor API with a small fixture.
                    frames[0].fetch = (url, options) => {
                        const api = new URL(url, location.origin)
                        if (api.pathname.endsWith('/history')) {
                            pages++
                            api.searchParams.set('limit', '2')
                        }
                        return request(api, options)
                    }
                    find('#history-mode').click()
                    const rows = find('#commits')
                    const more = find('#history-more')
                    await wait(() => rows.children.length === 2)
                    if (more.hidden || find('.commit-hash').title !== '${third}' ||
                        find('.commit-author').textContent !== 'JanusLens' ||
                        !find('#commits time').dateTime || find('.commit-subject').textContent !== 'fixture')
                        throw Error('Incomplete history')
                    more.click()
                    await wait(() => rows.children.length === 3)
                    if (!more.hidden || find('#commits li:last-child .commit-hash').title !== '${first}')
                        throw Error('Incorrect final history page')
                    find('#changes-mode').click()
                    find('#history-mode').click()
                    if (pages !== 2 || rows.children.length !== 3 || localStorage['januslens.mode'] !== 'history')
                        throw Error('Lost history on tab change')
                    const panel = find('#history')
                    const back = find('#history-back')
                    const oldest = find('#commits li:last-child button')
                    frame.height = 240
                    await wait(() => panel.scrollHeight > panel.clientHeight)
                    panel.scrollTop = panel.scrollHeight
                    const position = panel.scrollTop
                    oldest.click()
                    await wait(() => find('#commit-files li'))
                    if (find('#commit-id').textContent !== '${first}' ||
                        find('#commit-base').textContent !== 'Root commit' ||
                        find('#commit-message').textContent !== 'fixture' ||
                        !find('#commit-author').textContent.includes('JanusLens') ||
                        find('#commit-summary').textContent !== '1 changed file' ||
                        find('#commit-files .commit-path').textContent !== 'file.txt' ||
                        find('#commit-files .change').textContent !== 'Added' ||
                        find('#commit-files .plus').textContent !== '+1' ||
                        frame.contentDocument.activeElement !== back || panel.scrollTop !== 0)
                        throw Error('Incorrect root commit details')
                    panel.scrollTop = panel.scrollHeight
                    back.click()
                    if (!position || panel.scrollTop !== position || frame.contentDocument.activeElement !== oldest ||
                        pages !== 2 || rows.children.length !== 3) throw Error('Lost history position')
                    frame.height = 560
                    find('#commits button').click()
                    await wait(() => find('#commit-files .minus')?.textContent === '−1')
                    const latest = await (await fetch('/new-commit')).text()
                    await wait(() => find('.commit-hash')?.title === latest && !find('#new-changes').hidden)
                    if (find('#commit-details').hidden || find('#commit-id').textContent !== '${third}')
                        throw Error('Live change replaced the selected commit')
                    back.click()
                    if (rows.children.length !== 2 || find('#code .line') !== original ||
                        find('#code').textContent !== 'third' || panel.scrollTop !== 0)
                        throw Error('Incorrect live refresh')
                    find('#gear').click()
                    find('#refresh').click()
                    await wait(() => find('#code').textContent === 'fourth' && rows.children.length === 2)
                    frame.width = 320
                    await wait(() => find('#sidebar').inert)
                    const previous = frame.contentDocument
                    frame.contentWindow.location.reload()
                    await wait(() => frame.contentDocument !== previous &&
                        find('#history-mode')?.getAttribute('aria-pressed') === 'true' &&
                        find('#code')?.textContent === 'fourth')
                    if (find('#commits li')) throw Error('Loaded history behind closed drawer')
                    find('#toggle').click()
                    await wait(() => find('.commit-hash')?.title === latest)
                    find('#close').click()
                    if (!find('#sidebar').inert) throw Error('History drawer stayed open')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('keeps History details safe on mobile and ignores late file lists after Back', async () => {
            const root = emptyRepository(join(sandbox.path, 'details'))
            const base = new URL(await serveRepositories([root])).origin
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 320
                frame.height = 560
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#sidebar')?.inert && find('#sidebar-name').textContent === 'details')
                    const request = frames[0].fetch.bind(frames[0])
                    const hash = 'a'.repeat(64)
                    const parent = 'b'.repeat(64)
                    const markup = '<img src=x onerror=alert(1)>'
                    const message = 'Merge work\\n\\n' + markup
                    const commit = {hash, parents: [parent, 'c'.repeat(64)], subject: 'Merge work',
                        message, author: 'Author', date: '2026-01-01T12:00:00Z'}
                    const rename = {path: 'd'.repeat(150) + '/file', originalPath: markup, change: 'renamed',
                        additions: 0, deletions: 0}
                    const image = {path: 'old.png', change: 'deleted', additions: null, deletions: null}
                    const files = () => Response.json({hash, parent, files: [rename, image]})
                    let attempts = 0
                    let release
                    frames[0].fetch = async (url, options) => {
                        if (url.endsWith('/history'))
                            return Response.json({commits: [commit, {...commit, hash: parent, parents: []}], nextCursor: null})
                        if (url.endsWith('/history/' + parent + '/files'))
                            return Response.json({hash: parent, parent: null, files: []})
                        if (!url.endsWith('/history/' + hash + '/files')) return request(url, options)
                        attempts++
                        if (attempts === 1) return Response.json({error: 'Parent unavailable'}, {status: 409})
                        if (attempts === 2) return files()
                        return new Promise(resolve => { release = () => resolve(files()) })
                    }
                    find('#toggle').click()
                    find('#history-mode').click()
                    await wait(() => find('#commits button'))
                    if (attempts) throw Error('Loaded files before selection')
                    find('#commits button').click()
                    const summary = find('#commit-summary')
                    await wait(() => !find('#commit-retry').hidden)
                    if (!summary.textContent.includes('Parent unavailable') ||
                        find('#commit-message').textContent !== message) throw Error('Missing commit or error')
                    find('#commit-retry').click()
                    await wait(() => summary.textContent === '2 changed files')
                    const panel = find('#history')
                    if (find('#sidebar').inert || panel.scrollWidth > panel.clientWidth ||
                        find('#commit-base').textContent !== 'First parent · bbbbbbbbb' ||
                        find('#commit-details img') || find('#commit-files .original').textContent !== 'from ' + markup ||
                        find('#commit-files .plus').textContent !== '+0' || find('#commit-files li:last-child .minus'))
                        throw Error('Incorrect mobile commit details')
                    const back = find('#history-back')
                    back.click()
                    find('#commits button').click()
                    await wait(() => release && summary.textContent.includes('Loading'))
                    back.click()
                    find('#commits li:last-child button').click()
                    await wait(() => summary.textContent === 'No files changed.')
                    release()
                    await new Promise(resolve => setTimeout(resolve, 50))
                    if (find('#commit-files li') || summary.textContent !== 'No files changed.' ||
                        find('#commit-id').textContent !== parent) throw Error('Stale file list')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('pins a History diff across live commits and refresh without changing working reviews', async () => {
            const root = emptyRepository(join(sandbox.path, 'pinned'))
            const path = 'sample #1.ts'
            const source = join(root, path)
            const commit = (n: number) => {
                writeFileSync(source, `${'// context\n'.repeat(10)}const value = ${n}\n`)
                return commitFixture(root)
            }
            const first = commit(1)
            writeFileSync(join(root, 'z.txt'), 'other file')
            const second = commit(2)
            writeFileSync(source, 'uncommitted')
            const base = new URL(await serveRepositories([root])).origin
            const app = listener!.listeners('request')[0] as Express
            app.get('/advance', (_request, response) => response.send(commit(3)))
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 1366
                frame.height = 640
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    const {checkpoints} = await import('/review.js')
                    await wait(() => find('#tree [data-file]') && find('#connection').textContent === 'Connected')
                    const id = find('#repositories').value
                    find('#tree [data-file]').click()
                    await wait(() => !find('#mark-reviewed').disabled)
                    find('#mark-reviewed').click()
                    await wait(() => find('#review-status').dataset.review === 'Reviewed')
                    find('#history-mode').click()
                    await wait(() => find('#commits button'))
                    find('#commits button').click()
                    await wait(() => find('#commit-files button'))
                    const button = find('#commit-files button')
                    button.click()
                    const added = () => find('#diff .addition .diff-text')
                    await wait(() => added())
                    if (added().textContent !== 'const value = 2' ||
                        find('#diff .deletion .diff-text').textContent !== 'const value = 1' ||
                        !find('#diff .hljs-keyword') || !find('#diff mark') ||
                        find('#history-base').textContent !== '${first.slice(0, 9)}' ||
                        find('#history-target').textContent !== '${second.slice(0, 9)}' ||
                        find('#file-status').textContent !== 'Modified' ||
                        find('#diff-counts').textContent !== '+1−1' || button.getAttribute('aria-current') !== 'true' ||
                        find('#mark-reviewed').offsetWidth || find('#clear-checkpoint').offsetWidth ||
                        find('#comparison').offsetWidth || find('#view-source').offsetWidth)
                        throw Error('History mixed with working file')
                    find('#diff .expand-lines').click()
                    find('#split').click()
                    if (!find('#diff.split') || find('#diff .expand-lines')) throw Error('Lost expanded context')
                    const line = added()
                    const latest = await (await fetch('/advance')).text()
                    await wait(() => find('#head').title === latest &&
                        find('#tree .review-symbol')?.dataset.review === 'Changed since review')
                    if (added() !== line || find('#file-status').textContent !== 'Modified' ||
                        !find('#new-changes').hidden || find('#commit-details').hidden)
                        throw Error('Live update disturbed the historical diff')
                    find('#gear').click()
                    find('#refresh').click()
                    await wait(() => added() && added() !== line)
                    if (added().textContent !== 'const value = 2' || !find('#diff.split') ||
                        (await checkpoints(id))[0]?.content !== 'uncommitted')
                        throw Error('Refresh changed the target or the checkpoint')
                    find('#next-file').click()
                    await wait(() => added()?.textContent === 'other file')
                    if (localStorage['januslens.selected.' + id] !== 'sample #1.ts' ||
                        (await checkpoints(id))[0]?.content !== 'uncommitted' ||
                        !find('#diff.split') || find('#mark-reviewed').offsetWidth)
                        throw Error('Historical navigation changed working review state or layout')
                    find('#explorer-mode').click()
                    await wait(() => find('#tree [data-file]'))
                    find('#tree [data-file]').click()
                    await wait(() => find('#comparison').value === 'checkpoint' && added())
                    if (!find('#diff').textContent.includes('uncommitted') ||
                        !find('#diff').textContent.includes('const value = 3') ||
                        !find('#mark-reviewed').offsetWidth || !find('#history-range').hidden)
                        throw Error('Failed to restore working comparison')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('navigates historical files on mobile and discards superseded comparisons', async () => {
            const root = emptyRepository(join(sandbox.path, 'mobile'))
            const put = (path: string, text: string) => writeFileSync(join(root, path), text)
            put('old', 'same')
            put('gone', 'removed')
            const first = commitFixture(root)
            renameSync(join(root, 'old'), join(root, 'new name'))
            unlinkSync(join(root, 'gone'))
            put('empty', '')
            put('image.png', '\0image')
            put('large', 'a'.repeat(1024 * 1024 + 1))
            commitFixture(root)
            const base = new URL(await serveRepositories([root])).origin
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 320
                frame.height = 640
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#sidebar')?.inert && find('#sidebar-name').textContent === 'mobile')
                    const open = path => {
                        if (find('#sidebar').inert) find('#toggle').click()
                        find('#commit-files button[value="' + path + '"]').click()
                        if (!find('#sidebar').inert) throw Error('Drawer stayed open')
                    }
                    find('#toggle').click()
                    find('#history-mode').click()
                    await wait(() => find('#commits button'))
                    find('#commits button').click()
                    await wait(() => find('#commit-files button'))
                    const message = find('#file-message')
                    open('new name')
                    await wait(() => message.textContent.includes('Renamed without'))
                    if (find('#breadcrumb').title !== 'old → new name') throw Error('Missing rename')
                    open('image.png')
                    await wait(() => message.textContent.includes('Binary'))
                    open('large')
                    await wait(() => message.textContent.includes('1 MiB'))
                    open('empty')
                    await wait(() => message.textContent === 'Empty file added.')
                    const request = frames[0].fetch.bind(frames[0])
                    let release
                    frames[0].fetch = async (url, options) => {
                        if (!url.endsWith('/diff?path=empty')) return request(url, options)
                        const response = await request(url)
                        return new Promise(resolve => { release = () => resolve(response) })
                    }
                    open('empty')
                    await wait(() => release)
                    const previous = find('#previous-file')
                    const next = find('#next-file')
                    if (!previous.disabled || next.disabled || !next.offsetWidth)
                        throw Error('Incorrect first commit file controls')
                    next.click()
                    await wait(() => find('#diff .deletion'))
                    release()
                    await new Promise(resolve => setTimeout(resolve, 50))
                    if (!message.hidden || find('#diff .deletion .diff-text').textContent !== 'removed' ||
                        find('#file-status').textContent !== 'Deleted' || !find('#sidebar').inert ||
                        find('#commit-files [aria-current="true"]').value !== 'gone')
                        throw Error('Late diff replaced deletion or lost History selection')
                    find('#toggle').click()
                    find('#history-back').click()
                    find('#commits li:last-child button').click()
                    await wait(() => find('#commit-files button[value="old"]'))
                    open('old')
                    await wait(() => find('#diff .addition'))
                    if (find('#history-base').textContent !== 'Empty tree' ||
                        find('#history-target').textContent !== '${first.slice(0, 9)}' ||
                        find('#diff .addition .diff-text').textContent !== 'same' ||
                        find('#tools').scrollWidth > find('#tools').clientWidth ||
                        !find('#more').offsetWidth || !next.disabled || previous.disabled)
                        throw Error('Incorrect mobile root comparison')
                    previous.click()
                    await wait(() => find('#diff .addition')?.textContent.includes('removed'))
                    if (!previous.disabled || next.disabled || !find('#sidebar').inert)
                        throw Error('Incorrect root navigation')
                    for (const width of [280, 320, 360, 390]) {
                        frame.width = width
                        await wait(() => frames[0].innerWidth === width)
                        const tools = find('#tools')
                        const bar = find('#diff-bar')
                        if (tools.scrollWidth > tools.clientWidth || bar.scrollWidth > bar.clientWidth ||
                            !previous.offsetWidth || !next.offsetWidth || !find('#more').offsetWidth)
                            throw Error('Historical toolbar does not fit at ' + width)
                    }
                    finish('passed')
                }
                run()
            `,
                ['--touch-events=enabled']
            )
        }, 15000)

        test('selects two commits across History pages, swaps them and changes either endpoint', async () => {
            const root = emptyRepository(join(sandbox.path, 'pairs'))
            const commit = (value: string) => {
                writeFileSync(join(root, 'file.txt'), value)
                return commitFixture(root)
            }
            writeFileSync(join(root, 'other.txt'), 'before')
            const first = commit('first')
            writeFileSync(join(root, 'other.txt'), 'after')
            const second = commit('second')
            const third = commit('third')
            const base = new URL(await serveRepositories([root])).origin
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.width = 320
                frame.height = 600
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#sidebar')?.inert && find('#sidebar-name').textContent === 'pairs')
                    const request = frames[0].fetch.bind(frames[0])
                    let delayNext = false
                    let release
                    frames[0].fetch = async (url, options) => {
                        const api = new URL(url, location.origin)
                        if (api.pathname.endsWith('/history')) api.searchParams.set('limit', '2')
                        if (api.pathname.endsWith('/files') && delayNext) {
                            delayNext = false
                            const response = await request(api)
                            return new Promise(resolve => { release = () => resolve(response) })
                        }
                        return request(api, options)
                    }
                    const row = hash => find('#commits button[value="' + hash + '"]')
                    const file = () => find('#commit-files button')
                    const click = id => find('#' + id).click()
                    const checkPair = async (base, target) => {
                        await wait(file)
                        if (find('#compare-base .commit-hash').textContent !== base.slice(0, 9) ||
                            find('#compare-target .commit-hash').textContent !== target.slice(0, 9) ||
                            find('#history').scrollWidth > find('#history').clientWidth)
                            throw Error('Incorrect comparison header')
                    }
                    const checkDiff = async (before, after) => {
                        await wait(() => find('#diff .addition'))
                        if (find('#diff .deletion .diff-text').textContent !== before ||
                            find('#diff .addition .diff-text').textContent !== after)
                            throw Error('Wrong diff direction')
                    }
                    click('toggle')
                    click('history-mode')
                    await wait(() => row('${third}'))
                    click('compare-commits')
                    row('${third}').click()
                    click('history-more')
                    await wait(() => row('${first}'))
                    if (!find('#pick-prompt').textContent.includes('target')) throw Error('Lost base')
                    row('${first}').click()
                    await checkPair('${third}', '${first}')
                    file().click()
                    await checkDiff('third', 'first')
                    if (!find('#sidebar').inert) throw Error('Drawer stayed open')
                    click('toggle')
                    click('swap-commits')
                    await checkPair('${first}', '${third}')
                    await checkDiff('third', 'first')
                    file().click()
                    await checkDiff('first', 'third')
                    frame.width = 1280
                    await wait(() => !find('#sidebar').inert)
                    click('compare-base')
                    row('${second}').click()
                    await checkPair('${second}', '${third}')
                    if (file().getAttribute('aria-current') === 'true') throw Error('Stale selection')
                    click('next-file')
                    await checkDiff('before', 'after')
                    if (find('#file-name').textContent !== 'other.txt' || !find('#next-file').disabled ||
                        find('#history-base').textContent !== '${first.slice(0, 9)}' ||
                        find('#history-target').textContent !== '${third.slice(0, 9)}')
                        throw Error('Navigation followed the sidebar instead of the open comparison')
                    click('previous-file')
                    await checkDiff('first', 'third')
                    file().click()
                    await checkDiff('second', 'third')
                    if (!find('#file-navigation').hidden) throw Error('Arrows on a single-file comparison')
                    click('compare-target')
                    row('${first}').click()
                    await checkPair('${second}', '${first}')
                    file().click()
                    await checkDiff('second', 'first')
                    delayNext = true
                    click('swap-commits')
                    await wait(() => release)
                    click('history-back')
                    click('compare-commits')
                    row('${third}').click()
                    click('cancel-compare')
                    row('${first}').click()
                    await wait(file)
                    release()
                    await new Promise(resolve => setTimeout(resolve, 50))
                    if (!find('#commit-pair').hidden || find('#commit-files .change').textContent !== 'Added')
                        throw Error('Stale pair replaced root details')
                    click('gear')
                    click('refresh')
                    await checkDiff('second', 'first')
                    click('next-file')
                    await checkDiff('after', 'before')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('handles History loading, retries, stale pages and late responses across repositories', async () => {
            const root = emptyRepository(join(sandbox.path, 'first'))
            const other = emptyRepository(join(sandbox.path, 'empty'))
            const base = new URL(await serveRepositories([root, other])).origin
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                frame.height = 480
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    await wait(() => find('#tree .note'))
                    const id = find('#repositories').value
                    const request = frames[0].fetch.bind(frames[0])
                    const page = subject => Response.json({
                        commits: [{ subject, hash: 'a'.repeat(40), author: 'b'.repeat(100), date: '2026-01-01T12:00:00Z' }],
                        nextCursor: 'a:1'
                    })
                    let count = 0
                    let release
                    frames[0].fetch = async (url, options) => {
                        if (!url.includes('/' + id + '/history')) return request(url, options)
                        count++
                        if (count === 1) return Response.json({error: 'Unavailable'}, {status: 500})
                        if (count === 2) return page('<img src=x onerror=alert(1)>' + 'a'.repeat(200))
                        if (count === 3) return Response.json({error: 'History moved'}, {status: 409})
                        if (count === 4 && !url.includes('cursor')) return page('refreshed')
                        return new Promise(resolve => { release = () => resolve(page('late')) })
                    }
                    find('#history-mode').click()
                    const more = find('#history-more')
                    const notice = find('#history-message')
                    await wait(() => more.textContent === 'Retry' && notice.textContent.includes('Unavailable'))
                    more.click()
                    await wait(() => find('.commit-subject'))
                    if (find('#commits img') || !find('#commits').textContent.includes('<img'))
                        throw Error('Commit text interpreted as markup')
                    for (const width of [280, 320, 390, 768, 1280]) {
                        frame.width = width
                        await wait(() => frames[0].innerWidth === width)
                        if (find('#sidebar').inert) find('#toggle').click()
                        const tabs = find('.modes')
                        const panel = find('#history')
                        if (tabs.scrollWidth > tabs.clientWidth || panel.scrollWidth > panel.clientWidth ||
                            !find('#history-mode').offsetWidth || frame.contentDocument.body.scrollWidth > width)
                            throw Error('History overflow at ' + width)
                    }
                    more.click()
                    await wait(() => find('.commit-subject')?.textContent === 'refreshed')
                    if (find('#commits').children.length !== 1) throw Error('Mixed histories')
                    more.click()
                    await wait(() => release && notice.textContent.includes('Loading'))
                    find('#gear').click()
                    find('#repositories').click()
                    find('#repository-options button:last-child').click()
                    await wait(() => notice.textContent === 'No commits yet.')
                    release()
                    await new Promise(resolve => setTimeout(resolve, 50))
                    if (find('#commits li') || !more.hidden || notice.textContent !== 'No commits yet.')
                        throw Error('Stale commits after switching repositories')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('remembers the move filter, preserves Explorer and reveals edits on live refresh', async () => {
            const root = emptyRepository(join(sandbox.path, 'move filter'))
            const clean = emptyRepository(join(sandbox.path, 'clean'))
            const moved = join(root, 'new.ts')
            writeFileSync(join(root, 'old.ts'), 'original')
            commitFixture(root)
            renameSync(join(root, 'old.ts'), moved)
            const base = new URL(await serveRepositories([root, clean])).origin
            const app = listener!.listeners('request')[0] as Express
            app.get('/edit-move', (_request, response) => {
                writeFileSync(moved, 'edited')
                response.end()
            })
            await runBrowser(
                base,
                `
                const find = selector => frames[0].document.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const row = () => find('#files [data-file="new.ts"]')
                const switchTo = position => {
                    find('#gear').click()
                    find('#repositories').click()
                    find('#repository-options button:' + position + '-child').click()
                }
                const run = async () => {
                    await wait(() => row() && find('#tree [data-file="new.ts"]'))
                    find('#changes-mode').click()
                    if (!find('#hide-moves').offsetWidth) throw Error('Missing move filter')
                    if (row().parentElement.hidden || row().querySelector('.original').textContent !== 'from old.ts' ||
                        row().querySelector('.change').textContent !== 'Move only') throw Error('Missing move')
                    row().click()
                    await wait(() => find('#code .line'))
                    find('#view-diff').click()
                    await wait(() => find('#file-message').textContent.includes('Renamed without content changes'))
                    if (find('#mark-reviewed').disabled) throw Error('Cannot review a move in Diff')
                    find('#mark-reviewed').click()
                    await wait(() => find('#review-status').dataset.review === 'Reviewed')
                    find('#hide-reviewed').click()
                    if (!row().parentElement.hidden) throw Error('Reviewed move still visible')
                    find('#clear-checkpoint').click()
                    await wait(() => !row().parentElement.hidden && !find('#mark-reviewed').disabled)
                    find('#hide-moves').click()
                    if (!row().parentElement.hidden || find('#tree [data-file="new.ts"]').closest('li').hidden ||
                        !find('#files').textContent.includes('hidden by filters')) throw Error('Wrong filter')
                    if (!find('#hide-moves').offsetWidth) throw Error('Cannot turn off move filter')
                    switchTo('last')
                    await wait(() => find('#files').textContent.includes('Working tree clean'))
                    if (find('#hide-moves').closest('label').offsetHeight || !find('#hide-reviewed').offsetWidth)
                        throw Error('Wrong filters for clean repository')
                    switchTo('first')
                    await wait(() => row())
                    if (!find('#hide-moves').offsetWidth || !find('#hide-moves').checked || !row().parentElement.hidden)
                        throw Error('Move filter lost after switching repositories')
                    frames[0].location.reload()
                    await wait(() => row() && find('#connection')?.textContent === 'Connected')
                    if (!find('#hide-moves').checked || !row().parentElement.hidden) throw Error('Lost filter')
                    await wait(() => find('#code .line'))
                    find('#view-diff').click()
                    await wait(() => find('#file-message').textContent.includes('Renamed without content changes'))
                    await fetch('/edit-move')
                    await wait(() => row() && !row().parentElement.hidden && find('#files [data-file="old.ts"]'))
                    if (row().querySelector('.original')) throw Error('Edited file still paired')
                    if (find('#hide-moves').closest('label').offsetHeight || !find('#hide-moves').checked)
                        throw Error('Move filter should disappear and stay checked after an edit')
                    find('#mark-reviewed').click()
                    await wait(() => find('#review-status').dataset.review === 'Changed since review')
                    const {checkpoints} = await import('/review.js')
                    const [saved] = await checkpoints(find('#repositories').value)
                    if (saved.path !== 'new.ts' || saved.content !== 'original' || row().parentElement.hidden)
                        throw Error('Accepted an unseen edit')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('updates navigation without replacing the active document, then catches up after resuming', async () => {
            const root = emptyRepository(join(sandbox.path, 'live'))
            const source = join(root, 'app.ts')
            writeFileSync(source, 'first')
            const base = new URL(await serveRepositories([root])).origin
            const app = listener!.listeners('request')[0] as Express
            app.get('/edit-other', (_request, response) => {
                writeFileSync(join(root, 'other.ts'), 'other')
                response.end()
            })
            app.get('/edit-active', (_request, response) => {
                writeFileSync(source, 'second')
                response.end()
            })
            app.get('/edit-away', (_request, response) => {
                writeFileSync(source, 'third')
                response.end()
            })
            await runBrowser(
                base,
                `
                const find = selector => frames[0].document.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const run = async () => {
                    const {checkpoints} = await import('/review.js')
                    await wait(()=>find('#connection')?.textContent==='Connected' && find('#tree [data-file="app.ts"]'))
                    find('#tree [data-file="app.ts"]').click()
                    await wait(()=>find('#code .line'))
                    const original=find('#code .line')
                    const notice=find('#new-changes')
                    await fetch('/edit-other')
                    await wait(()=>find('#tree [data-file="other.ts"]') && find('#files [data-file="other.ts"]'))
                    if(!notice.hidden || find('#code .line')!==original) throw Error('Unrelated update')
                    await fetch('/edit-active')
                    await wait(()=>!notice.hidden)
                    if(find('#code .line')!==original || find('#code').textContent!=='first') throw Error('Replaced source')
                    find('#mark-reviewed').click()
                    await wait(()=>find('#review-status').dataset.review==='Changed since review')
                    const [record]=await checkpoints(find('#repositories').value)
                    if(record.content!=='first') throw Error('Accepted unseen edit')
                    notice.click()
                    await wait(()=>notice.hidden && find('#diff .addition')?.textContent.includes('second'))
                    const line=find('#diff .addition')
                    frames[0].dispatchEvent(new Event('pagehide'))
                    await wait(()=>find('#connection').textContent==='Disconnected')
                    await fetch('/edit-away')
                    frames[0].dispatchEvent(new Event('pageshow'))
                    await wait(()=>find('#connection').textContent==='Connected' && !notice.hidden)
                    if(find('#diff .addition')!==line) throw Error('Replaced diff')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('keeps the open document and retries only the last offline selection on reconnect', async () => {
            const root = emptyRepository(join(sandbox.path, 'offline'))
            for (const name of ['open.ts', 'other.ts', 'reviewed.ts']) {
                writeFileSync(join(root, name), name)
            }
            const base = new URL(await serveRepositories([root])).origin
            const app = listener!.listeners('request')[0] as Express
            let offline = false
            const loaded: string[] = []
            app.get('/disconnect', (_request, response) => {
                offline = true
                response.end()
            })
            app.get('/restore', (_request, response) => {
                writeFileSync(join(root, 'reviewed.ts'), 'updated')
                offline = false
                response.end()
            })
            listener!.prependListener('request', (request) => {
                const url = new URL(request.url!, base)
                if (!url.pathname.endsWith('/file')) return
                if (offline) request.socket.destroy()
                else loaded.push(url.searchParams.get('path')!)
            })
            await runBrowser(
                base,
                `
                const frame = frames[0]
                const find = selector => frame.document.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const open = name => find('#tree [data-file="' + name + '"]').click()
                const unavailable = () => find('#file-message').textContent.includes('Server unavailable')
                const run = async () => {
                    await wait(() => find('#connection')?.textContent === 'Connected' && find('#tree [data-file]'))
                    open('reviewed.ts')
                    await wait(() => !find('#mark-reviewed').disabled)
                    find('#mark-reviewed').click()
                    await wait(() => find('#review-status').dataset.review === 'Reviewed')
                    open('open.ts')
                    await wait(() => find('#code').textContent === 'open.ts')
                    const line = find('#code .line')
                    frame.dispatchEvent(new Event('pagehide'))
                    await fetch('/disconnect')
                    if (find('#code .line') !== line || find('#source').hidden) throw Error('Lost document')
                    open('other.ts')
                    await wait(unavailable)
                    open('reviewed.ts')
                    await wait(unavailable)
                    if (!find('#mark-reviewed').disabled) throw Error('Can review unseen content')
                    await fetch('/restore')
                    frame.dispatchEvent(new Event('pageshow'))
                    await wait(() => find('#diff .addition')?.textContent.includes('updated'))
                    if (find('#comparison').value !== 'checkpoint' ||
                        !find('#diff .deletion').textContent.includes('reviewed.ts'))
                        throw Error('Lost checkpoint')
                    finish('passed')
                }
                run()
                `
            )
            expect(loaded).toEqual(['reviewed.ts', 'open.ts', 'reviewed.ts'])
        }, 15000)

        test('reviews displayed text in IndexedDB across reload, replaces and clears it, and handles rollback', async () => {
            const root = emptyRepository(join(sandbox.path, 'review'))
            const path = join(root, 'sample.ts')
            writeFileSync(path, 'first\r\n')
            writeFileSync(join(root, '.gitignore'), 'private\n')
            writeFileSync(join(root, 'private'), '')
            const base = new URL(await serveRepositories([root])).origin
            const app = listener!.listeners('request')[0] as Express
            app.get('/edit-fixture', (_request, response) => {
                writeFileSync(path, 'second\n')
                response.end()
            })
            app.get('/edit-ignored', (_request, response) => {
                writeFileSync(join(root, 'private'), 'updated')
                response.end()
            })
            app.get('/add-unrelated', (_request, response) => {
                writeFileSync(join(root, 'third.ts'), 'another change')
                response.end()
            })
            await runBrowser(
                base,
                `
                const find = selector => frames[0].document.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const check = (condition, reason) => { if (!condition) throw Error(reason) }
                const status = value => find('#review-status')?.dataset.review === value &&
                    !find('#clear-checkpoint').disabled
                const sample = '[data-file="sample.ts"]'
                const run = async () => {
                    const {checkpoints} = await import('/review.js')
                    await wait(() => find('#tree ' + sample))
                    const repo = find('#repositories').value
                    find('#tree ' + sample).click()
                    await wait(() => !find('#mark-reviewed').disabled)
                    await fetch('/edit-fixture')
                    find('#mark-reviewed').click()
                    await wait(() => status('Changed since review'))
                    const [saved] = await checkpoints(repo)
                    check(saved.content === 'first\\r\\n' && saved.timestamp && saved.contentId, 'Wrong snapshot')
                    check(!(await checkpoints('other')).length, 'Wrong repository')
                    frames[0].location.reload()
                    await wait(() => find('#diff .addition'))
                    check(find('#comparison').value === 'checkpoint' &&
                        find('#diff .addition').textContent.includes('second') &&
                        find('#diff .deletion').textContent.includes('first'), 'Wrong comparison')
                    find('#comparison').click()
                    await wait(() => find('#checkpoint-option').offsetWidth)
                    check(find('#checkpoint-option').getAttribute('aria-selected') === 'true',
                        'Missing selected checkpoint')
                    find('#checkpoint-option').click()
                    find('#mark-reviewed').click()
                    await wait(() => status('Reviewed'))
                    const records = await checkpoints(repo)
                    check(records.length === 1 && records[0].content === 'second\\n', 'Wrong replacement')
                    find('#hide-reviewed').click()
                    const hidden = () => find('#files ' + sample).parentElement.hidden
                    check(hidden(), 'Reviewed file still visible')
                    find('#clear-checkpoint').click()
                    await wait(() => status('Unreviewed'))
                    check(!hidden() && !(await checkpoints(repo)).length &&
                        find('#comparison').value === 'working' && find('#checkpoint-option').hidden &&
                        find('#comparison-name').textContent === 'Working tree vs. HEAD', 'Clear failed')
                    find('#view-source').click()
                    find('#tree [data-file="private"]').click()
                    await wait(() => find('#file-message').textContent.includes('empty'))
                    const prototype = frames[0].IDBObjectStore.prototype
                    const put = prototype.put
                    prototype.put = function(...args) {
                        const request = put.apply(this, args)
                        request.onsuccess = () => this.transaction.abort()
                        return request
                    }
                    find('#mark-reviewed').click()
                    await wait(() => !find('#storage-error').hidden)
                    check(status('Unreviewed') && !(await checkpoints(repo)).length, 'Failed write reported saved')
                    prototype.put = put
                    find('#mark-reviewed').click()
                    await wait(() => status('Reviewed'))
                    check((await checkpoints(repo))[0].content === '', 'Empty ignored file not saved')
                    await fetch('/edit-ignored')
                    await wait(() => find('#files [data-file="private"]'))
                    find('#changes-mode').click()
                    find('#files [data-file="private"]').click()
                    await wait(() => find('#diff .addition') && !find('#mark-reviewed').disabled)
                    find('#mark-reviewed').click()
                    await wait(() => status('Reviewed'))
                    check(find('#previous-file').value === 'sample.ts' && find('#next-file').disabled,
                        'Lost navigation after reviewing a change outside Git status')
                    await fetch('/add-unrelated')
                    await wait(() => find('#files [data-file="third.ts"]'))
                    check(find('#previous-file').value === 'third.ts' && find('#next-file').disabled &&
                        !find('#file-navigation').hidden && find('#file-name').textContent === 'private',
                        'Live status refresh lost the hidden checkpoint position')
                    find('#previous-file').click()
                    await wait(() => find('#file-name').textContent === 'third.ts')
                    check(find('#next-file').disabled, 'Hidden checkpoint became a destination')
                    finish('passed')
                }
                run()
            `
            )
        }, 15000)

        test('fits image previews and keeps SVG source inert and reviewable', async () => {
            const root = emptyRepository(join(sandbox.path, 'images'))
            const png = readFileSync(new URL('../public/icons/512.png', import.meta.url))
            writeFileSync(join(root, 'logo #1.PNG'), png)
            const svg =
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">' +
                '<script>localStorage.bad=1</script><image href="/unexpected"/><circle r="8"/></svg>'
            writeFileSync(join(root, 'icon.svg'), svg)
            writeFileSync(join(root, 'bad.png'), 'not an image')
            const base = new URL(await serveRepositories([root])).origin
            const requests: string[] = []
            listener!.on('request', (request) => requests.push(request.url ?? ''))
            await runBrowser(
                base,
                `
                const frame = document.querySelector('iframe')
                const find = selector => frame.contentDocument.querySelector(selector)
                const wait = async ready => {
                    while (!ready()) await new Promise(resolve => setTimeout(resolve, 25))
                }
                const open = name => find('#files [data-file="' + name + '"]').click()
                const run = async () => {
                    frame.width = 360
                    frame.height = 640
                    await wait(() => find('#files [data-file]'))
                    open('logo #1.PNG')
                    await wait(() => find('#image img')?.naturalWidth === 512)
                    const logo = find('#image img')
                    if (!logo.width || logo.width > 360 || logo.width !== logo.height ||
                        !find('#view-source').hidden || !find('#mark-reviewed').disabled)
                        throw Error('Incorrect PNG preview')
                    find('#view-diff').click()
                    await wait(() => find('#file-message').textContent.includes('Binary'))
                    open('icon.svg')
                    await wait(() => find('#image img')?.naturalWidth && !find('#mark-reviewed').disabled)
                    find('#view-source').click()
                    if (find('#code').textContent !== ${JSON.stringify(svg).replaceAll('</', '<\\/')} ||
                        find('#raw').hidden || !find('#image').hidden) throw Error('Wrong SVG source')
                    find('#view-rendered').click()
                    await wait(() => !find('#mark-reviewed').disabled)
                    if (localStorage.bad || localStorage.getItem('januslens.markdown') ||
                        find('#image svg')) throw Error('Unsafe SVG or changed Markdown preference')
                    find('#mark-reviewed').click()
                    await wait(() => find('#review-status').dataset.review === 'Reviewed')
                    open('bad.png')
                    await wait(() => find('#file-message').textContent.includes('Unsupported image'))
                    finish('passed')
                }
                run()
                `
            )
            expect(requests).not.toContain('/unexpected')
            expect(requests.filter((path) => path.includes('file?path=icon.svg'))).toHaveLength(1)
        }, 15000)

        test('renders sanitized GFM, switches locally and opens the linked file in Diff', async () => {
            const root = emptyRepository(join(sandbox.path, 'project'))
            const source = [
                '# Guide',
                '',
                '- [x] ready',
                '',
                '| Item |',
                '| --- |',
                '| **one** |',
                '',
                '```ts',
                'const x = 1',
                '```',
                '',
                '[open](next.ts)',
                '![tracking](https://example.invalid/image)',
                '[bad](javascript:alert(1))',
                '',
                '<iframe src="/unexpected"></iframe><img src="/unexpected" onerror="localStorage.bad=1">',
                '<script>localStorage.bad=1</script>'
            ].join('\n')
            writeFileSync(join(root, 'guide.md'), source)
            writeFileSync(join(root, 'next.ts'), 'const second = "<img>"\n\n')
            const base = new URL(await serveRepositories([root])).origin
            const requests: string[] = []
            listener!.on('request', (request) => requests.push(request.url ?? ''))
            // Keep the driver outside the workspace and off production servers.
            await runBrowser(
                base,
                `
                let opened = false
                const check = setInterval(() => {
                    const doc = frames[0].document
                    const find = selector => doc.querySelector(selector)
                    if (!find('#file-name')) return
                    if (find('#diff .addition')) {
                        clearInterval(check)
                        const correct = find('#markdown-modes').hidden && !localStorage.bad &&
                            find('#comparison').value === 'working' && find('#diff-counts').textContent === '+2−0' &&
                            find('#diff .hljs-keyword') && !find('#diff img') &&
                            doc.querySelectorAll('#diff .gutter').length === 2
                        finish(correct ? 'passed' : 'failed')
                    } else if (find('#code').textContent.startsWith('const second')) {
                        find('#view-diff').click()
                    } else if (find('#markdown h1')) {
                        const article = find('#markdown')
                        if (article.hidden || !find('#markdown table strong') ||
                            !find('#markdown input:checked:disabled') || !find('#markdown pre .hljs-keyword') ||
                            !find('#markdown .image-note') || find('#markdown :is(iframe,script,img,[onerror])') ||
                            article.querySelectorAll('a[href]').length !== 1) throw Error('Unsafe or incomplete preview')
                        find('#view-source').click()
                        if (!article.hidden || !find('#code').textContent.startsWith('# Guide') ||
                            localStorage['januslens.markdown'] !== 'source') throw Error('Missing source')
                        find('#view-rendered').click()
                        if (!article.hidden) find('#markdown a').click()
                    } else if (!opened && find('[data-file="guide.md"]')) {
                        opened = true
                        find('[data-file="guide.md"]').click()
                    }
                }, 50)
                `
            )
            expect(requests.filter((url) => url.endsWith('/file?path=guide.md'))).toHaveLength(1)
            expect(requests.some((url) => url.includes('/image?') || url === '/unexpected')).toBe(
                false
            )
        }, 15000)
    }

    test('reads the current text verbatim and checks tracking on every file request', async () => {
        const root = emptyRepository(join(sandbox.path, 'example'))
        const name = process.platform === 'win32' ? '-snow 雪 #&.ts' : '-snow 雪 #&?\n.ts'
        mkdirSync(join(root, '.hidden'))
        const path = `.hidden/${name}`
        const content = '\uFEFF\t<script>alert(1)</script>  \r\n\n  x\ry\n'
        writeFileSync(join(root, path), content)
        const endpoint = await fileEndpoint(root)
        const url = `${endpoint}?path=${encodeURIComponent(path)}`
        const response = await fetch(url)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('content-type')).toContain('application/json')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(await response.json()).toEqual({
            path,
            content,
            contentId: digest(content),
            ignored: false
        })
        expect(readFileSync(join(root, path), 'utf8')).toBe(content)
        writeFileSync(join(root, path), '')
        expect(await (await fetch(url)).json()).toMatchObject({ content: '' })
        writeFileSync(file, '{}')
        expect((await fetch(url)).status).toBe(404)
    })

    test('reads ignored files, including those in ignored directories', async () => {
        const root = emptyRepository(join(sandbox.path, 'example'))
        writeFileSync(join(root, '.gitignore'), 'AGENTS.md\nbuild/\n')
        mkdirSync(join(root, 'build'))
        const endpoint = await fileEndpoint(root)
        for (const path of ['AGENTS.md', 'build/.hidden']) {
            writeFileSync(join(root, path), 'example')
            const response = await fetch(`${endpoint}?path=${path}`)
            expect(await response.json()).toEqual({
                path,
                content: 'example',
                contentId: digest('example'),
                ignored: true
            })
        }
    })

    test('rejects traversal, metadata, links, directories and ambiguous file queries', async () => {
        const root = emptyRepository(join(sandbox.path, 'example'))
        const outside = join(sandbox.path, 'other')
        mkdirSync(outside)
        writeFileSync(join(outside, 'text'), 'outside')
        mkdirSync(join(root, 'nested'))
        writeFileSync(join(root, 'nested', '.git'), 'worktree metadata')
        symlinkSync(outside, join(root, 'redirect'), 'junction')
        const endpoint = await fileEndpoint(root)
        const invalid = [
            '',
            '.',
            'nested',
            'nested/.git',
            '.git/HEAD',
            '.Git/config',
            'nested//x',
            'nested/../../other/text',
            '../other/text',
            'redirect/text',
            'x\0y',
            join(outside, 'text'),
            'C:\\outside'
        ]
        if (process.platform !== 'win32') {
            symlinkSync(join(outside, 'text'), join(root, 'link'))
            invalid.push('link')
        }
        for (const path of invalid) {
            const response = await fetch(`${endpoint}?path=${encodeURIComponent(path)}`)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: expect.stringContaining('Invalid') })
        }
        expect((await fetch(endpoint)).status).toBe(400)
        expect((await fetch(`${endpoint}?path=a&path=b`)).status).toBe(400)
        const missing = await fetch(`${endpoint}?path=gone`)
        expect(missing.status).toBe(404)
        expect(await missing.json()).toMatchObject({ error: expect.stringContaining('deleted') })
    })

    test('distinguishes binary and invalid UTF-8 from files beyond the inclusive 1 MiB limit', async () => {
        const root = emptyRepository(join(sandbox.path, 'example'))
        const path = join(root, 'sample')
        const url = `${await fileEndpoint(root)}?path=sample`
        for (const data of [Buffer.from('a\0b'), Buffer.from([0xc3, 0x28])]) {
            writeFileSync(path, data)
            const response = await fetch(url)
            expect(response.status).toBe(415)
            expect(await response.json()).toEqual({ error: expect.stringContaining('UTF-8') })
        }
        const content = 'a'.repeat(1024 * 1024)
        writeFileSync(path, content)
        expect(await (await fetch(url)).json()).toMatchObject({ content })
        writeFileSync(path, `${content}b`)
        const large = await fetch(url)
        expect(large.status).toBe(413)
        expect(await large.json()).toEqual({ error: expect.stringContaining('1 MiB') })
    })

    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
        test('reports a permission denial without returning file data', async () => {
            const root = emptyRepository(join(sandbox.path, 'example'))
            const path = join(root, 'denied')
            writeFileSync(path, 'example')
            chmodSync(path, 0)
            const response = await fetch(`${await fileEndpoint(root)}?path=denied`)
            expect(response.status).toBe(403)
            expect(await response.json()).toEqual({ error: expect.stringContaining('Permission') })
        })
    }

    test('lists one directory at a time, including hidden and ignored names in directory-first order', async () => {
        const root = emptyRepository(join(sandbox.path, 'project'))
        const sub = join(root, 'src dir')
        mkdirSync(sub)
        mkdirSync(join(root, 'build'))
        writeFileSync(join(root, '.gitignore'), 'AGENTS.md\nbuild/\n*.log\n!keep.log\n')
        writeFileSync(join(root, 'AGENTS.md'), 'private contents')
        writeFileSync(join(root, 'alpha'), 'text')
        writeFileSync(join(root, 'build', 'output.txt'), 'private contents')
        writeFileSync(join(sub, '.git'), 'gitdir: elsewhere\n')
        writeFileSync(join(sub, 'keep.log'), 'text')
        const unusual = process.platform === 'win32' ? '-snow 雪.log' : ':snow 雪\n.log'
        writeFileSync(join(sub, unusual), 'text')
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const tree = `${url}/${entry.id}/tree`
        const response = await fetch(tree)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        const child = (name: string, directory = false, ignored = false) => ({
            name,
            directory,
            ignored,
            link: false
        })
        expect(await response.json()).toEqual({
            entries: [
                child('build', true, true),
                child('src dir', true),
                child('.gitignore'),
                child('AGENTS.md', false, true),
                child('alpha')
            ],
            ignoreAvailable: true
        })
        expect(await (await fetch(`${tree}?path=build`)).json()).toMatchObject({
            entries: [child('output.txt', false, true)]
        })
        expect(await (await fetch(`${tree}?path=src%20dir`)).json()).toEqual({
            entries: [child(unusual, false, true), child('keep.log')],
            ignoreAvailable: true
        })
        writeFileSync(join(root, 'build', 'new.txt'), 'new')
        expect(await (await fetch(`${tree}?path=build`)).json()).toMatchObject({
            entries: [child('new.txt', false, true), child('output.txt', false, true)]
        })
        expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('private contents')
        writeFileSync(file, JSON.stringify({ tracked: [] }))
        expect((await fetch(tree)).status).toBe(404)
    })

    test('rejects traversal, Git metadata, links and non-directory requests', async () => {
        const root = emptyRepository(join(sandbox.path, 'project'))
        const outside = join(sandbox.path, 'private')
        mkdirSync(join(outside, 'nested'), { recursive: true })
        mkdirSync(join(root, 'folder'))
        writeFileSync(join(root, 'file.txt'), 'private')
        symlinkSync(outside, join(root, 'link'), 'junction')
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const tree = `${url}/${entry.id}/tree`
        const list = await (await fetch(tree)).json()
        expect(list).toMatchObject({
            entries: expect.arrayContaining([
                { name: 'link', directory: false, link: true, ignored: false }
            ])
        })
        for (const path of [
            '.git',
            '.GiT/objects',
            'folder/../.git',
            '../private',
            outside,
            'C:\\private',
            'folder//test',
            './folder',
            'link',
            'link/nested',
            'file.txt',
            'nul\0byte'
        ]) {
            const response = await fetch(`${tree}?path=${encodeURIComponent(path)}`)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'Invalid repository directory.' })
        }
        expect((await fetch(`${tree}?path=folder&path=folder`)).status).toBe(400)
        expect((await fetch(`${tree}?path=missing`)).status).toBe(404)
        expect((await fetch(`${url}/${encodeURIComponent(root)}/tree`)).status).toBe(404)
    })

    test('keeps filesystem entries available when Git cannot decorate them', async () => {
        const root = emptyRepository(join(sandbox.path, 'project'))
        writeFileSync(join(root, '.hidden'), 'private')
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        jest.replaceProperty(process, 'env', { ...process.env, PATH: sandbox.path })
        expect(await (await fetch(`${url}/${entry.id}/tree`)).json()).toEqual({
            entries: [{ name: '.hidden', directory: false, ignored: false, link: false }],
            ignoreAvailable: false
        })
    })

    test('resolves only currently configured IDs, including roots with the same name', async () => {
        const first = emptyRepository(join(sandbox.path, 'one', 'Project'))
        const second = emptyRepository(join(sandbox.path, 'two', 'Project'))
        const url = await serveRepositories([])
        expect(await repositories(url)).toEqual([])
        writeFileSync(file, JSON.stringify({ tracked: [first, second] }))
        const entries = await repositories(url)
        expect(entries).toEqual(
            [first, second].map((path) => ({
                id: expect.any(String),
                name: 'Project',
                path,
                available: true
            }))
        )
        const [a, b] = entries
        expect(a.id).not.toBe(b.id)
        writeFileSync(file, JSON.stringify({ tracked: [second] }))
        for (const id of [a.id, encodeURIComponent(second), '..%2FProject']) {
            const response = await fetch(`${url}/${id}/status`)
            expect(response.status).toBe(404)
            expect(await response.json()).toEqual({ error: 'Repository is not tracked.' })
        }
        expect(await (await fetch(`${url}/${b.id}/status`)).json()).toMatchObject({
            id: b.id,
            name: 'Project',
            path: second
        })
    })

    test('reads fresh native Git status, preserves unusual paths and respects ignore rules', async () => {
        const root = emptyRepository(join(sandbox.path, 'example project'))
        const git = join(root, '.git')
        const before = readdirSync(git)
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const status = `${url}/${entry.id}/status`
        const initial = await fetch(status)
        expect(initial.headers.get('cache-control')).toBe('no-store')
        expect(await initial.json()).toEqual({
            ...entry,
            branch: 'main',
            head: null,
            detached: false,
            unborn: true,
            files: []
        })
        const name = process.platform === 'win32' ? '-two  雪.txt' : '-two  雪\t\n"file".txt'
        mkdirSync(join(root, 'dir'))
        writeFileSync(join(root, 'dir', name), 'private file contents')
        writeFileSync(join(root, '.gitignore'), 'ignored\n')
        writeFileSync(join(root, 'ignored'), 'secret')
        const result = (await (await fetch(status)).json()) as { files: unknown[] }
        expect(result.files).toEqual(
            ['.gitignore', `dir/${name}`].map((path) => ({
                path,
                staged: null,
                unstaged: null,
                untracked: true,
                conflicted: false
            }))
        )
        expect(readFileSync(join(root, 'dir', name), 'utf8')).toBe('private file contents')
        expect(readFileSync(join(git, 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
        expect(readdirSync(git)).toEqual(before)
    })

    test('ignores inherited Git paths and disables repository filesystem monitor commands', async () => {
        const root = emptyRepository(join(sandbox.path, 'root'))
        writeFileSync(
            join(root, '.git', 'config'),
            '[core]\n    fsmonitor = echo invoked > helper-ran\n[filter "example"]\n    clean = echo invoked > helper-ran\n    required = true\n'
        )
        const other = emptyRepository(join(sandbox.path, 'other'))
        writeFileSync(join(other, 'private'), 'secret')
        jest.replaceProperty(process, 'env', {
            ...process.env,
            GIT_DIR: join(other, '.git'),
            GIT_WORK_TREE: other
        })
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const response = await fetch(`${url}/${entry.id}/status`)
        expect(await response.json()).toMatchObject({ path: root, files: [] })
        expect(readdirSync(root)).toEqual(['.git'])
    })

    test('reports missing roots, nested non-roots, redirected paths and Git failures', async () => {
        const root = emptyRepository(join(sandbox.path, 'parent'))
        const nested = join(root, 'nested')
        const broken = join(root, 'broken')
        mkdirSync(nested)
        mkdirSync(join(broken, '.git'), { recursive: true })
        const link = join(sandbox.path, 'link')
        symlinkSync(root, link, 'junction')
        const url = await serveRepositories([join(root, 'missing'), nested, link, broken])
        const entries = await repositories(url)
        for (const entry of entries.slice(0, 3)) {
            expect(entry.available).toBe(false)
            const result = await fetch(`${url}/${entry.id}/status`)
            expect(result.status).toBe(409)
            expect(await result.json()).toEqual({ error: 'Tracked repository is unavailable.' })
        }
        const failure = await fetch(`${url}/${entries[3].id}/status`)
        expect(failure.status).toBe(500)
        expect(await failure.json()).toMatchObject({
            error: expect.stringContaining('Git status failed')
        })
    })

    test('lists without Git and reports an unavailable executable on inspection', async () => {
        jest.replaceProperty(process, 'env', { ...process.env, PATH: sandbox.path })
        const url = await serveRepositories([emptyRepository(join(sandbox.path, 'root'))])
        const [entry] = await repositories(url)
        for (const route of ['status', 'history']) {
            const response = await fetch(`${url}/${entry.id}/${route}`)
            expect(response.status).toBe(503)
            expect(await response.json()).toEqual({
                error: 'Git was not found on the server PATH.'
            })
        }
    })

    test('returns the newest logs in chronological order without consuming them', async () => {
        const append = jest.spyOn(LogBuffer.prototype, 'append')
        const url = new URL('/api/logs', await serveRepositories([]))
        // Fill the actual listener's buffer without creating hundreds of repository watchers.
        const logs = append.mock.contexts[0] as LogBuffer
        for (let i = 0; i <= 1000; i++) logs.append('INFO', `Event ${i}`)
        const retained = logs.recent()
        expect(retained).toHaveLength(1000)
        const read = async (query = '') => {
            const response = await fetch(url.href + query)
            expect(response.status).toBe(200)
            expect(response.headers.get('cache-control')).toBe('no-store')
            expect(response.headers.get('content-type')).toContain('application/json')
            return response.json()
        }
        expect(await read()).toEqual(retained.slice(-20))
        expect(await read('?count=3')).toEqual(retained.slice(-3))
        expect(await read('?count=001')).toEqual(retained.slice(-1))
        expect(await read('?count=all')).toEqual(retained)
        expect(await read('?count=2000')).toEqual(retained)
        expect(await read(`?count=${'9'.repeat(400)}`)).toEqual(retained)
        expect(logs.recent()).toEqual(retained)
    })

    test('returns an empty array when there are no log entries', async () => {
        // Normally startup itself supplies the first entry.
        jest.spyOn(LogBuffer.prototype, 'append').mockImplementationOnce(() => {})
        const url = new URL('/api/logs', await serveRepositories([]))
        for (const query of ['', '?count=1', '?count=all']) {
            const response = await fetch(url.href + query)
            expect(response.status).toBe(200)
            expect(await response.json()).toEqual([])
        }
    })

    test('rejects malformed log queries and prevents clearing the log over HTTP', async () => {
        const url = new URL('/api/logs', await serveRepositories([]))
        for (const query of [
            'count=',
            'count=0',
            'count=-1',
            'count=%2B1',
            'count=1.5',
            'count=1e2',
            'count=%201',
            'count=ALL',
            'count=1&count=all',
            'count=3&other=1',
            'limit=5'
        ]) {
            const response = await fetch(`${url}?${query}`)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: expect.stringContaining('count') })
        }
        expect((await fetch(url, { method: 'DELETE' })).status).toBe(404)
        expect(await (await fetch(url)).json()).toEqual([
            expect.stringContaining('INFO  Server listening')
        ])
    })

    test('keeps log access subject to Host and Origin checks even with invalid saved settings', async () => {
        const url = new URL('/api/logs', await serveRepositories([]))
        writeFileSync(file, '{')
        const [denied] = await once(
            get(url, { headers: { Host: `other.invalid:${url.port}` } }),
            'response'
        )
        denied.resume()
        expect(denied.statusCode).toBe(403)
        const foreign = await fetch(url, {
            headers: { Origin: `http://other.invalid:${url.port}` }
        })
        expect(foreign.status).toBe(403)
        const local = await fetch(url, { headers: { Origin: url.origin } })
        expect(local.status).toBe(200)
        expect((await local.json())[0]).toContain('INFO  Server listening')
    })

    test('returns only effective saved settings and rereads editor replacements without writing', async () => {
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        listener = await startServer(file, { secure: false })
        const url = `http://${host}:${port}/api/config`
        const response = await fetch(url)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({ host, port, secure: true, tracked: [] })

        const root = join(sandbox.path, 'unavailable project')
        const saved = JSON.stringify({
            secure: false,
            tracked: [root, root],
            extra: { private: true }
        })
        writeFileSync(`${file}.new`, saved)
        renameSync(`${file}.new`, file)
        expect(await (await fetch(url)).json()).toEqual({
            host: '0.0.0.0',
            port: 9448,
            secure: false,
            tracked: [root]
        })
        expect(readFileSync(file, 'utf8')).toBe(saved)
    })

    test('keeps settings and tracking read-only over HTTP', async () => {
        const root = emptyRepository(join(sandbox.path, 'tracked'))
        const url = await serveRepositories([root])
        const [entry] = await repositories(url)
        const original = readFileSync(file, 'utf8')
        for (const [method, path] of [
            ['PATCH', '/api/config'],
            ['PUT', '/api/config'],
            ['POST', '/api/repositories'],
            ['DELETE', `/api/repositories/${entry.id}`]
        ]) {
            const response = await fetch(new URL(path, url), {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ port: 9123, tracked: [] })
            })
            expect(response.status).toBe(404)
        }
        expect(readFileSync(file, 'utf8')).toBe(original)
    })

    test('compares the active listener with saved settings until a restart or a revert', async () => {
        const url = new URL('/api/status', await serveRepositories([]))
        const active = { host, port: Number(url.port), secure: false }
        const status = async () => {
            const response = await fetch(url)
            expect(response.status).toBe(200)
            expect(response.headers.get('cache-control')).toBe('no-store')
            return response.json()
        }
        const unchanged = {
            listener: active,
            insecureOverride: false,
            pendingRestart: []
        }
        expect(await status()).toMatchObject(unchanged)
        const tracked = [emptyRepository(join(sandbox.path, 'private project'))]
        writeFileSync(file, JSON.stringify({ ...active, tracked, extra: 'private value' }))
        expect(await status()).toEqual({
            ...unchanged,
            name: 'januslens',
            version: metadata.version,
            pid: process.pid,
            uptime: expect.any(Number)
        })
        const reserved = createServer().listen(0, host)
        await once(reserved, 'listening')
        const { port } = reserved.address() as AddressInfo
        await reserved[Symbol.asyncDispose]()
        const next = { ...active, port }
        writeFileSync(file, JSON.stringify(next))
        expect((await status()).pendingRestart).toEqual(['port'])
        writeFileSync(file, JSON.stringify({ host: 'localhost', port, secure: true }))
        expect(await status()).toMatchObject({
            listener: active,
            pendingRestart: ['host', 'port', 'secure']
        })
        writeFileSync(file, JSON.stringify(active))
        expect(await status()).toMatchObject(unchanged)

        writeFileSync(file, JSON.stringify(next))
        expect((await status()).pendingRestart).toEqual(['port'])
        await listener?.[Symbol.asyncDispose]()
        listener = await startServer(file)
        url.port = String(port)
        expect(await status()).toMatchObject({ ...unchanged, listener: next })
    })

    test('reports missing and malformed settings without recreating or repairing the file', async () => {
        const url = new URL('/api/config', await serveRepositories([]))
        const failure = async () => {
            const response = await fetch(url)
            expect(response.status).toBe(500)
            expect(await response.json()).toEqual({
                error: 'Cannot read or validate the JanusLens configuration.'
            })
            const status = await fetch(new URL('/api/status', url))
            expect(status.status).toBe(200)
            expect(await status.json()).toMatchObject({ pid: process.pid, pendingRestart: null })
        }
        unlinkSync(file)
        await failure()
        expect(() => readFileSync(file)).toThrow(/ENOENT/)
        writeFileSync(file, '{broken')
        await failure()
        expect(readFileSync(file, 'utf8')).toBe('{broken')
        writeFileSync(file, '{}')
        expect((await fetch(url)).status).toBe(200)
    })

    test('fails closed after a bad configuration edit and keeps private details out of errors', async () => {
        const url = await serveRepositories([emptyRepository(join(sandbox.path, 'root'))])
        const [entry] = await repositories(url)
        writeFileSync(file, '{"port":"private value"}')
        for (const endpoint of [new URL('/api/config', url), url, `${url}/${entry.id}/status`]) {
            const response = await fetch(endpoint)
            expect(response.status).toBe(500)
            expect(await response.json()).toEqual({
                error: 'Cannot read or validate the JanusLens configuration.'
            })
        }
    })

    test('requests the default address on first use without opening a public listener', async () => {
        const listen = jest.spyOn(NetServer.prototype, 'listen').mockImplementation(() => {
            throw new Error('simulated bind failure')
        })
        await expect(startServer(file)).rejects.toThrow(
            'Cannot listen on 0.0.0.0:9448: simulated bind failure'
        )
        expect(listen).toHaveBeenCalledWith(9448, '0.0.0.0')
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
            host: '0.0.0.0',
            port: 9448,
            secure: true,
            tracked: []
        })
    })

    test('resolves only when ready and serves the dark viewer and its local assets', async () => {
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        const originalTitle = process.title
        listener = await startServer(file, { secure: false })
        expect(process.title).toBe(originalTitle)
        expect(listener.listening).toBe(true)
        expect(listener.address()).toMatchObject({ address: host, port })
        const base = `http://${host}:${port}`
        const response = await fetch(`${base}/`)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toContain('text/html')
        const page = await response.text()
        expect(page).toContain('<h1>JanusLens</h1>')
        expect(page).toContain('<title>JanusLens</title>')
        expect(page).toContain(`v${metadata.version}`)
        expect(page).toContain('aria-label="Select repository"')
        expect(page).toContain('id="refresh"')
        expect(page).toContain('Changed files')
        expect(page).toContain('name="color-scheme" content="dark"')
        expect(page).toContain('src="/januslens.svg"')
        expect(page).not.toContain('rel="manifest"')
        expect(page).not.toContain('apple-mobile-web-app-title')
        for (const path of ['/manifest.webmanifest', '/sw.js', '/offline.html']) {
            expect((await fetch(base + path)).status).toBe(404)
        }
        expect(page).not.toMatch(/https?:\/\//i)
        expect(page).toContain('src="/viewer.js"')
        expect(page).toContain('src="/highlight.js"')
        for (const asset of [
            'marked',
            'purify',
            'markdown',
            'diff',
            'jsdiff',
            'review',
            'live',
            'uptime'
        ]) {
            const resource = await fetch(`${base}/${asset}.js`)
            expect(resource.status).toBe(200)
            expect(resource.headers.get('content-type')).toContain('javascript')
        }
        expect((await fetch(`${base}/highlight.js`)).headers.get('content-type')).toContain(
            'javascript'
        )
        const renderer = await fetch(`${base}/source.js`)
        expect(renderer.status).toBe(200)
        expect(await renderer.text()).not.toMatch(/declare const hljs|\.innerHTML/)
        expect((await fetch(`${base}/source.ts`)).status).toBe(404)
        expect(page).toContain('href="/viewer.css"')
        const script = await fetch(`${base}/viewer.js`)
        expect(script.status).toBe(200)
        expect(script.headers.get('content-type')).toContain('javascript')
        const source = await script.text()
        expect(source).toContain('/api/repositories')
        expect(source).not.toMatch(/import type|\.innerHTML/)
        const style = await fetch(`${base}/viewer.css`)
        expect(style.headers.get('content-type')).toContain('text/css')
        expect(await style.text()).toBe(
            readFileSync(new URL('../public/viewer.css', import.meta.url), 'utf8')
        )
        expect((await fetch(`${base}/viewer.ts`)).status).toBe(404)

        const logo = await fetch(`${base}/januslens.svg`)
        expect(logo.status).toBe(200)
        expect(logo.headers.get('content-type')).toContain('image/svg+xml')
        expect(await logo.text()).toBe(
            readFileSync(new URL('../docs/januslens.svg', import.meta.url), 'utf8')
        )
        const status = await fetch(`${base}/api/status`)
        expect(status.status).toBe(200)
        expect(await status.json()).toEqual({
            name: 'januslens',
            version: metadata.version,
            pid: process.pid,
            uptime: expect.any(Number),
            listener: { host, port, secure: false },
            insecureOverride: true,
            pendingRestart: ['secure']
        })
        const other = await fetch(`${base}/package.json`)
        expect(other.status).toBe(404)
        await other.text()
    })

    test.each([
        ['Workstation', 'Workstation'],
        ['lab"><script>', 'lab-script-']
    ])('serves PWA names and fresh HTTPS assets for %s', async (hostname, label) => {
        jest.spyOn(os, 'hostname').mockReturnValue(hostname)
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        listener = await startServer(file)
        const ca = readFileSync(join(certificateDirectory(file), 'ca.crt'))
        const asset = async (path: string, type: string) => {
            const client = httpsGet(`https://${host}:${port}${path}`, { ca, agent: false })
            const [response] = await once(client, 'response')
            expect(response.statusCode).toBe(200)
            expect(response.headers['content-type']).toContain(type)
            expect(response.headers['cache-control']).toBe('no-store')
            return readBuffer(response)
        }
        const page = await asset('/', 'text/html')
        expect(page.toString()).toContain('rel="manifest" href="/manifest.webmanifest"')
        expect(page.toString()).toContain(`name="apple-mobile-web-app-title" content="${label}"`)
        expect(page.toString()).toContain('<title>JanusLens</title>')
        expect(page.toString()).toContain('rel="icon" href="/januslens.svg"')
        const manifest = JSON.parse(
            (await asset('/manifest.webmanifest', 'application/manifest+json')).toString()
        )
        expect(manifest).toMatchObject({
            name: `${label} — JanusLens`,
            short_name: label,
            description: 'Observe. Compare. Review.',
            id: '/',
            start_url: '/',
            scope: '/',
            display: 'standalone',
            orientation: 'any',
            theme_color: '#15181f',
            background_color: '#101216'
        })
        expect(manifest.icons).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ sizes: '192x192' }),
                expect.objectContaining({ sizes: '512x512' }),
                expect.objectContaining({ purpose: 'maskable' })
            ])
        )
        for (const icon of manifest.icons) {
            const bytes = await asset(icon.src, 'image/png')
            expect(bytes.toString('ascii', 1, 4)).toBe('PNG')
            expect(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`).toBe(icon.sizes)
        }
        for (const path of ['/sw.js', '/viewer.js']) await asset(path, 'javascript')
        await asset('/viewer.css', 'text/css')
        await asset('/api/status', 'application/json')
        const offline = (await asset('/offline.html', 'text/html')).toString()
        expect(offline).toContain('Observe. Compare. Review.')
        expect(offline).toContain('<svg')
        expect(offline).not.toMatch(/\b(?:src|href)=/)
    })

    test('serves the viewer and API over verified HTTPS and reuses the certificate on restart', async () => {
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        listener = await startServer(file)
        const directory = certificateDirectory(file)
        const ca = readFileSync(join(directory, 'ca.crt'))
        const certificate = readFileSync(join(directory, 'server.crt'))
        const base = `https://${host}:${port}`
        const request = async (path: string, options: RequestOptions = {}) => {
            const client = httpsGet(base + path, { ca, agent: false, ...options })
            const [response] = await once(client, 'response')
            return { status: response.statusCode, body: await readText(response) }
        }
        expect(listener.address()).toMatchObject({ address: host, port })
        expect((await request('/')).body).toContain('<title>JanusLens</title>')
        expect((await request('/viewer.js')).status).toBe(200)
        expect((await request('/certificates/server.key')).status).toBe(404)
        expect((await request('/certificates/ca.key')).status).toBe(404)
        const status = await request('/api/status', { headers: { Origin: base } })
        expect(status.status).toBe(200)
        expect(JSON.parse(status.body)).toMatchObject({ name: 'januslens', pid: process.pid })
        const config = await request('/api/config', { headers: { Origin: base } })
        expect(config.status).toBe(200)
        expect(JSON.parse(config.body)).toEqual({ host, port, secure: true, tracked: [] })
        const logs = await request('/api/logs', { headers: { Origin: base } })
        expect(logs.status).toBe(200)
        expect(JSON.parse(logs.body)).toEqual([
            expect.stringContaining(`INFO  Server listening on ${base}.`)
        ])
        for (const origin of [`http://${host}:${port}`, `https://other.invalid:${port}`, 'null']) {
            const headers = { Origin: origin, 'X-Forwarded-Proto': 'http' }
            expect((await request('/api/status', { headers })).status).toBe(403)
            expect((await request('/api/config', { headers })).status).toBe(403)
            expect((await request('/api/logs', { headers })).status).toBe(403)
        }
        await expect(request('/', { ca: [] })).rejects.toMatchObject({
            code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
        })
        await expect(request('/', { servername: 'other.invalid' })).rejects.toMatchObject({
            code: 'ERR_TLS_CERT_ALTNAME_INVALID'
        })
        await expect(fetch(`http://${host}:${port}/`)).rejects.toThrow()
        await listener[Symbol.asyncDispose]()
        listener = await startServer(file, { secure: true })
        expect((await request('/api/repositories')).body).toBe('[]')
        expect(readFileSync(join(directory, 'server.crt'))).toEqual(certificate)
    })

    test('fails HTTPS startup with an incomplete CA and allows explicit HTTP without repairs', async () => {
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        const directory = certificateDirectory(file)
        mkdirSync(directory)
        writeFileSync(join(directory, 'ca.crt'), 'incomplete')
        await expect(startServer(file, { secure: true })).rejects.toThrow(
            'januslens config --recert-ca'
        )
        listener = await startServer(file, { secure: false })
        expect((await fetch(`http://${host}:${port}/api/status`)).status).toBe(200)
        expect(readdirSync(directory)).toEqual(['ca.crt'])
        expect(readFileSync(join(directory, 'ca.crt'), 'utf8')).toBe('incomplete')
    })

    test.each(['{"port":', '{"port":0}', '{"host":"not a hostname"}', '{"tracked":[42]}'])(
        'rejects invalid settings before binding (case %#)',
        async (text) => {
            writeFileSync(file, text)
            const listen = jest.spyOn(NetServer.prototype, 'listen')
            await expect(startServer(file)).rejects.toThrow(file)
            expect(listen).not.toHaveBeenCalled()
            expect(readFileSync(file, 'utf8')).toBe(text)
        }
    )

    test('rejects an occupied port and reports no foreground success or fallback', async () => {
        const port = await reservePort()
        const message = `Cannot listen on ${host}:${port}: Port already in use (EADDRINUSE).`
        await expect(startServer(file)).rejects.toThrow(message)
        const entry = fileURLToPath(new URL('../src/server.ts', import.meta.url))
        const result = spawnSync(process.execPath, [entry], {
            cwd: sandbox.path,
            env,
            encoding: 'utf8',
            timeout: 5000
        })
        expect(result.error).toBeUndefined()
        expect(result.status).toBe(1)
        expect(result.stdout).toBe('')
        expect(result.stderr).toBe(`JanusLens startup failed: ${message}\n`)
        expect(listener?.listening).toBe(true)
    })

    test('programmatic shutdown releases the configured port', async () => {
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        listener = await startServer(file)
        const closed = once(listener, 'close')
        listener.close()
        await closed
        expect(listener.listening).toBe(false)
        listener = createServer().listen(port, host)
        await once(listener, 'listening')
    })
})
