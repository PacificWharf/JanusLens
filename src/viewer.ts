/// <reference lib="dom" />
import type { parseCommitFiles, parseHistory, parseStatus } from './git-status.ts'
import type { DirectoryEntry } from './directory.ts'
import type { describeRepository } from './repository.ts'
import type { Checkpoint, Target, Versions } from './review.ts'
import type { Notice } from './live.ts'
import type { Config } from './config.ts'

type Repository = ReturnType<typeof describeRepository> & { id: string }
type Status = ReturnType<typeof parseStatus> & Repository
type FileChange = Status['files'][number]
type Commit = ReturnType<typeof parseHistory>[number]
type HistoryRange = { base: string | null; target: string; explicit: boolean; paths: string[] }
const states = ['staged', 'unstaged', 'untracked', 'conflicted'] as const

/**
 * Prefer a known available root, keeping unavailable entries accessible when all are missing.
 *
 * @param entries - Current configured repositories in display order.
 * @param preferred - Active or locally remembered repository ID.
 * @returns The initial selection, or undefined for an empty list.
 */
export function chooseRepository(entries: Repository[], preferred: string | null) {
    const saved = entries.find((entry) => entry.id === preferred)
    if (saved?.available) return saved
    return entries.find((entry) => entry.available) ?? saved ?? entries[0]
}

/**
 * Count a mixed file once in each applicable state. The overall total is the file count.
 *
 * @param files - Git status entries for one working tree.
 * @returns Counts for the four status labels.
 */
export function countChanges(files: FileChange[]) {
    const counts = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }
    for (const file of files) {
        for (const state of states) {
            if (file[state]) counts[state] += 1
        }
    }
    return counts
}

/**
 * Pair each state with its own change so a second edit never masks an earlier staged one.
 *
 * @param file - One entry from the status response.
 * @returns Labels in index, working tree and special-state order.
 */
export function fileChanges(file: FileChange) {
    return states
        .filter((state) => file[state])
        .map((state) => {
            const value = file[state]
            if (typeof value === 'string') return { state, change: value }
            return { state, change: file.untracked ? 'new file' : 'unmerged' }
        })
}

const element = (id: string) => document.getElementById(id)!
const capitalize = (value: string) => value[0].toUpperCase() + value.slice(1)
const label = (className: string, text: string) => {
    const span = document.createElement('span')
    span.className = className
    span.textContent = text
    return span
}

const renderFile = (file: FileChange | string) => {
    const path = typeof file === 'string' ? file : file.path
    const template = element('row') as HTMLTemplateElement
    const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement
    const button = row.querySelector('button')!
    button.dataset.file = path
    const filename = row.querySelector('.filename')!
    const split = path.lastIndexOf('/') + 1
    filename.querySelector('.directory')!.textContent = path.slice(0, split)
    filename.querySelector('bdi')!.textContent = path.slice(split)
    if (typeof file === 'string') {
        row.className = 'personal'
        button.append(label('note', 'Review'))
        return row
    }
    if (file.originalPath) filename.after(label('original', `from ${file.originalPath}`))
    if (file.unchangedMove) button.dataset.unchangedMove = 'true'

    for (const { state, change } of fileChanges(file)) {
        const pair = document.createElement('span')
        pair.className = 'pair'
        const action = label(
            'change',
            file.unchangedMove ? 'Move only' : capitalize(change.replace('-', ' '))
        )
        action.dataset.change = change
        pair.append(action, label(`state ${state}`, capitalize(state)))
        button.append(pair)
    }
    return row
}

const commitDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const renderCommit = (
    commit: Commit,
    open: (commit: Commit, button: HTMLButtonElement) => void
) => {
    const { subject, hash, author, date } = commit
    const row = document.createElement('li')
    const button = document.createElement('button')
    button.value = hash
    button.setAttribute('aria-controls', 'commit-details')
    button.addEventListener('click', () => open(commit, button))
    const meta = label('commit-meta', '')
    const id = label('commit-hash', hash.slice(0, 9))
    id.title = hash
    const name = label('commit-author', author || 'Unknown author')
    name.title = name.textContent
    const time = document.createElement('time')
    time.dateTime = date
    const timestamp = new Date(date)
    if (Number.isFinite(timestamp.getTime())) {
        time.textContent = commitDate.format(timestamp)
        time.title = timestamp.toLocaleString()
    }
    meta.append(id, name, time)
    button.append(label('commit-subject', subject || '(No subject)'), meta)
    row.append(button)
    return row
}

const renderCommitFile = (file: ReturnType<typeof parseCommitFiles>[number]) => {
    const { path, originalPath, change, additions, deletions } = file
    const row = document.createElement('li')
    const button = document.createElement('button')
    button.className = 'change-row'
    button.value = path
    const name = label('commit-path', path)
    if (originalPath) name.append(label('original', `from ${originalPath}`))
    const action = label('change', capitalize(change.replace('-', ' ')))
    action.dataset.change = change
    const stats = label('pair', '')
    stats.append(action)
    if (additions !== null && deletions !== null) {
        const counts = label('line-counts', '')
        counts.append(label('plus', `+${additions}`), label('minus', `−${deletions}`))
        stats.append(counts)
    }
    button.append(name, stats)
    row.append(button)
    return row
}

const historyError = (error: unknown) =>
    error instanceof Error && !(error instanceof TypeError)
        ? error.message
        : 'Check the server connection.'

const getJSON = async (
    url: string,
    signal?: AbortSignal,
    received?: (response: Response) => void
) => {
    const response = await fetch(url, { signal })
    const data = await response.json().catch((error) => {
        if (error instanceof SyntaxError) return null
        throw error
    })
    if (!signal?.aborted) received?.(response)
    if (!data) throw new Error(`Invalid server response (HTTP ${response.status}).`)
    if (!response.ok)
        throw Object.assign(new Error(data.error || `Request failed (${response.status}).`), {
            status: response.status,
            missing: response.status === 404 && data.missing === true
        })
    return data
}

/**
 * Decorate direct children using the existing status response. Only deletions can
 * introduce paths missing on disk, including their former parent directories.
 *
 * @param folder - Repository-relative directory, or the empty root.
 * @param entries - One level of filesystem entries.
 * @param files - Current repository changes.
 * @returns Directories first, with independent change labels for each file.
 */
export function treeEntries(folder: string, entries: DirectoryEntry[], files: FileChange[]) {
    const prefix = folder ? `${folder}/` : ''
    const children = new Map(
        entries.map((entry) => [
            entry.name,
            {
                ...entry,
                path: prefix + entry.name,
                missing: false,
                changed: false,
                changes: [] as FileChange[]
            }
        ])
    )
    for (const file of files) {
        if (file.originalPath?.startsWith(prefix)) {
            const old = children.get(file.originalPath.slice(prefix.length).split('/')[0])
            if (old?.directory) old.changed = true
        }
        if (file.path.startsWith(prefix)) {
            const [name, rest] = file.path.slice(prefix.length).split('/', 2)
            const directory = rest !== undefined
            if (
                !children.has(name) &&
                name &&
                name.toLowerCase() !== '.git' &&
                (file.staged === 'deleted' || file.unstaged === 'deleted')
            ) {
                children.set(name, {
                    name,
                    path: prefix + name,
                    directory,
                    ignored: false,
                    link: false,
                    missing: true,
                    changed: true,
                    changes: []
                })
            }
            const child = children.get(name)
            if (child) {
                child.changed = true
                if (!directory) child.changes.push(file)
            }
        }
    }
    return [...children.values()].sort(
        (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'en')
    )
}

const readPreference = (key: string) => {
    try {
        return localStorage.getItem(`januslens.${key}`)
    } catch {
        return null
    }
}

const savePreference = (key: string, value: string) => {
    try {
        localStorage.setItem(`januslens.${key}`, value)
    } catch {
        // Navigation still works when browser storage is unavailable.
    }
}

const expandedFolders = (id: string) => {
    try {
        const paths = JSON.parse(readPreference(`expanded.${id}`) ?? '[]')
        if (Array.isArray(paths)) return new Set(paths.filter((path) => typeof path === 'string'))
    } catch {
        // A malformed preference can be replaced on the next folder toggle.
    }
    return new Set<string>()
}

const isRaster = (path: string) => /\.(?:png|jpe?g|gif|webp)$/i.test(path)

const fileIcon = (path: string) => {
    const type =
        /\.(tsx?|jsx?|css|html|svg|json|md|py|sh|ya?ml)$/i.exec(path)?.[1].toLowerCase() ??
        (isRaster(path) ? 'img' : 'file')
    const glyphs: Record<string, string> = {
        file: '',
        json: '{}',
        html: '<>',
        yaml: 'YML',
        sh: '$_'
    }
    const icon = label('file-type', glyphs[type] ?? type.toUpperCase())
    icon.dataset.type = type
    icon.setAttribute('aria-hidden', 'true')
    return icon
}

const codes: Record<string, string> = {
    modified: 'M',
    added: 'A',
    deleted: 'D',
    renamed: 'R',
    'new file': 'U',
    unmerged: '!',
    copied: 'A',
    'type-changed': 'M'
}

const treeButton = (entry: ReturnType<typeof treeEntries>[number]) => {
    const button = document.createElement('button')
    button.className = 'entry'
    const name = label('entry-name', entry.name)
    const details = [entry.path]
    if (entry.directory) {
        button.append(label('arrow', ''), label('folder', ''), name)
        if (entry.changed) {
            button.append(label('indicator', ''))
            details.push('Contains changes')
        }
    } else {
        button.dataset.file = entry.path
        button.append(entry.link ? label('link', '↗') : fileIcon(entry.name), name)
        const changes = entry.changes.flatMap(fileChanges)
        if (changes.length) {
            const markers = label('markers', '')
            for (const { state, change } of changes) {
                const code = codes[change]
                name.dataset.code = code
                const badge = label('badge', code)
                badge.dataset.code = code
                const description = `${capitalize(state)} ${change}`
                badge.setAttribute('aria-label', description)
                if (state === 'staged' || changes.length > 1)
                    markers.append(label('stage', capitalize(state)))
                markers.append(badge)
                details.push(description)
            }
            button.append(markers)
        }
    }
    if (entry.ignored && !entry.changed) {
        button.classList.add('ignored')
        button.append(label('badge', 'I'))
        details.push('Ignored')
    }
    button.title = details.join(' · ')
    return button
}

// Keep navigation separate from selection so exploring the list never reloads the document.
const setupPicker = (trigger: HTMLButtonElement) => {
    const list = trigger.popoverTargetElement as HTMLElement
    let prefix = ''
    let typedAt = 0
    const choices = () => [
        ...list.querySelectorAll<HTMLButtonElement>('button:not([hidden]):enabled')
    ]
    const position = () => {
        const box = trigger.getBoundingClientRect()
        const width = trigger.id === 'comparison' ? Math.min(innerWidth - 16, 304) : box.width
        const below = innerHeight - box.bottom
        const above = below < 240 && box.top > below
        list.style.width = `${width}px`
        list.style.left = `${Math.min(box.left, innerWidth - width - 8)}px`
        list.style.top = above ? 'auto' : `${box.bottom + 6}px`
        list.style.bottom = above ? `${innerHeight - box.top + 6}px` : 'auto'
        list.style.maxHeight = `${Math.min(420, (above ? box.top : below) - 14)}px`
    }
    const focusChoice = () => {
        const items = choices()
        const current = items.find((item) => item.value === trigger.value) ?? items[0]
        current?.focus()
    }
    const select = (value: string) => {
        trigger.value = value
        const name = trigger.querySelector('span')!
        name.textContent = ''
        for (const item of list.querySelectorAll('button')) {
            const selected = item.value === value
            item.setAttribute('aria-selected', String(selected))
            if (selected) name.textContent = item.querySelector('strong')!.textContent
        }
        if (!list.matches(':popover-open')) return
        if (!value) list.hidePopover()
        else focusChoice()
    }
    list.addEventListener('beforetoggle', (event) => {
        prefix = ''
        if (event.newState === 'open') position()
    })
    list.addEventListener('toggle', () => {
        if (list.matches(':popover-open') && !list.contains(document.activeElement)) focusChoice()
    })
    window.addEventListener('resize', () => {
        if (!list.matches(':popover-open')) return
        position()
        list.querySelector(':focus')?.scrollIntoView({ block: 'nearest' })
    })
    trigger.closest('dialog')?.addEventListener('scroll', () => {
        if (list.matches(':popover-open')) position()
    })
    trigger.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            list.showPopover({ source: trigger })
            focusChoice()
        }
    })
    list.addEventListener('keydown', (event) => {
        if (event.key === 'Tab') {
            list.hidePopover()
            trigger.focus()
            return
        }
        const items = choices()
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        let next: HTMLButtonElement | undefined
        if (event.key === 'Home') next = items[0]
        else if (event.key === 'End') next = items.at(-1)
        else if (event.key === 'ArrowDown') next = items[index + 1] ?? items[0]
        else if (event.key === 'ArrowUp') next = items.at(index - 1)
        else if (
            event.key.length === 1 &&
            event.key !== ' ' &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey
        ) {
            const letter = event.key.toLowerCase()
            prefix = event.timeStamp - typedAt < 750 ? prefix + letter : letter
            typedAt = event.timeStamp
            next = items.find((item) =>
                item.querySelector('strong')!.textContent.toLowerCase().startsWith(prefix)
            )
        } else return
        event.preventDefault()
        next?.focus()
    })
    list.addEventListener('click', (event) => {
        const row = (event.target as Element).closest('button')
        if (!row || row.disabled || row.hidden) return
        list.hidePopover()
        trigger.focus({ preventScroll: true })
        if (trigger.value === row.value) return
        select(row.value)
        trigger.dispatchEvent(new Event('change'))
    })
    return select
}

const setupSidebar = (onOpen: () => void) => {
    const sidebar = element('sidebar')
    const toggle = element('toggle')
    const handle = element('resize')
    const narrow = matchMedia('(max-width: 47.99rem)')
    let desktopOpen = readPreference('sidebar') !== 'closed'
    let width = Number(readPreference('width')) || 360

    const resize = (pixels: number) => {
        width = Math.round(Math.max(288, Math.min(pixels, window.innerWidth * 0.6)))
        sidebar.style.setProperty('--width', `${width}px`)
        handle.setAttribute('aria-valuenow', String(width))
        handle.setAttribute('aria-valuemin', '288')
        handle.setAttribute('aria-valuemax', String(Math.floor(window.innerWidth * 0.6)))
    }
    const show = (open: boolean) => {
        const modal = open && narrow.matches
        document.body.classList.toggle('open', open)
        sidebar.inert = !open
        document.querySelector('header')!.inert = modal
        document.querySelector('main')!.inert = modal
        toggle.setAttribute('aria-expanded', String(open))
        toggle.title = open ? 'Collapse sidebar' : 'Open sidebar'
        toggle.setAttribute('aria-label', toggle.title)
        if (open) onOpen()
        if (modal) element('close').focus({ preventScroll: true })
    }
    const toggleSidebar = () => {
        const open = sidebar.inert
        if (!narrow.matches) {
            desktopOpen = open
            savePreference('sidebar', open ? 'open' : 'closed')
        }
        show(open)
        if (!open) toggle.focus({ preventScroll: true })
    }
    for (const id of ['toggle', 'close', 'backdrop', 'browse']) {
        element(id).addEventListener('click', toggleSidebar)
    }
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && narrow.matches && !sidebar.inert) toggleSidebar()
    })
    handle.addEventListener('pointerdown', (event) => handle.setPointerCapture(event.pointerId))
    handle.addEventListener('pointermove', (event) => {
        if (handle.hasPointerCapture(event.pointerId)) resize(event.clientX)
    })
    handle.addEventListener('lostpointercapture', () => savePreference('width', String(width)))
    handle.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            resize(width + (event.key === 'ArrowRight' ? 20 : -20))
            savePreference('width', String(width))
        }
    })
    const layout = () => {
        if (!narrow.matches) resize(width)
        show(!narrow.matches && desktopOpen)
    }
    narrow.addEventListener('change', layout)
    layout()
    return () => {
        if (narrow.matches && !sidebar.inert) {
            show(false)
            element('breadcrumb').focus({ preventScroll: true })
        }
    }
}

const setupSettings = async () => {
    const { formatUptime } = await import('./uptime.js')
    const settings = element('settings') as HTMLDialogElement
    const info = element('server-info') as HTMLDialogElement
    const trigger = element('open-server-info')
    const indicator = element('restart-indicator')
    const version = element('server-version')
    const error = element('server-error')
    let request: AbortController | undefined

    const uptime = element('server-uptime')
    let uptimeTimer: number
    const showUptime = (seconds: number) => {
        window.clearInterval(uptimeTimer)
        if (!Number.isSafeInteger(seconds) || seconds < 0) {
            uptime.textContent = '—'
            return
        }
        uptime.textContent = formatUptime(seconds)
        const received = performance.now()
        uptimeTimer = window.setInterval(() => {
            if (!info.open || element('server-connection').dataset.state !== 'Connected') {
                window.clearInterval(uptimeTimer)
                return
            }
            // Delayed ticks should catch up without accumulating timer drift.
            const elapsed = Math.round((performance.now() - received) / 1000)
            uptime.textContent = formatUptime(seconds + elapsed)
        }, 1000)
    }
    info.addEventListener('close', () => {
        if (!info.open) window.clearInterval(uptimeTimer)
    })

    const listenerValues = (listener?: Omit<Config, 'tracked'> | null) => {
        if (typeof listener?.secure !== 'boolean') return { secure: '—', host: '—', port: '—' }
        return {
            secure: listener.secure ? 'HTTPS' : 'HTTP',
            host: listener.host,
            port: String(listener.port)
        }
    }
    const refreshServer = async () => {
        if (!settings.open) return
        request?.abort()
        request = new AbortController()
        const { signal } = request
        // Only the restart indicator needs updating while the details are closed.
        const [status, saved] = await Promise.all([
            getJSON('/api/status', signal).catch(() => null),
            info.open ? getJSON('/api/config', signal).catch(() => null) : null
        ])
        if (signal.aborted || !settings.open) return
        const pending = Array.isArray(status?.pendingRestart) ? status.pendingRestart : null
        indicator.hidden = !pending?.length
        if (typeof status?.version === 'string') version.textContent = `v${status.version}`
        if (!info.open) return

        element('info-version').textContent = version.textContent
        showUptime(status?.uptime)
        element('server-count').textContent = Array.isArray(saved?.tracked)
            ? String(saved.tracked.length)
            : '—'
        const active = listenerValues(status?.listener)
        const configured = listenerValues(saved)
        for (const key of ['secure', 'host', 'port'] as const) {
            element(`active-${key}`).textContent = active[key]
            const value = element(`saved-${key}`)
            value.textContent = configured[key]
            value.classList.toggle('pending', !!saved && !!pending?.includes(key))
        }
        element('server-override').hidden = !status?.insecureOverride
        element('restart-needed').hidden = indicator.hidden
        error.textContent = ''
        if (!status?.listener)
            error.textContent = 'Server status unavailable. Reopen this dialog to retry.'
        else if (!saved || !pending)
            error.textContent = 'Saved settings unavailable. Check the configuration on the host.'
        error.hidden = !error.textContent
        element('server-loading').hidden = true
        element('server-details').hidden = false
    }
    element('gear').addEventListener('click', () => {
        settings.showModal()
        indicator.hidden = true
        void refreshServer()
    })
    trigger.addEventListener('click', () => {
        element('info-version').textContent = version.textContent
        element('server-loading').hidden = false
        element('server-details').hidden = true
        trigger.focus({ preventScroll: true })
        info.showModal()
        void refreshServer()
    })
    for (const dialog of [settings, info]) {
        element(`close-${dialog.id}`).addEventListener('click', () => dialog.close())
        dialog.addEventListener('click', (event) => {
            if (event.target === dialog) dialog.close()
        })
    }
    return { settings, refreshServer }
}

const startViewer = async () => {
    const { renderSource, copySource, highlightFence, sourceLines } = await import('./source.js')
    const { isMarkdown, renderMarkdown } = await import('./markdown.js')
    const { prepareDiff } = await import('./diff.js')
    const { connect } = await import('./live.js')
    const { checkpoints, saveCheckpoint, clearCheckpoint, incorporated, reviewState } =
        await import('./review.js')
    const picker = element('repositories') as HTMLButtonElement
    const selectRepository = setupPicker(picker)
    const refresh = element('refresh') as HTMLButtonElement
    const { settings, refreshServer } = await setupSettings()
    const newer = element('new-changes')
    const liveError = element('live-error')
    let entries: Repository[] = []
    let preferred = readPreference('repository')
    let active: AbortController | undefined
    const sidebar = element('sidebar')
    const tree = element('tree')
    const ignored = element('ignored') as HTMLInputElement
    ignored.checked = readPreference('ignored') !== 'false'
    let repoId = ''
    let statusFiles: FileChange[] = []
    let expanded = new Set<string>()
    let selection = ''
    let historical: HistoryRange | undefined
    let fileRequest: AbortController | undefined
    let original = ''
    let sourceId = ''
    let restoreTree = 0
    const pane = element('source')
    const code = element('code')
    const article = element('markdown')
    const image = element('image')
    let raster = false
    let svg = false
    let renderSvg = true
    const modes = element('markdown-modes')
    const diff = element('diff')
    const diffBar = element('diff-bar')
    const historyRange = element('history-range')
    const commitFiles = element('commit-files')
    const comparison = element('comparison') as HTMLButtonElement
    const selectComparison = setupPicker(comparison)
    selectComparison('working')
    const diffCounts = element('diff-counts')
    const splitButton = element('split')
    let comparing = false
    const reviews = new Map<string, Checkpoint>()
    const working = new Map<string, string | null | undefined>()
    const hideReviewed = element('hide-reviewed') as HTMLInputElement
    hideReviewed.checked = readPreference('hideReviewed') === 'true'
    const moveFilter = element('move-filter')
    const hideMoves = element('hide-moves') as HTMLInputElement
    hideMoves.checked = readPreference('hideMoves') === 'true'
    const mark = element('mark-reviewed') as HTMLButtonElement
    const clear = element('clear-checkpoint') as HTMLButtonElement
    const fileNavigation = element('file-navigation')
    const previousFile = element('previous-file') as HTMLButtonElement
    const nextFile = element('next-file') as HTMLButtonElement
    const updateNavigation = () => {
        if (historical) {
            // The sidebar may already be showing a different comparison.
            const { paths } = historical
            const index = paths.indexOf(selection)
            previousFile.value = paths[index - 1] ?? ''
            nextFile.value = index < 0 ? '' : (paths[index + 1] ?? '')
        } else {
            // A review can hide the current row. Keep its position and skip hidden destinations.
            const row = element('files').querySelector('[aria-current="true"]')?.parentElement
            const adjacent = (direction: 'previousElementSibling' | 'nextElementSibling') => {
                let sibling = row?.[direction]
                while (sibling?.hasAttribute('hidden')) sibling = sibling[direction]
                return sibling?.querySelector('button')?.dataset.file ?? ''
            }
            previousFile.value = adjacent('previousElementSibling')
            nextFile.value = adjacent('nextElementSibling')
        }
        previousFile.disabled = !previousFile.value
        nextFile.disabled = !nextFile.value
        fileNavigation.hidden = previousFile.disabled && nextFile.disabled
    }
    let currentHead: string | null | undefined
    let target: Target | undefined
    let displayed:
        { url: string; tag: string | null; status: number; baseline?: string | null } | undefined
    const remember = (response: Response) => {
        displayed = {
            url: response.url,
            tag: response.headers.get('etag'),
            status: response.status,
            baseline: reviews.get(selection)?.contentId
        }
    }
    let storageAvailable = false
    let saving: Promise<void> | undefined
    let loadingFile = false
    let retryFile: (() => Promise<void>) | undefined
    const stateOf = (path: string) => reviewState(reviews.get(path), working.get(path))
    const storageError = (text: string) => {
        element('storage-error').textContent = text
        element('storage-error').hidden = !text
    }
    const versions = async (
        path: string,
        includeHead: boolean,
        signal?: AbortSignal
    ): Promise<Versions> => {
        const query = new URLSearchParams({ path })
        if (includeHead) query.set('head', '1')
        const data = await getJSON(`/api/repositories/${repoId}/versions?${query}`, signal).catch(
            () => null
        )
        return data?.path === path ? data : {}
    }
    const verifyReviews = async (signal: AbortSignal, changed?: Set<string>) => {
        const head = currentHead
        await saving
        if (signal.aborted) return
        const saved = changed
            ? [...reviews.values()].filter((item) => changed.has(item.path))
            : await checkpoints(repoId)
        if (signal.aborted) return
        if (!changed) storageAvailable = true
        // Bound simultaneous requests even when many files have been reviewed.
        for (let index = 0; index < saved.length && !signal.aborted; index += 6) {
            await Promise.all(
                saved.slice(index, index + 6).map(async (checkpoint) => {
                    const { path } = checkpoint
                    const previous = reviews.get(path)
                    const current = await versions(
                        path,
                        !changed && !!head && head !== checkpoint.head,
                        signal
                    )
                    if (signal.aborted || reviews.get(path) !== previous) return
                    if (current.head === head && incorporated(checkpoint, current)) {
                        try {
                            await clearCheckpoint(checkpoint)
                            if (!signal.aborted && reviews.get(path) === previous) {
                                reviews.delete(path)
                                working.delete(path)
                            }
                            return
                        } catch {
                            if (signal.aborted) return
                            storageError(
                                'Could not remove a committed checkpoint. Refresh to retry.'
                            )
                        }
                    }
                    reviews.set(path, checkpoint)
                    working.set(path, current.working)
                })
            )
        }
    }
    const decorate = (button: HTMLElement) => {
        const path = button.dataset.file!
        const state = stateOf(path)
        const marker =
            button.querySelector<HTMLElement>('.review-symbol') ?? label('review-symbol', '')
        marker.textContent = {
            Unreviewed: '○',
            Reviewed: '✓',
            'Changed since review': '↻',
            'Unable to verify': '?'
        }[state]
        marker.dataset.review = state
        marker.title = state
        marker.setAttribute('aria-label', state)
        marker.hidden = !storageAvailable
        if (!marker.parentElement) (button.querySelector('.file') ?? button).append(marker)
        if (button.classList.contains('change-row'))
            button.parentElement!.hidden =
                (hideReviewed.checked && state === 'Reviewed') ||
                (hideMoves.checked && button.dataset.unchangedMove === 'true')
    }
    const updateSidebar = () => {
        const list = element('files')
        const scroll = list.scrollTop
        // Checkpoint-only rows are rebuilt here. Keep the current one as a hidden
        // navigation anchor if marking it reviewed just removed it from the list.
        const currentReview = list.querySelector<HTMLElement>('.personal [aria-current="true"]')
            ?.dataset.file
        list.querySelectorAll('.personal').forEach((row) => row.remove())
        // A differing commit can leave a clean Git tree with work still to review.
        const gitPaths = new Set(statusFiles.map((file) => file.path))
        for (const path of reviews.keys()) {
            if (
                !gitPaths.has(path) &&
                (stateOf(path) !== 'Reviewed' ||
                    working.get(path) === null ||
                    (hideReviewed.checked && currentReview === path))
            ) {
                const row = renderFile(path)
                row.querySelector('button')!.setAttribute(
                    'aria-current',
                    String(!historical && selection === path)
                )
                list.append(row)
            }
        }
        sidebar.querySelectorAll<HTMLElement>('[data-file]').forEach(decorate)
        if (list.querySelector('li') && !list.querySelector('li:not([hidden])'))
            list.append(
                label(
                    'personal note',
                    !moveFilter.hidden && hideMoves.checked
                        ? 'All changes hidden by filters.'
                        : 'All changed files reviewed.'
                )
            )
        else if (!list.children.length) list.append(label('personal note', 'Working tree clean'))
        list.scrollTop = scroll
        updateNavigation()
    }
    hideReviewed.addEventListener('change', () => {
        savePreference('hideReviewed', String(hideReviewed.checked))
        updateSidebar()
    })
    hideMoves.addEventListener('change', () => {
        savePreference('hideMoves', String(hideMoves.checked))
        updateSidebar()
    })
    const updateReview = () => {
        if (historical) {
            mark.disabled = true
            clear.disabled = true
            return
        }
        const saved = reviews.get(selection)
        const status = element('review-status')
        const state = stateOf(selection)
        status.textContent = storageAvailable ? state : 'Review unavailable'
        status.dataset.review = storageAvailable ? state : 'Unable to verify'
        status.title = status.textContent
        if (saved) {
            const date = new Date(saved.timestamp)
            const time = document.createElement('time')
            time.dateTime = date.toISOString()
            time.title = date.toLocaleString()
            status.title += ` · ${time.title}`
            time.textContent = date.toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit'
            })
            status.append(time)
        }
        element('review-detail').textContent = status.title
        const option = element('checkpoint-option') as HTMLButtonElement
        if (!saved && document.activeElement === option) {
            option.parentElement!.hidePopover()
            comparison.focus({ preventScroll: true })
        }
        option.hidden = !saved && !(comparing && comparison.value === 'checkpoint')
        option.disabled = !saved
        clear.hidden = !saved
        clear.disabled = !!saving
        mark.title =
            comparing && comparison.value === 'staged'
                ? 'Review the displayed staged version'
                : 'Review the displayed version'
        mark.disabled =
            !!saving || !target || !storageAvailable || saved?.contentId === target.contentId
    }
    let split = false
    let wide = false
    let drawDiff: ((sideBySide: boolean) => void) | undefined
    const layoutDiff = () => {
        splitButton.hidden = !wide || !drawDiff
        splitButton.setAttribute('aria-pressed', String(split && wide))
        drawDiff?.(split && wide)
    }
    splitButton.addEventListener('click', () => {
        split = !split
        layoutDiff()
    })
    const options = element('viewer-options')
    const more = element('more')
    options.addEventListener('beforetoggle', () => {
        options.style.top = `${more.getBoundingClientRect().bottom + 2}px`
    })
    new ResizeObserver(([entry]) => {
        // Keep the same controls and handlers when they move into the overflow menu.
        const inline = entry.contentRect.width >= 780
        if (more.hidden !== inline) {
            more.hidden = inline
            options.popover = inline ? null : 'auto'
        }
        const enoughSpace = entry.contentRect.width >= 840
        if (wide !== enoughSpace) {
            wide = enoughSpace
            layoutDiff()
        }
    }).observe(document.querySelector('main')!)
    let rendered = readPreference('markdown') !== 'source'
    const copy = element('copy') as HTMLButtonElement
    const smaller = element('smaller') as HTMLButtonElement
    const larger = element('larger') as HTMLButtonElement
    const wrap = element('wrap')
    const narrow = matchMedia('(max-width: 47.99rem)')
    let wrapPreference = readPreference('wrap')
    let fontSize = Number(readPreference('fontSize')) || 14
    const settingsWrap = element('settings-wrap') as HTMLInputElement
    const settingsSmaller = element('settings-smaller') as HTMLButtonElement
    const settingsLarger = element('settings-larger') as HTMLButtonElement
    const controls = () => {
        const enabled = wrapPreference === null ? narrow.matches : wrapPreference === 'true'
        pane.classList.toggle('wrapped', enabled)
        wrap.setAttribute('aria-pressed', String(enabled))
        settingsWrap.checked = enabled
        fontSize = Math.max(8, Math.min(24, Math.round(fontSize)))
        smaller.disabled = fontSize === 8
        larger.disabled = fontSize === 24
        settingsSmaller.disabled = smaller.disabled
        settingsLarger.disabled = larger.disabled
        element('settings-size').textContent = String(fontSize)
        element('font-size').textContent = String(fontSize)
        code.style.fontSize = `${fontSize}px`
        diff.style.fontSize = code.style.fontSize
    }
    controls()
    narrow.addEventListener('change', controls)
    const setWrap = (enabled: boolean) => {
        wrapPreference = String(enabled)
        savePreference('wrap', wrapPreference)
        controls()
    }
    settingsWrap.addEventListener('change', () => setWrap(settingsWrap.checked))
    wrap.addEventListener('click', () => setWrap(!pane.classList.contains('wrapped')))
    const adjustSize = (delta: number) => {
        fontSize += delta
        controls()
        savePreference('fontSize', String(fontSize))
    }
    smaller.addEventListener('click', () => adjustSize(-1))
    larger.addEventListener('click', () => adjustSize(1))
    settingsSmaller.addEventListener('click', () => adjustSize(-1))
    settingsLarger.addEventListener('click', () => adjustSize(1))
    let feedbackTimer: number
    copy.addEventListener('click', async () => {
        const request = fileRequest
        const success = await copySource(original)
        if (request !== fileRequest) return
        if (options.matches(':popover-open')) options.hidePopover()
        const feedback = element('feedback')
        feedback.textContent = success ? 'Copied' : 'Copy failed. Select the text to copy it.'
        window.clearTimeout(feedbackTimer)
        feedbackTimer = window.setTimeout(() => {
            feedback.textContent = ''
        }, 2500)
    })

    const fileMessage = (text: string) => {
        element('file-message').textContent = text
        element('file-message').hidden = !text
        pane.hidden = !!text
    }

    const showControls = () => {
        const showingDiff = comparing || !!historical
        const preview = !showingDiff && !modes.hidden && (raster || (svg ? renderSvg : rendered))
        element('raw').hidden = preview || showingDiff
        article.hidden = !preview || raster || svg
        image.hidden = !preview || !(raster || svg)
        diff.hidden = !showingDiff
        diffBar.hidden = !showingDiff
        copy.hidden = showingDiff || raster
        element('view-source').hidden = raster
        element('view-diff').setAttribute('aria-pressed', String(comparing))
        element('view-rendered').setAttribute('aria-pressed', String(preview))
        element('view-source').setAttribute('aria-pressed', String(!preview && !comparing))
        element('language').hidden = !modes.hidden || showingDiff
        element('font-controls').hidden = preview
        wrap.hidden = preview
    }
    // Decode only the selected bytes as an image. Never insert repository SVG into the DOM.
    const displayImage = (blob: Blob, snapshot?: Target) => {
        const picture = new Image()
        picture.alt = selection
        image.replaceChildren(picture)
        fileMessage('Loading image…')
        const reader = new FileReader()
        const failed = () => {
            if (image.contains(picture) && !image.hidden)
                fileMessage(
                    svg
                        ? 'Cannot display this SVG. Switch to Source to read it.'
                        : 'Cannot display this image.'
                )
        }
        reader.onerror = failed
        picture.onerror = failed
        reader.onload = () => {
            if (image.contains(picture)) picture.src = String(reader.result)
        }
        picture.onload = () => {
            if (!image.contains(picture) || image.hidden) return
            fileMessage('')
            target = snapshot
            updateReview()
        }
        reader.readAsDataURL(blob)
    }
    const displayFile = (position?: ScrollToOptions) => {
        target = undefined
        updateReview()
        if (!original.length) {
            fileMessage('This file is empty.')
        } else if (!image.hidden) {
            displayImage(new Blob([original], { type: 'image/svg+xml' }), {
                content: original,
                contentId: sourceId
            })
            return
        } else if (!article.hidden && !article.hasChildNodes()) {
            try {
                article.append(
                    renderMarkdown(original, selection, repoId, openFile, highlightFence)
                )
            } catch {
                fileMessage('Cannot render this document. Switch to Source to read it.')
                return
            }
        } else if (article.hidden && !code.hasChildNodes()) {
            if ((original.match(/\r\n?|\n/g)?.length ?? 0) >= 50000) {
                fileMessage('Too many lines to display. You can still copy the entire file.')
                return
            }
            element('language').textContent = renderSource(code, selection, original)
        }
        target = { content: original, contentId: sourceId }
        updateReview()
        if (original.length) fileMessage('')
        pane.scrollTo(position ?? { top: 0, left: 0 })
    }
    const displayDiff = (
        path: string,
        before: string | null,
        after: Target,
        position?: ScrollToOptions
    ) => {
        const result = prepareDiff(diff, path, before ?? '', after.content ?? '', sourceLines)
        diffCounts.append(
            label('plus', `+${result.additions}`),
            label('minus', `−${result.deletions}`)
        )
        if (!result.additions && !result.deletions) {
            let summary = 'Only line endings changed.'
            if (before === null) summary = 'Empty file added.'
            if (after.content === null) summary = 'Empty file deleted.'
            if (before === after.content) summary = 'No changes since review.'
            fileMessage(summary)
        } else {
            drawDiff = result.render
            layoutDiff()
            fileMessage('')
            pane.scrollTo(position ?? { top: 0, left: 0 })
        }
        if (!historical) target = after
    }
    const trail = element('breadcrumb')
    let followName = true
    const revealName = () => {
        if (followName) trail.scrollLeft = trail.scrollWidth
    }
    new ResizeObserver(revealName).observe(trail)
    trail.addEventListener('scroll', () => {
        followName = trail.scrollWidth - trail.clientWidth - trail.scrollLeft <= 1
    })
    const breadcrumb = (path: string, previous?: string) => {
        const from = previous ? `${previous} → ` : ''
        const parents = path.split('/')
        element('file-name').textContent = parents.pop() || 'Select a file'
        element('file-path').replaceChildren(
            from,
            ...parents.flatMap((name) => [name, label('path-divider', '/')])
        )
        trail.title = from + path
        followName = true
        requestAnimationFrame(revealName)
    }
    const loadDiff = async (path: string, signal: AbortSignal, position?: ScrollToOptions) => {
        // A checkpoint lookup may have received source before requesting this Git diff.
        displayed = undefined
        fileMessage('Comparing versions…')
        const mode = historical ? 'history' : comparison.value
        const query = new URLSearchParams({ path })
        if (!historical) query.set('mode', mode)
        else if (historical.explicit && historical.base) query.set('base', historical.base)
        const endpoint = historical
            ? `history/${encodeURIComponent(historical.target)}/diff`
            : 'diff'
        const data = await getJSON(
            `/api/repositories/${encodeURIComponent(repoId)}/${endpoint}?${query}`,
            signal,
            remember
        )
        if (signal.aborted) return
        if (
            data.path !== path ||
            data.mode !== mode ||
            (historical && (data.target !== historical.target || data.base !== historical.base))
        )
            throw new Error('Unexpected comparison response.')
        if (data.originalPath) breadcrumb(path, data.originalPath)
        const status = element('file-status')
        if (historical && data.change) {
            const action = label('change', capitalize(data.change.replace('-', ' ')))
            action.dataset.change = data.change
            status.replaceChildren(action)
        } else if (!status.hasChildNodes()) {
            if (data.state === 'ignored') status.textContent = 'Ignored'
            else if (data.state === 'unchanged') status.textContent = 'Unchanged'
        }
        if (data.state !== 'text') {
            if (
                !historical &&
                data.state === 'metadata' &&
                typeof data.after === 'string' &&
                typeof data.contentId === 'string'
            ) {
                target = { content: data.after, contentId: data.contentId }
                if (mode !== 'staged' && reviews.has(path)) working.set(path, target.contentId)
            }
            const messages: Record<string, string> = {
                unchanged: 'No changes in this comparison.',
                metadata: data.modeChanged
                    ? 'File mode changed. Contents are identical.'
                    : 'Renamed without content changes.',
                binary: 'Binary or non-UTF-8 contents differ.',
                ignored: 'Git ignores this untracked file. Open Source to read it.',
                conflict:
                    'Merge conflict. The index has unresolved entries. Open Source to inspect the working file.',
                unsupported: 'Only regular files can be compared.'
            }
            fileMessage(messages[data.state] ?? 'Comparison unavailable.')
            return
        }
        if (
            ![data.before, data.after].every((value) => value === null || typeof value === 'string')
        ) {
            throw new Error('Unexpected file versions.')
        }
        if (!historical && data.mode !== 'staged' && reviews.has(path))
            working.set(path, data.contentId)
        displayDiff(path, data.before, { content: data.after, contentId: data.contentId }, position)
    }

    const showFileStatus = (path: string) => {
        const status = element('file-status')
        const changes = statusFiles.filter((file) => file.path === path).flatMap(fileChanges)
        status.replaceChildren(
            ...changes.map(({ state, change }) => {
                const special = state === 'untracked' || state === 'conflicted'
                const badge = label(
                    `state ${state}`,
                    special
                        ? capitalize(state)
                        : `${capitalize(state)} · ${capitalize(change.replace('-', ' '))}`
                )
                badge.title = badge.textContent!
                badge.dataset.summary = special
                    ? capitalize(state)
                    : `${capitalize(state)} ${codes[change]}`
                badge.dataset.short = special
                    ? codes[change]
                    : `${state === 'staged' ? 'S' : 'W'}·${codes[change]}`
                return badge
            })
        )
        return changes
    }
    const loadFile = async (path: string, position?: ScrollToOptions, opening = false) => {
        retryFile = undefined
        loadingFile = true
        fileRequest?.abort()
        fileRequest = new AbortController()
        const { signal } = fileRequest
        const saved = historical ? undefined : reviews.get(path)
        if (!historical && comparison.value === 'checkpoint' && !saved) selectComparison('working')
        newer.hidden = true
        displayed = undefined
        target = undefined
        updateReview()
        original = ''
        copy.disabled = true
        element('feedback').textContent = ''
        element('language').textContent = ''
        code.replaceChildren()
        article.replaceChildren()
        image.replaceChildren()
        raster = isRaster(path)
        svg = /\.svg$/i.test(path)
        if (!historical && opening && (raster || svg)) {
            comparing = false
            renderSvg = true
        }
        modes.hidden = !raster && !svg && !isMarkdown(path)
        drawDiff = undefined
        diff.replaceChildren()
        diffCounts.replaceChildren()
        splitButton.hidden = true
        breadcrumb(path)
        showControls()
        const status = element('file-status')
        fileMessage('Loading file…')
        try {
            if (historical) {
                status.replaceChildren()
                await loadDiff(path, signal, position)
                return
            }
            const changes = showFileStatus(path)
            if (raster && !comparing) {
                const response = await fetch(
                    `/api/repositories/${encodeURIComponent(repoId)}/image?path=${encodeURIComponent(path)}`,
                    { signal }
                )
                if (signal.aborted) return
                if (!response.ok) {
                    remember(response)
                    const data = await response.json()
                    throw new Error(data.error || 'Image unavailable.')
                }
                const bytes = await response.blob()
                if (signal.aborted) return
                remember(response)
                displayImage(bytes)
                return
            }
            const prefer = opening && !!saved
            if (comparing && comparison.value !== 'checkpoint' && !prefer) {
                await loadDiff(path, signal, position)
                return
            }
            const data = await getJSON(
                `/api/repositories/${encodeURIComponent(repoId)}/file?path=${encodeURIComponent(path)}`,
                signal,
                remember
            ).catch((error) => {
                if (saved && !signal.aborted) working.set(path, error.missing ? null : undefined)
                if (saved && error.missing && (prefer || comparing))
                    return { path, content: null, contentId: null }
                throw error
            })
            if (signal.aborted) return
            if (data.path !== path || (data.content !== null && typeof data.content !== 'string'))
                throw new Error('Unexpected file response.')
            if (saved) {
                working.set(path, data.contentId)
                if (prefer && (data.content !== saved.content || data.content === null)) {
                    comparing = true
                    selectComparison('checkpoint')
                    showControls()
                }
                if (comparing && comparison.value !== 'checkpoint') {
                    await loadDiff(path, signal, position)
                    return
                }
            }
            if (!changes.length) {
                let state = data.ignored ? 'Ignored' : 'Unchanged'
                if (data.content === null) state = 'Missing'
                if (data.ignored === null || element('revision').hidden)
                    state = 'Status unavailable'
                status.textContent = state
            }
            if (comparing && saved) {
                displayDiff(
                    path,
                    saved.content,
                    { content: data.content, contentId: data.contentId },
                    position
                )
                return
            }
            original = data.content
            sourceId = data.contentId
            copy.disabled = false
            displayFile(position)
        } catch (error) {
            if (signal.aborted) return
            // Fetch rejects with TypeError on network failure. Keep server and rendering errors.
            if (error instanceof TypeError && !displayed) {
                retryFile = () => loadFile(path, position, opening)
                fileMessage('Server unavailable. This file will load when JanusLens reconnects.')
            } else {
                fileMessage(error instanceof Error ? error.message : 'Unable to load this file.')
            }
        } finally {
            if (!signal.aborted) {
                loadingFile = false
                updateReview()
                if (saved) updateSidebar()
                void flushUpdates()
            }
        }
    }

    const switchView = (preview: boolean) => {
        if (svg) renderSvg = preview
        else if (!modes.hidden && !raster) {
            rendered = preview
            savePreference('markdown', preview ? 'rendered' : 'source')
        }
        if (comparing) {
            comparing = false
            loadFile(selection)
        } else {
            showControls()
            if (!copy.disabled) displayFile()
        }
    }
    element('view-rendered').addEventListener('click', () => switchView(true))
    element('view-source').addEventListener('click', () => switchView(false))
    element('view-diff').addEventListener('click', () => {
        if (comparing) return
        comparing = true
        loadFile(selection)
    })
    comparison.addEventListener('change', () => loadFile(selection))

    const changeReview = (remove: boolean) => {
        if (options.matches(':popover-open')) options.hidePopover()
        const path = selection
        const repository = repoId
        const snapshot = target
        const previous = reviews.get(path)
        const { signal } = active!
        const baseline = currentHead
        if (historical || saving || !storageAvailable) return
        storageError('')
        const change = async () => {
            if (remove && previous) {
                await clearCheckpoint(previous)
                if (signal.aborted) return
                reviews.delete(path)
                working.delete(path)
                if (!historical && path === selection) {
                    selectComparison('working')
                    if (comparing || !target) loadFile(path)
                }
            } else if (snapshot) {
                // Only the displayed target supplies content. Newer disk bytes can
                // change the status but cannot become the accepted version.
                const timestamp = Date.now()
                const current = await versions(path, !!baseline)
                const checkpoint: Checkpoint = {
                    ...snapshot,
                    repository,
                    path,
                    timestamp,
                    head: current.head ?? baseline,
                    baseline: baseline === null ? null : current.committed
                }
                await saveCheckpoint(checkpoint)
                if (signal.aborted) return
                reviews.set(path, checkpoint)
                working.set(path, current.working)
            }
            updateSidebar()
        }
        saving = change()
            .catch(() => {
                storageError(
                    remove
                        ? 'Could not clear checkpoint. Refresh and retry.'
                        : 'Checkpoint not saved. Check browser storage permissions and free space.'
                )
            })
            .finally(() => {
                saving = undefined
                updateReview()
                void flushUpdates()
            })
        updateReview()
    }
    mark.addEventListener('click', () => changeReview(false))
    clear.addEventListener('click', () => changeReview(true))

    const heading = document.querySelector('header h1') as HTMLElement
    const headerBranch = element('header-branch')
    const updateTitle = (path = '') => {
        const filename = path.slice(path.lastIndexOf('/') + 1)
        document.title = [filename, element('name').textContent, 'JanusLens']
            .filter(Boolean)
            .join(' — ')
    }
    const showHistoryRange = (range?: HistoryRange) => {
        historical = range
        const tools = element('tools')
        tools.classList.toggle('historical', !!range)
        comparison.hidden = !!range
        historyRange.hidden = !range
        if (range) {
            // Use the space normally occupied by working-file modes and checkpoint actions.
            fileNavigation.after(diffBar)
            const base = range.base ?? 'Empty tree'
            element('history-base').textContent = range.base?.slice(0, 9) ?? base
            element('history-target').textContent = range.target.slice(0, 9)
            historyRange.title = `Commit diff from ${base} to ${range.target}`
            historyRange.setAttribute('aria-label', historyRange.title)
        } else if (tools.contains(diffBar)) tools.after(diffBar)
    }
    const select = (path: string, position?: ScrollToOptions, opening = true) => {
        document.body.classList.toggle('reading', !!path)
        element('file-message').hidden = true
        pane.hidden = true
        selection = path
        updateTitle(path)
        const icon = element('file-icon')
        icon.replaceChildren()
        if (path) {
            icon.append(fileIcon(path))
            loadFile(path, position, opening)
        } else breadcrumb('')
        for (const button of sidebar.querySelectorAll<HTMLElement>('[data-file]')) {
            button.setAttribute('aria-current', String(!historical && button.dataset.file === path))
        }
        updateNavigation()
        for (const button of commitFiles.querySelectorAll('button')) {
            const selected =
                historical?.target === button.dataset.commit &&
                (historical?.base ?? '') === button.dataset.base &&
                button.value === path
            button.setAttribute('aria-current', String(selected))
        }
    }

    const folderToggle = (
        button: HTMLButtonElement,
        entry: ReturnType<typeof treeEntries>[number],
        retained = false
    ) => {
        const reveal = (open: boolean) => {
            button.setAttribute('aria-expanded', String(open))
            if (open) {
                const nested = document.createElement('ul')
                button.after(nested)
                populate(nested, entry.path, entry.missing)
            } else button.nextElementSibling?.remove()
        }
        button.addEventListener('click', () => {
            restoreTree = 0
            const open = button.getAttribute('aria-expanded') !== 'true'
            if (open) expanded.add(entry.path)
            else expanded.delete(entry.path)
            savePreference(`expanded.${repoId}`, JSON.stringify([...expanded]))
            reveal(open)
        })
        if (!retained) reveal(expanded.has(entry.path) && !button.parentElement!.hidden)
    }
    /**
     * Load one open folder. Detached loading markers identify collapsed or replaced branches.
     *
     * @param list - Visible list for this directory.
     * @param folder - Relative directory path.
     * @param missing - Whether only deleted paths remain at this level.
     * @param live - Retain open subtrees during background updates.
     */
    async function populate(list: HTMLElement, folder: string, missing = false, live = false) {
        const { signal } = active!
        const loading = label('note loading', 'Loading…')
        list.dataset.folder = folder
        if (!live) list.replaceChildren(loading)
        try {
            const data: { entries: DirectoryEntry[]; ignoreAvailable: boolean } = missing
                ? await Promise.resolve({ entries: [], ignoreAvailable: true })
                : await getJSON(
                      `/api/repositories/${encodeURIComponent(repoId)}/tree?path=${encodeURIComponent(folder)}`,
                      signal
                  )
            if (signal.aborted || !list.isConnected || (!live && !loading.isConnected)) return
            const children = treeEntries(folder, data.entries, statusFiles)
            const scroll = tree.scrollTop
            const folders = new Map<string, HTMLElement>()
            if (live) {
                for (const item of list.querySelectorAll<HTMLElement>(
                    ':scope > li[data-directory]'
                ))
                    folders.set(item.dataset.directory!, item)
            }
            const rows = document.createDocumentFragment()
            if (!data.ignoreAvailable) rows.append(label('note', 'Git ignore status unavailable.'))
            for (const entry of children) {
                const old = entry.directory ? folders.get(entry.path) : undefined
                const item = old ?? document.createElement('li')
                const button = treeButton(entry)
                item.hidden = !ignored.checked && entry.ignored && !entry.changed
                rows.append(item)
                if (entry.directory && old && old.dataset.missing === String(entry.missing)) {
                    const expandedState = old.firstElementChild!.getAttribute('aria-expanded')!
                    old.firstElementChild!.replaceWith(button)
                    button.setAttribute('aria-expanded', expandedState)
                    folderToggle(button, entry, true)
                } else if (entry.directory) {
                    item.dataset.directory = entry.path
                    item.dataset.missing = String(entry.missing)
                    item.replaceChildren(button)
                    folderToggle(button, entry)
                } else {
                    item.replaceChildren(button)
                    button.setAttribute(
                        'aria-current',
                        String(!historical && entry.path === selection)
                    )
                    decorate(button)
                }
            }
            if (!rows.childElementCount) rows.append(label('note', 'Empty directory'))
            list.replaceChildren(rows)
            if (live) tree.scrollTop = scroll
        } catch {
            if (!signal.aborted && loading.isConnected)
                list.replaceChildren(label('note', 'Cannot list this directory. Try refreshing.'))
        } finally {
            // Expanded folders above the viewport can move the scroll anchor as they load.
            if (!signal.aborted && restoreTree && !tree.querySelector('.loading')) {
                tree.scrollTop = restoreTree
                restoreTree = 0
            }
        }
    }
    const historyPanel = element('history')
    const historyList = element('history-list')
    const commits = element('commits')
    const historyMessage = element('history-message')
    const moreCommits = element('history-more') as HTMLButtonElement
    const commitDetails = element('commit-details')
    const backToHistory = element('history-back')
    const compareCommits = element('compare-commits')
    const cancelCompare = element('cancel-compare')
    const swapCommits = element('swap-commits')
    const commitPair = element('commit-pair')
    const pickPrompt = element('pick-prompt')
    const commitSummary = element('commit-summary')
    const retryCommit = element('commit-retry')
    let commitRequest: AbortController | undefined
    let historyScroll = 0
    let selectedRow: HTMLButtonElement | undefined
    const loadCommitFiles = async ({ hash, parents }: Commit, from?: Commit) => {
        commitRequest?.abort()
        commitRequest = new AbortController()
        const { signal } = commitRequest
        commitFiles.replaceChildren()
        retryCommit.hidden = true
        commitSummary.textContent = 'Loading changed files…'
        try {
            const query = from ? `?base=${encodeURIComponent(from.hash)}` : ''
            const url = `/api/repositories/${encodeURIComponent(repoId)}/history/${encodeURIComponent(hash)}/files${query}`
            const data = await getJSON(url, signal)
            if (signal.aborted) return
            const base = from?.hash ?? parents[0] ?? null
            if (
                data.hash !== hash ||
                (from ? data.base : data.parent) !== base ||
                !Array.isArray(data.files)
            )
                throw new Error('Unexpected changed files response.')
            if (!from) {
                const parent = parents.length > 1 ? 'First parent' : 'Parent'
                element('commit-base').textContent = base
                    ? `${parent} · ${base.slice(0, 9)}`
                    : 'Root commit'
            }
            const rows = document.createDocumentFragment()
            const range: HistoryRange = { base, target: hash, explicit: !!from, paths: [] }
            for (const file of data.files) {
                const row = renderCommitFile(file)
                range.paths.push(file.path)
                const button = row.querySelector('button')!
                button.dataset.commit = hash
                button.dataset.base = base ?? ''
                button.setAttribute(
                    'aria-current',
                    String(
                        historical?.target === hash &&
                            historical.base === base &&
                            selection === file.path
                    )
                )
                button.addEventListener('click', () => openFile(button.value, range))
                rows.append(row)
            }
            commitFiles.replaceChildren(rows)
            const count = data.files.length
            commitSummary.textContent = count
                ? `${count} changed ${count === 1 ? 'file' : 'files'}`
                : 'No files changed.'
        } catch (error) {
            if (signal.aborted) return
            commitSummary.textContent = `Could not load changed files. ${historyError(error)}`
            retryCommit.hidden = false
        }
    }
    const closeCommit = () => {
        commitRequest?.abort()
        retryCommit.onclick = null
        swapCommits.onclick = null
        commitFiles.replaceChildren()
        commitDetails.hidden = true
        historyList.hidden = false
    }
    const returnToHistory = () => {
        closeCommit()
        historyPanel.scrollTop = historyScroll
        const focusTarget = selectedRow ?? element('history-mode')
        focusTarget.focus({ preventScroll: true })
        selectedRow = undefined
    }
    backToHistory.addEventListener('click', returnToHistory)

    let picking: { side: 'base' | 'target'; other?: Commit } | undefined
    const pickCommit = (choice?: typeof picking) => {
        picking = choice
        compareCommits.hidden = !!choice
        cancelCompare.hidden = !choice
        pickPrompt.replaceChildren()
        if (choice) {
            pickPrompt.append(`Choose ${choice.side} commit`)
            if (choice.other) {
                const fixed = choice.side === 'base' ? 'Target' : 'Base'
                pickPrompt.append(
                    label('commit-hash', `${fixed} · ${choice.other.hash.slice(0, 9)}`)
                )
            }
        }
        for (const row of commits.querySelectorAll('button'))
            row.classList.toggle('pinned', row.value === choice?.other?.hash)
    }
    compareCommits.addEventListener('click', () => {
        pickCommit({ side: 'base' })
        cancelCompare.focus({ preventScroll: true })
    })
    cancelCompare.addEventListener('click', () => {
        pickCommit()
        compareCommits.focus({ preventScroll: true })
    })
    const showPair = (base: Commit, targetCommit: Commit) => {
        const endpoint = (side: 'base' | 'target', commit: Commit, other: Commit) => {
            const button = element(`compare-${side}`)
            button.title = `Change ${side} commit · ${commit.hash}`
            button.replaceChildren(
                label('role', capitalize(side)),
                label('commit-hash', commit.hash.slice(0, 9)),
                label('commit-subject', commit.subject || '(No subject)'),
                label('arrow', '')
            )
            button.onclick = () => {
                returnToHistory()
                pickCommit({ side, other })
            }
        }
        endpoint('base', base, targetCommit)
        endpoint('target', targetCommit, base)
        swapCommits.onclick = () => showPair(targetCommit, base)
        retryCommit.onclick = () => loadCommitFiles(targetCommit, base)
        historyPanel.scrollTop = 0
        void loadCommitFiles(targetCommit, base)
    }
    const openCommit = (commit: Commit, button: HTMLButtonElement) => {
        if (picking && !picking.other) {
            pickCommit({ side: 'target', other: commit })
            return
        }
        selectedRow = button
        historyScroll = historyPanel.scrollTop
        historyList.hidden = true
        commitDetails.hidden = false
        commitPair.hidden = !picking
        swapCommits.hidden = !picking
        element('commit-info').hidden = !!picking
        historyPanel.scrollTop = 0
        backToHistory.focus({ preventScroll: true })
        if (picking?.other) {
            const { side, other } = picking
            pickCommit()
            if (side === 'base') showPair(commit, other)
            else showPair(other, commit)
            return
        }
        const message = commit.message.trimEnd() || '(No message)'
        const title = message.split('\n', 1)[0]
        element('commit-message').replaceChildren(
            label('commit-title', title),
            message.slice(title.length)
        )
        const date = new Date(commit.date).toLocaleString()
        element('commit-author').textContent = `${commit.author || 'Unknown author'} · ${date}`
        element('commit-id').textContent = commit.hash
        element('commit-base').textContent = ''
        retryCommit.onclick = () => loadCommitFiles(commit)
        void loadCommitFiles(commit)
    }
    let historyRequest: AbortController | undefined
    let cursor: string | null = null
    const resetHistory = (keepDetails = false) => {
        historyRequest?.abort()
        historyRequest = undefined
        cursor = null
        commits.replaceChildren()
        pickCommit()
        selectedRow = undefined
        historyScroll = 0
        if (!keepDetails) closeCommit()
        if (commitDetails.hidden) historyPanel.scrollTop = 0
        moreCommits.hidden = true
        historyMessage.textContent = ''
    }
    const loadHistory = async () => {
        if (!repoId || refresh.disabled || sidebar.inert || historyPanel.hidden) return
        historyRequest?.abort()
        historyRequest = new AbortController()
        const { signal } = historyRequest
        const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
        moreCommits.hidden = true
        historyMessage.textContent = 'Loading commits…'
        try {
            const page = await getJSON(
                `/api/repositories/${encodeURIComponent(repoId)}/history${query}`,
                signal
            )
            if (signal.aborted) return
            if (
                !Array.isArray(page.commits) ||
                (page.nextCursor !== null && typeof page.nextCursor !== 'string')
            )
                throw new Error('Unexpected history response.')
            commits.append(
                ...page.commits.map((commit: Commit) => renderCommit(commit, openCommit))
            )
            cursor = page.nextCursor
            historyMessage.textContent = commits.childElementCount ? '' : 'No commits yet.'
            moreCommits.textContent = 'Load more commits'
            moreCommits.hidden = !cursor
        } catch (error) {
            if (signal.aborted) return
            if (cursor && (error as { status?: number }).status === 409) {
                // The tip moved between pages. Never append a different history.
                resetHistory(true)
                void loadHistory()
                return
            }
            historyMessage.textContent = `Could not load commits. ${historyError(error)}`
            moreCommits.textContent = 'Retry'
            moreCommits.hidden = false
            historyRequest = undefined
        }
    }
    moreCommits.addEventListener('click', loadHistory)
    const ensureSidebar = () => {
        if (!repoId || refresh.disabled || sidebar.inert) return
        if (!element('explorer').hidden && !tree.hasChildNodes()) populate(tree, '')
        if (!historyPanel.hidden && !historyRequest) void loadHistory()
    }
    const closeDrawer = setupSidebar(ensureSidebar)
    /**
     * Keep document links and sidebar selections in the same workspace.
     *
     * @param path - Repository-relative file to open.
     * @param range - Pinned commit comparison, independent of the saved working file.
     * @param opening - Allow the destination's default preview or checkpoint to take precedence.
     */
    function openFile(path: string, range?: HistoryRange, opening = true) {
        showHistoryRange(range)
        select(path, undefined, opening)
        if (!range) savePreference(`selected.${repoId}`, path)
        closeDrawer()
    }
    const step = (button: HTMLButtonElement) => openFile(button.value, historical, !comparing)
    previousFile.addEventListener('click', () => step(previousFile))
    nextFile.addEventListener('click', () => step(nextFile))
    sidebar.addEventListener('click', (event) => {
        const path = (event.target as HTMLElement).closest<HTMLElement>('[data-file]')?.dataset.file
        if (path) openFile(path)
    })
    const panels = ['explorer', 'changes', 'history']
    const switchMode = (mode: string) => {
        for (const panel of panels) {
            element(panel).hidden = panel !== mode
            element(`${panel}-mode`).setAttribute('aria-pressed', String(panel === mode))
        }
        ensureSidebar()
    }
    for (const mode of panels) {
        element(`${mode}-mode`).addEventListener('click', () => {
            savePreference('mode', mode)
            switchMode(mode)
        })
    }
    const savedMode = readPreference('mode') ?? ''
    switchMode(panels.includes(savedMode) ? savedMode : 'explorer')
    ignored.addEventListener('change', () => {
        savePreference('ignored', String(ignored.checked))
        for (const row of tree.querySelectorAll<HTMLElement>('.ignored')) {
            row.parentElement!.hidden = !ignored.checked
        }
    })

    const message = (text: string, hint = '') => {
        element('notice').textContent = text
        element('hint').textContent = hint
        element('message').hidden = !text
    }

    const showStatus = (status: Status, replaceFiles = true) => {
        const { head, branch, files } = status
        statusFiles = files
        const branchName = branch ?? 'Detached HEAD'
        headerBranch.textContent = status.unborn ? `${branchName} · No commits yet` : branchName
        headerBranch.title = headerBranch.textContent
        element('branch').textContent = branchName
        element('sidebar-branch').textContent = branchName
        element('sidebar-branch').title = branchName
        element('head').textContent = head ? head.slice(0, 9) : 'No commits yet'
        element('head').title = head ?? ''
        element('revision').hidden = false
        element('updated').textContent = `Updated ${new Date().toLocaleTimeString()}`
        if (!replaceFiles) return
        moveFilter.hidden = !files.some((file) => file.unchangedMove)
        element('total').textContent = String(files.length)
        element('count').textContent = String(files.length)
        const counts = countChanges(files)
        element('counts').replaceChildren(
            ...states
                .filter((state) => counts[state])
                .map((state) => label(`state ${state}`, `${counts[state]} ${capitalize(state)}`))
        )
        const rows = document.createDocumentFragment()
        for (const file of files) {
            const row = renderFile(file)
            row.querySelector('button')!.setAttribute(
                'aria-current',
                String(!historical && file.path === selection)
            )
            rows.append(row)
        }
        if (!files.length) element('counts').append(label('state staged', 'Working tree clean'))
        const scroll = element('files').scrollTop
        element('files').replaceChildren(rows)
        updateSidebar()
        element('files').scrollTop = scroll
        element('overview').hidden = false
        message('')
    }

    let pending: Notice | undefined
    let updating = false
    const subscribe = connect([element('connection'), element('server-connection')], (notice) => {
        if (notice.type !== 'repository') void refreshServer()
        // One follow-up refresh covers all events received during an in-flight request.
        pending = pending ? { type: 'reconnect' } : notice
        void flushUpdates()
    })
    const showRepositories = (list: Repository[]) => {
        // A refresh should keep the active root visible even if it just went offline.
        const current = list.find(({ id }) => id === picker.value)
        entries = list
        element('repository-options').replaceChildren(
            ...entries.map(({ name, id, path, available }) => {
                const row = document.createElement('button')
                row.setAttribute('role', 'option')
                row.tabIndex = -1
                row.value = id
                const title = document.createElement('strong')
                title.textContent = name
                const detail = document.createElement('small')
                detail.textContent = available ? path : `Unavailable · ${path}`
                row.append(title, detail)
                return row
            })
        )
        selectRepository(current?.id ?? chooseRepository(entries, preferred)?.id ?? '')
    }
    const load = async (reloadList: boolean) => {
        const previous = repoId
        const reviewedTarget = target && reviews.get(selection)?.contentId === target.contentId
        const scroll = { tree: tree.scrollTop, files: element('files').scrollTop }
        const position = { top: pane.scrollTop, left: pane.scrollLeft }
        active?.abort()
        fileRequest?.abort()
        retryFile = undefined
        loadingFile = false
        target = undefined
        mark.disabled = true
        clear.disabled = true
        newer.hidden = true
        liveError.hidden = true
        displayed = undefined
        original = ''
        code.replaceChildren()
        article.replaceChildren()
        image.replaceChildren()
        drawDiff = undefined
        diff.replaceChildren()
        pane.hidden = true
        element('file-message').hidden = true
        active = new AbortController()
        const { signal } = active
        refresh.disabled = true
        repoId = ''
        statusFiles = []
        moveFilter.hidden = true
        currentHead = undefined
        storageAvailable = false
        reviews.clear()
        working.clear()
        storageError('')
        tree.replaceChildren()
        resetHistory()
        historyMessage.textContent = 'Loading repository…'
        element('files').replaceChildren()
        element('total').textContent = ''
        element('selection').hidden = true
        element('overview').hidden = true
        element('revision').hidden = true
        element('context').hidden = true
        headerBranch.textContent = ''
        element('sidebar-branch').textContent = ''
        element('updated').textContent = ''
        message(reloadList ? 'Loading repositories…' : 'Reading Git status…')
        try {
            if (reloadList) {
                const list: Repository[] = await getJSON('/api/repositories', signal)
                if (signal.aborted) return
                if (!Array.isArray(list)) throw new Error('Unexpected repository list.')
                showRepositories(list)
            }
            const selected = entries.find(({ id }) => id === picker.value)
            heading.textContent = selected?.name ?? 'JanusLens'
            heading.title = selected?.name ?? ''
            if (!selected?.available || selected.id !== previous) updateTitle()
            element('repository').hidden = !selected
            element('no-repository').hidden = !!selected
            if (!selected) {
                message(
                    'No tracked repositories',
                    'Run januslens track in a Git working tree, then refresh.'
                )
                return
            }
            const { name, path, id, available } = selected
            element('sidebar-name').textContent = name
            element('sidebar-name').title = path
            element('context').hidden = false
            element('path').textContent = path
            preferred = id
            savePreference('repository', id)
            if (!available) {
                message(
                    'Repository unavailable',
                    'Check the saved path and permissions, then refresh.'
                )
                return
            }
            repoId = id
            subscribe(repoId)
            if (id !== previous) expanded = expandedFolders(id)
            message('Reading Git status…')
            let status: Status
            try {
                status = await getJSON(`/api/repositories/${encodeURIComponent(id)}/status`, signal)
                if (signal.aborted) return
                if (status.id !== id || !Array.isArray(status.files)) {
                    throw new Error('Unexpected repository status.')
                }
                currentHead = status.head
            } finally {
                await verifyReviews(signal).catch(() => {
                    if (!signal.aborted)
                        storageError(
                            'Cannot read IndexedDB. Allow browser storage and refresh to use checkpoints.'
                        )
                })
            }
            if (signal.aborted) return
            showStatus(status)
        } catch (error) {
            if (signal.aborted) return
            const detail = error instanceof Error ? error.message : 'Check the server connection.'
            message('Could not load repository data', `${detail} Try refreshing.`)
        } finally {
            if (!signal.aborted) {
                refresh.disabled = false
                if (!repoId) subscribe(null)
                if (repoId) {
                    const same = previous === repoId
                    restoreTree = same ? scroll.tree : 0
                    element('files').scrollTop = same ? scroll.files : 0
                    element('selection').hidden = false
                    if (same) select(selection, position, reviewedTarget && !comparing)
                    else {
                        showHistoryRange()
                        select(readPreference(`selected.${repoId}`) ?? '')
                    }
                    historyMessage.textContent = ''
                    ensureSidebar()
                } else document.body.classList.remove('reading')
                if (!element('message').hidden) {
                    const notice = element('notice').textContent
                    if (!repoId) {
                        tree.append(label('note', notice))
                        historyMessage.textContent = notice
                    }
                    element('files').append(label('note', notice))
                }
                void flushUpdates()
            }
        }
    }

    // Recheck the displayed response without replacing any of its text or DOM.
    const checkDocument = async (signal: AbortSignal) => {
        const view = displayed
        if (!view) return
        const gitDiff = comparing && comparison.value !== 'checkpoint'
        let changed: boolean | undefined
        if (!gitDiff && target) {
            const shown = target.contentId
            const current = reviews.has(selection)
                ? working.get(selection)
                : (await versions(selection, false, signal)).working
            if (current !== undefined)
                changed =
                    current !== shown ||
                    (comparing && view.baseline !== reviews.get(selection)?.contentId)
        }
        // Also check error transitions, such as a file growing past the viewer limit.
        if (changed === undefined) {
            // Express supplies the same ETag for HEAD and GET, covering both diff sides.
            const response = await fetch(view.url, { method: 'HEAD', signal })
            if (response.status >= 500) throw new Error('Cannot check this comparison.')
            changed = response.status !== view.status || response.headers.get('etag') !== view.tag
        }
        if (!signal.aborted && view === displayed) newer.hidden = !changed
    }

    const liveUpdate = async (notice: Notice, signal: AbortSignal) => {
        if (notice.type !== 'repository') {
            const list: Repository[] = await getJSON('/api/repositories', signal)
            if (signal.aborted) return
            if (!Array.isArray(list)) throw new Error('Unexpected repository list.')
            const selected = list.find((entry) => entry.id === repoId)
            if (!selected) {
                await load(true)
                return
            }
            if (JSON.stringify(entries) !== JSON.stringify(list)) showRepositories(list)
            if (!selected.available) throw new Error('Repository unavailable.')
            subscribe(repoId)
        } else if (notice.id !== repoId) return

        const status: Status = await getJSON(`/api/repositories/${repoId}/status`, signal)
        if (signal.aborted) return
        if (status.id !== repoId || !Array.isArray(status.files))
            throw new Error('Unexpected repository status.')
        const paths = notice.type === 'repository' ? notice.paths : null
        const all = !paths || paths.some((path) => path.split('/').at(-1) === '.gitignore')
        const touched = new Set(paths)
        const tipChanged = status.head !== currentHead
        currentHead = status.head
        if (tipChanged) resetHistory(true)
        if (tipChanged || notice.type === 'reconnect') ensureSidebar()
        // Git metadata can change decorations without a working-tree event.
        const previous = new Map(statusFiles.map((file) => [JSON.stringify(file), file]))
        const edited = status.files
            .filter((file) => !previous.delete(JSON.stringify(file)))
            .concat([...previous.values()])
        const changedPaths = new Set(
            edited.flatMap((file) =>
                file.originalPath ? [file.path, file.originalPath] : [file.path]
            )
        )
        for (const path of changedPaths) touched.add(path)
        const reviewPaths = all || tipChanged ? undefined : touched
        await verifyReviews(signal, reviewPaths).catch(() => {
            if (!signal.aborted)
                storageError('Cannot verify checkpoints. Check browser storage and refresh.')
        })
        if (signal.aborted) return
        const replaceFiles = edited.length > 0 || !!element('revision').hidden
        showStatus(status, replaceFiles)
        if (!replaceFiles) updateSidebar()
        updateReview()
        if (!historical && changedPaths.has(selection) && !showFileStatus(selection).length)
            element('file-status').textContent = 'Unchanged'
        const folders = new Set<string>()
        for (const path of touched) {
            const parts = path.split('/')
            do {
                parts.pop()
                folders.add(parts.join('/'))
            } while (parts.length && changedPaths.has(path))
        }
        const updates: Promise<void>[] = []
        if (tree.hasChildNodes()) {
            for (const list of [tree, ...tree.querySelectorAll<HTMLElement>('ul[data-folder]')]) {
                const folder = list.dataset.folder ?? ''
                if (all || folders.has(folder))
                    updates.push(
                        populate(list, folder, list.parentElement?.dataset.missing === 'true', true)
                    )
            }
        }
        if (
            selection &&
            !historical &&
            (all ||
                touched.has(selection) ||
                tipChanged ||
                (notice.type === 'repository' && notice.git && comparing))
        )
            updates.push(checkDocument(signal))
        await Promise.all(updates)
        if (!signal.aborted) liveError.hidden = true
    }

    /** Serialize notifications with manual loads and checkpoint writes. */
    async function flushUpdates() {
        if (!pending || updating || refresh.disabled || loadingFile || saving || !active) return
        const notice = pending
        const { signal } = active
        pending = undefined
        updating = true
        try {
            await liveUpdate(notice, signal)
        } catch (error) {
            if (!signal.aborted) {
                liveError.textContent =
                    error instanceof Error ? error.message : 'Live update failed. Try Refresh.'
                liveError.hidden = false
            }
        } finally {
            updating = false
            if (!signal.aborted && notice.type === 'reconnect' && retryFile) void retryFile()
            else void flushUpdates()
        }
    }
    picker.addEventListener('change', () => {
        settings.close()
        load(false)
    })
    newer.addEventListener('click', () => load(true))
    refresh.addEventListener('click', () => {
        settings.close()
        load(true)
    })
    load(true)
}

if (typeof document !== 'undefined') {
    startViewer()
    if (location.protocol === 'https:' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js').catch((error) => window.reportError(error))
    }
}
