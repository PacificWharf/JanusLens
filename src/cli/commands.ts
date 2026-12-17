import metadata from '../../package.json' with { type: 'json' }
import { configCommand } from './config.ts'
import { commandHelp, mainHelp } from './help.ts'
import { restart, status, stop } from './lifecycle.ts'
import { repositories } from './repositories.ts'
import { start } from './start.ts'
import { trustCommand } from './trust.ts'

export type Result = { code: 0 | 1 | 2; message: string; verbatim?: boolean }

export interface Command {
    name: string
    argument?: 'path' | 'count' | 'command' | 'options' | '--insecure'
    summary: string
    details: string
    run?: (args: readonly string[]) => Result | Promise<Result>
}

export interface CommandGroup {
    title: string
    commands: Command[]
}

const groups: CommandGroup[] = [
    {
        title: 'Server management',
        commands: [
            {
                name: 'start',
                argument: '--insecure',
                summary: 'Start the server in the background.',
                details:
                    'Use saved settings from any directory. HTTPS is the default.\nUse --insecure for HTTP on this launch only. Saved settings stay unchanged.\nWait for startup confirmation. An existing server keeps its protocol and PID.',
                run: start
            },
            {
                name: 'stop',
                summary: 'Stop all JanusLens servers.',
                details:
                    'Send SIGTERM to every matching process, including foreground servers.\nWait for exit. Stopping an already stopped server is harmless.',
                run: stop
            },
            {
                name: 'restart',
                argument: '--insecure',
                summary: 'Stop all servers and start one.',
                details:
                    'Wait for all matching servers to exit, then start one with saved settings.\nUse --insecure for HTTP on this launch only. Saved settings stay unchanged.',
                run: restart
            },
            {
                name: 'status',
                summary: 'Report all JanusLens servers.',
                details:
                    'List servers across all ports with their HTTP or HTTPS addresses,\nversions and uptimes. Verify HTTPS using the local JanusLens CA.\nReport temporary HTTP overrides and settings that require a restart.',
                run: status
            }
        ]
    },
    {
        title: 'Repository management',
        commands: [
            {
                name: 'track',
                argument: 'path',
                summary: 'Track a Git repository.',
                details:
                    'Give a file or directory inside the working tree, or omit the path to use\nthe current directory. Each root is saved once. The server can be stopped.',
                run: ([path]) => repositories('track', path)
            },
            {
                name: 'untrack',
                argument: 'path',
                summary: 'Stop tracking a Git repository.',
                details:
                    'Give a file or directory, or omit the path to use the current directory.\nUse the saved root path for an unavailable repository. Files stay untouched.',
                run: ([path]) => repositories('untrack', path)
            },
            {
                name: 'list',
                summary: 'List tracked repositories.',
                details: 'Show saved names and absolute paths, including unavailable repositories.',
                run: () => repositories('list')
            }
        ]
    },
    {
        title: 'Diagnostics',
        commands: [
            {
                name: 'logs',
                argument: 'count',
                summary: 'Show recent server log entries.',
                details:
                    'Show the latest 20 entries by default. Use a positive integer to request\nup to that many recent entries, or all for the entire in-memory buffer.\nHistory is limited to 1,000 entries or 1 MiB and ends on shutdown.'
            },
            {
                name: 'monitor',
                summary: 'Follow new server log entries.',
                details:
                    'Stream new entries over WebSockets. Press Ctrl+C to disconnect this\nmonitor and leave the server running.'
            }
        ]
    },
    {
        title: 'Application management',
        commands: [
            configCommand,
            trustCommand,
            {
                name: 'version',
                summary: 'Show the installed version.',
                details: 'Print the version from the JanusLens package.',
                run: () => ({ code: 0, message: metadata.version })
            },
            {
                name: 'help',
                argument: 'command',
                summary: 'Show the menu or help for one command.',
                details: 'Omit the command for the main menu. Example: januslens help track',
                run: ([topic]) => help(topic)
            }
        ]
    }
]

export const commands = groups.flatMap((group) => group.commands)

/**
 * Describe a command without invoking its handler.
 *
 * @param topic - Optional command name supplied after help.
 * @returns The requested help or an unknown-command diagnostic.
 */
function help(topic?: string): Result {
    if (topic === undefined) return { code: 0, message: mainHelp(groups) }
    const command = commands.find((candidate) => candidate.name === topic)
    if (!command) return unknownCommand(topic)
    return { code: 0, message: commandHelp(command) }
}

/**
 * Point the caller to the command list for an unrecognized name.
 *
 * @param name - Command or help topic supplied by the caller.
 * @returns A usage error with terminal control characters escaped.
 */
export function unknownCommand(name: string): Result {
    return { code: 2, message: `Unknown command: ${JSON.stringify(name)}. Run "januslens help".` }
}
