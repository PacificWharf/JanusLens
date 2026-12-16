import { execFileSync } from 'node:child_process'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

/**
 * Reject complete unencrypted PKCS#8 keys even through a hard link, copy or Git blob.
 *
 * @param bytes - Bounded file content before inspection or delivery.
 */
export function rejectPrivateKey(bytes: Buffer) {
    if (
        bytes.includes('-----BEGIN PRIVATE KEY-----') &&
        /-----BEGIN PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PRIVATE KEY-----/.test(
            bytes.toString('latin1')
        )
    ) {
        throw new RangeError('Private keys cannot be inspected.')
    }
}

/**
 * Describe a saved working tree without running Git or inspecting its contents.
 *
 * @param path - Absolute root from the configuration.
 * @returns Display information and whether the physical root still has a Git entry.
 */
export function describeRepository(path: string) {
    let available = false
    try {
        // A saved root can disappear or be replaced by a link to a different repository.
        const marker = lstatSync(join(path, '.git'))
        available =
            (marker.isDirectory() || marker.isFile()) &&
            relative(path, realpathSync.native(path)) === ''
    } catch {
        // Missing or inaccessible roots must remain visible in the list.
    }
    return { name: basename(path) || path, path, available }
}

/**
 * Keep the caller's repository and index overrides out of Git discovery and inspection.
 *
 * @returns The inherited environment without working-tree overrides.
 */
export const gitEnvironment = () => ({
    ...process.env,
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined
})

/**
 * Ask Git for the working tree containing a directory or file.
 *
 * @param input - Absolute path or path relative to the caller's current directory.
 * @returns The absolute, physical working-tree root.
 * @throws If the path is invalid, Git is unavailable or discovery fails.
 */
export function repositoryRoot(input = '.'): string {
    const path = resolve(input)
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat || !(stat.isDirectory() || stat.isFile())) {
        throw new Error(`Expected an existing file or directory: ${JSON.stringify(path)}.`)
    }
    const directory = stat.isFile() ? dirname(path) : path
    let output: string
    try {
        // A caller's Git environment must not redirect discovery to a different worktree.
        output = execFileSync(
            'git',
            ['--no-optional-locks', '-C', directory, 'rev-parse', '--show-toplevel'],
            {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
                env: gitEnvironment()
            }
        )
    } catch (error) {
        const failure = error as NodeJS.ErrnoException & { stderr?: string }
        if (failure.code === 'ENOENT') {
            throw new Error('Git was not found. Install Git and ensure git is on PATH.', {
                cause: error
            })
        }
        const reason = failure.stderr?.trim() || failure.message
        throw new Error(`Cannot find a Git working tree for ${JSON.stringify(path)}: ${reason}`, {
            cause: error
        })
    }
    // Remove only Git's line terminator. Spaces can be part of the directory name.
    return realpathSync.native(output.replace(/\r?\n$/, ''))
}
