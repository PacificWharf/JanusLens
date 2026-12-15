import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import type { Server } from 'node:http'
import express from 'express'
import metadata from '../package.json' with { type: 'json' }
import { configPath, initializeConfig, readConfig } from './config.ts'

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

// Temporary foreground entry point for development.
if (import.meta.main) {
    try {
        const server = await startServer()
        const address = server.address()
        if (address && typeof address !== 'string') {
            process.stdout.write(
                `JanusLens listening on ${endpoint(address.address, address.port)}\n`
            )
        }
    } catch (error) {
        process.stderr.write(`JanusLens startup failed: ${(error as Error).message}\n`)
        process.exitCode = 1
    }
}
