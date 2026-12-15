import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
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

// All repository reads walk physical components, including the final file or folder.
const resolveEntry = async (root: string, path: unknown, file = false) => {
    if (typeof path !== 'string' || path.includes('\0') || win32.isAbsolute(path)) {
        throw new RangeError('Invalid repository path.')
    }
    const parts = path ? path.split('/') : []
    if (file && !parts.length) throw new RangeError('Expected a file path.')
    let location = root
    let stats
    for (const [index, name] of parts.entries()) {
        if (
            !name ||
            name === '.' ||
            name === '..' ||
            metadata(name) ||
            (process.platform === 'win32' && /[\\:]|[. ]$/.test(name))
        ) {
            throw new RangeError('Invalid directory path.')
        }
        location = join(location, name)
        stats = await lstat(location)
        const regularFile = file && index === parts.length - 1
        if (regularFile ? !stats.isFile() : !stats.isDirectory()) {
            throw new RangeError('Unexpected path type or symbolic link.')
        }
    }
    if (relative(location, await realpath(location)) !== '')
        throw new RangeError('Redirected directory.')
    return { location, stats, path }
}

/**
 * Enumerate one physical folder. Links are visible leaves and cannot be expanded.
 *
 * @param root - Physical root selected from the current configuration.
 * @param input - Slash-separated working-tree path, empty for the root.
 * @returns Sorted direct children and whether Git could supply ignore decorations.
 */
export async function listDirectory(root: string, input: unknown = '') {
    const { location: folder, path } = await resolveEntry(root, input)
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

const limit = 1024 * 1024

const readFileBytes = async (root: string, input: unknown) => {
    const { location, stats, path } = await resolveEntry(root, input, true)
    const flags = constants.O_RDONLY + (constants.O_NOFOLLOW ?? 0) + (constants.O_NONBLOCK ?? 0)
    const handle = await open(location, flags)
    try {
        // Check the opened file too, in case a path component changed after resolution.
        const current = await handle.stat()
        if (!current.isFile() || current.dev !== stats?.dev || current.ino !== stats.ino) {
            throw new RangeError('File changed during resolution.')
        }
        const oversized = { status: 413, error: 'File exceeds the 1 MiB viewing limit.' }
        if (current.size > limit) return oversized
        // The inclusive stream end bounds the read even if the file grows after stat.
        const chunks: Buffer[] = []
        for await (const chunk of handle.createReadStream({ end: limit, autoClose: false })) {
            chunks.push(chunk)
        }
        const bytes = Buffer.concat(chunks)
        if (bytes.length > limit) return oversized
        return { path, bytes }
    } finally {
        await handle.close()
    }
}

/**
 * Read a single UTF-8 working-tree file without normalizing its BOM or line endings.
 *
 * @param root - Physical root selected from the current configuration.
 * @param input - Requested repository-relative file path.
 * @returns Exact text or an explicit unsupported-file result.
 */
export async function readSource(root: string, input: unknown) {
    const result = await readFileBytes(root, input)
    if ('error' in result) return result
    const { path, bytes } = result
    const unsupported = {
        status: 415,
        error: 'Binary or non-UTF-8 file. Only UTF-8 text is supported.'
    }
    if (bytes.some((byte) => byte < 9 || (byte > 13 && byte < 32))) return unsupported
    let content
    try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        return unsupported
    }
    const ignored = await ignoredPaths(root, [path])
        .then((paths) => paths.has(path))
        .catch(() => null)
    return { path, content, ignored }
}

/**
 * Identify supported local images by signature. SVG is served only as a sandboxed image.
 *
 * @param root - Physical working-tree root.
 * @param input - Repository-relative image path.
 * @returns Bounded image bytes and MIME type, or an explicit file error.
 */
export async function readImage(root: string, input: unknown) {
    const result = await readFileBytes(root, input)
    if ('error' in result) return result
    const { bytes, path } = result
    const header = bytes.toString('latin1', 0, 12)
    if (header.startsWith('\x89PNG\r\n\x1a\n')) return { bytes, type: 'image/png' }
    if (header.startsWith('\xff\xd8\xff')) return { bytes, type: 'image/jpeg' }
    if (/^GIF8[79]a/.test(header)) return { bytes, type: 'image/gif' }
    if (header.startsWith('RIFF') && header.endsWith('WEBP')) return { bytes, type: 'image/webp' }
    if (
        /\.svg$/i.test(path) &&
        /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(bytes.toString('utf8', 0, 1024))
    ) {
        return { bytes, type: 'image/svg+xml' }
    }
    return { status: 415, error: 'Unsupported image format.' }
}
