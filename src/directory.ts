import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, relative, win32 } from 'node:path'
import { ignoredPaths } from './git-status.ts'

export interface DirectoryEntry {
    name: string
    directory: boolean
    ignored: boolean
    link: boolean
}

const metadata = (name: string) =>
    /^\.git[. ]*$/i.test(name) || (process.platform === 'win32' && /^git~\d+$/i.test(name))

/**
 * Enumerate one physical folder. Links are visible leaves and cannot be expanded.
 *
 * @param root - Physical root selected from the current configuration.
 * @param path - Slash-separated working-tree path, empty for the root.
 * @returns Sorted direct children and whether Git could supply ignore decorations.
 */
export async function listDirectory(root: string, path: unknown = '') {
    if (typeof path !== 'string' || path.includes('\0') || win32.isAbsolute(path)) {
        throw new RangeError('Invalid directory path.')
    }
    let folder = root
    for (const name of path ? path.split('/') : []) {
        if (
            !name ||
            name === '.' ||
            name === '..' ||
            metadata(name) ||
            (process.platform === 'win32' && /[\\:]|[. ]$/.test(name))
        ) {
            throw new RangeError('Invalid directory path.')
        }
        folder = join(folder, name)
        if (!(await lstat(folder)).isDirectory())
            throw new RangeError('Expected a physical directory.')
    }
    if (relative(folder, await realpath(folder)) !== '')
        throw new RangeError('Redirected directory.')

    const children = await readdir(folder, { withFileTypes: true })
    const visible = children.filter((item) => !metadata(item.name))
    const paths = visible.map(({ name }) => (path ? `${path}/${name}` : name))
    // Git failure must not make ordinary filesystem entries disappear.
    const ignored = await ignoredPaths(root, paths).catch(() => null)
    const entries: DirectoryEntry[] = visible.map((item, index) => ({
        name: item.name,
        directory: item.isDirectory(),
        link: item.isSymbolicLink(),
        ignored: ignored?.has(paths[index]) ?? false
    }))
    entries.sort(
        (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'en')
    )
    return { entries, ignoreAvailable: ignored !== null }
}
