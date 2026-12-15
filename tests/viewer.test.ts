import { describe, expect, test } from '@jest/globals'
import { chooseRepository, countChanges, fileChanges, treeEntries } from '../src/viewer.ts'

describe('repository selection', () => {
    const first = { id: 'a', name: 'project', path: '/one/project', available: true }
    const second = { ...first, id: 'b', path: '/two/project' }
    const missing = { ...first, id: 'c', available: false }

    test('restores an available repository by ID even when names match', () => {
        expect(chooseRepository([first, second], second.id)).toBe(second)
    })

    test.each([null, 'removed', 'c'])(
        'chooses the first available root for preference %s',
        (id) => {
            expect(chooseRepository([missing, first, second], id)).toBe(first)
        }
    )

    test('distinguishes unavailable roots from an empty configuration', () => {
        expect(chooseRepository([missing], null)).toBe(missing)
        expect(chooseRepository([], first.id)).toBeUndefined()
    })
})

describe('changed files', () => {
    const file = {
        path: 'lib/index.ts',
        originalPath: undefined,
        staged: null,
        unstaged: null,
        untracked: false,
        conflicted: false
    }
    const mixed = { ...file, staged: 'renamed', originalPath: 'src/index.ts', unstaged: 'modified' }
    const deleted = { ...file, path: 'old.ts', unstaged: 'deleted' }
    const added = { ...file, path: 'new.ts', staged: 'added' }
    const untracked = { ...file, path: 'other.ts', untracked: true }
    const conflicted = { ...file, path: 'merge.ts', conflicted: true }

    test('uses the filesystem for visibility and annotates only direct children', () => {
        const entry = { directory: false, ignored: false, link: false }
        const disk = [
            { ...entry, name: 'AGENTS.md', ignored: true },
            { ...entry, name: 'clean.txt' },
            { ...entry, name: 'other.ts' },
            { ...entry, name: 'src', directory: true },
            { ...entry, name: 'lib', directory: true }
        ]
        const root = treeEntries('', disk, [mixed, untracked, added, deleted])
        expect(root.map(({ name }) => name)).toEqual([
            'lib',
            'src',
            'AGENTS.md',
            'clean.txt',
            'old.ts',
            'other.ts'
        ])
        expect(root).toMatchObject([
            { changed: true },
            { changed: true },
            { ignored: true, changed: false },
            { changed: false },
            { missing: true, changes: [deleted] },
            { changes: [untracked] }
        ])
        expect(treeEntries('lib', [{ ...entry, name: 'index.ts' }], [mixed])).toMatchObject([
            { path: 'lib/index.ts', changes: [mixed] }
        ])
    })

    test('reconstructs only missing ancestors of deletions, without reviving Git metadata', () => {
        const removed = { ...deleted, path: 'old/deep/name.txt' }
        const changes = [
            removed,
            { ...added, path: 'new/a.ts' },
            { ...deleted, path: '.git/index' }
        ]
        expect(treeEntries('', [], changes)).toMatchObject([
            { path: 'old', directory: true, missing: true }
        ])
        expect(treeEntries('old', [], changes)).toMatchObject([
            { path: 'old/deep', directory: true, missing: true }
        ])
        expect(treeEntries('old/deep', [], changes)).toMatchObject([
            { path: removed.path, directory: false, changes: [removed] }
        ])
    })

    test('retains a staged deletion and an untracked replacement at the same path', () => {
        const changes = [
            { ...deleted, staged: 'deleted', unstaged: null },
            { ...untracked, path: deleted.path }
        ]
        const entries = treeEntries(
            '',
            [{ name: deleted.path, directory: false, link: false, ignored: false }],
            changes
        )
        expect(entries).toMatchObject([{ missing: false, changes }])
    })

    test('retains both the staged rename and subsequent edit', () => {
        expect(fileChanges(mixed)).toEqual([
            { state: 'staged', change: 'renamed' },
            { state: 'unstaged', change: 'modified' }
        ])
    })

    test('distinguishes untracked files from additions and conflicts from regular edits', () => {
        expect(fileChanges(untracked)).toEqual([{ state: 'untracked', change: 'new file' }])
        expect(fileChanges(added)).toEqual([{ state: 'staged', change: 'added' }])
        expect(fileChanges(conflicted)).toEqual([{ state: 'conflicted', change: 'unmerged' }])
        expect(fileChanges(deleted)).toEqual([{ state: 'unstaged', change: 'deleted' }])
    })

    test('counts mixed files once in each matching category and handles clean trees', () => {
        expect(countChanges([mixed, deleted, added, untracked, conflicted])).toEqual({
            staged: 2,
            unstaged: 2,
            untracked: 1,
            conflicted: 1
        })
        expect(countChanges([])).toEqual({ staged: 0, unstaged: 0, untracked: 0, conflicted: 0 })
    })
})
