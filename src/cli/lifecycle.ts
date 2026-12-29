import { setTimeout as delay } from 'node:timers/promises'
import { endpoint, queryStatus } from '../status.ts'
import type { Result } from './commands.ts'
import { discover, listeners } from './processes.ts'
import { start } from './start.ts'

const formatUptime = (seconds: number) => {
    const minutes = Math.floor(seconds / 60)
    const hours = Math.floor(minutes / 60)
    const days = Math.floor(hours / 24)
    const parts = []
    if (days >= 365) parts.push(`${Math.floor(days / 365)}y`)
    if (days) parts.push(`${days % 365}d`)
    if (hours) parts.push(`${hours % 24}h`)
    if (minutes) parts.push(`${minutes % 60}m`)
    parts.push(`${seconds % 60}s`)
    return parts.join(' ')
}

/**
 * Report every server, including processes without a responsive or trusted listener.
 *
 * @returns One line per process, or a discovery diagnostic.
 */
export async function status(): Promise<Result> {
    let pids: number[] = []
    try {
        pids = discover()
        if (!pids.length) return { code: 0, message: 'JanusLens is not running.' }
        const sockets = listeners(pids)
        const lines = await Promise.all(
            pids.map(async (pid) => {
                const ports = sockets.filter((socket) => socket.pid === pid)
                const label = `JanusLens (PID ${pid})`
                if (!ports.length) return `${label}: no visible TCP listener.`
                const replies = await Promise.all(
                    ports.map(({ address, port }) => queryStatus(address, port))
                )
                const index = replies.findIndex((reply) => reply?.status?.pid === pid)
                const info = replies[index]
                if (!info?.status) {
                    const targets = ports.map(({ address, port }) => endpoint(address, port))
                    const failure = replies.find((reply) => reply !== undefined && 'error' in reply)
                    const reason = failure?.error ?? '/api/status not responding.'
                    return `${label} on ${targets.join(', ')}: ${reason}`
                }
                const { address, port } = ports[index]
                const { version, uptime, pendingRestart, insecureOverride } = info.status
                let line = `${label} on ${info.protocol}://${endpoint(address, port)}: running, v${version}, uptime ${formatUptime(uptime)}.`
                if (insecureOverride) line += ' Temporary HTTP override (--insecure).'
                if (pendingRestart === null) {
                    line += ' Cannot check for a pending restart. Check the saved configuration.'
                } else if (pendingRestart?.length) {
                    const changes = pendingRestart.map((key) =>
                        key === 'secure' ? 'protocol' : key
                    )
                    line += ` Restart required to apply saved settings (${changes.join(', ')}).`
                }
                return line
            })
        )
        return { code: 0, message: lines.join('\n') }
    } catch (error) {
        const targets = pids.length ? ` (PIDs: ${pids.join(', ')})` : ''
        return {
            code: 1,
            message: `Cannot inspect JanusLens servers${targets}: ${(error as Error).message}`
        }
    }
}

/**
 * Signal all discovered servers, then wait for those processes to exit.
 *
 * @returns A failure if any process cannot be stopped or its termination cannot be confirmed.
 */
export async function stop(): Promise<Result> {
    try {
        const pids = discover()
        if (!pids.length) return { code: 0, message: 'JanusLens is already stopped.' }
        const failures: string[] = []
        const pending = new Set<number>()
        const signal = (pid: number, value: 'SIGTERM' | 0) => {
            try {
                process.kill(pid, value)
                pending.add(pid)
            } catch (error) {
                pending.delete(pid)
                if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
                    failures.push(`PID ${pid}: ${(error as Error).message}`)
                }
            }
        }
        for (const pid of pids) signal(pid, 'SIGTERM')
        const deadline = Date.now() + 5000
        while (pending.size && Date.now() < deadline) {
            await delay(50)
            for (const pid of pending) signal(pid, 0)
        }
        for (const pid of pending) failures.push(`PID ${pid}: timed out waiting for exit`)
        if (failures.length) throw new Error(failures.join('\n'))
        return { code: 0, message: `Stopped JanusLens (PIDs: ${pids.join(', ')}).` }
    } catch (error) {
        return { code: 1, message: `Cannot stop JanusLens: ${(error as Error).message}` }
    }
}

/**
 * Stop all instances before launching one server using the current settings.
 *
 * @param args - Validated startup arguments for the replacement server.
 * @returns The startup result, or the shutdown error if stopping failed.
 */
export async function restart(args: readonly string[] = []): Promise<Result> {
    const stopped = await stop()
    return stopped.code === 0 ? start(args) : stopped
}
