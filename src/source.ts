/// <reference lib="dom" />

// The local Highlight.js browser bundle registers its common languages on load.
declare const hljs: {
    getLanguage(name: string): { name: string } | undefined
    highlight(text: string, options: { language: string }): { value: string }
}

const filenames = new Map(
    Object.entries({
        makefile: 'makefile',
        gnumakefile: 'makefile',
        gemfile: 'ruby',
        rakefile: 'ruby',
        '.gitconfig': 'ini',
        '.editorconfig': 'ini',
        '.env': 'ini',
        '.bashrc': 'bash',
        '.zshrc': 'bash'
    })
)
const aliases = new Map(
    Object.entries({
        js: 'javascript',
        jsx: 'javascript',
        mjs: 'javascript',
        cjs: 'javascript',
        ts: 'typescript',
        tsx: 'typescript',
        mts: 'typescript',
        cts: 'typescript',
        h: 'c',
        hpp: 'cpp',
        cc: 'cpp',
        cs: 'csharp',
        md: 'markdown',
        mdx: 'markdown',
        html: 'xml',
        htm: 'xml',
        svg: 'xml',
        py: 'python',
        rb: 'ruby',
        rs: 'rust',
        sh: 'bash',
        zsh: 'bash',
        yml: 'yaml',
        toml: 'ini',
        jsonc: 'json',
        kt: 'kotlin'
    })
)

/**
 * Choose a grammar from the basename, leaving other extensions to the local language registry.
 *
 * @param path - Repository-relative filename.
 * @returns A candidate grammar name, or an empty string for extensionless text.
 */
export function languageFor(path: string) {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
    return filenames.get(name) ?? aliases.get(ext) ?? ext
}

/**
 * Keep indentation, blank lines and the last empty line for a final line ending.
 *
 * @param text - The unmodified file contents.
 * @returns Text with one display separator per logical line break.
 */
export function displayText(text: string) {
    return text.replace(/\r\n?/g, '\n')
}

const highlight = (
    text: string,
    language: string,
    append: (value: string, className: string) => void
) => {
    // Limit grammar work for generated files and long minified lines.
    if (!language || text.length > 200000 || typeof hljs === 'undefined') return null
    const grammar = hljs.getLanguage(language)
    if (!grammar || language === 'plaintext') return null
    try {
        const { value } = hljs.highlight(text, { language })
        // Only consume text and token classes. Never insert parsed nodes into the page.
        const parsed = new DOMParser().parseFromString(`<code>${value}</code>`, 'application/xml')
        if (parsed.documentElement.textContent !== text) return null
        const walker = document.createTreeWalker(parsed.documentElement, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            append(node.textContent ?? '', node.parentElement?.getAttribute('class') ?? '')
        }
        return grammar.name
    } catch {
        return null
    }
}

const token = (text: string, className: string) => {
    if (!className) return text
    const span = document.createElement('span')
    span.className = className
    span.textContent = text
    return span
}

/**
 * Color a sanitized Markdown code fence with the same grammars as the source pane.
 *
 * @param code - Plain code element within the sanitized document.
 * @param language - First word of the fence info string.
 */
export function highlightFence(code: HTMLElement, language: string) {
    const fragment = document.createDocumentFragment()
    const name = highlight(code.textContent, aliases.get(language) ?? language, (value, style) => {
        fragment.append(token(value, style))
    })
    if (name) code.replaceChildren(fragment)
}

/**
 * Highlight a whole document before splitting tokens at logical newlines so multiline
 * comments and strings keep their context. The gutter belongs to each row, outside its text.
 *
 * @param code - Empty code container in the viewer.
 * @param path - Current working-tree path.
 * @param content - Original UTF-8 text for this selection.
 * @returns The displayed language label.
 */
export function renderSource(code: HTMLElement, path: string, content: string) {
    const text = displayText(content)
    const fragment = document.createDocumentFragment()
    let number = 0
    const nextLine = () => {
        number += 1
        const row = document.createElement('span')
        row.className = 'line'
        row.dataset.line = String(number)
        const body = document.createElement('span')
        row.append(body)
        fragment.append(row)
        return body
    }
    let line = nextLine()
    const append = (value: string, className = '') => {
        const pieces = value.split('\n')
        for (const [i, piece] of pieces.entries()) {
            if (i) {
                // Keep line breaks selectable, including consecutive blank lines.
                line.append('\n')
                line = nextLine()
            }
            if (piece) line.append(token(piece, className))
        }
    }
    const name = highlight(text, languageFor(path), append)
    if (!name) append(text)
    code.style.setProperty('--digits', String(Math.max(2, String(number).length)))
    code.replaceChildren(fragment)
    return name ?? 'Plain text'
}

/**
 * Copy the original string, including terminators. HTTP LAN pages may lack the Clipboard API.
 *
 * @param content - Original file text before display normalization.
 * @returns Whether the browser accepted the copy request.
 */
export async function copySource(content: string): Promise<boolean> {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(content)
            return true
        } catch {
            // Try the browser's synchronous copy event if permissions denied the async API.
        }
    }
    const copy = (event: ClipboardEvent) => {
        event.clipboardData?.setData('text/plain', content)
        event.preventDefault()
    }
    document.addEventListener('copy', copy)
    try {
        return document.execCommand('copy')
    } catch {
        return false
    } finally {
        document.removeEventListener('copy', copy)
    }
}
