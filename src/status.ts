import { get, type IncomingMessage } from 'node:http'
import { isIP } from 'node:net'

export interface Status {
    name: 'januslens'
    version: string
    pid: number
    uptime: number
}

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
 * Ask one local listener for its status. Never follow redirects or wait on an unrelated server.
 *
 * @param address - Bound address from the OS, including wildcard listeners.
 * @param port - Listening TCP port.
 * @returns The JanusLens status or undefined if the listener doesn't answer as expected.
 */
export async function queryStatus(address: string, port: number): Promise<Status | undefined> {
    if (!isIP(address)) return undefined
    let host = address
    if (host === '0.0.0.0') host = '127.0.0.1'
    if (host === '::') host = '::1'

    const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>()
    const request = get(
        { host, port, path: '/api/status', agent: false, signal: AbortSignal.timeout(1000) },
        resolve
    )
    request.on('error', reject)
    try {
        const response = await promise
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
            return status
        }
    } catch {
        // An unrelated or unavailable service may close, time out or return arbitrary text.
    } finally {
        request.destroy()
    }
    return undefined
}
