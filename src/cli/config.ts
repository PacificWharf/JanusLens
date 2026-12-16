import { createInterface } from 'node:readline'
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
        'Set --secure to true for HTTPS (default) or false for HTTP. Restart to apply.',
        'Save any combination of these settings in one update.',
        'Example: januslens config --host 127.0.0.1 --port 9448 --secure false',
        '',
        'Use --recert alone to renew the server certificate and key under the same CA.',
        'Use --recert-ca alone to replace the CA and server pairs. Replacing an existing',
        'CA requires interactive confirmation and installing the new CA on each device.',
        'An empty store gets both pairs. Neither command restarts running servers.'
    ].join('\n'),
    run: runConfig
}

const invalid = (message: string): Result => ({
    code: 2,
    message: `${message}\n${usage(configCommand)}`
})

const warning =
    'Replacing the certificate authority will invalidate existing device trust for new server certificates. ' +
    'You will need to install the new CA certificate on each reviewing device. Continue? [y/N]'

const confirmReplacement = async () => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr })
    try {
        return await new Promise<boolean>((resolve) => {
            prompt.once('close', () => resolve(false))
            prompt.once('SIGINT', () => prompt.close())
            prompt.question(`${warning} `, (answer) => resolve(/^(y|yes)$/i.test(answer.trim())))
        })
    } finally {
        prompt.close()
    }
}

const renew = async (replaceCA: boolean): Promise<Result> => {
    const { hasCertificateMaterial, initializeCertificates } =
        await import('../certificate-store.ts')
    const file = configPath()
    if (!hasCertificateMaterial(file)) {
        await initializeCertificates(file)
        return { code: 0, message: 'Created the JanusLens CA and server certificate and keys.' }
    }
    if (replaceCA) {
        if (!process.stdin.isTTY || !process.stderr.isTTY) {
            return {
                code: 1,
                message: 'CA replacement requires an interactive terminal. No certificates changed.'
            }
        }
        if (!(await confirmReplacement())) {
            return { code: 1, message: 'CA replacement cancelled. No certificates changed.' }
        }
    }
    await initializeCertificates(file, replaceCA ? 'ca' : 'server')
    const result = replaceCA
        ? 'Replaced the CA and server certificates and keys. Install the new ca.crt on each reviewing device.'
        : 'Replaced the server certificate and key. The CA is unchanged.'
    return {
        code: 0,
        message: `${result}\nRestart any running HTTPS servers to use the new certificate.`
    }
}

/**
 * Display the stored file, update listener settings or regenerate certificates.
 *
 * @param args - Arguments following the config command.
 * @returns File text, path, save outcome or a diagnostic.
 */
async function runConfig(args: readonly string[]): Promise<Result> {
    const [first] = args
    const renewal = first === '--recert' || first === '--recert-ca'
    if (renewal && args.length !== 1) return invalid(`Use ${first} alone.`)
    const changes: Partial<Config> = {}
    const pathOnly = args.length === 1 && first === '--path'
    if (args.length && !pathOnly && !renewal) {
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
        if (renewal) return await renew(first === '--recert-ca')
        if (pathOnly) return { code: 0, message: configPath() }
        if (!args.length) return { code: 0, message: readConfigText(), verbatim: true }
        const changed = writeConfig(changes)
        return { code: 0, message: changed ? 'Configuration updated.' : 'Configuration unchanged.' }
    } catch (error) {
        return { code: 1, message: (error as Error).message }
    }
}
