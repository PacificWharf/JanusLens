import { execFileSync } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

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
                env: {
                    ...process.env,
                    GIT_DIR: undefined,
                    GIT_WORK_TREE: undefined,
                    GIT_COMMON_DIR: undefined
                }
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
