import { execFileSync } from 'node:child_process'
import { isIP } from 'node:net'

interface Listener {
    pid: number
    address: string
    port: number
}

const run = (command: string, args: string[]) =>
    execFileSync(command, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 8 * 1024 * 1024
    })

const powershell = (script: string) =>
    run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'; ${script}`
    ])

const isServer = (command: string) => {
    if (command === 'januslens' || command === 'januslens (node)') return true
    // Keep quoted Windows paths together. A CLI argument mentioning the server isn't a launch.
    const args = command.replaceAll('\\', '/').match(/"[^"]*"|\S+/g) ?? []
    const executable = args.shift()?.replaceAll('"', '') ?? ''
    if (!/(^|\/)node(?:\.exe)?$/i.test(executable)) return false
    const titled = args[0] === '--title=januslens'
    if (titled) args.shift()
    if (args.at(-1) === '--insecure') args.pop()
    if (args.length !== 1) return false
    const path = args[0].replaceAll('"', '')
    if (!/(^|\/)(src\/server\.ts|dist\/server\.js)$/i.test(path)) return false
    return titled || /\/januslens\/[^/]+\/[^/]+$/i.test(path)
}

/**
 * Select the exact process title or a Node invocation of the JanusLens server.
 * Windows keeps the executable name node.exe and exposes the original command line.
 *
 * @param rows - One PID and full command line per row.
 * @returns Distinct server PIDs, excluding the invoking CLI.
 */
export function serverPids(rows: string): number[] {
    const pids = new Set<number>()
    for (const row of rows.split(/\r?\n/)) {
        const match = /^(\d+)\s+(.+)$/.exec(row.trim())
        if (match) {
            const pid = Number(match[1])
            if (pid > 0 && pid !== process.pid && Number.isSafeInteger(pid) && isServer(match[2])) {
                pids.add(pid)
            }
        }
    }
    return [...pids]
}

/**
 * Discover all visible server processes independently of the saved configuration.
 *
 * @param platform - Operating system providing the process table.
 * @returns The current server PIDs.
 */
export function discover(platform = process.platform): number[] {
    const rows =
        platform === 'win32'
            ? powershell(
                  `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine -replace '[\\r\\n]', ' ')" }`
              )
            : run('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'command='])
    return serverPids(rows)
}

/**
 * Read numeric TCP listening addresses for the selected processes.
 *
 * @param pids - Running servers from process discovery.
 * @param platform - Operating system providing the socket table.
 * @returns All visible listening sockets owned by those processes.
 */
export function listeners(pids: number[], platform = process.platform): Listener[] {
    const result: Listener[] = []
    const add = (pid: number, address: string, port: number) => {
        if (
            pids.includes(pid) &&
            isIP(address) &&
            Number.isInteger(port) &&
            port > 0 &&
            port <= 65535
        ) {
            result.push({ pid, address, port })
        }
    }
    if (platform === 'win32') {
        const rows = powershell(
            'Get-NetTCPConnection -State Listen | ForEach-Object { "$($_.OwningProcess) $($_.LocalAddress) $($_.LocalPort)" }'
        )
        for (const row of rows.split(/\r?\n/)) {
            const [pid, address, port] = row.split(' ')
            add(Number(pid), address, Number(port))
        }
        return result
    }
    let rows: string
    try {
        rows = run('lsof', [
            '-nP',
            '-w',
            '-a',
            '-p',
            pids.join(','),
            '-iTCP',
            '-sTCP:LISTEN',
            '-Fptn'
        ])
    } catch (error) {
        // lsof can exit 1 with usable rows when one of several PIDs has no listener.
        const { status, stdout } = error as { status?: number; stdout?: string }
        if (status !== 1) throw error
        rows = stdout ?? ''
    }
    let pid = 0
    let wildcard = '0.0.0.0'
    for (const field of rows.split('\n')) {
        if (field.startsWith('p')) pid = Number(field.slice(1))
        if (field.startsWith('t')) wildcard = field === 'tIPv6' ? '::' : '0.0.0.0'
        if (field.startsWith('n')) {
            const separator = field.lastIndexOf(':')
            const address = field.slice(1, separator).replace(/^\[|\]$/g, '')
            add(pid, address === '*' ? wildcard : address, Number(field.slice(separator + 1)))
        }
    }
    return result
}
