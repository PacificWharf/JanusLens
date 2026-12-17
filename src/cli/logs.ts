import { readConfig } from '../config.ts'
import { maxBytes, maxEntries } from '../log-buffer.ts'
import { endpoint, queryListener } from '../status.ts'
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
    run: runLogs
}

const invalid = (message: string): Result => ({
    code: 2,
    message: `${message}\n${usage(logsCommand)}`
})

// Only print single-line diagnostics with the server's UTC timestamp and severity.
const entry =
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (?:INFO |WARN |ERROR) [^\p{Cc}\p{Zl}\p{Zp}]*$/u

/**
 * Print a snapshot from the selected listener, keeping diagnostics out of redirected output.
 *
 * @param args - Optional positive count or all and a per-invocation port override.
 * @returns Chronological log lines, a usage error or an operational diagnostic.
 */
async function runLogs(args: readonly string[]): Promise<Result> {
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
