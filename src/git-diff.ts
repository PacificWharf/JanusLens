import { decodeText, fileLimit, readFileBytes, repositoryPath, resolveEntry } from './directory.ts'
import { ignoredPaths, readBlob, repositoryStatus } from './git-status.ts'

const missing = '000000'
const oversized = { status: 413, error: 'A file version exceeds the 1 MiB viewing limit.' }

/**
 * Resolve only the two versions for a fixed Git comparison. A missing side is distinct
 * from an empty file. Text comparison and presentation belong to the browser.
 *
 * @param root - Configured repository root.
 * @param input - Requested working-tree path.
 * @param mode - Working tree vs HEAD, unstaged or staged.
 * @returns The two texts, a non-text state, or an explicit file error.
 */
export async function compareFile(root: string, input: unknown, mode: unknown = 'working') {
    const path = repositoryPath(input)
    if (mode !== 'working' && mode !== 'unstaged' && mode !== 'staged') {
        return { status: 400, error: 'Expected working, unstaged or staged comparison.' }
    }

    // Deleted paths may no longer have parent directories. Never follow replacement links.
    const exists = await resolveEntry(root, path, true).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
    })
    const { files } = await repositoryStatus(root, path)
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
    const same = before && after && before.equals(after)
    const modeChanged = !!(before && after && newMode && oldMode !== newMode && !untracked)
    if (same && !modeChanged && !renamed) return unchanged
    if (same) return { ...info, state: 'metadata', modeChanged }
    const oldText = before && decodeText(before)
    const newText = after && decodeText(after)
    if (oldText === undefined || newText === undefined) return { ...info, state: 'binary' }
    return { ...info, state: 'text', before: oldText, after: newText, modeChanged }
}
