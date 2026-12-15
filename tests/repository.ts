import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Make an empty working tree for read-only Git commands without using the user's Git templates.
 *
 * @param path - New directory inside the test sandbox.
 * @returns The physical working-tree root.
 */
export function emptyRepository(path: string) {
    const git = join(path, '.git')
    mkdirSync(join(git, 'objects'), { recursive: true })
    mkdirSync(join(git, 'refs'))
    writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main\n')
    return realpathSync.native(path)
}
