import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer as createHttpsServer, Server as HttpsServer } from 'node:https'
import { stripTypeScriptTypes } from 'node:module'
import type { AddressInfo } from 'node:net'
import express, { type Response } from 'express'
import metadata from '../package.json' with { type: 'json' }
import {
    certificatePaths,
    configPath,
    hostnameLabel,
    initializeConfig,
    readConfig
} from './config.ts'
import {
    fileLimit,
    listDirectory,
    readFileBytes,
    readImage,
    readSource,
    repositoryPath
} from './directory.ts'
import { compareFile, compareHistoricalFile } from './git-diff.ts'
import { commitFiles, commitHistory, committedFile, repositoryStatus } from './git-status.ts'
import { LogBuffer } from './log-buffer.ts'
import { allowedRequest, monitor, repositoryId } from './monitor.ts'
import { describeRepository } from './repository.ts'
import { endpoint, listenerFields, queryStatus, type Status } from './status.ts'

// Web Crypto is unavailable on many phones over plain HTTP on a LAN.
const contentId = (value: string | Buffer | null) =>
    value === null ? null : createHash('sha256').update(value).digest('hex')

const fileVersions = async (root: string, input: unknown, includeHead: boolean) => {
    const path = repositoryPath(input)
    const file = await readFileBytes(root, path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
    })
    const working = file && ('bytes' in file ? contentId(file.bytes) : undefined)
    if (!includeHead) return { path, working }
    const tip = await committedFile(root, path, fileLimit).catch(() => undefined)
    return {
        path,
        working,
        head: tip?.head,
        committed: tip?.bytes === undefined ? undefined : contentId(tip.bytes)
    }
}

/**
 * Serve the repository viewer on the configured listener without changing the working directory.
 *
 * @param file - Per-user configuration path, initialized on first use.
 * @param options - Listener settings for this invocation only.
 * @param options.secure - Override the saved HTTPS preference for this launch.
 * @returns The listening server with in-memory snapshots via `recentLogs()` until close.
 * @throws If configuration, local assets, certificates or listener startup fail.
 */
export async function startServer(
    file = configPath(),
    options: { secure?: boolean } = {}
): Promise<Server & { recentLogs: LogBuffer['recent'] }> {
    initializeConfig(file)
    const initial = readConfig(file).config
    const { host, port, secure } = initial
    const logs = new LogBuffer()
    const useHttps = options.secure ?? secure
    const insecureOverride = options.secure === false
    const protectedPath = certificatePaths(file)
    const machine = useHttps ? hostnameLabel() : ''
    const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
        .replace('{{version}}', metadata.version)
        .replace(
            '{{installation}}',
            useHttps
                ? `<link rel="manifest" href="/manifest.webmanifest">
                   <link rel="apple-touch-icon" href="/icons/192.png">
                   <meta name="apple-mobile-web-app-title" content="${machine}">`
                : ''
        )
    const logo = readFileSync(new URL('../docs/januslens.svg', import.meta.url))
    const css = readFileSync(new URL('../public/viewer.css', import.meta.url))
    // Source launches also work before the first build. Packages serve tsc's output.
    const source = import.meta.filename.endsWith('.ts')
    const app = express()
    app.disable('x-powered-by')
    app.use((request, response, next) => {
        response.set('Cache-Control', 'no-store')
        if (allowedRequest(request, host)) next()
        else response.sendStatus(403)
    })
    app.get('/', (_request, response) =>
        response.set('X-DNS-Prefetch-Control', 'off').type('html').send(page)
    )
    app.get('/januslens.svg', (_request, response) => response.type('image/svg+xml').send(logo))
    app.get('/viewer.css', (_request, response) => response.type('css').send(css))
    if (useHttps) {
        const offline = readFileSync(
            new URL('../public/offline.html', import.meta.url),
            'utf8'
        ).replace('{{logo}}', logo.toString())
        // Browsers update the worker when its bytes change, including changes to the fallback.
        const script = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
        const worker = `${script}\n// Offline page: ${contentId(offline)}`
        app.get('/sw.js', (_request, response) => response.type('js').send(worker))
        app.get('/offline.html', (_request, response) => response.type('html').send(offline))
        const manifest = readFileSync(
            new URL('../public/manifest.webmanifest', import.meta.url),
            'utf8'
        ).replaceAll('{{hostname}}', machine)
        app.get('/manifest.webmanifest', (_request, response) =>
            response.type('application/manifest+json').send(manifest)
        )
        for (const asset of ['icons/192.png', 'icons/512.png', 'icons/maskable.png']) {
            const bytes = readFileSync(new URL(`../public/${asset}`, import.meta.url))
            app.get(`/${asset}`, (_request, response) => response.type('image/png').send(bytes))
        }
    }
    const libraries = {
        jsdiff: new URL('./dist/diff.min.js', import.meta.resolve('diff/package.json')),
        highlight: new URL(import.meta.resolve('@highlightjs/cdn-assets/highlight.min.js')),
        marked: new URL('./marked.umd.js', import.meta.resolve('marked')),
        purify: new URL(import.meta.resolve('dompurify/purify.min.js'))
    }
    for (const [name, url] of Object.entries(libraries)) {
        const script = readFileSync(url)
        app.get(`/${name}.js`, (_request, response) => response.type('js').send(script))
    }
    for (const name of ['viewer', 'source', 'markdown', 'diff', 'review', 'live']) {
        const script = readFileSync(
            new URL(`./${name}.${source ? 'ts' : 'js'}`, import.meta.url),
            'utf8'
        )
        app.get(`/${name}.js`, (_request, response) => {
            response.type('js').send(source ? stripTypeScriptTypes(script) : script)
        })
    }
    const listener = { host, port, secure: useHttps }
    app.get('/api/status', (_request, response) => {
        const status: Status = {
            name: 'januslens',
            version: metadata.version,
            pid: process.pid,
            uptime: Math.floor(process.uptime()),
            insecureOverride,
            pendingRestart: null
        }
        try {
            const saved = readConfig(file).config
            status.pendingRestart = listenerFields.filter((key) => listener[key] !== saved[key])
        } catch {
            // A broken configuration must not hide a running server from lifecycle checks.
        }
        response.json({ ...status, listener })
    })
    app.get('/api/logs', (request, response) => {
        const { query } = request
        const { count = '20' } = query
        if (Object.keys(query).some((key) => key !== 'count')) {
            return response.status(400).json({ error: 'Logs accept only the count parameter.' })
        }
        if (count === 'all') return response.json(logs.recent())
        if (typeof count !== 'string' || !/^0*[1-9][0-9]*$/.test(count)) {
            return response
                .status(400)
                .json({ error: 'Expected a positive integer or "all" for count.' })
        }
        // Even a decimal too large for Number can only request the retained history.
        return response.json(logs.recent(Math.min(Number(count), Number.MAX_SAFE_INTEGER)))
    })
    const readSettings = (response: Response) => {
        try {
            return readConfig(file).config
        } catch {
            response
                .status(500)
                .json({ error: 'Cannot read or validate the JanusLens configuration.' })
            return null
        }
    }
    app.get('/api/config', (_request, response) => {
        const settings = readSettings(response)
        if (!settings) return response
        return response.json({
            host: settings.host,
            port: settings.port,
            secure: settings.secure,
            tracked: settings.tracked
        })
    })
    const routes = [
        '/api/repositories',
        '/api/repositories/:id/status',
        '/api/repositories/:historyId/history',
        '/api/repositories/:historyId/history/:hash/files',
        '/api/repositories/:diffId/history/:target/diff',
        '/api/repositories/:treeId/tree',
        '/api/repositories/:versionId/versions',
        '/api/repositories/:diffId/diff',
        '/api/repositories/:fileId/file',
        '/api/repositories/:imageId/image'
    ]
    app.get(routes, async (request, response) => {
        const settings = readSettings(response)
        if (!settings) return response
        const { tracked } = settings
        const { imageId, fileId, treeId, diffId, versionId, historyId } = request.params
        const id =
            historyId ?? versionId ?? diffId ?? imageId ?? fileId ?? treeId ?? request.params.id
        if (!id) {
            return response.json(
                tracked.map((path) => ({ id: repositoryId(path), ...describeRepository(path) }))
            )
        }
        const root = tracked.find((path) => repositoryId(path) === id)
        if (!root) return response.status(404).json({ error: 'Repository is not tracked.' })
        const repository = describeRepository(root)
        if (!repository.available) {
            return response.status(409).json({ error: 'Tracked repository is unavailable.' })
        }
        const { path } = request.query
        if (protectedPath(root) || (typeof path === 'string' && protectedPath(root, path))) {
            return response.status(403).json({ error: 'Private JanusLens certificate directory.' })
        }
        // Use fixed operational diagnostics. Never include request data or Git stderr.
        const failure = (status: number, error: string) => {
            logs.append('ERROR', `Repository ${id.slice(0, 10)}: ${error}`)
            return response.status(status).json({ error })
        }
        if (fileId || imageId || diffId || versionId) {
            response.set('X-Content-Type-Options', 'nosniff')
            response.set('Content-Security-Policy', "sandbox; default-src 'none'")
            try {
                if (versionId) {
                    return response.json(await fileVersions(root, path, request.query.head === '1'))
                }
                if (diffId) {
                    const diff = request.params.target
                        ? await compareHistoricalFile(
                              root,
                              request.params.target,
                              request.query,
                              protectedPath
                          )
                        : await compareFile(root, path, request.query.mode)
                    if (
                        'originalPath' in diff &&
                        typeof diff.originalPath === 'string' &&
                        protectedPath(root, diff.originalPath)
                    ) {
                        throw new RangeError('Private certificate path.')
                    }
                    if ('error' in diff)
                        return response.status(diff.status).json({ error: diff.error })
                    return response.json(
                        'after' in diff && (typeof diff.after === 'string' || diff.after === null)
                            ? { ...diff, contentId: contentId(diff.after) }
                            : diff
                    )
                }
                const read = imageId ? readImage : readSource
                const result = await read(root, path)
                if ('error' in result)
                    return response.status(result.status).json({ error: result.error })
                if ('bytes' in result) {
                    response.set('Content-Disposition', 'attachment')
                    response.set('Cross-Origin-Resource-Policy', 'same-origin')
                    return response.type(result.type).send(result.bytes)
                }
                return response.json({ ...result, contentId: contentId(result.content) })
            } catch (error) {
                const { code } = error as NodeJS.ErrnoException
                if (error instanceof RangeError || code === 'ELOOP') {
                    return response.status(400).json({
                        error: 'Invalid file path. Choose a regular file inside the repository.'
                    })
                }
                if (
                    diffId &&
                    code === 'ENOENT' &&
                    (error as NodeJS.ErrnoException).path === 'git'
                ) {
                    return failure(503, 'Git was not found on the server PATH.')
                }
                if (code === 'ENOENT' || code === 'ENOTDIR') {
                    return response.status(404).json({
                        error: 'File not found. It may have been moved or deleted.',
                        missing: code === 'ENOENT'
                    })
                }
                if (code === 'EACCES' || code === 'EPERM') {
                    return response
                        .status(403)
                        .json({ error: 'Permission denied. The server cannot read this file.' })
                }
                return failure(
                    500,
                    diffId
                        ? 'Unable to read Git comparison. Check the repository and refresh.'
                        : 'Unable to read this file.'
                )
            }
        }
        if (treeId) {
            try {
                const listing = await listDirectory(root, path)
                listing.entries = listing.entries.filter(
                    ({ name }) => !protectedPath(root, typeof path === 'string' ? path : '', name)
                )
                return response.json(listing)
            } catch (error) {
                if (error instanceof RangeError) {
                    return response.status(400).json({ error: 'Invalid repository directory.' })
                }
                return response.status(404).json({ error: 'Directory is missing or inaccessible.' })
            }
        }
        try {
            const visible = (item: { path: string; originalPath?: string }) =>
                !protectedPath(root, item.path) &&
                !(item.originalPath && protectedPath(root, item.originalPath))
            if (request.params.hash) {
                const result = await commitFiles(root, request.params.hash, request.query)
                if (result.status !== undefined)
                    return response.status(result.status).json({ error: result.error })
                return response.json({ ...result, files: result.files.filter(visible) })
            }
            if (historyId) {
                const history = await commitHistory(root, request.query)
                if (history.status)
                    return response.status(history.status).json({ error: history.error })
                return response.json(history)
            }
            const status = await repositoryStatus(root)
            status.files = status.files.filter(visible)
            return response.json({ id, ...repository, ...status })
        } catch (error) {
            const operation = historyId ? 'Git history' : 'Git status'
            const { code, killed } = error as NodeJS.ErrnoException & { killed?: boolean }
            if (code === 'ENOENT') {
                return failure(503, 'Git was not found on the server PATH.')
            }
            if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
                return failure(500, `${operation} output exceeded the size limit.`)
            }
            if (killed) return failure(504, `${operation} timed out.`)
            if (code === 'ERR_ENCODING_INVALID_ENCODED_DATA') {
                return failure(
                    500,
                    historyId
                        ? 'Git history contains invalid UTF-8.'
                        : 'Git status contains a non-UTF-8 name.'
                )
            }
            return failure(
                500,
                `${operation} failed. Check the working tree and server permissions.`
            )
        }
    })

    let server: Server
    if (useHttps) {
        const { initializeCertificates } = await import('./certificate-store.ts')
        server = createHttpsServer(await initializeCertificates(file), app)
    } else {
        server = createHttpServer(app)
    }
    try {
        server.listen(port, host)
        await once(server, 'listening')
        server.once('close', () => logs.close())
        server.on('error', () => logs.append('ERROR', 'Server listener failed.'))
        const { address } = server.address() as AddressInfo
        logs.append(
            'INFO',
            `Server listening on ${useHttps ? 'https' : 'http'}://${endpoint(address, port)}.`
        )
        monitor(server, file, initial, logs)
        return Object.assign(server, { recentLogs: logs.recent.bind(logs) })
    } catch (cause) {
        const error = cause as NodeJS.ErrnoException
        const reason =
            error.code === 'EADDRINUSE' ? 'Port already in use (EADDRINUSE).' : error.message
        throw new Error(`Cannot listen on ${endpoint(host, port)}: ${reason}`, { cause })
    }
}

/**
 * Bind first and check the conflicting listener only if the OS rejects the bind.
 *
 * @returns A description of the verified listener for the invoking terminal.
 */
async function launch(): Promise<string> {
    let server: Server
    try {
        const options = process.argv[2] === '--insecure' ? { secure: false } : {}
        server = await startServer(configPath(), options)
    } catch (error) {
        const cause = (error as Error).cause as NodeJS.ErrnoException & AddressInfo
        if (cause?.code === 'EADDRINUSE') {
            const { address, port } = cause
            const existing = await queryStatus(address, port)
            if (existing?.status) {
                return `JanusLens is already running on ${existing.protocol}://${endpoint(address, port)} (PID ${existing.status.pid}).`
            }
            if (existing) {
                throw new Error(`${(error as Error).message} ${existing.error}`, { cause: error })
            }
        }
        throw error
    }
    process.title = 'januslens'
    const shutdown = () => {
        server.close()
        setTimeout(() => server.closeAllConnections(), 3000).unref()
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    const { address, port } = server.address() as AddressInfo
    const protocol = server instanceof HttpsServer ? 'https' : 'http'
    return `JanusLens listening on ${protocol}://${endpoint(address, port)} (PID ${process.pid}).`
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
