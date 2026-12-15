import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import metadata from '../package.json' with { type: 'json' }
import { configPath } from '../src/config.ts'
import { findInstance, registerInstance } from '../src/instance.ts'
import { startServer } from '../src/server.ts'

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

    test('requests the default address on first use without opening a public listener', async () => {
        const listen = jest.spyOn(Server.prototype, 'listen').mockImplementation(() => {
            throw new Error('simulated bind failure')
        })
        await expect(startServer(file)).rejects.toThrow(
            'Cannot listen on 0.0.0.0:9448: simulated bind failure'
        )
        expect(listen).toHaveBeenCalledWith(9448, '0.0.0.0')
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
            host: '0.0.0.0',
            port: 9448,
            tracked: []
        })
    })

    test('resolves only when ready and serves the dark status page and local logo', async () => {
        const port = await reservePort()
        await listener?.[Symbol.asyncDispose]()
        listener = await startServer(file)
        expect(listener.listening).toBe(true)
        expect(listener.address()).toMatchObject({ address: host, port })
        const base = `http://${host}:${port}`
        const response = await fetch(`${base}/`)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toContain('text/html')
        const page = await response.text()
        expect(page).toContain('<h1>JanusLens</h1>')
        expect(page).toContain('Observe. Compare. Review.')
        expect(page).toContain(`v${metadata.version}`)
        expect(page).toContain('Server running')
        expect(page).toContain('name="color-scheme" content="dark"')
        expect(page).toContain('src="/januslens.svg"')
        expect(page).not.toMatch(/https?:\/\/|<script/i)

        const logo = await fetch(`${base}/januslens.svg`)
        expect(logo.status).toBe(200)
        expect(logo.headers.get('content-type')).toContain('image/svg+xml')
        expect(await logo.text()).toBe(
            readFileSync(new URL('../docs/januslens.svg', import.meta.url), 'utf8')
        )
        const other = await fetch(`${base}/package.json`)
        expect(other.status).toBe(404)
        await other.text()
    })

    test.each(['{"port":', '{"port":0}', '{"host":"not a hostname"}', '{"tracked":[42]}'])(
        'rejects invalid settings before binding (case %#)',
        async (text) => {
            writeFileSync(file, text)
            const listen = jest.spyOn(Server.prototype, 'listen')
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

    test('requires the live launch ID even when PID and both ports match', async () => {
        await reservePort()
        await listener?.[Symbol.asyncDispose]()
        listener = await startServer(file)
        const record = join(dirname(file), 'runtime', 'instance.json')
        const instance = await registerInstance(listener, file)
        expect(await findInstance(file)).toEqual(instance)
        writeFileSync(
            record,
            JSON.stringify({ ...instance, id: '00000000-0000-4000-8000-000000000000' })
        )
        expect(await findInstance(file)).toBeUndefined()
        writeFileSync(record, JSON.stringify(instance))
        await listener[Symbol.asyncDispose]()
        listener = undefined
        expect(await findInstance(file)).toBeUndefined()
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
