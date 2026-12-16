import { commands, unknownCommand, type Result } from './commands.ts'
import { usage } from './help.ts'

/**
 * Validate arguments before running a command or reporting unavailable functionality.
 *
 * @param args - Arguments following the executable name.
 * @returns The process exit code and text for the CLI entry point.
 */
export async function dispatch(args: readonly string[]): Promise<Result> {
    const [name = 'help', value] = args
    const command = commands.find((candidate) => candidate.name === name)
    if (!command) return unknownCommand(name)

    const invalid = (reason: string): Result => ({
        code: 2,
        message: `${reason}\n${usage(command)}`
    })
    if (command.argument !== 'options' && args.length > (command.argument ? 2 : 1)) {
        return invalid(`Too many arguments for "${name}".`)
    }
    if (value !== undefined) {
        if (command.argument === '--insecure' && value !== '--insecure') {
            return invalid('The only supported option is --insecure.')
        }
        if (command.argument === 'path' && (!value.trim() || value.startsWith('-'))) {
            return invalid('Expected a file or directory path. Use ./ for names starting with "-".')
        }
        if (command.argument === 'count' && value !== 'all' && !/^0*[1-9][0-9]*$/.test(value)) {
            return invalid('Expected a positive integer or "all".')
        }
    }
    if (!command.run) return { code: 1, message: `"januslens ${name}" is not yet implemented.` }
    return command.run(args.slice(1))
}
