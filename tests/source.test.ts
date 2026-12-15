import { describe, expect, jest, test } from '@jest/globals'
import { copySource, displayText, languageFor } from '../src/source.ts'

describe('source viewer', () => {
    test.each([
        ['src/header.TSX', 'typescript'],
        ['lib/main.mjs', 'javascript'],
        ['config/.editorconfig', 'ini'],
        ['build/Makefile', 'makefile'],
        ['docs/index.html', 'xml'],
        ['.bashrc', 'bash'],
        ['example.css', 'css'],
        ['folder.with.dots/README', ''],
        ['unknown.xyz', 'xyz']
    ])('chooses the language hint for %s', (path, language) => {
        expect(languageFor(path)).toBe(language)
    })

    test('preserves whitespace and one display row per logical line', () => {
        const text = '\uFEFF  <script>\t\r\n\r\n\t x  \r\n\ry\n'
        expect(displayText(text).split('\n')).toEqual([
            '\uFEFF  <script>\t',
            '',
            '\t x  ',
            '',
            'y',
            ''
        ])
    })

    test('sends the original text to the clipboard with its BOM and line endings intact', async () => {
        const writeText = jest.fn<Clipboard['writeText']>().mockResolvedValue(undefined)
        jest.replaceProperty(globalThis, 'navigator', {
            clipboard: { writeText }
        } as unknown as Navigator)
        const original = '\uFEFF\tconst a = 1\r\n\r\n  // example\n'
        expect(await copySource(original)).toBe(true)
        expect(writeText).toHaveBeenCalledWith(original)
    })
})
