/// <reference lib="dom" />

// Both browser builds are served from the installed npm packages.
declare const marked: typeof import('marked')
declare const DOMPurify: import('dompurify').DOMPurify

/**
 * Determine whether the selected file offers a document view.
 *
 * @param path - Repository-relative filename.
 * @returns True for Markdown extensions, independent of case.
 */
export function isMarkdown(path: string) {
    return /\.(md|markdown|mdown|mkd|mkdn)$/i.test(path)
}

/**
 * Resolve a relative reference once, without treating the workspace URL as a base.
 *
 * @param file - Current Markdown path.
 * @param reference - URL attribute from the document.
 * @returns A repository path, or null for unsupported or out-of-tree references.
 */
export function localPath(file: string, reference: string) {
    let path
    try {
        path = decodeURIComponent(reference.trim().split(/[?#]/, 1)[0])
    } catch {
        return null
    }
    if (!path || path.startsWith('/') || path.endsWith('/') || /[:\\\p{Cc}]/u.test(path))
        return null
    const parts = file.split('/').slice(0, -1)
    for (const name of path.split('/')) {
        if (/^\.git[. ]*$/i.test(name)) return null
        if (name === '..') {
            if (!parts.pop()) return null
        } else if (name && name !== '.') parts.push(name)
    }
    return parts.join('/') || null
}

const imagePlaceholder = (image: HTMLImageElement, message: string) => {
    const label = document.createElement('span')
    label.className = 'image-note'
    label.textContent = image.alt ? `${message} · ${image.alt}` : message
    image.replaceWith(label)
}

/**
 * Build a detached document with only supported formatting and vetted destinations.
 *
 * @param content - Original Markdown text.
 * @param file - Current repository-relative path.
 * @param repoId - Current configured repository.
 * @param open - Select a file in the same workspace.
 * @param highlight - Apply the existing source highlighter to labeled fences.
 * @returns Sanitized document nodes ready for the reading pane.
 */
export function renderMarkdown(
    content: string,
    file: string,
    repoId: string,
    open: (path: string) => void,
    highlight: (code: HTMLElement, language: string) => void
) {
    if (!DOMPurify.isSupported) throw new Error('Markdown sanitization unavailable.')
    // Template contents are inert, including raw HTML, styles and resource attributes.
    const template = document.createElement('template')
    template.innerHTML = marked.parse(content, { async: false, gfm: true })
    for (const image of template.content.querySelectorAll('img')) {
        image.dataset.image = image.getAttribute('src') ?? ''
        image.removeAttribute('src')
    }
    const fragment = DOMPurify.sanitize(template.content, {
        RETURN_DOM_FRAGMENT: true,
        ALLOWED_TAGS: (
            'h1 h2 h3 h4 h5 h6 p br hr strong em b i del s blockquote ul ol li input ' +
            'table thead tbody tr th td pre code a img'
        ).split(' '),
        ALLOWED_ATTR: [
            'href',
            'title',
            'alt',
            'data-image',
            'class',
            'checked',
            'start',
            'align',
            'width'
        ],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false
    })
    if (!(fragment instanceof DocumentFragment)) throw new Error('Markdown sanitization failed.')
    for (const node of fragment.querySelectorAll('[width]')) {
        if (!node.matches('img') || !/^\d{1,4}$/.test(node.getAttribute('width') ?? ''))
            node.removeAttribute('width')
    }
    for (const input of fragment.querySelectorAll('input')) {
        input.type = 'checkbox'
        input.disabled = true
    }
    for (const element of fragment.querySelectorAll<HTMLElement>('[class]')) {
        const language = /^language-(\S+)/.exec(element.className)?.[1]
        element.removeAttribute('class')
        if (language && element.matches('pre > code')) highlight(element, language.toLowerCase())
    }
    for (const image of fragment.querySelectorAll('img')) {
        const path = localPath(file, image.dataset.image ?? '')
        image.removeAttribute('data-image')
        if (!path) imagePlaceholder(image, 'Image blocked')
        else {
            image.addEventListener('error', () => imagePlaceholder(image, 'Image unavailable'))
            image.src = `/api/repositories/${encodeURIComponent(repoId)}/image?path=${encodeURIComponent(path)}`
        }
    }
    // Only scroll to headings in this document. Never target workspace controls by ID.
    const headings = new Map<string, Element>()
    for (const heading of fragment.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
        const slug = heading.textContent
            .trim()
            .toLowerCase()
            .replace(/[^\p{L}\p{N}_ -]/gu, '')
            .replaceAll(' ', '-')
        if (slug && !headings.has(slug)) headings.set(slug, heading)
    }
    for (const link of fragment.querySelectorAll('a')) {
        const href = link.getAttribute('href')?.trim() ?? ''
        link.removeAttribute('href')
        if (/^https?:\/\//i.test(href) && URL.canParse(href)) {
            link.href = href
            link.target = '_blank'
            link.rel = 'noopener noreferrer'
        } else {
            const heading = href.startsWith('#') && headings.get(href.slice(1))
            const path = localPath(file, href)
            if (path || heading) {
                link.href = '#'
                if (path) link.title = path
                link.addEventListener('click', (event) => {
                    event.preventDefault()
                    if (path) open(path)
                    else if (heading) heading.scrollIntoView()
                })
            }
        }
    }
    return fragment
}
