import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import express from 'express'
import metadata from '../package.json' with { type: 'json' }
import { configPath, initializeConfig, readConfig } from './config.ts'
import { findInstance, registerInstance } from './instance.ts'

const endpoint = (host: string, port: number) =>
    host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`

/**
 * Start the status page on the configured listener without changing the working directory.
 *
 * @param file - Per-user configuration path, initialized on first use.
 * @returns The listening HTTP server. The caller can close it with `server.close()`.
 * @throws If configuration, local assets or listener startup fails.
 */
export async function startServer(file = configPath()): Promise<Server> {
    initializeConfig(file)
    const { host, port } = readConfig(file).config
    const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replace(
        '{{version}}',
        metadata.version
    )
    const logo = readFileSync(new URL('../docs/januslens.svg', import.meta.url))
    const app = express()
    app.disable('x-powered-by')
    app.get('/', (_request, response) => response.type('html').send(page))
    app.get('/januslens.svg', (_request, response) => response.type('image/svg+xml').send(logo))

    try {
        const server = app.listen(port, host)
        await once(server, 'listening')
        return server
    } catch (cause) {
        const error = cause as NodeJS.ErrnoException
        const reason =
            error.code === 'EADDRINUSE' ? 'Port already in use (EADDRINUSE).' : error.message
        throw new Error(`Cannot listen on ${endpoint(host, port)}: ${reason}`, { cause })
    }
}

const running = async () => {
    const existing = await findInstance()
    if (!existing) return undefined
    const { address, port, pid } = existing
    return `JanusLens is already running on ${endpoint(address, port)} (PID ${pid}).`
}

/**
 * Share instance discovery and readiness between the foreground and detached entry points.
 *
 * @returns A description of the verified listener for the invoking terminal.
 */
async function launch(): Promise<string> {
    const existing = await running()
    if (existing) return existing
    let server: Server | undefined
    try {
        server = await startServer()
        const { address, port, pid } = await registerInstance(server)
        return `JanusLens listening on ${endpoint(address, port)} (PID ${pid}).`
    } catch (error) {
        server?.close()
        // A concurrent start may have bound the port just before publishing its record.
        const { cause } = error as Error
        if ((cause as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
            await delay(50)
            const winner = await running()
            if (winner) return winner
        }
        throw error
    }
}

if (import.meta.main) {
    try {
        const ready = await launch()
        if (process.send) process.send({ ready })
        else process.stdout.write(`${ready}\n`)
    } catch (error) {
        const { message } = error as Error
        if (process.send) process.send({ error: message })
        else process.stderr.write(`JanusLens startup failed: ${message}\n`)
        process.exitCode = 1
    }
}
