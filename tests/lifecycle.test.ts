import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, jest, test } from '@jest/globals'
import { generateAuthority, generateServerCertificate } from '../src/certificates.ts'
import * as config from '../src/config.ts'

// Never enumerate real processes or launch a replacement from lifecycle unit tests.
const execute = jest.fn<() => string>()
const start = jest
    .fn<typeof import('../src/cli/start.ts').start>()
    .mockResolvedValue({ code: 0, message: 'Started' })
let file: string
jest.unstable_mockModule('../src/config.ts', () => ({ ...config, configPath: () => file }))
jest.unstable_mockModule('node:child_process', () => ({ execFileSync: execute }))
jest.unstable_mockModule('../src/cli/start.ts', () => ({ start }))
const { serverPids, discover, listeners } = await import('../src/cli/processes.ts')
const { dispatch } = await import('../src/cli/dispatch.ts')
const exited = Object.assign(new Error('Exited'), { code: 'ESRCH' })
const first = process.pid + 10
const second = first + 1

beforeEach(() => {
    execute.mockReset()
    jest.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
        if (signal === 0) throw exited
        return true
    })
})

test('matches exact titles and server commands, excluding the CLI, wrappers and other Node apps', () => {
    expect(
        serverPids(`
        ${process.pid} januslens
        0 januslens
        ${first} januslens
        ${first} januslens
        ${second} januslens (node)
        72 januslens-helper
        73 node /other/dist/server.js
        74 node /work/JanusLens/dist/cli.js track src/server.ts
        75 /bin/sh -c node --title=januslens src/server.ts
        76 [januslens] <defunct>
        77 node --title=januslens dist/server.js --insecure extra
        78 node /work/JanusLens/dist/cli.js start --insecure
    `)
    ).toEqual([first, second])
})

test('Windows matches Node server command lines with spaces and maps listening addresses by PID', () => {
    execute.mockReturnValueOnce(String.raw`${first} "C:\Program Files\nodejs\node.exe" --title=januslens "C:\a b\dist\server.js" --insecure
${second} node.exe C:\work\JanusLens\src\server.ts
123 node.exe C:\work\JanusLens\dist\cli.js stop
124 node.exe C:\work\unrelated\dist\server.js`)
    execute.mockReturnValueOnce(`${first} 0.0.0.0 9448\r\n${second} ::1 9449\r\n124 127.0.0.1 8000`)
    const pids = discover('win32')
    expect(pids).toEqual([first, second])
    expect(listeners(pids, 'win32')).toEqual([
        { pid: first, address: '0.0.0.0', port: 9448 },
        { pid: second, address: '::1', port: 9449 }
    ])
})

test('macOS and Linux parse numeric IPv6, wildcard and multiple listener fields', () => {
    execute.mockReturnValueOnce(
        `p${first}\ntIPv4\nn*:2222\ntIPv6\nn[::1]:3333\np${second}\ntIPv6\nn*:4444\n`
    )
    expect(listeners([first, second], 'darwin')).toEqual([
        { pid: first, address: '0.0.0.0', port: 2222 },
        { pid: first, address: '::1', port: 3333 },
        { pid: second, address: '::', port: 4444 }
    ])
})

test('lsof can return a partial list when another server has no listener', () => {
    execute.mockImplementationOnce(() => {
        throw Object.assign(new Error('partial result'), {
            status: 1,
            stdout: `p${first}\ntIPv4\nn127.0.0.1:9448\n`
        })
    })
    expect(listeners([first, second], 'linux')).toEqual([
        { pid: first, address: '127.0.0.1', port: 9448 }
    ])
})

test('status lists responsive, unresponsive and listenerless processes without signaling', async () => {
    const server = createServer((_request, response) => {
        response.end(
            JSON.stringify({ name: 'januslens', pid: first, version: '1.2.3', uptime: 42 })
        )
    }).listen(0, '127.0.0.1')
    const silent = createServer((_request, response) => response.write('{')).listen(0, '127.0.0.1')
    try {
        await Promise.all([once(server, 'listening'), once(silent, 'listening')])
        const { port } = server.address() as AddressInfo
        const { port: other } = silent.address() as AddressInfo
        execute.mockReturnValueOnce(
            `${first} januslens\n${second} januslens\n${second + 1} januslens`
        )
        execute.mockReturnValueOnce(
            process.platform === 'win32'
                ? `${first} 0.0.0.0 ${port}\n${second} 127.0.0.1 ${other}`
                : `p${first}\ntIPv4\nn*:${port}\np${second}\ntIPv4\nn127.0.0.1:${other}`
        )
        const result = await dispatch(['status'])
        expect(result.code).toBe(0)
        expect(result.message).toContain(
            `PID ${first}) on http://0.0.0.0:${port}: running, v1.2.3, uptime 42s`
        )
        expect(result.message).toContain(
            `PID ${second}) on 127.0.0.1:${other}: /api/status not responding`
        )
        expect(result.message).toContain(`PID ${second + 1}): no visible TCP listener`)
        expect(process.kill).not.toHaveBeenCalled()
    } finally {
        await server[Symbol.asyncDispose]()
        await silent[Symbol.asyncDispose]()
    }
})

const inspectServer = (port: number) => {
    execute.mockReturnValueOnce(`${first} januslens`)
    execute.mockReturnValueOnce(
        process.platform === 'win32'
            ? `${first} 127.0.0.1 ${port}`
            : `p${first}\ntIPv4\nn127.0.0.1:${port}`
    )
    return dispatch(['status'])
}

test.each([
    [0, '0s'],
    [59, '59s'],
    [60, '1m 0s'],
    [3599, '59m 59s'],
    [3600, '1h 0m 0s'],
    [86399, '23h 59m 59s'],
    [86400, '1d 0h 0m 0s'],
    [31535999, '364d 23h 59m 59s'],
    [31536000, '1y 0d 0h 0m 0s'],
    [63255845, '2y 2d 3h 4m 5s']
])('status formats %i seconds as %s', async (uptime, expected) => {
    await using server = createServer((_request, response) => {
        response.end(JSON.stringify({ name: 'januslens', pid: first, version: '1.2.0', uptime }))
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    const result = await inspectServer(port)
    expect(result.code).toBe(0)
    expect(result.message).toContain(`uptime ${expected}.`)
})

test('status reports only known pending settings and distinguishes unavailable comparisons', async () => {
    let pendingRestart: string[] | null = ['host', 'port', 'secure', 'unexpected field']
    const server = createServer((_request, response) => {
        response.end(
            JSON.stringify({
                name: 'januslens',
                pid: first,
                version: '1.2.0',
                uptime: 2,
                insecureOverride: true,
                pendingRestart
            })
        )
    }).listen(0, '127.0.0.1')
    try {
        await once(server, 'listening')
        const { port } = server.address() as AddressInfo
        const pending = await inspectServer(port)
        expect(pending.code).toBe(0)
        expect(pending.message).toContain('Temporary HTTP override (--insecure)')
        expect(pending.message).toContain(
            'Restart required to apply saved settings (host, port, protocol)'
        )
        expect(pending.message).not.toContain('unexpected field')
        pendingRestart = []
        expect((await inspectServer(port)).message).not.toContain('Restart required')
        pendingRestart = null
        const unavailable = await inspectServer(port)
        expect(unavailable.message).toContain('running')
        expect(unavailable.message).toContain('Cannot check for a pending restart')
        expect(process.kill).not.toHaveBeenCalled()
    } finally {
        await server[Symbol.asyncDispose]()
    }
})

test('status identifies mixed listeners and isolates a certificate failure after CA replacement', async () => {
    const sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens status-'))
    file = join(sandbox.path, 'config.json')
    const host = '127.0.0.1'
    const ca = await generateAuthority()
    const pair = await generateServerCertificate(ca, host)
    const reply = (pid: number) =>
        JSON.stringify({ name: 'januslens', version: '1.2.3', pid, uptime: 23 })
    const plain = createServer((_request, response) => response.end(reply(first))).listen(0, host)
    const secure = createSecureServer(pair, (_request, response) =>
        response.end(reply(second))
    ).listen(0, host)
    try {
        await Promise.all([once(plain, 'listening'), once(secure, 'listening')])
        const { port } = plain.address() as AddressInfo
        const { port: tlsPort } = secure.address() as AddressInfo
        const inspect = () => {
            execute.mockReturnValueOnce(`${first} januslens\n${second} januslens`)
            execute.mockReturnValueOnce(
                process.platform === 'win32'
                    ? `${first} ${host} ${port}\n${second} 0.0.0.0 ${tlsPort}`
                    : `p${first}\ntIPv4\nn${host}:${port}\np${second}\ntIPv4\nn*:${tlsPort}`
            )
            return dispatch(['status'])
        }
        const directory = config.certificateDirectory(file)
        mkdirSync(directory)
        writeFileSync(join(directory, 'ca.crt'), ca.cert)
        const http = `PID ${first}) on http://${host}:${port}: running, v1.2.3, uptime 23s`
        const mixed = await inspect()
        expect(mixed.code).toBe(0)
        expect(mixed.message).toContain(http)
        expect(mixed.message).toContain(
            `PID ${second}) on https://0.0.0.0:${tlsPort}: running, v1.2.3, uptime 23s`
        )
        writeFileSync(join(directory, 'ca.crt'), (await generateAuthority()).cert)
        const replaced = await inspect()
        expect(replaced.message).toContain(http)
        expect(replaced.message).toContain(
            `PID ${second}) on 0.0.0.0:${tlsPort}: Cannot verify the HTTPS certificate`
        )
        expect(process.kill).not.toHaveBeenCalled()
    } finally {
        await plain[Symbol.asyncDispose]()
        await secure[Symbol.asyncDispose]()
        sandbox.remove()
    }
})

test('empty status and repeated stop are harmless', async () => {
    execute.mockReturnValue('')
    expect((await dispatch(['status'])).message).toContain('not running')
    expect((await dispatch(['stop'])).code).toBe(0)
    expect(process.kill).not.toHaveBeenCalled()
})

test('a missing socket utility still reports the discovered PIDs', async () => {
    execute.mockReturnValueOnce(`${first} januslens`).mockImplementationOnce(() => {
        throw new Error('socket lookup unavailable')
    })
    const result = await dispatch(['status'])
    expect(result.code).toBe(1)
    expect(result.message).toContain(String(first))
    expect(result.message).toContain('socket lookup unavailable')
})

test('restart sends SIGTERM to every match and awaits all exits before starting once', async () => {
    execute.mockReturnValue(`${first} januslens\n${second} januslens\n${process.pid} januslens`)
    const kill = jest.mocked(process.kill)
    kill.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(true)
    expect(await dispatch(['restart'])).toEqual({ code: 0, message: 'Started' })
    expect(kill.mock.calls).toEqual([
        [first, 'SIGTERM'],
        [second, 'SIGTERM'],
        [first, 0],
        [second, 0],
        [first, 0]
    ])
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith([])
    expect(start.mock.invocationCallOrder[0]).toBeGreaterThan(kill.mock.invocationCallOrder[4])
})

test('restart --insecure forwards the override only after shutdown', async () => {
    execute.mockReturnValue(`${first} januslens`)
    expect(await dispatch(['restart', '--insecure'])).toEqual({ code: 0, message: 'Started' })
    expect(process.kill).toHaveBeenCalledWith(first, 0)
    expect(start).toHaveBeenCalledWith(['--insecure'])
    expect(start.mock.invocationCallOrder[0]).toBeGreaterThan(
        jest.mocked(process.kill).mock.invocationCallOrder[1]
    )
})

test.each(['start', 'restart'])(
    'rejects invalid %s options before touching servers',
    async (name) => {
        for (const args of [['--secure'], ['--insecure', 'false'], ['--insecure', '--insecure']]) {
            const result = await dispatch([name, ...args])
            expect(result.code).toBe(2)
            expect(result.message).toContain(`Usage: januslens ${name} [--insecure]`)
        }
        expect(execute).not.toHaveBeenCalled()
        expect(process.kill).not.toHaveBeenCalled()
        expect(start).not.toHaveBeenCalled()
    }
)

test('a permission failure still lets other servers stop and prevents restart', async () => {
    execute.mockReturnValue(`${first} januslens\n${second} januslens`)
    jest.mocked(process.kill).mockImplementationOnce(() => {
        throw new Error('Permission denied')
    })
    const result = await dispatch(['restart'])
    expect(result.code).toBe(1)
    expect(result.message).toContain('Permission denied')
    expect(process.kill).toHaveBeenCalledWith(second, 'SIGTERM')
    expect(start).not.toHaveBeenCalled()
})

test('restart declines to launch while a process is still running', async () => {
    execute.mockReturnValue(`${first} januslens`)
    jest.mocked(process.kill).mockReturnValue(true)
    jest.useFakeTimers()
    try {
        const result = dispatch(['restart'])
        await jest.advanceTimersByTimeAsync(5100)
        expect((await result).code).toBe(1)
        expect(start).not.toHaveBeenCalled()
    } finally {
        jest.useRealTimers()
    }
})

test('discovery failures are reported instead of claiming no servers are running', async () => {
    execute.mockImplementation(() => {
        throw new Error('process list unavailable')
    })
    for (const name of ['status', 'stop', 'restart']) {
        const result = await dispatch([name])
        expect(result.code).toBe(1)
        expect(result.message).toContain('process list unavailable')
    }
    expect(process.kill).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
})
