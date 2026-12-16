import { hostname } from 'node:os'
import { configPath } from '../config.ts'
import { endpoint } from '../status.ts'
import type { Command, Result } from './commands.ts'
import { usage } from './help.ts'

export const trustCommand: Command = {
    name: 'trust',
    argument: 'options',
    summary: 'Serve the public CA for device setup.',
    details: [
        'Start a temporary HTTP server on the configured host and port 9449.',
        'Use --port <port> for a different port. Saved settings stay unchanged.',
        'Verify the downloaded CA against the SHA-256 fingerprint in this terminal.',
        'Installation is manual. Press Ctrl+C to stop the trust server.'
    ].join('\n'),
    run: runTrust
}

/**
 * Serve the public CA in the foreground until the operator stops this command.
 *
 * @param args - Optional port override for this invocation.
 * @returns Listener details and fingerprint, or a usage or startup diagnostic.
 */
async function runTrust(args: readonly string[]): Promise<Result> {
    const [option, value] = args
    const port = args.length ? Number(value) : 9449
    if (
        args.length &&
        (args.length !== 2 ||
            option !== '--port' ||
            !/^\d+$/.test(value) ||
            port < 1 ||
            port > 65535)
    ) {
        return {
            code: 2,
            message: `Expected --port followed by an integer from 1 to 65535.\n${usage(trustCommand)}`
        }
    }

    try {
        const { startTrustServer } = await import('../trust.ts')
        const { server, host, machine, fingerprint } = await startTrustServer(configPath(), port)
        const stop = () => {
            server.close()
            server.closeAllConnections()
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
        const name = host === '0.0.0.0' || host === '::' ? hostname() : host
        return {
            code: 0,
            message: [
                `JanusLens trust server listening on http://${endpoint(name, port)}/`,
                `Server: ${machine}`,
                'Compare the downloaded CA certificate with this SHA-256 fingerprint before installing it.',
                fingerprint,
                'Press Ctrl+C to stop the trust server.'
            ].join('\n')
        }
    } catch (error) {
        return {
            code: 1,
            message: `Cannot start JanusLens trust server: ${(error as Error).message}`
        }
    }
}
