import { configPath, readConfigText, validateConfig, writeConfig, type Config } from '../config.ts'
import type { Command, Result } from './commands.ts'
import { usage } from './help.ts'

export const configCommand: Command = {
    name: 'config',
    argument: 'options',
    summary: 'Show the saved configuration JSON.',
    details: [
        'Use --path alone to print only the file path. Both display forms skip validation.',
        'Set --host to an IP address or hostname and --port to an integer from 1 to 65535.',
        'Set --secure to true (default) or false. This version still serves HTTP.',
        'Save any combination of these settings in one update.',
        'Example: januslens config --host 127.0.0.1 --port 9448 --secure false'
    ].join('\n'),
    run: runConfig
}

const invalid = (message: string): Result => ({
    code: 2,
    message: `${message}\n${usage(configCommand)}`
})

/**
 * Display the stored file or apply one validated update to the listener settings.
 *
 * @param args - Arguments following the config command.
 * @returns File text, path, save outcome or a diagnostic.
 */
function runConfig(args: readonly string[]): Result {
    const changes: Partial<Config> = {}
    const pathOnly = args.length === 1 && args[0] === '--path'
    if (args.length && !pathOnly) {
        for (let i = 0; i < args.length; i += 2) {
            const option = args[i]
            const value = args[i + 1]
            if (option === '--path') return invalid('Use --path alone.')
            if (option !== '--host' && option !== '--port' && option !== '--secure') {
                return invalid(`Unknown config option: ${JSON.stringify(option)}.`)
            }
            if (value === undefined || value.startsWith('--')) {
                return invalid(`Expected a value after ${option}.`)
            }
            if (option === '--host') {
                if (changes.host !== undefined) return invalid('Specify --host only once.')
                changes.host = value
            } else if (option === '--port') {
                if (changes.port !== undefined) return invalid('Specify --port only once.')
                if (!/^\d+$/.test(value)) return invalid('Expected a decimal integer after --port.')
                changes.port = Number(value)
            } else {
                if (changes.secure !== undefined) return invalid('Specify --secure only once.')
                if (value !== 'true' && value !== 'false') {
                    return invalid('Expected true or false after --secure.')
                }
                changes.secure = value === 'true'
            }
        }
        // Distinguish bad arguments (2) from invalid settings already on disk (1).
        try {
            validateConfig(changes, 'the command line')
        } catch (error) {
            return invalid((error as Error).message)
        }
    }

    try {
        if (pathOnly) return { code: 0, message: configPath() }
        if (!args.length) return { code: 0, message: readConfigText(), verbatim: true }
        const changed = writeConfig(changes)
        return { code: 0, message: changed ? 'Configuration updated.' : 'Configuration unchanged.' }
    } catch (error) {
        return { code: 1, message: (error as Error).message }
    }
}
