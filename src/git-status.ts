import { execFile } from 'node:child_process'
import { devNull } from 'node:os'
import { promisify } from 'node:util'
import { gitEnvironment } from './repository.ts'

const execute = promisify(execFile)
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
 * @returns The current baseline and the independent index and working-tree changes.
 */
export function parseStatus(output: string) {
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
            files.push({ path, originalPath, staged, unstaged, untracked, conflicted })
        }
    }
    if (!branch || !head) throw invalid
    const detached = branch === '(detached)'
    const unborn = head === '(initial)'
    return { branch: detached ? null : branch, head: unborn ? null : head, detached, unborn, files }
}

const gitArgs = (root: string) => [
    '--no-optional-locks',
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
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: '',
        GIT_NO_LAZY_FETCH: '1'
    },
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024
})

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
 * @returns Fresh Git status for this request.
 */
export async function repositoryStatus(root: string) {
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
    const { stdout } = await execute(
        'git',
        [
            ...args,
            'status',
            '--porcelain=v2',
            '--branch',
            '-z',
            '--untracked-files=all',
            '--renames',
            '--no-ahead-behind',
            '--ignore-submodules=dirty'
        ],
        { ...options, encoding: 'buffer' }
    )
    return parseStatus(new TextDecoder('utf-8', { fatal: true }).decode(stdout))
}
