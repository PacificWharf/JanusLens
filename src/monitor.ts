import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import type { IncomingMessage, Server } from 'node:http'
import { isIP } from 'node:net'
import { hostname } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { TLSSocket } from 'node:tls'
import { domainToASCII } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { watch } from 'chokidar'
import { WebSocket, WebSocketServer } from 'ws'
import { certificatePaths, readConfig, type Config } from './config.ts'
import { gitDirectories } from './git-status.ts'
import { maxBytes, type LogBuffer } from './log-buffer.ts'
import { describeRepository } from './repository.ts'
import { listenerFields } from './status.ts'

/**
 * Use the configured path as the common key for HTTP and WebSocket subscriptions.
 *
 * @param path - Absolute repository root.
 * @returns Stable opaque repository ID.
 */
export const repositoryId = (path: string) => createHash('sha256').update(path).digest('base64url')

/**
 * Restrict both HTTP and upgrades to direct LAN access. Never trust proxy headers.
 *
 * @param request - Incoming HTTP request or WebSocket handshake.
 * @param host - Configured bind address at startup.
 * @param upgrade - Require a browser Origin for a WebSocket.
 * @returns Whether this address and origin belong to the listener.
 */
export function allowedRequest(request: IncomingMessage, host: string, upgrade = false) {
    const { host: authority, origin } = request.headers
    if (!authority || !/^[\w.:[\]-]+$/.test(authority)) return false
    const secure = request.socket instanceof TLSSocket
    const url = URL.parse(`${secure ? 'https' : 'http'}://${authority}`)
    if (!url || Number(url.port || (secure ? 443 : 80)) !== request.socket.localPort) return false
    const name = url.hostname.replace(/^\[|\]$/g, '')
    const local = hostname().toLowerCase()
    if (!isIP(name) && !['localhost', local, `${local}.local`, domainToASCII(host)].includes(name))
        return false
    return origin === undefined ? !upgrade : origin === url.origin
}

const options = { ignoreInitial: true, followSymlinks: false, usePolling: false }
const generated = new Set(['node_modules', 'dist', 'coverage', '.next', '.cache'])
const gitFiles = new Set([
    'HEAD',
    'index',
    'packed-refs',
    'refs',
    'refs/heads',
    'info',
    'info/exclude'
])

const observe = (
    root: string,
    protectedPath: (path: string) => boolean,
    changed: (paths: string[] | null, git: boolean) => void,
    availability: () => void,
    onFailure: () => void
) => {
    const { available } = describeRepository(root)
    const marker = join(root, '.git')
    const metadata = new Set([marker])
    const watcher = watch(root, {
        ...options,
        ignored: (path) => {
            if (protectedPath(path)) return true
            const local = relative(root, path)
            if (!local) return false
            if (!available) return path !== marker
            for (const directory of metadata) {
                if (path === directory) return false
                if (path.startsWith(directory + sep)) {
                    const key = relative(directory, path).split(sep).join('/')
                    return !gitFiles.has(key) && !key.startsWith('refs/heads/')
                }
            }
            return local.split(sep).some((part) => generated.has(part) || part === '.git')
        }
    })
    let timer: NodeJS.Timeout | undefined
    let paths = new Set<string>()
    let git = false
    let full = false
    const schedule = () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
            changed(full || paths.size > 64 ? null : [...paths], git)
            paths = new Set()
            git = false
            full = false
        }, 200)
    }
    watcher.on('all', (_event, path) => {
        if (path === root || path === marker) {
            availability()
            return
        }
        if ([...metadata].some((dir) => path.startsWith(dir + sep))) {
            git = true
            if (path.endsWith(join('info', 'exclude'))) full = true
        } else if (paths.size <= 64) paths.add(relative(root, path).split(sep).join('/'))
        schedule()
    })
    const failed = () => {
        if (watcher.closed) return
        onFailure()
        full = true
        schedule()
    }
    watcher.on('error', failed)
    if (available) {
        lstat(marker)
            .then(async (stats) => {
                if (!stats.isFile() || watcher.closed) return
                const dirs = await gitDirectories(root)
                if (watcher.closed) return
                for (const dir of dirs) metadata.add(resolve(dir))
                watcher.add(dirs)
            })
            .catch(failed)
    }
    return {
        available,
        close: () => {
            clearTimeout(timer)
            void watcher.close()
        }
    }
}

/**
 * Share one watcher per configured repository and one WebSocket endpoint per listener.
 * All repository inspection remains request driven.
 *
 * @param server - Active HTTP or HTTPS listener.
 * @param file - Per-user configuration path.
 * @param initial - Effective configuration at startup.
 * @param logs - Diagnostics for this listener.
 */
export function monitor(server: Server, file: string, initial: Config, logs: LogBuffer) {
    const { host } = initial
    let previousConfig: Config | null = initial
    const protectedPath = certificatePaths(file)
    const socketOptions = { noServer: true, maxPayload: 1024, closeTimeout: 1000 }
    const sockets = new WebSocketServer(socketOptions)
    const subscriptions = new Map<WebSocket, string>()
    const monitors = new Set<WebSocket>()
    const waiting = new Set<WebSocket>()
    const roots = new Map<string, ReturnType<typeof observe>>()
    logs.onEntry = (entry) => {
        if (!monitors.size) return
        const data = JSON.stringify({ type: 'log', entry })
        for (const client of monitors) {
            // Disconnect a stalled reader instead of accumulating an unbounded send queue.
            if (client.bufferedAmount > maxBytes) client.terminate()
            else if (client.readyState === WebSocket.OPEN) client.send(data)
        }
    }
    const send = (message: object, id?: string) => {
        const data = JSON.stringify(message)
        for (const socket of sockets.clients) {
            if (
                socket.readyState === WebSocket.OPEN &&
                !monitors.has(socket) &&
                (!id || subscriptions.get(socket) === id)
            )
                socket.send(data)
        }
    }
    let timer: NodeJS.Timeout | undefined
    const reload = () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
            sync()
            send({ type: 'configuration' })
        }, 200)
    }
    /** Keep only watches and subscriptions for roots in the latest valid settings. */
    function sync() {
        let settings: Config
        try {
            settings = readConfig(file).config
        } catch {
            // Wait for a valid edit. HTTP requests independently validate the current file.
            logs.append('ERROR', 'Cannot read or validate the JanusLens configuration.')
            previousConfig = null
            subscriptions.clear()
            return
        }
        const { tracked } = settings
        const before = previousConfig
        if (before) {
            const changed: string[] = listenerFields.filter((key) => before[key] !== settings[key])
            if (!isDeepStrictEqual(before.tracked, tracked)) changed.push('tracked')
            if (changed.length)
                logs.append('INFO', `Configuration changed (${changed.join(', ')}).`)
        } else {
            logs.append('INFO', 'Configuration reloaded successfully.')
        }
        previousConfig = settings
        const configured = new Set(tracked.map(repositoryId))
        for (const [id, watcher] of roots) {
            if (!configured.has(id)) {
                watcher.close()
                roots.delete(id)
            }
        }
        for (const [socket, id] of subscriptions)
            if (!configured.has(id)) subscriptions.delete(socket)
        for (const root of tracked) {
            const id = repositoryId(root)
            const previous = roots.get(id)
            if (previous?.available !== describeRepository(root).available) {
                previous?.close()
                const label = `Repository ${id.slice(0, 10)}`
                const watcher = observe(
                    root,
                    protectedPath,
                    (paths, git) => send({ type: 'repository', id, paths, git }, id),
                    reload,
                    () => logs.append('ERROR', `${label} watcher failed.`)
                )
                if (!watcher.available) logs.append('WARN', `${label} is unavailable.`)
                else if (previous) logs.append('INFO', `${label} is available again.`)
                roots.set(id, watcher)
            }
        }
    }
    const config = watch(dirname(file), {
        ...options,
        depth: 0,
        ignored: (path) => path !== dirname(file) && path !== file
    })
    config.on('all', (_event, path) => {
        if (path === file) reload()
    })
    config.on('error', () => {
        if (config.closed) return
        logs.append('ERROR', 'Configuration watcher failed.')
        reload()
    })
    config.once('ready', sync)
    sync()

    server.on('upgrade', (request, socket, buffer) => {
        if (request.url !== '/ws' || !allowedRequest(request, host, true)) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
            return
        }
        sockets.handleUpgrade(request, socket, buffer, (client) => {
            client.on('error', () => client.terminate())
            client.on('close', () => {
                subscriptions.delete(client)
                monitors.delete(client)
                waiting.delete(client)
            })
            client.on('message', (raw, binary) => {
                try {
                    if (!binary) {
                        const data = JSON.parse(raw.toString())
                        if (data?.type === 'pong') {
                            waiting.delete(client)
                            return
                        }
                        if (data?.type === 'monitor') {
                            subscriptions.delete(client)
                            monitors.add(client)
                            return
                        }
                        if (data?.type === 'subscribe' && !monitors.has(client)) {
                            if (data.id === null) {
                                subscriptions.delete(client)
                                return
                            }
                            if (typeof data.id === 'string' && roots.has(data.id)) {
                                subscriptions.set(client, data.id)
                                return
                            }
                        }
                    }
                } catch {
                    // Invalid JSON is a protocol error.
                }
                client.close(1008, 'Invalid subscription')
            })
        })
    })
    const heartbeat = setInterval(() => {
        for (const client of sockets.clients) {
            if (waiting.has(client)) client.terminate()
            else if (client.readyState === WebSocket.OPEN) {
                waiting.add(client)
                client.send('{"type":"ping"}')
            }
        }
    }, 20000)
    heartbeat.unref()

    // Upgraded sockets can keep HTTP close pending, so stop them before waiting for close.
    const close = server.close.bind(server)
    server.close = (callback) => {
        clearInterval(heartbeat)
        clearTimeout(timer)
        void config.close()
        for (const watcher of roots.values()) watcher.close()
        for (const client of sockets.clients) client.close(1001, 'Server shutting down')
        sockets.close()
        return close(callback)
    }
}
