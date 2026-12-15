import metadata from '../../package.json' with { type: 'json' }
import { configPath } from '../config.ts'
import { commandHelp, mainHelp } from './help.ts'

export type Result = { code: 0 | 1 | 2; message: string }

export interface Command {
    name: string
    argument?: 'path' | 'count' | 'command'
    summary: string
    details: string
    run?: (argument?: string) => Result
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
                summary: 'Start the server in the background.',
                details:
                    'Use saved settings from any directory. Wait for startup confirmation.\nClosing the terminal or SSH session leaves the server running.\nStarting an already running server is harmless.'
            },
            {
                name: 'stop',
                summary: 'Shut down the server gracefully.',
                details:
                    'Stopping an already stopped server is harmless. Shutdown clears the log buffer.'
            },
            {
                name: 'restart',
                summary: 'Stop and start the server.',
                details: 'Start a new instance with saved settings after shutdown completes.'
            },
            {
                name: 'status',
                summary: 'Report the server status.',
                details: 'Check whether JanusLens is running without starting or stopping it.'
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
                    'Give a file or directory inside the working tree, or omit the path to use\nthe current directory. The server can be stopped.'
            },
            {
                name: 'untrack',
                argument: 'path',
                summary: 'Stop tracking a Git repository.',
                details:
                    'Give a file or directory, or omit the path to use the current directory.\nRemoving a repository from the list leaves its files untouched.'
            },
            {
                name: 'list',
                summary: 'List tracked repositories.',
                details: 'Show the working-tree roots in the saved configuration.'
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
            {
                name: 'config',
                summary: 'Show the configuration file location.',
                details: 'Print only the absolute path to the per-user JSON configuration file.',
                run: () => ({ code: 0, message: configPath() })
            },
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
                run: help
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
