import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
    createWriteStream,
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
    unlinkSync,
    writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { text } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals'
import { WebSocketServer } from 'ws'
import { certificateDirectory, configPath } from '../src/config.ts'
import { LogBuffer } from '../src/log-buffer.ts'
import { startServer } from '../src/server.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const host = '127.0.0.1'
let sandbox: ReturnType<typeof mkdtempDisposableSync>
let env: NodeJS.ProcessEnv
let file: string
let monitored: Server | undefined

beforeEach(() => {
    sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens logs-'))
    env = {
        HOME: sandbox.path,
        USERPROFILE: sandbox.path,
        XDG_CONFIG_HOME: sandbox.path,
        APPDATA: sandbox.path
    }
    file = configPath(process.platform, env, sandbox.path)
    mkdirSync(dirname(file), { recursive: true })
})

afterEach(async () => {
    if (monitored?.listening) await monitored[Symbol.asyncDispose]()
    monitored = undefined
    sandbox.remove()
})

const run = async (args: string[], output?: string, command = 'logs') => {
    const child = spawn(process.execPath, [cli, command, ...args], {
        cwd: sandbox.path,
        env,
        timeout: 4000
    })
    const [[code], stdout, stderr] = await Promise.all([
        once(child, 'close'),
        output ? pipeline(child.stdout, createWriteStream(output)) : text(child.stdout),
        text(child.stderr)
    ])
    return { code, stdout, stderr }
}

const reservePort = async () => {
    await using listener = createServer().listen(0, host)
    await once(listener, 'listening')
    return (listener.address() as AddressInfo).port
}

test('prints chronological HTTP snapshots with default, explicit, oversized and redirected counts', async () => {
    const port = await reservePort()
    const saved = JSON.stringify({ host: '0.0.0.0', port, secure: true })
    writeFileSync(file, saved)
    const append = jest.spyOn(LogBuffer.prototype, 'append')
    // Bind only to loopback while testing the CLI's wildcard address handling.
    const local = join(sandbox.path, 'listener.json')
    writeFileSync(local, JSON.stringify({ host, port }))
    await using server = await startServer(local, { secure: false })
    const logs = append.mock.contexts[0] as LogBuffer
    for (let i = 1; i <= 23; i++) logs.append('INFO', `Event ${i} ☕`)
    const expected = (count?: number) => `${server.recentLogs(count).join('\n')}\n`
    expect(await run([])).toEqual({ code: 0, stdout: expected(20), stderr: '' })
    expect(await run(['003'])).toEqual({ code: 0, stdout: expected(3), stderr: '' })
    expect(await run(['2000'])).toEqual({ code: 0, stdout: expected(), stderr: '' })
    const output = join(sandbox.path, 'redirected.log')
    expect(await run(['all'], output)).toMatchObject({ code: 0, stderr: '' })
    expect(readFileSync(output, 'utf8')).toBe(expected())
    expect(readFileSync(file, 'utf8')).toBe(saved)
})

test('selects a verified HTTPS server on another port without changing saved HTTP settings', async () => {
    const port = await reservePort()
    const other = join(dirname(file), 'secure.json')
    writeFileSync(other, JSON.stringify({ host, port }))
    await using secure = await startServer(other)
    const saved = JSON.stringify({ host, port: await reservePort(), secure: false })
    writeFileSync(file, saved)
    await using plain = await startServer(file)
    const override = ['--port', String(port)]
    expect(await run(['1'])).toEqual({ code: 0, stdout: `${plain.recentLogs(1)[0]}\n`, stderr: '' })
    for (const args of [override, ['all', ...override], [...override, '1']]) {
        expect(await run(args)).toEqual({
            code: 0,
            stdout: `${secure.recentLogs()[0]}\n`,
            stderr: ''
        })
    }
    expect(readFileSync(file, 'utf8')).toBe(saved)
    unlinkSync(join(certificateDirectory(file), 'ca.crt'))
    for (const command of ['logs', 'monitor'])
        expect(await run(override, undefined, command)).toEqual({
            code: 1,
            stdout: '',
            stderr: expect.stringContaining('Cannot verify the HTTPS certificate')
        })
}, 10000)

test('keeps unavailable server, configuration and usage diagnostics off stdout', async () => {
    const port = await reservePort()
    writeFileSync(file, JSON.stringify({ host, port }))
    for (const command of ['logs', 'monitor'])
        expect(await run([], undefined, command)).toEqual({
            code: 1,
            stdout: '',
            stderr: expect.stringContaining(`${host}:${port}`)
        })
    writeFileSync(file, '{')
    expect(await run(['all'])).toEqual({
        code: 1,
        stdout: '',
        stderr: expect.stringContaining(file)
    })
    expect(await run(['--port', '0'])).toEqual({
        code: 2,
        stdout: '',
        stderr: expect.stringContaining('Usage: januslens logs')
    })
})

const monitor = (...args: string[]) =>
    spawn(process.execPath, [cli, 'monitor', ...args], {
        cwd: sandbox.path,
        env,
        timeout: 8000
    })

// Wait for the client's subscription on the wire before creating the first live entry.
const subscribed = async (server: Server) => {
    const signal = AbortSignal.timeout(3500)
    const [, peer] = await once(server, 'upgrade', { signal })
    await once(peer, 'data', { signal })
}

test('streams only new entries to two monitors and reports server shutdown on stderr', async () => {
    const port = await reservePort()
    writeFileSync(file, JSON.stringify({ host, port }))
    const server = await startServer(file, { secure: false })
    monitored = server
    using first = monitor()
    const firstExit = once(first, 'close')
    const firstErrors = text(first.stderr)
    const output = join(sandbox.path, 'stream.log')
    const redirected = pipeline(first.stdout, createWriteStream(output))
    await subscribed(server)
    using second = monitor()
    const secondExit = once(second, 'close')
    const secondErrors = text(second.stderr)
    const lines = text(second.stdout)
    await subscribed(server)
    const both = Promise.all([once(first.stdout, 'data'), once(second.stdout, 'data')])
    server.emit('error', new Error('private listener detail'))
    await both
    const firstLine = `${server.recentLogs(1)[0]}\n`
    expect(firstLine).toContain('ERROR Server listener failed.')
    // Windows child.kill cannot simulate a console Ctrl+C event.
    first.kill('SIGINT')
    const [exit] = await firstExit
    expect(process.platform === 'win32' ? first.killed : exit === 0).toBe(true)
    expect(await firstErrors).toBe('')
    await redirected
    expect(readFileSync(output, 'utf8')).toBe(firstLine)
    expect((await fetch(`http://${host}:${port}/api/status`)).status).toBe(200)
    const more = once(second.stdout, 'data')
    writeFileSync(file, '{')
    await more
    const secondLine = `${server.recentLogs(1)[0]}\n`
    expect(secondLine).toContain('ERROR Cannot read or validate')
    await server[Symbol.asyncDispose]()
    expect(await secondExit).toEqual([1, null])
    expect(await secondErrors).toContain('disconnected unexpectedly')
    expect(await lines).toBe(`${firstLine}${secondLine}`)
}, 10000)

test('follows verified WSS on an override port without changing saved HTTP settings', async () => {
    const port = await reservePort()
    const other = join(dirname(file), 'secure.json')
    writeFileSync(other, JSON.stringify({ host, port }))
    const server = await startServer(other)
    monitored = server
    const saved = JSON.stringify({ host: '0.0.0.0', port: await reservePort(), secure: false })
    writeFileSync(file, saved)
    using child = monitor('--port', String(port))
    const done = once(child, 'close')
    const errors = text(child.stderr)
    const lines = text(child.stdout)
    await subscribed(server)
    const sent = once(child.stdout, 'data')
    server.emit('error', new Error('private signal'))
    await sent
    const expected = `${server.recentLogs(1)[0]}\n`
    await server[Symbol.asyncDispose]()
    expect(await done).toEqual([1, null])
    expect(await lines).toBe(expected)
    expect(await errors).toContain('disconnected unexpectedly')
    expect(readFileSync(file, 'utf8')).toBe(saved)
}, 10000)

test('answers heartbeat messages and rejects unsafe stream output', async () => {
    const status = { name: 'januslens', version: '1.2.0', pid: process.pid, uptime: 1 }
    await using server = createServer((_req, res) => res.end(JSON.stringify(status))).listen(
        0,
        host
    )
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    writeFileSync(file, JSON.stringify({ host, port }))
    const sockets = new WebSocketServer({ server, path: '/ws' })
    try {
        const result = run([], undefined, 'monitor')
        const signal = AbortSignal.timeout(3500)
        const [socket] = await once(sockets, 'connection', { signal })
        expect(String((await once(socket, 'message', { signal }))[0])).toBe('{"type":"monitor"}')
        socket.send('{"type":"ping"}')
        expect(String((await once(socket, 'message', { signal }))[0])).toBe('{"type":"pong"}')
        socket.send(
            JSON.stringify({
                type: 'log',
                entry: '2026-12-17T18:00:00.123Z INFO  private\u001b[2J'
            })
        )
        expect(await result).toEqual({
            code: 1,
            stdout: '',
            stderr: 'Invalid JanusLens log stream.\n'
        })
    } finally {
        for (const socket of sockets.clients) socket.terminate()
        sockets.close()
    }
})

test('writes nothing for empty history and rejects unsafe or unrelated responses without printing them', async () => {
    let body = '[]'
    await using listener = createServer((_request, response) => response.end(body)).listen(0, host)
    await once(listener, 'listening')
    const { port } = listener.address() as AddressInfo
    writeFileSync(file, JSON.stringify({ host, port }))
    expect(await run([])).toEqual({ code: 0, stdout: '', stderr: '' })
    for (body of [
        'private',
        '{}',
        '[123]',
        '["unrelated service"]',
        JSON.stringify(['2026-12-17T18:00:00.123Z INFO  private\u001b[2J']),
        JSON.stringify(['x'.repeat(2 * 1024 * 1024)])
    ]) {
        const result = await run([])
        expect(result).toEqual({
            code: 1,
            stdout: '',
            stderr: expect.stringContaining('Cannot read JanusLens logs')
        })
        expect(result.stderr).not.toContain('private')
    }
})
