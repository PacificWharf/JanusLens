import { describe, expect, test } from '@jest/globals'
import { isMarkdown, localPath } from '../src/markdown.ts'

describe('Markdown viewing modes', () => {
    test.each(['README.md', 'docs/My Guide.MARKDOWN', 'notes.Md', 'article.mdown'])(
        'offers a preview for %s',
        (file) => expect(isMarkdown(file)).toBe(true)
    )
    test.each(['docs.md/index.html', 'article.md.ts', 'README', 'component.mdx'])(
        'keeps %s in source mode',
        (file) => expect(isMarkdown(file)).toBe(false)
    )
})

describe('Markdown references', () => {
    test.each([
        ['./image.png', 'docs/image.png'],
        ['../src/a%20%23.ts#L1', 'src/a #.ts'],
        ['notes.md?raw=true', 'docs/notes.md'],
        ['../.hidden/pic%25.png', '.hidden/pic%.png'],
        ['assets/../雪.jpg', 'docs/雪.jpg']
    ])('resolves %s within the repository', (reference, expected) => {
        expect(localPath('docs/README.md', reference)).toBe(expected)
    })
    test.each([
        '../../private',
        '%2e%2e/%2e%2e/private',
        '../%2egit/HEAD',
        'folder/.Git/config',
        '/etc/passwd',
        'C:\\private',
        '%5c%5cserver%5cprivate',
        'file:///private',
        'javascript:alert(1)',
        'data:image/png,abc',
        'https://example.invalid/a',
        '//example.invalid/b',
        'invalid%zz',
        'bad%00name',
        '#heading'
    ])('does not request %s as a local resource', (reference) => {
        expect(localPath('docs/README.md', reference)).toBeNull()
    })
})
