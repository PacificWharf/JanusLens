import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { devNull } from 'node:os'
import { promisify } from 'node:util'
import { gitEnvironment, rejectPrivateKey } from './repository.ts'

const execute = promisify(execFile)
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
// Number of metadata fields before the path in each porcelain v2 record.
const pathFields: Record<string, number> = { '1': 8, '2': 9, u: 10, '?': 1 }
const changes: Record<string, string | null> = {
    '.': null,
    A: 'added',
    M: 'modified',
    D: 'deleted',
    R: 'renamed',
    C: 'copied',
    T: 'type-changed'
}

/**
 * Decode NUL-delimited status records, including the extra source path after a rename or copy.
 *
 * @param output - Git porcelain v2 output with branch headers and -z.
 * @param detailPath - Retain modes and object IDs for a single file comparison.
 * @param moves - Keep the other paths and deleted index entries for move detection.
 * @returns The current baseline and the independent index and working-tree changes.
 */
export function parseStatus(output: string, detailPath?: string, moves = false) {
    const records = output.split('\0')
    const files = []
    let branch: string | undefined
    let head: string | undefined
    const invalid = new Error('Invalid Git status output.')
    if (records.pop() !== '') throw invalid
    for (let i = 0; i < records.length; i++) {
        const record = records[i]
        if (record.startsWith('# branch.head ')) branch = record.slice('# branch.head '.length)
        else if (record.startsWith('# branch.oid ')) head = record.slice('# branch.oid '.length)
        else if (!record.startsWith('# ') && !record.startsWith('! ')) {
            // Only the fixed metadata fields are space-delimited. Preserve every path character.
            const fields = record.split(' ')
            const [kind, xy] = fields
            if (!Object.hasOwn(pathFields, kind)) throw invalid
            const path = fields.slice(pathFields[kind]).join(' ')
            const untracked = kind === '?'
            const conflicted = kind === 'u'
            const originalPath = kind === '2' ? records[i + 1] : undefined
            if (!path || (kind === '2' && !originalPath)) throw invalid
            if (originalPath) i += 1
            const staged = untracked || conflicted ? null : changes[xy[0]]
            const unstaged = untracked || conflicted ? null : changes[xy[1]]
            if (staged === undefined || unstaged === undefined) throw invalid
            if (moves || detailPath === undefined || path === detailPath) {
                const [, , , headMode, indexMode, workMode, headId, indexId] = fields
                const versions =
                    !untracked &&
                    !conflicted &&
                    (detailPath === path || (moves && unstaged === 'deleted'))
                        ? { headMode, indexMode, workMode, headId, indexId }
                        : undefined
                const unchangedMove =
                    staged === 'renamed' &&
                    !unstaged &&
                    headMode.startsWith('100') &&
                    headMode === indexMode &&
                    indexMode === workMode &&
                    headId === indexId
                files.push({
                    path,
                    originalPath,
                    staged,
                    unstaged,
                    untracked,
                    conflicted,
                    ...(unchangedMove && { unchangedMove: true }),
                    ...(versions && { versions })
                })
            }
        }
    }
    if (!branch || !head) throw invalid
    const detached = branch === '(detached)'
    const unborn = head === '(initial)'
    return { branch: detached ? null : branch, head: unborn ? null : head, detached, unborn, files }
}

const gitArgs = (root: string) => [
    '--no-optional-locks',
    '--no-replace-objects',
    '-C',
    root,
    '--git-dir=.git',
    '--work-tree=.',
    '-c',
    'core.fsmonitor=false',
    '-c',
    `core.hooksPath=${devNull}`
]

const gitOptions = () => ({
    env: {
        ...gitEnvironment(),
        // A config-only override would hide filters that the status command still uses.
        GIT_CONFIG: undefined,
        GIT_EXTERNAL_DIFF: undefined,
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: '',
        GIT_NO_LAZY_FETCH: '1'
    },
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024
})

/**
 * Locate the per-worktree index and shared branch refs when .git is a pointer file.
 *
 * @param root - Configured working tree.
 * @returns Absolute Git metadata directories.
 */
export async function gitDirectories(root: string) {
    const { stdout } = await execute(
        'git',
        [
            ...gitArgs(root),
            'rev-parse',
            '--path-format=absolute',
            '--absolute-git-dir',
            '--git-common-dir'
        ],
        gitOptions()
    )
    const paths = stdout.trimEnd().split('\n')
    if (paths.length !== 2) throw new Error('Unexpected Git directories.')
    return paths
}

/**
 * Check only the listed paths, including dotfiles and names containing newlines.
 *
 * @param root - Configured working tree.
 * @param paths - Direct children of one directory, relative to the root.
 * @returns Paths matched by Git's ignore rules.
 */
export async function ignoredPaths(root: string, paths: string[]): Promise<Set<string>> {
    if (!paths.length) return new Set()
    const check = execute('git', [...gitArgs(root), 'check-ignore', '--stdin', '-z'], gitOptions())
    // Git can close stdin early on error. Let the command report the failure.
    // Prefix literal names so a leading colon cannot introduce Git pathspec syntax.
    check.child.stdin?.on('error', () => {}).end(`./${paths.join('\0./')}\0`)
    try {
        const { stdout } = await check
        return new Set(
            stdout
                .split('\0')
                .filter(Boolean)
                .map((path) => path.slice(2))
        )
    } catch (error) {
        if ((error as { code?: number }).code === 1) return new Set()
        throw error
    }
}

type StatusFile = ReturnType<typeof parseStatus>['files'][number]

// Git reports an unstaged move as a working-tree deletion and an untracked file.
// Only collapse one-to-one matches. A duplicate on either side makes the origin ambiguous.
const matchMoves = async (root: string, files: StatusFile[]) => {
    const sources = new Map<string, StatusFile | null>()
    const tracked = new Set<string>()
    for (const file of files) {
        if (!file.untracked) tracked.add(file.path)
        if (
            !file.staged &&
            file.unstaged === 'deleted' &&
            file.versions?.indexMode.startsWith('100')
        ) {
            const id = file.versions.indexId
            sources.set(id, sources.has(id) ? null : file)
        }
    }
    const first = sources.keys().next().value
    if (!first) return files
    // Match the repository's object format without running Git or its filters per file.
    const algorithm = first.length === 64 ? 'sha256' : 'sha1'
    const { readFileBytes } = await import('./directory.ts')
    const matches = new Map<StatusFile, StatusFile | null>()
    // A staged deletion with a same-path replacement has its own comparison.
    const candidates = files.filter((file) => file.untracked && !tracked.has(file.path))
    for (const file of candidates) {
        // Inaccessible, oversized and unsafe files keep their ordinary Git status.
        const result = await readFileBytes(root, file.path).catch(() => null)
        if (result && 'bytes' in result) {
            const { bytes, mode } = result
            const id = createHash(algorithm)
                .update(`blob ${bytes.length}\0`)
                .update(bytes)
                .digest('hex')
            const source = sources.get(id)
            if (source?.versions) {
                // Git records only the owner's execute bit for regular files.
                const executable = mode % 0o200 >= 0o100
                const diskMode = executable ? '100755' : '100644'
                const workMode = process.platform === 'win32' ? source.versions.indexMode : diskMode
                const move = {
                    ...file,
                    originalPath: source.path,
                    untracked: false,
                    unstaged: 'renamed',
                    unchangedMove: workMode === source.versions.indexMode,
                    versions: { ...source.versions, workMode }
                }
                matches.set(source, matches.has(source) ? null : move)
            }
        }
    }
    const destinations = new Set<string>()
    for (const match of matches.values()) if (match) destinations.add(match.path)
    return files
        .filter((file) => !destinations.has(file.path))
        .map((file) => matches.get(file) ?? file)
}

/**
 * Inspect only the selected working tree, without walking up to a parent repository.
 *
 * @param root - Absolute working-tree root from the current configuration.
 * @param detailPath - Select a file after Git has detected renames across the whole index.
 * @param protectedPath - Exclude private paths before inspecting any move candidates.
 * @returns Fresh Git status for this request.
 */
export async function repositoryStatus(
    root: string,
    detailPath?: string,
    protectedPath?: (...parts: string[]) => boolean
) {
    const args = gitArgs(root)
    const options = gitOptions()
    // Status can run a clean filter when comparing a working file with the index.
    const { stdout: keys } = await execute(
        'git',
        [...args, 'config', '--null', '--name-only', '--list'],
        options
    )
    for (const key of keys.split('\0')) {
        if (/^filter\..+\.(clean|process|required)$/s.test(key)) {
            if (/[=\r\n]/.test(key)) throw new Error('Unsupported Git filter name.')
            args.push('-c', `${key}=${key.endsWith('.required') ? 'false' : ''}`)
        }
    }
    const status = async (renames: boolean) => {
        const { stdout } = await execute(
            'git',
            [
                ...args,
                'status',
                '--porcelain=v2',
                '--branch',
                '-z',
                renames ? '--untracked-files=all' : '--untracked-files=no',
                renames ? '--renames' : '--no-renames',
                '--no-ahead-behind',
                '--ignore-submodules=dirty'
            ],
            { ...options, encoding: 'buffer' }
        )
        return new TextDecoder('utf-8', { fatal: true }).decode(stdout)
    }
    const output = await status(true)
    // Ordinary tracked-file diffs need only the requested record.
    const moves = !detailPath || output.includes(`\0? ${detailPath}\0`)
    const result = parseStatus(output, detailPath, moves)
    // Git 2.43 rename detection can consume an unrelated deletion matching a conflict
    // stage. Recover those deletions without replacing Git's actual rename records.
    if (output.includes('\0u ') && (moves || !result.files.length)) {
        const known = new Set(result.files.flatMap((file) => [file.path, file.originalPath]))
        for (const file of parseStatus(await status(false), detailPath, moves).files) {
            if (file.unstaged === 'deleted' && !known.has(file.path)) result.files.push(file)
        }
    }
    if (protectedPath)
        result.files = result.files.filter(
            (file) =>
                !protectedPath(root, file.path) &&
                !(file.originalPath && protectedPath(root, file.originalPath))
        )
    if (moves) result.files = await matchMoves(root, result.files)
    if (detailPath) result.files = result.files.filter((file) => file.path === detailPath)
    else for (const file of result.files) delete file.versions
    return result
}

/**
 * Read an exact blob named by Git, without revisions, conversion or diff drivers.
 *
 * @param root - Configured working tree.
 * @param id - Full object ID from a status or tree comparison record.
 * @param limit - Maximum bytes allowed for this version.
 * @returns The raw blob, or undefined if it is too large.
 */
export async function readBlob(root: string, id: string, limit: number) {
    if (!objectId.test(id)) throw new Error('Invalid Git object ID.')
    const args = [...gitArgs(root), 'cat-file']
    const options = gitOptions()
    const { stdout: size } = await execute('git', [...args, '-s', id], options)
    if (Number(size) > limit) return undefined
    const { stdout } = await execute('git', [...args, 'blob', id], {
        ...options,
        encoding: 'buffer',
        maxBuffer: limit
    })
    rejectPrivateKey(stdout)
    return stdout
}

// Pin the current tip before traversing its history.
const currentHead = async (root: string) => {
    const result = await execute(
        'git',
        [...gitArgs(root), 'rev-parse', '--verify', '--quiet', 'HEAD'],
        gitOptions()
    ).catch((error) => {
        // rev-parse --verify --quiet exits 1 on an unborn branch.
        if (error.code === 1) return null
        throw error
    })
    if (!result) return null
    const head = result.stdout.trim()
    if (!objectId.test(head)) throw new Error('Invalid HEAD.')
    return head
}

/**
 * Decode NUL-separated Git log fields without splitting multiline commit messages.
 *
 * @param output - UTF-8 log output with six fields per commit and a final NUL.
 * @returns Commit metadata in Git's traversal order.
 */
export function parseHistory(output: string) {
    const fields = output.split('\0')
    const commits = []
    if (fields.pop() !== '' || fields.length % 6) throw new Error('Invalid Git log output.')
    for (let i = 0; i < fields.length; i += 6) {
        const [hash, parentList, author, date, subject, message] = fields.slice(i, i + 6)
        const parents = parentList ? parentList.split(' ') : []
        if (!objectId.test(hash) || parents.some((parent) => !objectId.test(parent))) {
            throw new Error('Invalid Git commit ID.')
        }
        commits.push({ hash, parents, author, date, subject, message })
    }
    return commits
}

/**
 * Read a bounded page of commits reachable from HEAD, including merged history.
 *
 * @param root - Configured working-tree root.
 * @param query - Optional decimal limit and continuation cursor from the previous page.
 * @returns Commits and the next cursor, or a validation or stale-page error.
 */
export async function commitHistory(root: string, query: Record<string, unknown> = {}) {
    const { limit = '50', cursor } = query
    if (Object.keys(query).some((key) => key !== 'limit' && key !== 'cursor')) {
        return { status: 400, error: 'History accepts only limit and cursor.' }
    }
    if (typeof limit !== 'string' || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 100) {
        return { status: 400, error: 'History limit must be an integer from 1 to 100.' }
    }
    const size = Number(limit)
    const position = typeof cursor === 'string' ? /^([a-f0-9]+):([1-9]\d{0,9})$/.exec(cursor) : null
    const offset = Number(position?.[2] ?? 0)
    if (cursor !== undefined && (!position || !objectId.test(position[1]) || offset > 2147483647)) {
        return { status: 400, error: 'Invalid history cursor.' }
    }
    const head = await currentHead(root)
    if (position && position[1] !== head) {
        return { status: 409, error: 'HEAD changed. Reload history from the first page.' }
    }
    if (!head) return { head, commits: [], nextCursor: null }

    // Ask for one extra commit to detect another page without counting the entire history.
    const { stdout } = await execute(
        'git',
        [
            ...gitArgs(root),
            'log',
            '--no-patch',
            '--no-ext-diff',
            '--no-textconv',
            '--no-show-signature',
            '--no-mailmap',
            '--no-notes',
            '--no-decorate',
            '--no-color',
            '--encoding=UTF-8',
            '-z',
            '--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%B',
            `--max-count=${size + 1}`,
            `--skip=${offset}`,
            head,
            '--'
        ],
        { ...gitOptions(), encoding: 'buffer' }
    )
    rejectPrivateKey(stdout)
    const commits = parseHistory(new TextDecoder('utf-8', { fatal: true }).decode(stdout))
    const nextCursor = commits.length > size ? `${head}:${offset + size}` : null
    return { head, commits: commits.slice(0, size), nextCursor }
}

/**
 * Read complete rename pairs before selecting a path or consuming line counts.
 *
 * @param output - NUL-delimited raw changes, optionally followed by numstat records.
 * @returns The change entries and a reader positioned at the first count record.
 */
function rawChanges(output: string) {
    const records = output.split('\0')
    const invalid = new Error('Invalid Git commit file list.')
    if (records.pop() !== '') throw invalid
    const entries = []
    let i = 0
    const take = () => {
        if (i >= records.length) throw invalid
        i += 1
        return records[i - 1]
    }
    while (records[i]?.startsWith(':')) {
        const [oldMode, newMode, oldId, newId, code] = take().slice(1).split(' ')
        const change = changes[code?.[0]]
        if (!change) throw invalid
        const paired = change === 'renamed' || change === 'copied'
        const originalPath = paired ? take() : undefined
        const path = take()
        if (!path || (paired && !originalPath)) throw invalid
        const regular = [oldMode, newMode].every(
            (mode) => mode === '000000' || mode.startsWith('100')
        )
        entries.push({ path, originalPath, change, regular, oldMode, newMode, oldId, newId })
    }
    return { entries, take, done: () => i === records.length }
}

/**
 * Pair Git's raw change records with the following numstat records, in the same order.
 *
 * @param output - NUL-delimited diff-tree output without a commit header.
 * @returns Changed paths, change types and line counts where meaningful.
 */
export function parseCommitFiles(output: string) {
    const { entries, take, done } = rawChanges(output)
    const invalid = new Error('Invalid Git commit file counts.')
    const files = entries.map(({ path, originalPath, change, regular }) => {
        // Only the first two tabs delimit counts. Filenames may contain tabs and newlines.
        const counts = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(take())
        if (!counts || (counts[1] === '-') !== (counts[2] === '-')) throw invalid
        if (originalPath) {
            if (counts[3] || take() !== originalPath || take() !== path) throw invalid
        } else if (counts[3] !== path) throw invalid
        const counted = regular && counts[1] !== '-'
        return {
            path,
            originalPath,
            change,
            additions: counted ? Number(counts[1]) : null,
            deletions: counted ? Number(counts[2]) : null
        }
    })
    if (!done()) throw invalid
    return files
}

// A full object ID alone does not prove that a commit belongs to the current history.
const reachableCommit = async (root: string, hash: string, head: string) => {
    if (hash.length !== head.length) return false
    if (hash === head) return true
    try {
        const { stdout } = await execute(
            'git',
            [...gitArgs(root), 'merge-base', hash, head],
            gitOptions()
        )
        return stdout.trim() === hash
    } catch (error) {
        // No common ancestor, unknown object or non-commit.
        const { code } = error as { code?: number }
        if (code === 1 || code === 128) return false
        throw error
    }
}

/**
 * Read the original parent even when Git hides it at a shallow boundary.
 *
 * @param root - Configured repository root.
 * @param hash - Verified commit ID.
 * @returns The first parent recorded in the commit, or null for a genuine root.
 */
async function firstParent(root: string, hash: string) {
    const { stdout: commit } = await execute(
        'git',
        [...gitArgs(root), 'cat-file', 'commit', hash],
        gitOptions()
    )
    // The first parent records the receiving branch before a merge.
    const header = commit.split('\n\n', 1)[0]
    const parent = /^parent (.*)$/m.exec(header)?.[1] ?? null
    if (parent !== null && (!objectId.test(parent) || parent.length !== hash.length)) {
        throw new Error('Invalid commit parent.')
    }
    return parent
}

/**
 * Resolve both revisions against the same tip even if the branch moves during a request.
 *
 * @param root - Configured repository root.
 * @param target - Full commit ID or latest.
 * @param base - Full commit ID, omitted for a first-parent comparison.
 * @param counts - Request line counts only for the changed-file list.
 * @returns The selected revisions and raw changes, or an explicit request error.
 */
async function compareTrees(
    root: string,
    target: string,
    base: string | undefined,
    counts: boolean
) {
    const head = await currentHead(root)
    if (!head) return { status: 404, error: 'No commits in the current history.' }
    const hash = target === 'latest' ? head : target
    if (!(await reachableCommit(root, hash, head))) {
        return { status: 404, error: 'Commit not found in the current history.' }
    }
    if (base && !(await reachableCommit(root, base, head))) {
        return { status: 404, error: 'Base commit not found in the current history.' }
    }
    const parent = base ?? (await firstParent(root, hash))
    const args = gitArgs(root)
    const options = gitOptions()
    const comparison = await execute(
        'git',
        [
            ...args,
            'diff-tree',
            '-r',
            '--no-commit-id',
            '--raw',
            '--no-abbrev',
            ...(counts ? ['--numstat'] : []),
            '-z',
            '--find-renames',
            '--no-ext-diff',
            '--no-textconv',
            '--no-color',
            '--ignore-submodules=none',
            parent ?? '--root',
            hash,
            '--'
        ],
        { ...options, encoding: 'buffer' }
    ).catch(async (error) => {
        if (!parent || error.code !== 128) throw error
        // Only probe for a missing parent after a failure. Other Git errors must still surface.
        const missing = await execute('git', [...args, 'cat-file', '-e', parent], options).then(
            () => false,
            (failure) => failure.code === 1
        )
        if (!missing) throw error
        return null
    })
    if (!comparison) {
        return {
            status: 409,
            error: 'Parent commit unavailable. Check for incomplete local history.'
        }
    }
    const output = new TextDecoder('utf-8', { fatal: true }).decode(comparison.stdout)
    return { hash, parent, output }
}

/**
 * List the net changes from a chosen base or the first parent to a reachable commit.
 *
 * @param root - Configured working-tree root.
 * @param hash - Full commit ID from the history list.
 * @param query - Optional full base commit ID.
 * @returns The target hash, explicit base or default parent, and changed files.
 */
export async function commitFiles(
    root: string,
    hash: unknown,
    query: Record<string, unknown> = {}
) {
    const { base } = query
    if (
        typeof hash !== 'string' ||
        !objectId.test(hash) ||
        Object.keys(query).some((key) => key !== 'base') ||
        (base !== undefined && (typeof base !== 'string' || !objectId.test(base)))
    ) {
        return {
            status: 400,
            error: 'Expected a full commit ID and an optional full base commit ID.'
        }
    }
    const result = await compareTrees(root, hash, base, true)
    if (result.status !== undefined) return { status: result.status, error: result.error }
    const files = parseCommitFiles(result.output)
    return base === undefined ? { hash, parent: result.parent, files } : { hash, base, files }
}

/**
 * Resolve a historical path to the two blob records selected by Git.
 *
 * @param root - Configured repository root.
 * @param target - Full commit ID or the literal latest.
 * @param base - Optional full commit ID to compare against instead of the first parent.
 * @param path - Validated path on the target side, or the deleted path.
 * @returns Pinned revisions and the matching change, or an explicit request error.
 */
export async function historicalChange(root: string, target: unknown, base: unknown, path: string) {
    if (
        typeof target !== 'string' ||
        (target !== 'latest' && !objectId.test(target)) ||
        (base !== undefined && (typeof base !== 'string' || !objectId.test(base)))
    ) {
        return {
            status: 400,
            error: 'Use a full commit ID for each revision or latest for the target.'
        }
    }
    const result = await compareTrees(root, target, base, false)
    if (result.status !== undefined) return { status: result.status, error: result.error }
    const { entries, done } = rawChanges(result.output)
    if (!done()) throw new Error('Invalid historical comparison.')
    const file = entries.find((entry) => entry.path === path)
    const revisions = { target: result.hash, base: result.parent }
    if (!file) {
        const entry = await treeEntry(root, result.hash, path)
        if (!entry) return { status: 404, error: 'File not found in this comparison.' }
        return { ...revisions, state: entry.regular ? 'unchanged' : 'unsupported' }
    }
    return { ...revisions, file }
}

/**
 * Look up one literal path without reading its contents or following a link.
 *
 * @param root - Configured repository root.
 * @param head - Pinned commit ID.
 * @param path - Validated repository-relative path.
 * @returns The object ID and regular-file flag, or null for an absent path.
 */
async function treeEntry(root: string, head: string, path: string) {
    const { stdout: entry } = await execute(
        'git',
        [...gitArgs(root), '--literal-pathspecs', 'ls-tree', '-z', head, '--', path],
        gitOptions()
    )
    if (!entry) return null
    const [mode, type, id] = entry.slice(0, entry.indexOf('\t')).split(' ')
    const regular =
        mode.startsWith('100') &&
        type === 'blob' &&
        entry.slice(entry.indexOf('\t') + 1) === `${path}\0`
    return { regular, id }
}

/**
 * Inspect the exact path at the current tip, even for a clean working tree.
 * Distinguish an absent file from a blob we cannot safely inspect.
 *
 * @param root - Configured working tree.
 * @param path - Validated repository-relative filename.
 * @param limit - Maximum bytes to read.
 * @returns Pinned commit and raw file, or null for an absent path.
 */
export async function committedFile(root: string, path: string, limit: number) {
    const head = await currentHead(root)
    if (!head) throw new Error('No committed version.')
    const entry = await treeEntry(root, head, path)
    if (!entry) return { head, bytes: null }
    return { head, bytes: entry.regular ? await readBlob(root, entry.id, limit) : undefined }
}
