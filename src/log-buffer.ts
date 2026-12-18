export const maxEntries = 1000
export const maxBytes = 1024 * 1024
const repeatWindowMs = 30_000
const marker = ' [truncated]'

type Severity = 'INFO' | 'WARN' | 'ERROR'

const formatEntry = (severity: Severity, message: string) => {
    const prefix = `${new Date().toISOString()} ${severity.padEnd(5)} `
    if (Buffer.byteLength(message) + prefix.length <= maxBytes) {
        return Buffer.from(prefix + message)
    }

    // Buffer.write stops before a partial UTF-8 character. Reserve room for the marker.
    const entry = Buffer.alloc(maxBytes)
    const start = entry.write(prefix)
    const written = entry.write(message, start, maxBytes - start - marker.length)
    const end = start + written
    entry.write(marker, end)
    return entry.subarray(0, end + marker.length)
}

/** Retain one server's most recent diagnostics in a byte-limited circular buffer. */
export class LogBuffer {
    /** Forward newly retained entries to this server's live monitors. */
    onEntry?: (line: string) => void

    #entries = new Array<Buffer | undefined>(maxEntries)
    #oldest = 0
    #size = 0
    #bytes = 0
    #closed = false
    #errors = new Map<string, { repeats: number; timer: NodeJS.Timeout }>()
    #errorBytes = 0

    /**
     * Count identical errors in a fixed window starting at the first occurrence.
     *
     * @param message - Exact diagnostic text before timestamping.
     * @returns Whether this occurrence is included in a pending summary.
     */
    #suppress(message: string): boolean {
        const active = this.#errors.get(message)
        if (active) {
            active.repeats += 1
            return true
        }

        // Keep pending summaries bounded too. Report new errors directly at capacity.
        const bytes = Buffer.byteLength(message)
        if (this.#errors.size >= maxEntries || this.#errorBytes + bytes > maxBytes) return false

        const timer = setTimeout(() => {
            const count = this.#errors.get(message)!.repeats
            this.#errors.delete(message)
            this.#errorBytes -= bytes
            if (count) {
                this.append(
                    'INFO',
                    `Suppressed ${count} repeat${count === 1 ? '' : 's'} of error: ${message}`
                )
            }
        }, repeatWindowMs).unref()
        this.#errors.set(message, { repeats: 0, timer })
        this.#errorBytes += bytes
        return false
    }

    /**
     * Append a timestamped entry, summarizing identical errors after 30 seconds.
     *
     * @param severity - Importance of the event.
     * @param message - Diagnostic text suitable for reviewers.
     */
    append(severity: Severity, message: string): void {
        if (this.#closed) return
        if (severity === 'ERROR' && this.#suppress(message)) return
        const entry = formatEntry(severity, message)
        while (this.#size === maxEntries || this.#bytes + entry.length > maxBytes) {
            this.#bytes -= this.#entries[this.#oldest]!.length
            this.#entries[this.#oldest] = undefined
            this.#oldest = (this.#oldest + 1) % maxEntries
            this.#size -= 1
        }
        this.#entries[(this.#oldest + this.#size) % maxEntries] = entry
        this.#size += 1
        this.#bytes += entry.length
        this.onEntry?.(entry.toString())
    }

    /** Release the retained history and ignore late callbacks after server shutdown. */
    close(): void {
        this.#closed = true
        this.onEntry = undefined
        for (const { timer } of this.#errors.values()) clearTimeout(timer)
        this.#errors.clear()
        this.#errorBytes = 0
        this.#entries.fill(undefined)
        this.#size = 0
        this.#bytes = 0
    }

    /**
     * Read a snapshot without consuming entries.
     *
     * @param count - Number of newest entries to include. Defaults to all retained entries.
     * @returns Formatted entries in chronological order.
     */
    recent(count = this.#size): string[] {
        if (!Number.isInteger(count) || count < 0) {
            throw new RangeError('Expected a non-negative integer log count.')
        }
        const size = Math.min(count, this.#size)
        const start = this.#oldest + this.#size - size
        return Array.from({ length: size }, (_, index) =>
            this.#entries[(start + index) % maxEntries]!.toString()
        )
    }
}
