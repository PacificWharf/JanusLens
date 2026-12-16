import { fork } from 'node:child_process'
import { dirname, extname } from 'node:path'
import { configPath } from '../config.ts'
import type { Result } from './commands.ts'

/**
 * Wait for one startup report over IPC, leaving the server independent of the terminal.
 *
 * @param args - Validated startup arguments, optionally `--insecure` for this launch.
 * @returns A confirmed listener or a diagnostic for the invoking CLI.
 */
export async function start(args: readonly string[] = []): Promise<Result> {
    const entry = new URL(`../server${extname(import.meta.filename)}`, import.meta.url)
    try {
        const child = fork(entry, args, {
            cwd: dirname(configPath()),
            detached: true,
            windowsHide: true,
            execArgv: ['--title=januslens'],
            stdio: ['ignore', 'ignore', 'ignore', 'ipc']
        })
        const { promise, resolve, reject } = Promise.withResolvers<Result>()
        const timeout = setTimeout(() => {
            // Only terminate our own unconfirmed child.
            child.kill()
            reject(new Error('Timed out waiting for server readiness.'))
        }, 15000)
        child.once('message', (report: { ready?: string; error?: string }) => {
            if (report.ready) resolve({ code: 0, message: report.ready })
            else reject(new Error(report.error ?? 'No startup confirmation.'))
        })
        child.once('error', reject)
        child.once('exit', (code, signal) => {
            reject(new Error(`Server exited before startup (${signal ?? code}).`))
        })
        try {
            return await promise
        } finally {
            clearTimeout(timeout)
            if (child.connected) child.disconnect()
            child.unref()
        }
    } catch (error) {
        return { code: 1, message: `JanusLens startup failed: ${(error as Error).message}` }
    }
}
