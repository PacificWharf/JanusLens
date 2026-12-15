import { describe, expect, test } from '@jest/globals'
import * as jsdiff from 'diff'
import { compareLines, wordRanges } from '../src/diff.ts'

describe('diff presentation', () => {
    const lines = Array.from({ length: 30 }, (_, index) => `row ${index + 1}\n`)
    test('keeps three lines on either side and aligns offsets after unequal replacements', () => {
        const after = lines.join('').replace('row 9\n', 'a\nb\n').replace('row 20\n', '')
        const result = compareLines(lines.join(''), after, jsdiff)
        expect(result.additions).toBe(2)
        expect(result.deletions).toBe(2)
        expect(
            result.blocks.map(({ kind, oldStart, newStart, removed, added }) => [
                kind,
                oldStart,
                newStart,
                removed,
                added
            ])
        ).toEqual([
            ['fold', 0, 0, 5, 5],
            ['context', 5, 5, 3, 3],
            ['change', 8, 8, 1, 2],
            ['context', 9, 10, 3, 3],
            ['fold', 12, 13, 4, 4],
            ['context', 16, 17, 3, 3],
            ['change', 19, 20, 1, 0],
            ['context', 20, 20, 3, 3],
            ['fold', 23, 23, 7, 7]
        ])
    })
    test('does not hide or repeat nearby context', () => {
        const result = compareLines('a\nb\nc\nd\n', 'e\nb\nc\nf\n', jsdiff)
        expect(result.blocks.map((block) => block.kind)).toEqual(['change', 'context', 'change'])
        expect(result.blocks[1].added).toBe(2)
    })
    test.each([
        ['', 'a\n\n', 2, 0],
        ['a\nb', '', 0, 2],
        ['a\n', 'a', 1, 1],
        ['\tfirst\r\n\r\n', ' first\r\n\r\n', 1, 1],
        ['abc\n', 'abc\n', 0, 0]
    ])(
        'counts logical lines including blank lines (case %#)',
        (before, after, additions, deletions) => {
            expect(compareLines(before, after, jsdiff)).toMatchObject({ additions, deletions })
        }
    )
    test('marks individual words on both sides without losing tabs or Unicode offsets', () => {
        const a = '\tconst label = "🌎 old value"'
        const b = '\tconst label = "🌎 new value"'
        const { old, current } = wordRanges(a, b, jsdiff)
        expect(old.map(([start, end]) => a.slice(start, end))).toEqual(['old'])
        expect(current.map(([start, end]) => b.slice(start, end))).toEqual(['new'])
    })
    test('skips expensive word matching without dropping the changed line', () => {
        const text = 'x'.repeat(9000)
        expect(wordRanges(text, 'other', jsdiff)).toEqual({ old: [], current: [] })
        expect(compareLines(text, 'other', jsdiff)).toMatchObject({ additions: 1, deletions: 1 })
    })
})
