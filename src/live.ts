/// <reference lib="dom" />

export type Notice =
    | { type: 'repository'; id: string; paths: string[] | null; git: boolean }
    | { type: 'configuration' | 'reconnect' }

/**
 * Maintain a single subscription for the visible workspace. The socket only carries
 * invalidations. On recovery the caller reads fresh state over HTTP.
 *
 * @param indicators - Connection status in the header and server information dialog.
 * @param notify - Queue a workspace update.
 * @returns A function to change the current repository subscription.
 */
export function connect(indicators: HTMLElement[], notify: (notice: Notice) => void) {
    let socket: WebSocket | undefined
    let selected: string | null = null
    let retry = 500
    let timer: number
    let deadline: number
    let paused = false
    let recovering = false
    const status = (state: string) => {
        for (const indicator of indicators) {
            indicator.textContent = state
            indicator.title = state
            indicator.dataset.state = state
        }
    }
    const subscribe = (id: string | null) => {
        selected = id
        if (socket?.readyState === WebSocket.OPEN)
            socket.send(JSON.stringify({ type: 'subscribe', id }))
    }
    const disconnect = () => {
        window.clearTimeout(timer)
        window.clearTimeout(deadline)
        socket?.close()
        socket = undefined
        recovering = true
        status('Disconnected')
    }
    const reconnect = () => {
        disconnect()
        if (paused || !navigator.onLine) return
        if (retry < 10000) status('Reconnecting')
        timer = window.setTimeout(open, retry)
        retry = Math.min(10000, retry * 2)
    }
    /** Reconnect after network loss or a suspended page, ignoring obsolete sockets. */
    function open() {
        if (paused || socket || !navigator.onLine) return
        const url = new URL('/ws', location.href)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        let client: WebSocket
        try {
            client = new WebSocket(url)
        } catch {
            reconnect()
            return
        }
        socket = client
        const reset = (ms: number) => {
            window.clearTimeout(deadline)
            deadline = window.setTimeout(reconnect, ms)
        }
        reset(10000)
        client.onopen = () => {
            if (socket !== client) return
            retry = 500
            status('Connected')
            reset(45000)
            subscribe(selected)
            if (recovering || selected) notify({ type: 'reconnect' })
            recovering = false
        }
        client.onmessage = (event) => {
            if (socket !== client) return
            reset(45000)
            let data
            try {
                data = JSON.parse(event.data)
            } catch {
                return
            }
            if (data?.type === 'ping') client.send('{"type":"pong"}')
            else if (data?.type === 'configuration') notify(data)
            else if (
                data?.type === 'repository' &&
                data.id === selected &&
                (data.paths === null ||
                    (Array.isArray(data.paths) &&
                        data.paths.every((path: unknown) => typeof path === 'string')))
            )
                notify(data)
        }
        client.onclose = () => {
            if (socket === client) reconnect()
        }
    }
    const resume = () => {
        if (!paused) return
        paused = false
        status('Reconnecting')
        open()
    }
    const suspend = () => {
        paused = true
        disconnect()
    }
    window.addEventListener('offline', disconnect)
    window.addEventListener('online', open)
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) suspend()
        else resume()
    })
    open()
    return subscribe
}
