import { spawn, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import os, { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals'
import { initializeCertificates } from '../src/certificate-store.ts'
import { certificateHostname } from '../src/certificates.ts'
import { dispatch } from '../src/cli/dispatch.ts'
import { certificateDirectory, configPath } from '../src/config.ts'
import { startTrustServer } from '../src/trust.ts'

const host = '127.0.0.1'
const entry = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
let sandbox: ReturnType<typeof mkdtempDisposableSync>
let file: string
let env: NodeJS.ProcessEnv
let directory: string

beforeEach(() => {
    sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens trust-'))
    env = {
        HOME: sandbox.path,
        USERPROFILE: sandbox.path,
        APPDATA: sandbox.path,
        XDG_CONFIG_HOME: sandbox.path
    }
    file = configPath(process.platform, env, sandbox.path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ host, port: 9448, secure: false, extra: 'keep' }))
    directory = certificateDirectory(file)
})

afterEach(() => sandbox.remove())

test('trust help explains the temporary port and invalid arguments fail before startup', async () => {
    const help = await dispatch(['help', 'trust'])
    expect(help.message).toContain('trust [--port <port>]')
    expect(help.message).toContain('9449')
    expect(help.message).toContain('Ctrl+C')
    for (const args of [
        ['--port'],
        ['--port', '0'],
        ['--port', '65536'],
        ['--port', '1.5'],
        ['--port', '1e3'],
        ['--port', '-1'],
        ['--port', '9449', '--port', '9450'],
        ['--host', host],
        ['--insecure'],
        ['9449']
    ]) {
        const result = await dispatch(['trust', ...args])
        expect(result.code).toBe(2)
        expect(result.message).toContain('Usage: januslens trust')
    }
})

test('serves only a fixed public CA and setup page with direct host and origin checks', async () => {
    jest.spyOn(os, 'hostname').mockReturnValue('Workstation')
    await initializeCertificates(file)
    const path = join(directory, 'ca.crt')
    const original = readFileSync(path, 'utf8')
    const ca = new X509Certificate(original)
    writeFileSync(path, `${original}must never be served`)
    const { server, fingerprint } = await startTrustServer(file, 0)
    try {
        const { port } = server.address() as AddressInfo
        const url = `http://${host}:${port}`
        expect(fingerprint).toBe(ca.fingerprint256)
        const page = await fetch(url)
        expect(page.headers.get('cache-control')).toBe('no-store')
        const html = await page.text()
        expect(html.replaceAll('<wbr>', '')).toContain(fingerprint)
        expect(html).toContain('Set up HTTPS for Workstation')
        expect(html).toContain('href="/ca.crt" download="januslens-Workstation-ca.crt"')
        expect(html).toContain('Download januslens-Workstation-ca.crt')
        expect(html).not.toMatch(/PRIVATE KEY|must never be served|<script/)
        expect(readFileSync(path, 'utf8')).toBe(`${original}must never be served`)

        await initializeCertificates(file, 'ca')
        expect(new X509Certificate(readFileSync(path)).fingerprint256).not.toBe(fingerprint)
        const download = await fetch(`${url}/ca.crt`)
        expect(download.headers.get('content-disposition')).toBe(
            'attachment; filename="januslens-Workstation-ca.crt"'
        )
        expect(download.headers.get('content-type')).toBe('application/x-x509-ca-cert')
        expect(download.headers.get('cache-control')).toBe('no-store')
        expect(await download.text()).toBe(ca.toString())
        const head = await fetch(`${url}/ca.crt`, { method: 'HEAD' })
        expect(head.status).toBe(200)
        expect(await head.text()).toBe('')
        for (const route of [
            '/ca.key',
            '/server.key',
            '/server.crt',
            '/certificates/ca.key',
            '/config.json',
            '/api/status',
            '/api/repositories',
            '/ws',
            '/viewer.js',
            '/ca.crt?path=ca.key',
            '/%2e%2e%2fca.key'
        ]) {
            const response = await fetch(url + route)
            expect(response.status).toBe(404)
            expect(await response.text()).toBe('')
        }
        expect((await fetch(url, { method: 'POST' })).status).toBe(405)
        expect((await fetch(url, { headers: { Origin: 'http://other.invalid' } })).status).toBe(403)
        const [denied] = await once(
            get(url, { headers: { Host: `other.invalid:${port}` } }),
            'response'
        )
        denied.resume()
        expect(denied.statusCode).toBe(403)
    } finally {
        await server[Symbol.asyncDispose]()
    }
})

test('trust reports a bind conflict and an incomplete CA without claiming readiness', async () => {
    const other = createServer().listen(0, host)
    await once(other, 'listening')
    const { port } = other.address() as AddressInfo
    const run = () =>
        spawnSync(process.execPath, [entry, 'trust', '--port', String(port)], {
            cwd: sandbox.path,
            env,
            encoding: 'utf8',
            timeout: 8000
        })
    try {
        const busy = run()
        expect(busy).toMatchObject({ status: 1, stdout: '' })
        expect(busy.stderr).toContain(`Port already in use at ${host}:${port}`)
    } finally {
        await other[Symbol.asyncDispose]()
    }
    writeFileSync(join(directory, 'ca.key'), 'damaged')
    const invalid = run()
    expect(invalid).toMatchObject({ status: 1, stdout: '' })
    expect(invalid.stderr).toContain('--recert-ca')
    expect(invalid.stderr).not.toContain('damaged')
    expect(readFileSync(join(directory, 'ca.key'), 'utf8')).toBe('damaged')
}, 20000)

test('foreground trust initializes certificates, prints the matching fingerprint and releases its port on interrupt', async () => {
    const reserved = createServer().listen(0, host)
    await once(reserved, 'listening')
    const { port } = reserved.address() as AddressInfo
    await reserved[Symbol.asyncDispose]()
    const original = readFileSync(file, 'utf8')
    const child = spawn(process.execPath, [entry, 'trust', '--port', String(port)], {
        cwd: sandbox.path,
        env
    })
    const closed = once(child, 'close')
    try {
        const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) })
        const url = `http://${host}:${port}/`
        expect(output.toString()).toContain(url)
        expect(output.toString()).toContain(`Server: ${certificateHostname()}`)
        const ca = new X509Certificate(await (await fetch(`${url}ca.crt`)).text())
        expect(output.toString()).toContain(ca.fingerprint256)
        expect(output.toString()).not.toContain('PRIVATE KEY')
        expect(readdirSync(directory).sort()).toEqual([
            'ca.crt',
            'ca.key',
            'server.crt',
            'server.key'
        ])
        expect(readFileSync(file, 'utf8')).toBe(original)
    } finally {
        child.kill('SIGINT')
        const [code] = await closed
        expect(process.platform === 'win32' || code === 0).toBe(true)
    }
    const replacement = createServer().listen(port, host)
    await once(replacement, 'listening')
    await replacement[Symbol.asyncDispose]()
}, 15000)
