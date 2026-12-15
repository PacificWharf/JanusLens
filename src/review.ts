/// <reference lib="dom" />

export interface Target {
    content: string | null
    contentId: string | null
}

export interface Checkpoint extends Target {
    repository: string
    path: string
    timestamp: number
    head?: string | null
    baseline?: string | null
}

export interface Versions {
    working?: string | null
    head?: string
    committed?: string | null
}

/**
 * Compare verified working bytes independently of Git status. Only a confirmed
 * missing path is null. An unreadable version must never disappear under a filter.
 *
 * @param checkpoint - Latest locally reviewed version at this path.
 * @param working - Current SHA-256, null for deletion, undefined when unavailable.
 * @returns A review label or an explicit verification failure.
 */
export function reviewState(checkpoint: Checkpoint | undefined, working?: string | null) {
    if (!checkpoint) return 'Unreviewed'
    if (working === undefined) return 'Unable to verify'
    return checkpoint.contentId === working ? 'Reviewed' : 'Changed since review'
}

/**
 * Discard only a verified transition to the reviewed contents. A file that already
 * matched HEAD when marked must survive a later commit of an unrelated file.
 *
 * @param checkpoint - Reviewed version and its Git baseline.
 * @param versions - Verified file at the current tip.
 * @returns Whether a new commit made this checkpoint redundant.
 */
export function incorporated(checkpoint: Checkpoint, versions: Versions) {
    return (
        versions.head !== undefined &&
        versions.head !== checkpoint.head &&
        checkpoint.baseline !== undefined &&
        checkpoint.baseline !== checkpoint.contentId &&
        versions.committed === checkpoint.contentId
    )
}

const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('januslens', 1)
        request.onupgradeneeded = () => {
            const store = request.result.createObjectStore('checkpoints', {
                keyPath: ['repository', 'path']
            })
            store.createIndex('repository', 'repository')
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error('Checkpoint database blocked.'))
    })

// A successful request can still be rolled back, for example when storage is full.
const transact = async <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>
) => {
    const db = await open()
    try {
        return await new Promise<T>((resolve, reject) => {
            const tx = db.transaction('checkpoints', mode)
            const request = run(tx.objectStore('checkpoints'))
            tx.oncomplete = () => resolve(request.result)
            tx.onabort = () => reject(tx.error)
        })
    } finally {
        db.close()
    }
}

/**
 * Read only the active repository's latest checkpoints.
 *
 * @param repository - Stable configured root ID.
 * @returns Saved file versions for that repository.
 */
export const checkpoints = (repository: string) =>
    transact<Checkpoint[]>('readonly', (store) => store.index('repository').getAll(repository))

/**
 * Replace a single path's checkpoint atomically.
 *
 * @param checkpoint - The displayed target captured when Mark reviewed was chosen.
 * @returns A promise fulfilled after the write commits.
 */
export const saveCheckpoint = (checkpoint: Checkpoint) =>
    transact('readwrite', (store) => store.put(checkpoint))

/**
 * Clear only the version that was inspected, even if another tab has since saved a new one.
 *
 * @param checkpoint - Version selected for manual or automatic removal.
 * @returns A promise fulfilled after deletion commits.
 */
export const clearCheckpoint = (checkpoint: Checkpoint) =>
    transact('readwrite', (store) => {
        const key = [checkpoint.repository, checkpoint.path]
        const read = store.get(key)
        read.onsuccess = () => {
            const current: Checkpoint | undefined = read.result
            if (!current) return
            if (
                current.timestamp !== checkpoint.timestamp ||
                current.contentId !== checkpoint.contentId
            )
                store.transaction.abort()
            else store.delete(key)
        }
        return read
    })
