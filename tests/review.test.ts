import { describe, expect, test } from '@jest/globals'
import { incorporated, reviewState, type Checkpoint } from '../src/review.ts'
import { compareLines } from '../src/diff.ts'
import * as jsdiff from 'diff'

const reviewed: Checkpoint = {
    repository: 'repo',
    path: 'example.ts',
    content: 'a\nb\n',
    contentId: 'B',
    head: 'first',
    baseline: 'A',
    timestamp: 1
}

describe('browser-local review status', () => {
    test('uses the working contents even if the reviewed target is staged', () => {
        expect(reviewState(undefined, 'B')).toBe('Unreviewed')
        expect(reviewState(reviewed, 'B')).toBe('Reviewed')
        expect(reviewState(reviewed, 'C')).toBe('Changed since review')
        expect(reviewState(reviewed, null)).toBe('Changed since review')
        expect(reviewState(reviewed, undefined)).toBe('Unable to verify')
        expect(compareLines(reviewed.content!, 'a\nb\nc\n', jsdiff)).toMatchObject({
            additions: 1,
            deletions: 0
        })
    })
    test('keeps deleted, empty and unavailable versions distinct', () => {
        const deletion = { ...reviewed, content: null, contentId: null }
        expect(reviewState(deletion, null)).toBe('Reviewed')
        expect(reviewState(deletion, 'empty')).toBe('Changed since review')
        expect(reviewState(deletion, undefined)).toBe('Unable to verify')
        expect(incorporated(deletion, { head: 'second', committed: null })).toBe(true)
        expect(incorporated(deletion, { head: 'second' })).toBe(false)
    })
    test('clears only a new matching Git version regardless of subsequent edits', () => {
        const commit = { head: 'second', committed: 'B', working: 'C' }
        expect(incorporated(reviewed, commit)).toBe(true)
        expect(incorporated({ ...reviewed, head: null, baseline: null }, commit)).toBe(true)
        expect(incorporated({ ...reviewed, baseline: 'B' }, commit)).toBe(false)
        expect(incorporated({ ...reviewed, baseline: undefined }, commit)).toBe(false)
        expect(incorporated(reviewed, { ...commit, head: 'first' })).toBe(false)
        expect(incorporated(reviewed, { ...commit, committed: 'A' })).toBe(false)
        expect(incorporated(reviewed, { ...commit, committed: 'C' })).toBe(false)
        expect(incorporated(reviewed, { head: 'second' })).toBe(false)
    })
})
