import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, posix, win32 } from 'node:path'

const defaults = { host: '0.0.0.0', port: 9448, tracked: [] }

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
        // A root-relative path such as \Users depends on the caller's current drive.
        if (!APPDATA || !win32.isAbsolute(APPDATA) || win32.parse(APPDATA).root.length === 1) {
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
