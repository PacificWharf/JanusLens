import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { dirname, posix, win32 } from 'node:path'
import { domainToASCII } from 'node:url'

export interface Config {
    host: string
    port: number
    tracked: string[]
}

export interface ParsedConfig {
    config: Config
    unknownProperties: Record<string, unknown>
}

const defaults: Config = { host: '0.0.0.0', port: 9448, tracked: [] }

/**
 * Check path syntax without resolving a location or accessing the filesystem.
 *
 * @param path - Candidate filesystem path.
 * @param platform - Operating system whose path conventions apply.
 * @returns Whether the path is independent of the current directory and drive.
 */
function absolutePath(path: string, platform: NodeJS.Platform): boolean {
    if (path.includes('\0')) return false
    if (platform !== 'win32') return posix.isAbsolute(path)
    // A root-relative path such as \Users depends on the caller's current drive.
    return win32.isAbsolute(path) && win32.parse(path).root.length > 1
}

/**
 * Locate the user's configuration without consulting the current directory.
 *
 * @param platform - Operating system whose path conventions to use.
 * @param env - Environment containing the user's configuration directories.
 * @param userDirectory - User's home directory on Unix platforms.
 * @returns The absolute path to config.json.
 * @throws If the platform or required absolute base directory is unavailable.
 */
export function configPath(
    platform: NodeJS.Platform = process.platform,
    env: NodeJS.ProcessEnv = process.env,
    userDirectory = homedir()
): string {
    if (platform === 'win32') {
        const { APPDATA } = env
        if (!APPDATA || !absolutePath(APPDATA, platform)) {
            throw new Error('APPDATA must be an absolute path with a drive or UNC share.')
        }
        return win32.join(APPDATA, 'januslens', 'config.json')
    }

    const { XDG_CONFIG_HOME } = env
    if (platform === 'linux' && XDG_CONFIG_HOME && posix.isAbsolute(XDG_CONFIG_HOME)) {
        return posix.join(XDG_CONFIG_HOME, 'januslens', 'config.json')
    }
    if (platform !== 'linux' && platform !== 'darwin') {
        throw new Error(`Unsupported platform: ${platform}`)
    }
    if (!posix.isAbsolute(userDirectory)) throw new Error('An absolute home directory is required.')
    const directory = platform === 'darwin' ? 'Library/Application Support' : '.config'
    return posix.join(userDirectory, directory, 'januslens', 'config.json')
}

/**
 * Create the per-user defaults only if the file is missing.
 *
 * @param file - Absolute configuration path.
 * @throws If the directory or file cannot be created or a non-file occupies the path.
 */
export function initializeConfig(file = configPath()): void {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    try {
        writeFileSync(file, `${JSON.stringify(defaults, null, 4)}\n`, { flag: 'wx', mode: 0o600 })
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (!statSync(file).isFile()) {
            throw new Error(`Expected a file at ${file}`, { cause: error })
        }
    }
}

/**
 * Check a literal IP address or hostname without looking it up or binding it.
 *
 * @param host - Listener address as supplied.
 * @returns Whether the address has valid syntax.
 */
function validHost(host: string): boolean {
    if (isIP(host)) return true
    // Reject URL delimiters and whitespace before IDNA conversion can discard them.
    if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(host)) return false
    const name = domainToASCII(host).replace(/\.$/, '')
    // URL processing can turn shorthand or non-decimal addresses into IPv4 literals.
    if (!name || name.length > 253 || isIP(name)) return false
    return name.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

/**
 * Describe an unexpected JSON value without dumping nested settings.
 *
 * @param value - Invalid value at the reported location.
 * @returns An escaped scalar or the kind of container received.
 */
function received(value: unknown): string {
    if (Array.isArray(value)) return 'an array'
    if (value !== null && typeof value === 'object') return 'an object'
    return typeof value === 'string' ? JSON.stringify(value) : String(value)
}

/**
 * Validate a decoded JSON document and collect all invalid settings in one diagnostic.
 *
 * @param value - Decoded JSON, before any defaults have been applied.
 * @param file - Configuration path for diagnostics.
 * @returns Effective settings and the remaining properties, kept separate.
 * @throws If the root or any known property is invalid.
 */
export function validateConfig(value: unknown, file: string): ParsedConfig {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(
            `Invalid configuration at ${file}: expected a JSON object, received ${received(value)}.`
        )
    }

    const { host, port, tracked, ...unknownProperties } = value as Record<string, unknown>
    const config = { ...defaults }
    const errors: string[] = []
    if (Object.hasOwn(value, 'host')) {
        if (typeof host === 'string' && validHost(host)) config.host = host
        else errors.push(`host: expected an IP address or hostname, received ${received(host)}`)
    }
    if (Object.hasOwn(value, 'port')) {
        if (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) {
            config.port = port
        } else {
            errors.push(`port: expected an integer from 1 to 65535, received ${received(port)}`)
        }
    }
    const entries = Object.hasOwn(value, 'tracked') ? tracked : defaults.tracked
    const paths = new Set<string>()
    if (!Array.isArray(entries)) {
        errors.push(`tracked: expected an array of absolute paths, received ${received(entries)}`)
    } else {
        for (const [index, path] of entries.entries()) {
            if (typeof path === 'string' && absolutePath(path, process.platform)) {
                paths.add(path)
            } else {
                errors.push(
                    `tracked[${index}]: expected an absolute path, received ${received(path)}`
                )
            }
        }
    }
    if (errors.length) {
        throw new TypeError(`Invalid configuration at ${file}:\n${errors.join('\n')}`)
    }
    config.tracked = [...paths]
    return { config, unknownProperties }
}

/**
 * Parse configuration text independently of file access and initialization.
 *
 * @param text - JSON configuration text.
 * @param file - Configuration path for diagnostics.
 * @returns Validated settings and preserved unknown properties.
 * @throws If the JSON syntax or configuration is invalid.
 */
export function parseConfig(text: string, file: string): ParsedConfig {
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch (cause) {
        if (!(cause instanceof SyntaxError)) throw cause
        // V8 can include nearby settings in unexpected-token messages.
        const reason = cause.message.endsWith(' is not valid JSON')
            ? 'Unexpected token in JSON input'
            : cause.message
        cause.message = `Malformed JSON in ${file}: ${reason}`
        throw cause
    }
    return validateConfig(value, file)
}

/**
 * Read an existing configuration without creating, repairing or updating it.
 *
 * @param file - Configuration file to read.
 * @returns Validated settings and preserved unknown properties.
 * @throws If the file is missing, unreadable, malformed or contains invalid settings.
 */
export function readConfig(file = configPath()): ParsedConfig {
    let text: string
    try {
        text = readFileSync(file, 'utf8')
    } catch (cause) {
        const error = cause as NodeJS.ErrnoException
        if (error.code === 'ENOENT') {
            throw new Error(`Configuration file not found at ${file}`, { cause })
        }
        throw new Error(`Cannot read configuration at ${file}: ${error.message}`, { cause })
    }
    return parseConfig(text, file)
}
