import { describe, expect, test } from '@jest/globals'
import { parseCommitFiles, parseHistory, parseStatus } from '../src/git-status.ts'

const head = 'a'.repeat(40)
const modes = '100644 100644 100644'
const ordinary = `N... ${modes} ${head} ${head}`
const output = (...records: string[]) =>
    [
        `# branch.oid ${head}`,
        '# branch.head main',
        '# branch.upstream origin/main',
        ...records,
        ''
    ].join('\0')

describe('Git commit history', () => {
    const date = '2026-07-09T11:53:20-05:00'
    const author = 'Zoë 雪'
    const subject = 'Fix <title> & quotes | %H'
    const message = `${subject}\n\nFirst line\n\tSecond line\n`

    test.each([40, 64])('keeps %i-character IDs, merge parents and complete messages', (width) => {
        const hash = 'a'.repeat(width)
        const parents = ['b'.repeat(width), 'c'.repeat(width)]
        const merge = [hash, parents.join(' '), author, date, subject, message]
        const root = [parents[0], '', author, date, '', '']
        expect(parseHistory([...merge, ...root, ''].join('\0'))).toEqual([
            { hash, parents, author, date, subject, message },
            { hash: parents[0], parents: [], author, date, subject: '', message: '' }
        ])
    })

    test('rejects incomplete records and invalid Git IDs', () => {
        const record = [head, '', author, date, subject, message].join('\0')
        expect(parseHistory('')).toEqual([])
        expect(() => parseHistory(record)).toThrow('Invalid Git log')
        expect(() => parseHistory(`${record}\0partial\0`)).toThrow('Invalid Git log')
        expect(() => parseHistory(`${record.replace(head, 'HEAD')}\0`)).toThrow(
            'Invalid Git commit'
        )
    })
})

describe('Git commit file lists', () => {
    const raw = (code: string, mode = '100644') => `:100644 ${mode} ${head} ${head} ${code}`

    test('pairs unusual paths and rename records with their exact counts', () => {
        const path = ':first\t雪\n'
        const from = '-from\n'
        const to = ' to\t'
        const records = [
            raw('M'),
            path,
            raw('R080'),
            from,
            to,
            `12\t3\t${path}`,
            '0\t0\t',
            from,
            to,
            ''
        ]
        expect(parseCommitFiles(records.join('\0'))).toEqual([
            { path, change: 'modified', additions: 12, deletions: 3 },
            { path: to, originalPath: from, change: 'renamed', additions: 0, deletions: 0 }
        ])
    })

    test('omits line counts for binary files, symlinks and submodules', () => {
        const records = [
            raw('M'),
            'image',
            raw('T', '120000'),
            'link',
            raw('T', '160000'),
            'module',
            '-\t-\timage',
            '1\t1\tlink',
            '1\t1\tmodule',
            ''
        ]
        const counts = { additions: null, deletions: null }
        expect(parseCommitFiles(records.join('\0'))).toMatchObject([
            { path: 'image', change: 'modified', ...counts },
            { path: 'link', change: 'type-changed', ...counts },
            { path: 'module', change: 'type-changed', ...counts }
        ])
    })

    test('distinguishes an empty comparison from missing or mismatched records', () => {
        expect(parseCommitFiles('')).toEqual([])
        for (const records of [
            [raw('M'), 'a'],
            [raw('M'), 'a', '1\t2\tb'],
            [raw('M'), 'a', '-\t2\ta'],
            [raw('R100'), 'a', 'b', '0\t0\t', 'b', 'a'],
            ['1\t1\tmissing']
        ]) {
            expect(() => parseCommitFiles([...records, ''].join('\0'))).toThrow('Invalid Git')
        }
    })
})

describe('Git porcelain v2 status', () => {
    test('distinguishes a clean branch and a detached HEAD', () => {
        expect(parseStatus(output())).toEqual({
            branch: 'main',
            head,
            detached: false,
            unborn: false,
            files: []
        })
        expect(parseStatus(`# branch.oid ${head}\0# branch.head (detached)\0`)).toEqual({
            branch: null,
            head,
            detached: true,
            unborn: false,
            files: []
        })
    })

    test('keeps the index and working tree separate, including mixed changes', () => {
        const { files } = parseStatus(
            output(
                `1 AM ${ordinary} -new file`,
                `1 MM ${ordinary}  spaces  on both ends `,
                `1 D. ${ordinary} removed`,
                `1 .D ${ordinary} missing`,
                `1 .T ${ordinary} type`
            )
        )
        expect(files).toMatchObject([
            { path: '-new file', staged: 'added', unstaged: 'modified' },
            { path: ' spaces  on both ends ', staged: 'modified', unstaged: 'modified' },
            { path: 'removed', staged: 'deleted', unstaged: null },
            { path: 'missing', staged: null, unstaged: 'deleted' },
            { path: 'type', staged: null, unstaged: 'type-changed' }
        ])
    })

    test('consumes the entire second path of a rename or copy even if it resembles a header', () => {
        const result = parseStatus(
            output(
                `2 RM ${ordinary} R091 dir/renamed\n"file"`,
                '# branch.head other',
                `2 C. ${ordinary} C100 copy`,
                '? old\tfile',
                '? -untracked\\雪\n'
            )
        )
        expect(result.branch).toBe('main')
        expect(result.files).toMatchObject([
            {
                path: 'dir/renamed\n"file"',
                originalPath: '# branch.head other',
                staged: 'renamed',
                unstaged: 'modified'
            },
            { path: 'copy', originalPath: '? old\tfile', staged: 'copied' },
            { path: '-untracked\\雪\n', untracked: true }
        ])
    })

    test.each(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])(
        'reports %s as an unresolved conflict',
        (xy) => {
            const conflict = `u ${xy} N... ${modes} 100644 ${head} ${head} ${head}  both changed`
            expect(parseStatus(output(conflict)).files).toEqual([
                {
                    path: ' both changed',
                    staged: null,
                    unstaged: null,
                    untracked: false,
                    conflicted: true
                }
            ])
        }
    )

    test('rejects truncated output instead of returning partial status', () => {
        expect(() => parseStatus(output().slice(0, -1))).toThrow('Invalid Git status')
        expect(() => parseStatus(output(`2 R. ${ordinary} R100 new`))).toThrow('Invalid Git status')
        expect(() => parseStatus(output('1 M. incomplete'))).toThrow('Invalid Git status')
    })
})
