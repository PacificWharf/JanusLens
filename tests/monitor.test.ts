import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync
} from 'node:fs'
import { createServer, get, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals'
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
    let server: Server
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
        const close = once(first, 'close')
        const otherClose = once(also, 'close')
        await server[Symbol.asyncDispose]()
        expect((await close)[0]).toBe(1001)
        expect((await otherClose)[0]).toBe(1001)
    })
    test('shares the HTTPS listener with same-origin WSS subscriptions and closes them on shutdown', async () => {
        await server[Symbol.asyncDispose]()
        server = await startServer(config, { secure: true })
        const ca = readFileSync(join(certificateDirectory(config), 'ca.crt'))
        const url = `wss://${host}:${port}/ws`
        const origin = `https://${host}:${port}`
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
        writeFileSync(config, '{')
        expect(await next(client)).toEqual({ type: 'configuration' })
        const fresh = emptyRepository(join(sandbox.path, 'fresh'))
        write([fresh, join(sandbox.path, 'missing')])
        expect(await next(client)).toEqual({ type: 'configuration' })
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
        const list = await fetch(`${base}/api/repositories`)
        expect((await list.json())[0]).toMatchObject({ available: false })
        renameSync(moved, root)
        await configuration()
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
