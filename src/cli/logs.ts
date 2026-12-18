import { readConfig } from '../config.ts'
import { maxBytes, maxEntries } from '../log-buffer.ts'
import { endpoint, listenerHost, localAuthority, queryListener, queryStatus } from '../status.ts'
import type { Command, Result } from './commands.ts'
import { usage } from './help.ts'

export const logsCommand: Command = {
    name: 'logs',
    argument: 'options',
    summary: 'Show recent server log entries.',
    details: [
        'Show the latest 20 entries by default. Use a positive integer to request',
        'up to that many recent entries, or all for the entire in-memory buffer.',
        'Use --port <port> to select another listener without changing settings.',
        'Entries print oldest first. History is limited to 1,000 entries or 1 MiB',
        'and ends at shutdown.',
        'Example: januslens logs all --port 9000 > debug.log'
    ].join('\n'),
    run: (args) => runLogs(logsCommand, args)
}

export const monitorCommand: Command = {
    name: 'monitor',
    argument: 'options',
    summary: 'Follow new server log entries.',
    details: [
        'Stream new entries over WebSockets. Use logs for retained history.',
        'Use --port <port> to select another listener without changing settings.',
        'Press Ctrl+C to disconnect this monitor and leave the server running.',
        'Example: januslens monitor >> debug.log'
    ].join('\n'),
    run: (args) => runLogs(monitorCommand, args)
}

// Only print single-line diagnostics with the server's UTC timestamp and severity.
const entry =
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (?:INFO |WARN |ERROR) [^\p{Cc}\p{Zl}\p{Zp}]*$/u

/**
 * Select a listener for a log snapshot or live stream.
 *
 * @param command - The requested diagnostics command.
 * @param args - Optional positive count or all and a per-invocation port override.
 * @returns Chronological log lines, a usage error or an operational diagnostic.
 */
async function runLogs(command: Command, args: readonly string[]): Promise<Result> {
    const invalid = (message: string): Result => ({
        code: 2,
        message: `${message}\n${usage(command)}`
    })
    let port: number | undefined
    let count: number | 'all' | undefined
    for (let i = 0; i < args.length; i++) {
        const value = args[i]
        if (value === '--port') {
            if (port !== undefined) return invalid('Specify --port only once.')
            i += 1
            port = Number(args[i])
            if (!/^\d+$/.test(args[i]) || port < 1 || port > 65535) {
                return invalid('Expected --port followed by an integer from 1 to 65535.')
            }
        } else {
            if (command === monitorCommand) return invalid('Monitor accepts only --port <port>.')
            if (count !== undefined) return invalid('Specify a log count only once.')
            if (value !== 'all' && !/^0*[1-9][0-9]*$/.test(value)) {
                return invalid('Expected a positive integer or "all".')
            }
            count = value === 'all' || Number(value) >= maxEntries ? 'all' : Number(value)
        }
    }

    try {
        const { config } = readConfig()
        const target = port ?? config.port
        if (command === monitorCommand) return await follow(config.host, target)
        const path = count ? `/api/logs?count=${count}` : '/api/logs'
        // Leave room for JSON quoting and escaping around the retained text.
        const reply = await queryListener(config.host, target, path, 2 * maxBytes)
        if (reply?.error) return { code: 1, message: reply.error }
        const entries = reply?.data
        if (
            !Array.isArray(entries) ||
            entries.length > (count === 'all' ? maxEntries : (count ?? 20)) ||
            entries.some((line) => typeof line !== 'string' || !entry.test(line))
        ) {
            return {
                code: 1,
                message: `Cannot read JanusLens logs at ${endpoint(config.host, target)}. Check that the server is running and supports /api/logs.`
            }
        }
        return { code: 0, message: entries.join('\n'), verbatim: entries.length === 0 }
    } catch (error) {
        return { code: 1, message: (error as Error).message }
    }
}

/**
 * Follow new entries until this client is interrupted or the connection fails.
 *
 * @param host - Saved listener host.
 * @param port - Selected listener port.
 * @returns An empty success on interruption, otherwise a diagnostic for stderr.
 */
async function follow(host: string, port: number): Promise<Result> {
    const target = endpoint(listenerHost(host), port)
    const probe = await queryStatus(host, port)
    if (!probe?.status) {
        return { code: 1, message: probe?.error ?? `Cannot reach JanusLens at ${target}.` }
    }
    const { WebSocket } = await import('ws')
    const url = new URL(`${probe.protocol}://${target}/ws`)
    const options = {
        origin: url.origin,
        ca: probe.protocol === 'https' ? localAuthority() : undefined,
        rejectUnauthorized: true,
        handshakeTimeout: 3000,
        closeTimeout: 1000,
        maxPayload: 2 * maxBytes,
        perMessageDeflate: false
    }
    const socket = new WebSocket(url, options)
    const deadline = setTimeout(() => socket.terminate(), 45_000)
    let result: Result = {
        code: 1,
        message: `Cannot connect to the JanusLens monitor at ${target}.`
    }
    const resume = () => socket.resume()
    const stop = () => {
        result = { code: 0, message: '', verbatim: true }
        socket.close()
    }
    const outputError = (error: NodeJS.ErrnoException) => {
        if (error.code === 'EPIPE') stop()
        else {
            result = { code: 1, message: 'Cannot write the JanusLens log stream.' }
            socket.terminate()
        }
    }
    process.once('SIGINT', stop)
    process.stdout.on('error', outputError)
    socket.once('open', () => {
        result = { code: 1, message: `JanusLens monitor disconnected unexpectedly from ${target}.` }
        socket.send('{"type":"monitor"}')
    })
    socket.on('message', (raw, binary) => {
        if (socket.readyState !== WebSocket.OPEN) return
        deadline.refresh()
        try {
            const data = binary ? null : JSON.parse(raw.toString())
            if (data?.type === 'ping') {
                socket.send('{"type":"pong"}')
                return
            }
            if (data?.type === 'log' && typeof data.entry === 'string' && entry.test(data.entry)) {
                if (!process.stdout.write(`${data.entry}\n`)) {
                    socket.pause()
                    process.stdout.once('drain', resume)
                }
                return
            }
        } catch {
            // Never print malformed or untrusted WebSocket data in the terminal.
        }
        result = { code: 1, message: 'Invalid JanusLens log stream.' }
        socket.terminate()
    })
    socket.on('error', () => socket.terminate())
    await new Promise<void>((resolve) => socket.once('close', () => resolve()))
    clearTimeout(deadline)
    process.off('SIGINT', stop)
    process.stdout.off('error', outputError)
    process.stdout.off('drain', resume)
    return result
}
