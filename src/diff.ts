/// <reference lib="dom" />
import type { sourceLines } from './source.ts'

declare const Diff: typeof import('diff')

type Block = {
    oldStart: number
    newStart: number
    removed: number
    added: number
    kind: 'change' | 'context' | 'fold'
}

/**
 * Align two texts independently of their origin. Offsets are zero-based. Each run of
 * context keeps up to three lines against each neighboring change.
 *
 * @param before - Earlier text.
 * @param after - Later text.
 * @param engine - Locally served jsdiff implementation.
 * @returns Aligned blocks and counts, excluding line-ending sentinels.
 */
export function compareLines(before: string, after: string, engine = Diff) {
    const changes = engine.diffLines(before, after, { timeout: 750 })
    if (!changes) throw new Error('These versions are too different to compare interactively.')
    const blocks: Block[] = []
    let oldStart = 0
    let newStart = 0
    let additions = 0
    let deletions = 0
    const push = (kind: Block['kind'], removed: number, added: number) => {
        if (removed || added) blocks.push({ kind, oldStart, newStart, removed, added })
        oldStart += removed
        newStart += added
    }
    for (let i = 0; i < changes.length; i++) {
        const part = changes[i]
        if (part.added || part.removed) {
            const removed = part.removed ? part.count : 0
            let added = part.added ? part.count : 0
            if (removed && changes[i + 1]?.added) {
                i += 1
                added = changes[i].count
            }
            push('change', removed, added)
            additions += added
            deletions += removed
        } else {
            const top = i ? Math.min(3, part.count) : 0
            const bottom = i < changes.length - 1 ? Math.min(3, part.count - top) : 0
            const hidden = part.count - top - bottom
            push('context', top, top)
            push('fold', hidden, hidden)
            push('context', bottom, bottom)
        }
    }
    return { blocks, additions, deletions }
}

type Range = [number, number]

/**
 * Locate changed words without trimming indentation or changing token offsets.
 *
 * @param before - Earlier line.
 * @param after - Later line.
 * @param engine - Locally served jsdiff implementation.
 * @returns Changed ranges in each line, falling back to whole-line coloring for costly pairs.
 */
export function wordRanges(before: string, after: string, engine = Diff) {
    const old: Range[] = []
    const current: Range[] = []
    if (before.length + after.length <= 8192) {
        const words = engine.diffWordsWithSpace(before, after, { maxEditLength: 128 })
        let left = 0
        let right = 0
        for (const word of words ?? []) {
            const size = word.value.length
            if (word.removed) old.push([left, left + size])
            if (word.added) current.push([right, right + size])
            if (!word.added) left += size
            if (!word.removed) right += size
        }
    }
    return { old, current }
}

type Tokens = ReturnType<typeof sourceLines>['lines'][number]
const textOf = (tokens: Tokens) => tokens.map((token) => token.text).join('')

// Split at word boundaries inside syntax tokens. Never interpret source as HTML.
const lineBody = (tokens: Tokens, ranges: Range[] = []) => {
    const body = document.createElement('span')
    body.className = 'diff-text'
    let offset = 0
    let index = 0
    for (const { text, style } of tokens) {
        const target = style ? document.createElement('span') : body
        if (style) {
            target.className = style
            body.append(target)
        }
        let cursor = 0
        while (cursor < text.length) {
            const range = ranges[index]
            const marked = range && offset + cursor >= range[0]
            const end = range ? Math.min(text.length, range[marked ? 1 : 0] - offset) : text.length
            const piece = text.slice(cursor, end)
            if (marked) {
                const mark = document.createElement('mark')
                mark.textContent = piece
                target.append(mark)
                if (offset + end === range[1]) index += 1
            } else target.append(piece)
            cursor = end
        }
        offset += text.length
    }
    return body
}

/**
 * Prepare one comparison. Layout changes reuse the same aligned lines and expanded gaps.
 *
 * @param container - Scrollable diff contents.
 * @param path - Filename for syntax detection.
 * @param before - Earlier version, or an empty string for a new file.
 * @param after - Later version, or an empty string for a deletion.
 * @param tokenize - Source viewer syntax highlighting.
 * @returns Line counts and the layout renderer.
 */
export function prepareDiff(
    container: HTMLElement,
    path: string,
    before: string,
    after: string,
    tokenize: typeof sourceLines
) {
    const left = before.replace(/\r(?!\n)/g, '\n')
    const right = after.replace(/\r(?!\n)/g, '\n')
    if ([left, right].some((text) => (text.match(/\n/g)?.length ?? 0) >= 50000)) {
        throw new Error('Too many lines to display this comparison.')
    }
    const { blocks, additions, deletions } = compareLines(left, right)
    const old = tokenize(path, left).lines
    const current = tokenize(path, right).lines
    const digits = Math.max(2, String(Math.max(old.length, current.length)).length)
    const number = (value: number | null) =>
        String(value === null ? '' : value + 1).padStart(digits)
    const render = (split: boolean) => {
        container.classList.toggle('split', split)
        const line = (
            oldIndex: number | null,
            newIndex: number | null,
            side: 'old' | 'new',
            ranges?: Range[]
        ) => {
            const row = document.createElement('div')
            const index = side === 'old' ? oldIndex : newIndex
            if (index === null) {
                row.className = 'diff-absent'
                return row
            }
            const added = oldIndex === null
            const removed = newIndex === null
            const lines = side === 'old' ? old : current
            row.className = 'diff-line'
            if (added) row.classList.add('addition')
            if (removed) row.classList.add('deletion')
            const gutter = document.createElement('span')
            gutter.className = 'gutter'
            gutter.textContent = split ? number(index) : `${number(oldIndex)} ${number(newIndex)}`
            const sign = document.createElement('span')
            sign.textContent = ' '
            if (added) sign.textContent = '+'
            if (removed) sign.textContent = '−'
            gutter.append(sign)
            const body = lineBody(lines[index], ranges)
            if ((added || removed) && index === lines.length - 1) body.classList.add('no-newline')
            row.append(gutter, body)
            return row
        }
        const context = (block: Block) => {
            const rows = document.createDocumentFragment()
            for (let i = 0; i < block.added; i++) {
                const a = block.oldStart + i
                const b = block.newStart + i
                if (split) rows.append(line(a, b, 'old'))
                rows.append(line(a, b, 'new'))
            }
            return rows
        }
        const view = document.createDocumentFragment()
        for (const block of blocks) {
            if (block.kind === 'fold') {
                const button = document.createElement('button')
                button.className = 'expand-lines'
                button.textContent = `↕  Show ${block.added} unchanged ${block.added === 1 ? 'line' : 'lines'}`
                button.addEventListener('click', () => {
                    block.kind = 'context'
                    button.replaceWith(context(block))
                })
                view.append(button)
            } else if (block.kind === 'context') view.append(context(block))
            else {
                const insertions = document.createDocumentFragment()
                for (let i = 0; i < Math.max(block.removed, block.added); i++) {
                    const a = i < block.removed ? block.oldStart + i : null
                    const b = i < block.added ? block.newStart + i : null
                    const ranges =
                        a !== null && b !== null
                            ? wordRanges(textOf(old[a]), textOf(current[b]))
                            : undefined
                    if (split || a !== null) view.append(line(a, null, 'old', ranges?.old))
                    if (split || b !== null)
                        (split ? view : insertions).append(line(null, b, 'new', ranges?.current))
                }
                view.append(insertions)
            }
        }
        container.replaceChildren(view)
    }
    return { additions, deletions, render }
}
