import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import { generateAuthority, generateServerCertificate } from '../src/certificates.ts'
import { certificateDirectory, configPath, validHost } from '../src/config.ts'

// Parent-side TLS probes must use the same disposable CA as the detached child.
let file: string
jest.unstable_mockModule('../src/config.ts', () => ({
    certificateDirectory,
    validHost,
    configPath: () => file
}))
const { queryStatus } = await import('../src/status.ts')

describe('detached start', () => {
    const host = '127.0.0.1'
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let env: NodeJS.ProcessEnv
    const children = new Set<number>()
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
        mkdirSync(dirname(file), { recursive: true })
        listener = createServer((_request, response) => response.end('unrelated service')).listen(
            0,
            host
        )
        await once(listener, 'listening')
        const { port: reservedPort } = listener.address() as AddressInfo
        port = reservedPort
        writeFileSync(file, JSON.stringify({ host, port }))
    })

    // A duplicate start may report a PID we do not own. Only collect new launches.
    const terminate = async (pid: number) => {
        try {
            process.kill(pid, 'SIGTERM')
            for (let attempt = 0; attempt < 100; attempt++) {
                await delay(20)
                process.kill(pid, 0)
            }
            throw new Error(`Test server ${pid} did not exit`)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
    }

    afterEach(async () => {
        try {
            await Promise.all([...children].map(terminate))
            children.clear()
        } finally {
            if (listener.listening) await listener[Symbol.asyncDispose]()
            sandbox.remove()
        }
    })

    const start = (...args: string[]) =>
        new Promise<{ code: number | string; stdout: string; stderr: string }>((resolve) => {
            execFile(
                process.execPath,
                [cli, 'start', ...args],
                { cwd: sandbox.path, env, timeout: 4000 },
                (error, stdout, stderr) => {
                    const match = /^JanusLens listening on .+ \(PID (\d+)\)/.exec(stdout)
                    if (match) children.add(Number(match[1]))
                    resolve({ code: error ? (error.code ?? -1) : 0, stdout, stderr })
                }
            )
        })

    test('defaults to HTTPS without rewriting legacy settings and recognizes the active protocol', async () => {
        await listener[Symbol.asyncDispose]()
        const original = readFileSync(file, 'utf8')
        const result = await start()
        const instance = await queryStatus(host, port)
        expect(instance).toMatchObject({ protocol: 'https', status: { name: 'januslens' } })
        const address = `https://${host}:${port} (PID ${instance?.status?.pid})`
        expect(result).toEqual({
            code: 0,
            stdout: `JanusLens listening on ${address}.\n`,
            stderr: ''
        })
        expect((await start('--insecure')).stdout).toContain(`already running on ${address}`)
        expect(readFileSync(file, 'utf8')).toBe(original)
    })

    test.each([true, false])(
        'serves HTTP without certificates with secure=%s and a temporary override when needed',
        async (secure) => {
            await listener[Symbol.asyncDispose]()
            writeFileSync(file, JSON.stringify({ host, port, secure, extra: 'keep' }))
            const original = readFileSync(file, 'utf8')
            const result = secure ? await start('--insecure') : await start()
            const response = await fetch(`http://${host}:${port}/`)
            expect(await response.text()).toContain('aria-label="Select repository"')
            const instance = (await queryStatus(host, port))?.status
            expect(instance?.name).toBe('januslens')
            expect(instance?.insecureOverride).toBe(secure)
            expect(instance?.pendingRestart).toEqual(secure ? ['secure'] : [])
            expect(result).toEqual({
                code: 0,
                stdout: `JanusLens listening on http://${host}:${port} (PID ${instance?.pid}).\n`,
                stderr: ''
            })
            expect(readFileSync(file, 'utf8')).toBe(original)
            expect(readdirSync(dirname(file))).toEqual(['config.json'])
        }
    )

    test('reports certificate failures directly and only starts HTTP on explicit request', async () => {
        await listener[Symbol.asyncDispose]()
        const directory = certificateDirectory(file)
        mkdirSync(directory)
        writeFileSync(join(directory, 'ca.crt'), 'incomplete')
        const result = await start()
        expect(result).toMatchObject({ code: 1, stdout: '' })
        expect(result.stderr).toContain('januslens config --recert-ca')
        expect(children.size).toBe(0)
        expect((await start('--insecure')).stdout).toContain(`listening on http://${host}:${port}`)
        expect(readdirSync(directory)).toEqual(['ca.crt'])
    })

    test('simultaneous starts report the same single listener', async () => {
        await listener[Symbol.asyncDispose]()
        const results = await Promise.all([start(), start()])
        const instance = (await queryStatus(host, port))?.status
        expect(results.filter(({ stdout }) => stdout.includes('listening on'))).toHaveLength(1)
        for (const result of results) {
            expect(result).toMatchObject({ code: 0, stderr: '' })
            expect(result.stdout).toContain(`https://${host}:${port} (PID ${instance?.pid})`)
        }
    })

    test('a new configured port can run HTTP alongside the original HTTPS server', async () => {
        await listener[Symbol.asyncDispose]()
        expect((await start()).code).toBe(0)
        const first = (await queryStatus(host, port))?.status
        expect(first).toBeDefined()
        listener.listen(0, host)
        await once(listener, 'listening')
        const { port: secondPort } = listener.address() as AddressInfo
        await listener[Symbol.asyncDispose]()
        writeFileSync(file, JSON.stringify({ host, port: secondPort, secure: false }))
        expect((await start()).code).toBe(0)
        const second = (await queryStatus(host, secondPort))?.status
        expect(second).toBeDefined()
        expect(second?.pid).not.toBe(first?.pid)
        expect((await queryStatus(host, port))?.status).toMatchObject({
            pid: first?.pid,
            pendingRestart: ['port', 'secure']
        })
        expect(second?.pendingRestart).toEqual([])
        expect((await start()).stdout).toContain(
            `already running on http://${host}:${secondPort} (PID ${second?.pid})`
        )
        expect(children.size).toBe(2)
    })

    test('reports invalid settings directly', async () => {
        writeFileSync(file, '{"port":0}')
        const result = await start()
        expect(result).toMatchObject({ code: 1, stdout: '' })
        expect(result.stderr).toContain('JanusLens startup failed')
        expect(result.stderr).toContain(file)
        expect(result.stderr).toContain('port')
    })

    test('reports a conflict with an unrelated service without switching ports', async () => {
        expect(await start()).toEqual({
            code: 1,
            stdout: '',
            stderr: `JanusLens startup failed: Cannot listen on ${host}:${port}: Port already in use (EADDRINUSE).\n`
        })
        expect(listener.listening).toBe(true)
    })

    test('only reports an HTTPS duplicate after verifying its certificate and status', async () => {
        const ca = await generateAuthority()
        const pair = await generateServerCertificate(ca, host)
        const requests: (string | undefined)[] = []
        const secure = createSecureServer(pair, (request, response) => {
            requests.push(request.url)
            if (requests.length === 1) {
                response.end('unrelated HTTPS service')
                return
            }
            response.end(
                JSON.stringify({ name: 'januslens', version: '1.0', pid: process.pid, uptime: 0 })
            )
        }).listen(0, host)
        try {
            await once(secure, 'listening')
            const address = secure.address() as AddressInfo
            writeFileSync(file, JSON.stringify({ host, port: address.port, secure: false }))
            const missing = await start()
            expect(missing).toMatchObject({ code: 1, stdout: '' })
            expect(missing.stderr).toContain('EADDRINUSE')
            expect(missing.stderr).toContain('Cannot verify the HTTPS certificate')
            expect(requests).toHaveLength(0)
            expect(readdirSync(dirname(file))).toEqual(['config.json'])

            const directory = certificateDirectory(file)
            mkdirSync(directory)
            writeFileSync(join(directory, 'ca.crt'), ca.cert)
            const unrelated = await start()
            expect(unrelated).toMatchObject({ code: 1, stdout: '' })
            expect(unrelated.stderr).toContain('EADDRINUSE')
            expect(unrelated.stderr).not.toContain('Cannot verify')
            expect(await start()).toEqual({
                code: 0,
                stdout: `JanusLens is already running on https://${host}:${address.port} (PID ${process.pid}).\n`,
                stderr: ''
            })
            expect(requests).toEqual(['/api/status', '/api/status'])
            expect(readdirSync(directory)).toEqual(['ca.crt'])
        } finally {
            await secure[Symbol.asyncDispose]()
        }
    })

    test('recognizes the foreground development server without detaching or replacing it', async () => {
        await listener[Symbol.asyncDispose]()
        const entry = fileURLToPath(new URL('../src/server.ts', import.meta.url))
        let returnCode
        const child = spawn(process.execPath, [entry], { cwd: sandbox.path, env })
        try {
            const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(3000) })
            expect(line.toString()).toContain(`JanusLens listening on https://${host}:${port}`)
            expect((await start()).stdout).toContain(
                `already running on https://${host}:${port} (PID ${child.pid})`
            )
        } finally {
            if (child.exitCode === null && child.signalCode === null) {
                const closed = once(child, 'close')
                child.kill()
                const [code] = await closed
                returnCode = code
            }
        }
        expect(process.platform === 'win32' || returnCode === 0).toBe(true)
    })
})
