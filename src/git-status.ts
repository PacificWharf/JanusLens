import { execFile } from 'node:child_process'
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
 * @param detailPath - Retain modes and object IDs only for a single file comparison.
 * @returns The current baseline and the independent index and working-tree changes.
 */
export function parseStatus(output: string, detailPath?: string) {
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
            if (detailPath === undefined || path === detailPath) {
                const versions =
                    detailPath && !untracked && !conflicted
                        ? {
                              headMode: fields[3],
                              indexMode: fields[4],
                              workMode: fields[5],
                              headId: fields[6],
                              indexId: fields[7]
                          }
                        : undefined
                files.push({
                    path,
                    originalPath,
                    staged,
                    unstaged,
                    untracked,
                    conflicted,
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

/**
 * Inspect only the selected working tree, without walking up to a parent repository.
 *
 * @param root - Absolute working-tree root from the current configuration.
 * @param detailPath - Select a file after Git has detected renames across the whole index.
 * @returns Fresh Git status for this request.
 */
export async function repositoryStatus(root: string, detailPath?: string) {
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
    const result = parseStatus(output, detailPath)
    // Git 2.43 rename detection can consume an unrelated deletion matching a conflict
    // stage. Recover those deletions without replacing Git's actual rename records.
    if (output.includes('\0u ') && (!detailPath || !result.files.length)) {
        const known = new Set(result.files.flatMap((file) => [file.path, file.originalPath]))
        for (const file of parseStatus(await status(false), detailPath).files) {
            if (file.unstaged === 'deleted' && !known.has(file.path)) result.files.push(file)
        }
    }
    return result
}

/**
 * Read an exact blob named by porcelain, without revisions, conversion or diff drivers.
 *
 * @param root - Configured working tree.
 * @param id - Full object ID from the selected status record.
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

// Only use an object ID resolved by Git in the configured working tree as a revision.
const currentHead = async (root: string) => {
    const { stdout } = await execute(
        'git',
        [...gitArgs(root), 'rev-parse', '--verify', '--quiet', 'HEAD'],
        gitOptions()
    )
    const head = stdout.trim()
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
    const head = await currentHead(root).catch((error) => {
        // rev-parse --verify --quiet exits 1 on an unborn branch.
        if (error.code === 1) return null
        throw error
    })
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
 * Inspect the exact path at the current tip, even for a clean working tree.
 * Distinguish an absent file from a blob we cannot safely inspect.
 *
 * @param root - Configured working tree.
 * @param path - Validated repository-relative filename.
 * @param limit - Maximum bytes to read.
 * @returns Pinned commit and raw file, or null for an absent path.
 */
export async function committedFile(root: string, path: string, limit: number) {
    const args = gitArgs(root)
    const options = gitOptions()
    const head = await currentHead(root)
    const { stdout: entry } = await execute(
        'git',
        [...args, '--literal-pathspecs', 'ls-tree', '-z', head, '--', path],
        options
    )
    if (!entry) return { head, bytes: null }
    const [mode, type, id] = entry.slice(0, entry.indexOf('\t')).split(' ')
    if (
        !mode.startsWith('100') ||
        type !== 'blob' ||
        entry.slice(entry.indexOf('\t') + 1) !== `${path}\0`
    )
        return { head, bytes: undefined }
    return { head, bytes: await readBlob(root, id, limit) }
}
