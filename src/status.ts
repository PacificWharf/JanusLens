import { lstatSync, readFileSync } from 'node:fs'
import { get as httpGet, type IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { TLSSocket } from 'node:tls'
import { certificateDirectory, configPath } from './config.ts'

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
function localAuthority(): Buffer[] {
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
 * Ask one local listener for its status. Both protocols share one deadline.
 *
 * @param address - Bound address from the OS, including wildcard listeners.
 * @param port - Listening TCP port.
 * @returns The observed protocol and status, a TLS diagnostic or undefined for an unknown listener.
 */
export async function queryStatus(address: string, port: number): Promise<Probe | undefined> {
    if (!isIP(address)) return undefined
    let host = address
    if (host === '0.0.0.0') host = '127.0.0.1'
    if (host === '::') host = '::1'

    const options = {
        host,
        port,
        path: '/api/status',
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
        try {
            const response = await promise
            const status = await readStatus(response)
            return status && { protocol, status }
        } catch (error) {
            if (request.socket instanceof TLSSocket && request.socket.authorizationError) {
                return {
                    error: 'Cannot verify the HTTPS certificate with the current JanusLens CA.'
                }
            }
            // Only retry when a plain HTTP connection resets before headers, as Node HTTPS does.
            if (protocol !== 'http' || (error as NodeJS.ErrnoException).code !== 'ECONNRESET') {
                return undefined
            }
        } finally {
            request.destroy()
        }
    }
    return undefined
}

/**
 * Accept a small JanusLens response without following redirects.
 *
 * @param response - Listener response with untrusted JSON.
 * @returns Validated public status fields, if present.
 */
async function readStatus(response: IncomingMessage): Promise<Status | undefined> {
    try {
        if (response.statusCode !== 200) return undefined
        let body = ''
        for await (const chunk of response.setEncoding('utf8')) {
            body += chunk
            if (body.length > 4096) return undefined
        }
        const status = JSON.parse(body)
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
            return result
        }
    } catch {
        // An unrelated or unavailable service may close, time out or return arbitrary text.
    }
    return undefined
}
