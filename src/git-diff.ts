import { decodeText, fileLimit, readFileBytes, repositoryPath, resolveEntry } from './directory.ts'
import { historicalChange, ignoredPaths, readBlob, repositoryStatus } from './git-status.ts'

const missing = '000000'
const oversized = { status: 413, error: 'A file version exceeds the 1 MiB viewing limit.' }

/**
 * Decode a pair only when both existing versions are viewable text.
 *
 * @param before - Base contents, or null for an addition.
 * @param after - Target contents, or null for a deletion.
 * @param modeChanged - Whether the file mode also changed.
 * @returns Both texts or a binary indication without contents.
 */
function textVersions(before: Buffer | null, after: Buffer | null, modeChanged: boolean) {
    const oldText = before && decodeText(before)
    const newText = after && decodeText(after)
    if (oldText === undefined || newText === undefined) return { state: 'binary' }
    return { state: 'text', before: oldText, after: newText, modeChanged }
}

/**
 * Read a historical comparison from committed blobs without consulting working files.
 *
 * @param root - Configured repository root.
 * @param target - Full commit ID or latest.
 * @param query - Relative target path and optional base commit ID.
 * @param protectedPath - Exclude the private certificate directory on both sides of a rename.
 * @returns Pinned revisions and file comparison, or a request error.
 */
export async function compareHistoricalFile(
    root: string,
    target: unknown,
    query: Record<string, unknown>,
    protectedPath: (...parts: string[]) => boolean
) {
    if (Object.keys(query).some((key) => key !== 'path' && key !== 'base')) {
        return { status: 400, error: 'Historical comparisons accept only path and base.' }
    }
    const path = repositoryPath(query.path)
    const result = await historicalChange(root, target, query.base, path)
    if ('error' in result && result.error !== undefined)
        return { status: result.status, error: result.error }
    const info = { mode: 'history', path, base: result.base, target: result.target }
    if ('state' in result) return { ...info, state: result.state }
    const { file } = result
    const originalPath = file.originalPath && repositoryPath(file.originalPath)
    if (protectedPath(root, path) || (originalPath && protectedPath(root, originalPath))) {
        return { status: 403, error: 'Private JanusLens certificate directory.' }
    }
    const detail = { ...info, originalPath, change: file.change }
    if (!file.regular) return { ...detail, state: 'unsupported' }
    const before = file.oldMode === missing ? null : await readBlob(root, file.oldId, fileLimit)
    if (before === undefined) return oversized
    const modeChanged =
        file.oldMode !== missing && file.newMode !== missing && file.oldMode !== file.newMode
    if (file.oldId === file.newId) return { ...detail, state: 'metadata', modeChanged }
    const after = file.newMode === missing ? null : await readBlob(root, file.newId, fileLimit)
    if (after === undefined) return oversized
    return { ...detail, ...textVersions(before, after, modeChanged) }
}

/**
 * Resolve only the two versions for a fixed Git comparison. A missing side is distinct
 * from an empty file. Text comparison and presentation belong to the browser.
 *
 * @param root - Configured repository root.
 * @param input - Requested working-tree path.
 * @param mode - Working tree vs HEAD, unstaged or staged.
 * @param protectedPath - Exclude private paths from move detection.
 * @returns The two texts, a non-text state, or an explicit file error.
 */
export async function compareFile(
    root: string,
    input: unknown,
    mode: unknown = 'working',
    protectedPath?: (...parts: string[]) => boolean
) {
    const path = repositoryPath(input)
    if (mode !== 'working' && mode !== 'unstaged' && mode !== 'staged') {
        return { status: 400, error: 'Expected working, unstaged or staged comparison.' }
    }

    // Deleted paths may no longer have parent directories. Never follow replacement links.
    const exists = await resolveEntry(root, path, true).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
    })
    const { files } = await repositoryStatus(root, path, protectedPath)
    const file = files.find((entry) => !entry.untracked)
    const untracked = files.some((entry) => entry.untracked)
    const unchanged = { path, mode, state: 'unchanged' }
    if (!files.length) {
        if (!exists) return { status: 404, error: 'File not found.' }
        if ((await ignoredPaths(root, [path])).has(path)) return { path, mode, state: 'ignored' }
        return unchanged
    }
    if (file?.conflicted) return { path, mode, state: 'conflict' }
    if (mode === 'staged' && !file?.staged) return unchanged
    if (mode === 'unstaged' && !file?.unstaged && !untracked) return unchanged

    const versions = file?.versions
    const fromIndex = mode === 'unstaged'
    const toIndex = mode === 'staged'
    const oldMode = (fromIndex ? versions?.indexMode : versions?.headMode) ?? missing
    const newMode = toIndex ? versions?.indexMode : versions?.workMode
    const renamed =
        (!fromIndex && file?.staged === 'renamed') || (!toIndex && file?.unstaged === 'renamed')
    const originalPath = renamed ? repositoryPath(file?.originalPath) : undefined
    const info = { path, mode, originalPath }
    if (
        [oldMode, newMode].some((value) => value && value !== missing && !value.startsWith('100'))
    ) {
        return { ...info, state: 'unsupported' }
    }
    let before: Buffer | null = null
    let after: Buffer | null = null
    if (oldMode !== missing && versions) {
        const bytes = await readBlob(
            root,
            fromIndex ? versions.indexId : versions.headId,
            fileLimit
        )
        if (!bytes) return oversized
        before = bytes
    }
    if (toIndex && versions) {
        if (newMode !== missing) {
            const bytes = await readBlob(root, versions.indexId, fileLimit)
            if (!bytes) return oversized
            after = bytes
        }
    } else if (untracked || newMode !== missing) {
        const result = await readFileBytes(root, path)
        if ('error' in result) return oversized
        after = result.bytes
    }
    if (!before && !after) return unchanged
    const modeChanged = !!(before && after && newMode && oldMode !== newMode && !untracked)
    if (before && after && before.equals(after)) {
        if (!modeChanged && !renamed) return unchanged
        // Keep the exact review target even when there are no changed lines to display.
        return { ...info, state: 'metadata', modeChanged, after: decodeText(after) }
    }
    return { ...info, ...textVersions(before, after, modeChanged) }
}
