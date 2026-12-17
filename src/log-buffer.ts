const maxEntries = 1000
const maxBytes = 1024 * 1024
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
    #entries = new Array<Buffer | undefined>(maxEntries)
    #oldest = 0
    #size = 0
    #bytes = 0
    #closed = false

    /**
     * Append a timestamped entry, evicting the oldest entries until both limits hold.
     *
     * @param severity - Importance of the event.
     * @param message - Diagnostic text suitable for reviewers.
     */
    append(severity: Severity, message: string): void {
        if (this.#closed) return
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
    }

    /** Release the retained history and ignore late callbacks after server shutdown. */
    close(): void {
        this.#closed = true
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
