import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
    existsSync,
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
    readdirSync,
    statSync,
    writeFileSync
} from 'node:fs'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals'
import { configPath } from '../src/config.ts'
import { findInstance } from '../src/instance.ts'

describe('detached start', () => {
    const host = '127.0.0.1'
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let env: NodeJS.ProcessEnv
    let file: string
    let record: string
    let port: number
    let listener: Server

    beforeEach(async () => {
        sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens start-'))
        env = {
            HOME: sandbox.path,
            USERPROFILE: sandbox.path,
            XDG_CONFIG_HOME: join(sandbox.path, 'xdg'),
            APPDATA: join(sandbox.path, 'Roaming')
        }
        file = configPath(process.platform, env, sandbox.path)
        record = join(dirname(file), 'runtime', 'instance.json')
        mkdirSync(dirname(file), { recursive: true })
        listener = createServer((socket) => socket.end('unrelated service')).listen(0, host)
        await once(listener, 'listening')
        const { port: reservedPort } = listener.address() as AddressInfo
        port = reservedPort
        writeFileSync(file, JSON.stringify({ host, port }))
    })

    // Only signal a verified instance from this test's private directory.
    const terminate = async () => {
        if (!existsSync(record)) return
        const instance = await findInstance(file)
        if (!instance || instance.pid === process.pid) return
        process.kill(instance.pid, 'SIGTERM')
        for (let attempt = 0; attempt < 100; attempt++) {
            try {
                process.kill(instance.pid, 0)
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
                throw error
            }
            await delay(20)
        }
        throw new Error(`Test server ${instance.pid} did not exit`)
    }

    afterEach(async () => {
        try {
            await terminate()
        } finally {
            if (listener.listening) await listener[Symbol.asyncDispose]()
            sandbox.remove()
        }
    })

    const start = () =>
        new Promise<{ code: number | string; stdout: string; stderr: string }>((resolve) => {
            execFile(
                process.execPath,
                [cli, 'start'],
                { cwd: sandbox.path, env, timeout: 4000 },
                (error, stdout, stderr) =>
                    resolve({ code: error ? (error.code ?? -1) : 0, stdout, stderr })
            )
        })

    test('reports the configured listener and serves the page immediately after CLI exit', async () => {
        await listener[Symbol.asyncDispose]()
        const original = readFileSync(file, 'utf8')
        const result = await start()
        const response = await fetch(`http://${host}:${port}/`)
        expect(await response.text()).toContain('Server running')
        const instance = await findInstance(file)
        expect(instance).toMatchObject({ address: host, port })
        expect(result).toEqual({
            code: 0,
            stdout: `JanusLens listening on ${host}:${port} (PID ${instance?.pid}).\n`,
            stderr: ''
        })
        expect(readFileSync(file, 'utf8')).toBe(original)
        expect(readdirSync(dirname(record))).toEqual(['instance.json'])
        const permissions = statSync(record).mode % 0o1000
        expect(process.platform === 'win32' || permissions === 0o600).toBe(true)
    })

    test('simultaneous starts report the same single listener', async () => {
        await listener[Symbol.asyncDispose]()
        const results = await Promise.all([start(), start()])
        const instance = await findInstance(file)
        expect(results.filter(({ stdout }) => stdout.includes('listening on'))).toHaveLength(1)
        for (const result of results) {
            expect(result).toMatchObject({ code: 0, stderr: '' })
            expect(result.stdout).toContain(`${host}:${port} (PID ${instance?.pid})`)
        }
    })

    test('recognizes the same live server even after settings change, without rewriting state', async () => {
        await listener[Symbol.asyncDispose]()
        expect((await start()).code).toBe(0)
        const instance = await findInstance(file)
        const before = statSync(record).mtimeMs
        writeFileSync(file, JSON.stringify({ host, port: port === 65535 ? 65534 : port + 1 }))
        expect(await start()).toEqual({
            code: 0,
            stdout: `JanusLens is already running on ${host}:${port} (PID ${instance?.pid}).\n`,
            stderr: ''
        })
        expect(await findInstance(file)).toEqual(instance)
        expect(statSync(record).mtimeMs).toBe(before)
    })

    test('reports invalid settings directly without publishing a running instance', async () => {
        writeFileSync(file, '{"port":0}')
        const result = await start()
        expect(result).toMatchObject({ code: 1, stdout: '' })
        expect(result.stderr).toContain('JanusLens startup failed')
        expect(result.stderr).toContain(file)
        expect(result.stderr).toContain('port')
        expect(existsSync(record)).toBe(false)
    })

    test('a live unrelated PID and socket cannot disguise an occupied port as JanusLens', async () => {
        mkdirSync(dirname(record))
        const stale = {
            pid: process.pid,
            id: randomUUID(),
            address: host,
            port,
            identityPort: port
        }
        writeFileSync(record, JSON.stringify(stale))
        expect(await start()).toEqual({
            code: 1,
            stdout: '',
            stderr: `JanusLens startup failed: Cannot listen on ${host}:${port}: Port already in use (EADDRINUSE).\n`
        })
        expect(listener.listening).toBe(true)
        expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual(stale)
    })

    test('replaces malformed metadata and recovers after a previous instance exits', async () => {
        await listener[Symbol.asyncDispose]()
        mkdirSync(dirname(record))
        writeFileSync(record, '{')
        expect((await start()).code).toBe(0)
        const previous = await findInstance(file)
        expect(previous).toBeDefined()
        await terminate()
        expect(await findInstance(file)).toBeUndefined()
        expect((await start()).code).toBe(0)
        const current = await findInstance(file)
        expect(current?.port).toBe(port)
        expect(current?.id).not.toBe(previous?.id)
    })

    test('an unavailable runtime directory fails startup and leaves the HTTP port free', async () => {
        await listener[Symbol.asyncDispose]()
        writeFileSync(dirname(record), 'blocked')
        expect(await start()).toMatchObject({
            code: 1,
            stdout: '',
            stderr: expect.stringContaining(dirname(record))
        })
        listener.listen(port, host)
        await once(listener, 'listening')
    })

    test('recognizes the foreground development server without detaching or replacing it', async () => {
        await listener[Symbol.asyncDispose]()
        const entry = fileURLToPath(new URL('../src/server.ts', import.meta.url))
        const child = spawn(process.execPath, [entry], { cwd: sandbox.path, env })
        try {
            const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(3000) })
            expect(line.toString()).toContain('JanusLens listening on')
            expect((await start()).stdout).toContain(
                `already running on ${host}:${port} (PID ${child.pid})`
            )
        } finally {
            if (child.exitCode === null && child.signalCode === null) {
                const closed = once(child, 'close')
                child.kill()
                await closed
            }
        }
    })
})
