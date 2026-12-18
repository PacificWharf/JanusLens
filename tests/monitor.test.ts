import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
    mkdirSync,
    mkdtempDisposableSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync
} from 'node:fs'
import { createServer, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import { FSWatcher } from 'chokidar'
import { WebSocket } from 'ws'
import { certificateDirectory } from '../src/config.ts'
import { startServer } from '../src/server.ts'
import { repositoryId } from '../src/monitor.ts'
import { emptyRepository } from './repository.ts'

describe('live repository notifications', () => {
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let root: string
    let second: string
    let config: string
    let port: number
    let server: Awaited<ReturnType<typeof startServer>>
    let base: string
    const host = '127.0.0.1'
    const put = (path: string, text: string) => writeFileSync(join(root, path), text)
    const git = (...args: string[]) =>
        execFileSync('git', args, {
            cwd: root,
            env: {
                ...Object.fromEntries(
                    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
                ),
                HOME: sandbox.path,
                GIT_CONFIG_GLOBAL: devNull,
                GIT_CONFIG_NOSYSTEM: '1'
            }
        })
    const write = (tracked: string[]) => {
        const temp = join(sandbox.path, 'temp')
        writeFileSync(temp, JSON.stringify({ host, port, secure: false, tracked }))
        renameSync(temp, config)
    }
    beforeEach(async () => {
        sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens live-'))
        config = join(sandbox.path, 'config.json')
        root = emptyRepository(join(sandbox.path, 'project'))
        second = emptyRepository(join(sandbox.path, 'other'))
        put('.gitignore', 'AGENTS.md\nnode_modules/\n')
        put('AGENTS.md', 'ignored')
        put('tracked', 'initial')
        const listener = createServer().listen(0, host)
        await once(listener, 'listening')
        ;({ port } = listener.address() as AddressInfo)
        await listener[Symbol.asyncDispose]()
        write([root, second])
        server = await startServer(config)
        base = `http://${host}:${port}`
    })
    afterEach(async () => {
        if (server.listening) await server[Symbol.asyncDispose]()
        sandbox.remove()
    })
    const socket = (origin = base, authority = `${host}:${port}`) =>
        new WebSocket(`ws://${host}:${port}/ws`, { origin, headers: { Host: authority } })
    const subscribe = async (path: string, client = socket()) => {
        await once(client, 'open')
        client.send(JSON.stringify({ type: 'subscribe', id: repositoryId(path) }))
        // A native pong puts the subscription before the fixture edit on the wire.
        client.ping()
        await once(client, 'pong')
        return client
    }
    const next = async (client: WebSocket) => {
        const [message] = await once(client, 'message', { signal: AbortSignal.timeout(3000) })
        return JSON.parse(message.toString())
    }
    test('isolates server histories and discards them on shutdown and restart without writing logs', async () => {
        const reserved = createServer().listen(0, host)
        await once(reserved, 'listening')
        const { port: otherPort } = reserved.address() as AddressInfo
        await reserved[Symbol.asyncDispose]()
        const otherFile = join(sandbox.path, 'other.json')
        writeFileSync(otherFile, JSON.stringify({ host, port: otherPort, secure: false }))
        const files = () => readdirSync(sandbox.path, { recursive: true }).sort()
        const before = files()
        const original = readFileSync(config)
        const other = await startServer(otherFile)
        try {
            server.emit('error', new Error('private listener detail'))
            expect(server.recentLogs()).toEqual([
                expect.stringContaining(`INFO  Server listening on ${base}.`),
                expect.stringMatching(/ERROR Server listener failed\.$/)
            ])
            const stopped = server
            await stopped[Symbol.asyncDispose]()
            expect(stopped.recentLogs()).toEqual([])
            expect(other.recentLogs()).toEqual([
                expect.stringContaining(`http://${host}:${otherPort}`)
            ])
            server = await startServer(config)
            expect(server.recentLogs()).toEqual([
                expect.stringContaining(`INFO  Server listening on ${base}.`)
            ])
            expect(stopped.recentLogs()).toEqual([])
        } finally {
            await other[Symbol.asyncDispose]()
        }
        await server[Symbol.asyncDispose]()
        expect(other.recentLogs()).toEqual([])
        expect(files()).toEqual(before)
        expect(readFileSync(config)).toEqual(original)
    })
    test('reports watcher failures without retaining error details or disabling HTTP', async () => {
        await server[Symbol.asyncDispose]()
        const add = jest.spyOn(FSWatcher.prototype, 'add')
        server = await startServer(config)
        const fail = (path: string) => {
            const index = add.mock.calls.findIndex(([watched]) => watched === path)
            const watcher = add.mock.contexts[index] as FSWatcher
            watcher.emit('error', new Error('private watcher detail'))
        }
        fail(root)
        fail(sandbox.path)
        expect(server.recentLogs(2)).toEqual([
            expect.stringContaining(
                `ERROR Repository ${repositoryId(root).slice(0, 10)} watcher failed.`
            ),
            expect.stringContaining('ERROR Configuration watcher failed.')
        ])
        expect(server.recentLogs().join('\n')).not.toContain('private watcher detail')
        expect((await fetch(`${base}/api/status`)).status).toBe(200)
    })
    test('records changed settings by name without logging their values or unchanged reloads', async () => {
        const client = await subscribe(root)
        write([root])
        await next(client)
        const settings = {
            host: 'example.invalid',
            port: port === 9448 ? 9449 : 9448,
            tracked: [root]
        }
        writeFileSync(config, JSON.stringify(settings))
        await next(client)
        writeFileSync(config, JSON.stringify({ ...settings, extra: 'private' }))
        await next(client)
        expect(server.recentLogs()).toEqual([
            expect.stringContaining('INFO  Server listening'),
            expect.stringContaining('INFO  Configuration changed (tracked).'),
            expect.stringContaining('INFO  Configuration changed (host, port, secure).')
        ])
        expect(server.recentLogs().join('\n')).not.toMatch(/private|example\.invalid/)
    })
    test('reports each failed Git request to the caller but logs the error once without private data', async () => {
        const id = repositoryId(root)
        writeFileSync(join(root, '.git', 'config'), 'private broken config')
        for (const query of ['private', 'another']) {
            const result = await fetch(`${base}/api/repositories/${id}/status?private=${query}`)
            expect(result.status).toBe(500)
        }
        const logs = server.recentLogs()
        expect(logs).toHaveLength(2)
        expect(logs[1]).toContain(`ERROR Repository ${id.slice(0, 10)}: Git status failed.`)
        expect(logs[1]).not.toContain('private')
        expect(logs[1]).not.toContain(root)
    })
    test('coalesces ignored and working edits, skips dependencies and isolates subscriptions', async () => {
        const first = await subscribe(root)
        const also = await subscribe(root)
        const other = await subscribe(second)
        const messages: string[] = []
        first.on('message', (msg) => messages.push(String(msg)))
        const unrelated: string[] = []
        other.on('message', (msg) => unrelated.push(String(msg)))
        const both = Promise.all([next(first), next(also)])
        for (let i = 0; i < 10; i++) put('tracked', String(i))
        put('AGENTS.md', 'updated')
        put('new file', 'new')
        mkdirSync(join(root, 'node_modules'))
        put('node_modules/lib', 'library')
        const [event, copy] = await both
        expect(event).toEqual(copy)
        expect(event).toMatchObject({ type: 'repository', id: repositoryId(root), git: false })
        expect(event.paths.sort()).toEqual(['AGENTS.md', 'new file', 'tracked'])
        await wait(350)
        expect(messages).toHaveLength(1)
        expect(unrelated).toEqual([])
        renameSync(join(root, 'new file'), join(root, 'renamed'))
        expect((await next(first)).paths).toContain('renamed')
        mkdirSync(join(root, 'new dir'))
        expect((await next(first)).paths).toContain('new dir')
        rmSync(join(root, 'new dir'), { recursive: true })
        expect((await next(first)).paths).toContain('new dir')
        const url = `${base}/api/repositories/${repositoryId(root)}`
        for (const endpoint of ['status', 'file?path=AGENTS.md', 'versions?path=tracked']) {
            expect((await fetch(`${url}/${endpoint}`)).status).toBe(200)
        }
        expect(server.recentLogs()).toEqual([expect.stringContaining('INFO  Server listening')])
        const close = once(first, 'close')
        const otherClose = once(also, 'close')
        await server[Symbol.asyncDispose]()
        expect((await close)[0]).toBe(1001)
        expect((await otherClose)[0]).toBe(1001)
    })
    test('keeps browser notifications and live diagnostics on separate subscriptions', async () => {
        const browser = await subscribe(root)
        const stream = await subscribe(root)
        stream.send('{"type":"monitor"}')
        stream.ping()
        await once(stream, 'pong')
        const entries: unknown[] = []
        stream.on('message', (raw) => entries.push(JSON.parse(raw.toString())))
        const notice = next(browser)
        put('tracked', 'new file contents')
        expect(await notice).toMatchObject({ type: 'repository', paths: ['tracked'] })
        const changed = next(browser)
        const logged = next(stream)
        write([root])
        expect(await changed).toEqual({ type: 'configuration' })
        const expected = { type: 'log', entry: server.recentLogs(1)[0] }
        expect(expected.entry).toContain('INFO  Configuration changed (tracked).')
        expect(await logged).toEqual(expected)
        stream.ping()
        await once(stream, 'pong')
        expect(entries).toEqual([expected])
    })
    test('shares the HTTPS listener with same-origin WSS subscriptions and closes them on shutdown', async () => {
        await server[Symbol.asyncDispose]()
        server = await startServer(config, { secure: true })
        const ca = readFileSync(join(certificateDirectory(config), 'ca.crt'))
        const url = `wss://${host}:${port}/ws`
        const origin = `https://${host}:${port}`
        expect(server.recentLogs()).toEqual([
            expect.stringContaining(`INFO  Server listening on ${origin}.`)
        ])
        for (const denied of [undefined, base, `https://other.invalid:${port}`]) {
            const rejected = new WebSocket(url, { ca, origin: denied })
            const [error] = await once(rejected, 'error')
            expect(error.message).toContain('403')
        }
        const client = await subscribe(root, new WebSocket(url, { ca, origin }))
        const notice = next(client)
        put('tracked', 'updated over WSS')
        expect(await notice).toMatchObject({
            type: 'repository',
            id: repositoryId(root),
            paths: ['tracked']
        })
        const closed = once(client, 'close')
        await server[Symbol.asyncDispose]()
        expect((await closed)[0]).toBe(1001)
        expect(server.listening).toBe(false)
    })
    test('omits private certificate paths from notifications for a tracked parent', async () => {
        const parent = emptyRepository(sandbox.path)
        const client = await subscribe(root)
        write([parent])
        expect(await next(client)).toEqual({ type: 'configuration' })
        const watching = await subscribe(parent)
        const event = next(watching)
        mkdirSync(join(parent, 'certificates'))
        writeFileSync(join(parent, 'certificates', 'ca.key'), 'placeholder')
        writeFileSync(join(parent, 'notes'), 'visible')
        expect(await event).toMatchObject({ type: 'repository', paths: ['notes'] })
    })
    test('notifies for real index, commit and branch transitions', async () => {
        const client = await subscribe(root)
        git('add', '-A', '--', '.')
        expect(await next(client)).toMatchObject({ type: 'repository', git: true, paths: [] })
        git(
            '-c',
            'user.name=JanusLens',
            '-c',
            'user.email=test@example.invalid',
            'commit',
            '-m',
            'fixture'
        )
        expect(await next(client)).toMatchObject({ type: 'repository', git: true, paths: [] })
        git('switch', '-c', 'live-test')
        expect(await next(client)).toMatchObject({ type: 'repository', git: true, paths: [] })
    })
    test('reloads atomic configuration replacements, stops removed watches and survives invalid JSON', async () => {
        const client = await subscribe(root)
        writeFileSync(config, '{"port":"private value"}')
        expect(await next(client)).toEqual({ type: 'configuration' })
        expect(server.recentLogs(1)[0]).toContain('ERROR Cannot read or validate')
        expect(server.recentLogs(1)[0]).not.toContain('private value')
        writeFileSync(config, '{')
        expect(await next(client)).toEqual({ type: 'configuration' })
        const fresh = emptyRepository(join(sandbox.path, 'fresh'))
        const missing = join(sandbox.path, 'missing')
        write([fresh, missing])
        expect(await next(client)).toEqual({ type: 'configuration' })
        const history = server.recentLogs()
        expect(history).toContainEqual(
            expect.stringContaining('INFO  Configuration reloaded successfully.')
        )
        expect(history).toContainEqual(
            expect.stringContaining(
                `WARN  Repository ${repositoryId(missing).slice(0, 10)} is unavailable.`
            )
        )
        const status = await fetch(`${base}/api/repositories/${repositoryId(root)}/status`)
        expect(status.status).toBe(404)
        client.send(JSON.stringify({ type: 'subscribe', id: repositoryId(fresh) }))
        put('removed', 'old')
        writeFileSync(join(fresh, 'new'), 'contents')
        expect(await next(client)).toMatchObject({
            type: 'repository',
            id: repositoryId(fresh),
            paths: ['new']
        })
    })
    test('keeps an unavailable root configured and resumes watching when it returns', async () => {
        const client = await subscribe(root)
        const moved = join(sandbox.path, 'moved')
        renameSync(root, moved)
        const configuration = async () => {
            let event = await next(client)
            while (event.type === 'repository') event = await next(client)
            expect(event.type).toBe('configuration')
        }
        await configuration()
        const label = `Repository ${repositoryId(root).slice(0, 10)}`
        expect(server.recentLogs()).toContainEqual(
            expect.stringContaining(`WARN  ${label} is unavailable.`)
        )
        const list = await fetch(`${base}/api/repositories`)
        expect((await list.json())[0]).toMatchObject({ available: false })
        renameSync(moved, root)
        await configuration()
        expect(server.recentLogs()).toContainEqual(
            expect.stringContaining(`INFO  ${label} is available again.`)
        )
        put('returned', 'new')
        expect(await next(client)).toMatchObject({ type: 'repository', paths: ['returned'] })
    }, 10000)
    test('rejects invalid subscriptions, cross-origin requests and unexpected authorities', async () => {
        const client = await subscribe(root)
        client.send(JSON.stringify({ type: 'subscribe', id: '../other' }))
        expect((await once(client, 'close'))[0]).toBe(1008)
        const foreign = `http://other.invalid:${port}`
        for (const denied of [
            () => socket(foreign),
            () => socket(foreign, `other.invalid:${port}`),
            () => socket('null'),
            () => new WebSocket(`ws://${host}:${port}/ws`)
        ]) {
            const [error] = await once(denied(), 'error')
            expect(error.message).toContain('403')
        }
        const [response] = await once(
            get(base, { headers: { Host: `other.invalid:${port}` } }),
            'response'
        )
        response.resume()
        expect(response.statusCode).toBe(403)
        expect((await fetch(base, { headers: { Origin: foreign } })).status).toBe(403)
        expect((await fetch(base, { headers: { Origin: base } })).status).toBe(200)
        const allowed = socket(`http://localhost:${port}`, `localhost:${port}`)
        await once(allowed, 'open')
        allowed.close()
    })
})
