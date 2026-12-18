import type { Command, CommandGroup } from './commands.ts'

const forms = ({ name, argument, summary }: Command) => {
    if (name === 'trust' || name === 'monitor')
        return [{ syntax: `${name} [--port <port>]`, summary }]
    if (name === 'logs') {
        return [
            { syntax: 'logs [count] [--port <port>]', summary },
            { syntax: 'logs all [--port <port>]', summary: 'Show all retained entries.' }
        ]
    }
    if (name === 'config') {
        return [
            { syntax: name, summary },
            { syntax: 'config --path', summary: 'Print the absolute configuration file path.' },
            { syntax: 'config --host <host>', summary: 'Set the listening address or hostname.' },
            { syntax: 'config --port <port>', summary: 'Set the listening port.' },
            { syntax: 'config --secure <true|false>', summary: 'Save the HTTPS preference.' },
            { syntax: 'config --recert', summary: 'Renew the server certificate and key.' },
            {
                syntax: 'config --recert-ca',
                summary: 'Replace the CA and server certificates and keys.'
            }
        ]
    }
    const syntax = argument ? `${name} [${argument}]` : name
    return [{ syntax, summary }]
}

/**
 * List the accepted forms for a single command.
 *
 * @param command - Command whose syntax should be displayed.
 * @returns Usage shared by command help and invalid-argument diagnostics.
 */
export function usage(command: Command): string {
    return `Usage: ${forms(command)
        .map(({ syntax }) => `januslens ${syntax}`)
        .join('\n       ')}`
}

/**
 * Build the grouped command list using one description column throughout.
 *
 * @param groups - Commands in display order.
 * @returns The plain-text main menu.
 */
export function mainHelp(groups: CommandGroup[]): string {
    const lines = [
        'JanusLens — Observe. Compare. Review.',
        '',
        'Usage: januslens [command] [arguments]'
    ]
    const rows = groups.flatMap((group) => group.commands.flatMap(forms))
    const width = Math.max(...rows.map(({ syntax }) => syntax.length))
    for (const group of groups) {
        lines.push('', `${group.title}:`)
        for (const command of group.commands) {
            const marker = command.run ? '' : ' (planned)'
            for (const { syntax, summary } of forms(command)) {
                lines.push(`  ${syntax.padEnd(width)}  ${summary}${marker}`)
            }
        }
    }
    lines.push('', 'Run "januslens help <command>" for details.')
    return lines.join('\n')
}

/**
 * Explain the selected command and its availability.
 *
 * @param command - Command selected by the help topic.
 * @returns Command-specific usage and behavior.
 */
export function commandHelp(command: Command): string {
    const lines = [usage(command), '', command.summary, command.details]
    if (!command.run) lines.push('', 'Planned. This command is not yet implemented.')
    return lines.join('\n')
}
