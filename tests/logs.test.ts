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
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { text } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals'
import { certificateDirectory, configPath } from '../src/config.ts'
import { LogBuffer } from '../src/log-buffer.ts'
import { startServer } from '../src/server.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const host = '127.0.0.1'
let sandbox: ReturnType<typeof mkdtempDisposableSync>
let env: NodeJS.ProcessEnv
let file: string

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

afterEach(() => sandbox.remove())

const run = async (args: string[], output?: string) => {
    const child = spawn(process.execPath, [cli, 'logs', ...args], {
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
    expect(await run(override)).toEqual({
        code: 1,
        stdout: '',
        stderr: expect.stringContaining('Cannot verify the HTTPS certificate')
    })
}, 10000)

test('keeps unavailable server, configuration and usage diagnostics off stdout', async () => {
    const port = await reservePort()
    writeFileSync(file, JSON.stringify({ host, port }))
    expect(await run([])).toEqual({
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
