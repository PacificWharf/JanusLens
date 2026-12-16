import { randomUUID } from 'node:crypto'
import {
    closeSync,
    fchmodSync,
    fsyncSync,
    mkdirSync,
    openSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync
} from 'node:fs'
import { isIP } from 'node:net'
import os, { homedir } from 'node:os'
import { dirname, join, posix, resolve, sep, win32 } from 'node:path'
import { domainToASCII } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

export interface Config {
    host: string
    port: number
    secure: boolean
    tracked: string[]
}

export interface ParsedConfig {
    config: Config
    unknownProperties: Record<string, unknown>
}

const defaults: Config = { host: '0.0.0.0', port: 9448, secure: true, tracked: [] }

/**
 * Identify this machine independently of the listener address or HTTP Host header.
 *
 * @returns A hostname safe for certificates, download filenames, HTML and the web manifest.
 */
export function hostnameLabel() {
    const name = os.hostname().replace(/[^a-zA-Z0-9.-]+/g, '-')
    return /[a-zA-Z0-9]/.test(name) ? name : 'localhost'
}

/**
 * Locate the private certificate directory beside the per-user configuration.
 *
 * @param file - Configuration path in an initialized application directory.
 * @returns A physical parent path, even when the configuration directory is linked.
 */
export const certificateDirectory = (file: string) =>
    join(realpathSync.native(dirname(file)), 'certificates')

/**
 * Exclude the whole private store, including staged files, from repository access.
 *
 * @param file - Active configuration file.
 * @returns A path predicate shared by HTTP inspection and filesystem notifications.
 */
export function certificatePaths(file: string) {
    const normalize = (path: string) => (process.platform === 'linux' ? path : path.toLowerCase())
    const directory = normalize(certificateDirectory(file))
    return (...parts: string[]) => {
        const path = normalize(resolve(...parts))
        return path === directory || path.startsWith(directory + sep)
    }
}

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
 * Format a configuration document for initialization or explicit replacement.
 *
 * @param document - Settings to persist.
 * @returns Four-space JSON with a final newline.
 */
function serializeConfig(document: object): string {
    return `${JSON.stringify(document, null, 4)}\n`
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
        writeFileSync(file, serializeConfig(defaults), { flag: 'wx', mode: 0o600 })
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
export function validHost(host: string): boolean {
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

    const { host, port, secure, tracked, ...unknownProperties } = value as Record<string, unknown>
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
    if (Object.hasOwn(value, 'secure')) {
        if (typeof secure === 'boolean') config.secure = secure
        else errors.push(`secure: expected a boolean, received ${received(secure)}`)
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
 * Load configuration text with distinct errors for missing and unreadable files.
 *
 * @param file - Configuration file to read.
 * @returns The UTF-8 file contents.
 */
export function readConfigText(file = configPath()): string {
    try {
        // Do not let replacement characters silently repair invalid bytes on a later write.
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
    } catch (cause) {
        const error = cause as NodeJS.ErrnoException
        if (error.code === 'ENOENT') {
            throw new Error(`Configuration file not found at ${file}`, { cause })
        }
        throw new Error(`Cannot read configuration at ${file}: ${error.message}`, { cause })
    }
}

/**
 * Read an existing configuration without creating, repairing or updating it.
 *
 * @param file - Configuration file to read.
 * @returns Validated settings and preserved unknown properties.
 * @throws If the file is missing, unreadable, malformed or contains invalid settings.
 */
export function readConfig(file = configPath()): ParsedConfig {
    return parseConfig(readConfigText(file), file)
}

/**
 * Apply only changed keys to the stored document, preserving omitted defaults and unknown data.
 *
 * @param source - Original, validated JSON text.
 * @param updates - Changed settings only.
 * @param file - Configuration path for diagnostics.
 * @returns The full replacement document serialized for disk.
 */
function serializeChanges(source: string, updates: object, file: string): string {
    // Node 26 supports lossless JSON numbers. The ES2025 TypeScript library lacks these types.
    const { rawJSON } = JSON as JSON & { rawJSON: (text: string) => unknown }
    try {
        const original = JSON.parse(source, (_key, value: unknown, context?: { source: string }) =>
            typeof value === 'number' && context ? rawJSON(context.source) : value
        )
        return serializeConfig({ ...original, ...updates })
    } catch (cause) {
        throw new Error(`Cannot serialize configuration at ${file}: ${(cause as Error).message}`, {
            cause
        })
    }
}

/**
 * Publish a complete document with one same-directory rename.
 *
 * @param file - Existing configuration file.
 * @param text - Complete serialized replacement.
 * @throws If preparation, replacement or cleanup fails.
 */
function replaceConfig(file: string, text: string): void {
    // Replace the destination of a configuration symlink without removing the link.
    const target = realpathSync(file)
    const temporary = join(dirname(target), `.januslens-${randomUUID()}.tmp`)
    let created = false
    let operation = 'create temporary file for'
    try {
        const fd = openSync(temporary, 'wx', 0o600)
        created = true
        operation = 'write temporary file for'
        try {
            writeFileSync(fd, text)
            if (process.platform !== 'win32') {
                // Preserve ordinary permission bits only, excluding special mode bits.
                fchmodSync(fd, statSync(target).mode % 0o1000)
            }
            fsyncSync(fd)
        } finally {
            closeSync(fd)
        }
        operation = 'replace'
        renameSync(temporary, target)
    } catch (cause) {
        const message = `Cannot ${operation} configuration at ${file}: ${(cause as Error).message}`
        // An exclusive open failure may mean the name already belongs to another file.
        if (created) {
            try {
                rmSync(temporary, { force: true })
            } catch (cleanup) {
                throw new AggregateError(
                    [cause, cleanup],
                    `${message}. Cannot remove ${temporary}: ${(cleanup as Error).message}`,
                    { cause: cleanup }
                )
            }
        }
        throw new Error(message, { cause })
    }
}

/**
 * Apply explicit changes to known settings in an existing, valid configuration.
 * Atomic replacement protects readers from partial files, but cannot prevent lost updates.
 *
 * @param changes - Proposed values for the settings to update.
 * @param file - Configuration file to replace.
 * @returns True if the file was replaced, false if the effective settings were unchanged.
 * @throws If validation, reading or atomic replacement fails.
 */
export function writeConfig(changes: Partial<Config>, file = configPath()): boolean {
    const proposed = validateConfig(changes, file).config
    const source = readConfigText(file)
    const current = parseConfig(source, file).config
    const updates: Record<string, unknown> = {}
    for (const key of ['host', 'port', 'secure', 'tracked'] as const) {
        if (Object.hasOwn(changes, key) && !isDeepStrictEqual(current[key], proposed[key])) {
            updates[key] = proposed[key]
        }
    }
    if (!Object.keys(updates).length) return false
    replaceConfig(file, serializeChanges(source, updates, file))
    return true
}
