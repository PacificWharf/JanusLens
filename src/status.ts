import { lstatSync, readFileSync } from 'node:fs'
import { get as httpGet, type IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import { join } from 'node:path'
import { TLSSocket } from 'node:tls'
import { certificateDirectory, configPath, validHost } from './config.ts'

export const listenerFields = ['host', 'port', 'secure'] as const

export interface Status {
    name: 'januslens'
    version: string
    pid: number
    uptime: number
    // Older servers omit both fields. A null comparison means settings could not be read.
    pendingRestart?: (typeof listenerFields)[number][] | null
    insecureOverride?: boolean
}

type Probe = { protocol: 'http' | 'https'; status: Status } | { error: string; status?: never }

/**
 * Format the listener for CLI output.
 *
 * @param host - Hostname or literal IP address.
 * @param port - TCP port.
 * @returns An address and port with brackets around IPv6 literals.
 */
export const endpoint = (host: string, port: number) =>
    host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`

/**
 * Read just the public CA without initializing or repairing the store.
 *
 * @returns An empty trust list if the local CA is missing or inaccessible.
 */
export function localAuthority(): Buffer[] {
    try {
        const directory = certificateDirectory(configPath())
        const path = join(directory, 'ca.crt')
        if (!lstatSync(directory).isDirectory()) return []
        const file = lstatSync(path)
        if (file.isFile() && file.nlink === 1) return [readFileSync(path)]
    } catch {
        // HTTP installations can have no certificate store.
    }
    return []
}

/**
 * Connect to wildcard listeners through the corresponding loopback address.
 *
 * @param address - Configured or bound listener address.
 * @returns The host to use for HTTP and WebSocket requests.
 */
export function listenerHost(address: string): string {
    if (address === '0.0.0.0') return '127.0.0.1'
    if (address === '::') return '::1'
    return address
}

/**
 * Read bounded JSON from a JanusLens listener without following redirects.
 * Both protocols share one deadline.
 *
 * @param address - Configured host or bound address, including wildcards.
 * @param port - Listening TCP port.
 * @param path - Read-only API path including any query string.
 * @param limit - Maximum response length in characters.
 * @returns The protocol and untrusted JSON, a TLS diagnostic or undefined on failure.
 */
export async function queryListener(address: string, port: number, path: string, limit: number) {
    const options = {
        host: listenerHost(address),
        port,
        path,
        agent: false as const,
        signal: AbortSignal.timeout(1000)
    }
    for (const protocol of ['http', 'https'] as const) {
        const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>()
        const request =
            protocol === 'http'
                ? httpGet(options, resolve)
                : httpsGet({ ...options, ca: localAuthority(), rejectUnauthorized: true }, resolve)
        request.on('error', reject)
        let response: IncomingMessage | undefined
        try {
            response = await promise
            if (response.statusCode !== 200) return undefined
            let body = ''
            for await (const chunk of response.setEncoding('utf8')) {
                body += chunk
                if (body.length > limit) return undefined
            }
            return { protocol, data: JSON.parse(body) as unknown }
        } catch (error) {
            if (request.socket instanceof TLSSocket && request.socket.authorizationError) {
                return {
                    error: 'Cannot verify the HTTPS certificate with the current JanusLens CA.'
                }
            }
            // Only retry when a plain HTTP connection resets before headers, as Node HTTPS does.
            if (
                response ||
                protocol !== 'http' ||
                (error as NodeJS.ErrnoException).code !== 'ECONNRESET'
            ) {
                return undefined
            }
        } finally {
            request.destroy()
        }
    }
    return undefined
}

/**
 * Ask one local listener for its status.
 *
 * @param address - Configured host or bound address, including wildcards.
 * @param port - Listening TCP port.
 * @returns The observed protocol and status, a TLS diagnostic or undefined for an unknown listener.
 */
export async function queryStatus(address: string, port: number): Promise<Probe | undefined> {
    if (!validHost(address)) return undefined
    const reply = await queryListener(address, port, '/api/status', 4096)
    if (!reply) return undefined
    if (reply.error !== undefined) return { error: reply.error }
    const status = reply.data as Status | null
    if (
        status?.name === 'januslens' &&
        Number.isSafeInteger(status.pid) &&
        status.pid > 0 &&
        typeof status.version === 'string' &&
        /^[\w.+-]+$/.test(status.version) &&
        Number.isSafeInteger(status.uptime) &&
        status.uptime >= 0
    ) {
        const { name, pid, version, uptime, pendingRestart, insecureOverride } = status
        const result: Status = { name, pid, version, uptime }
        if (pendingRestart === null) result.pendingRestart = null
        else if (Array.isArray(pendingRestart)) {
            result.pendingRestart = listenerFields.filter((key) => pendingRestart.includes(key))
        }
        if (typeof insecureOverride === 'boolean') result.insecureOverride = insecureOverride
        return { protocol: reply.protocol, status: result }
    }
    return undefined
}
