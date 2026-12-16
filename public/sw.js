const cacheName = 'januslens-offline'
const fallback = '/offline.html'

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(cacheName).then((cache) => cache.add(fallback)))
})

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', (event) => {
    const { request } = event
    if (request.mode !== 'navigate' || request.method !== 'GET') return
    const url = new URL(request.url)
    if (url.origin !== self.location.origin || url.pathname !== '/') return

    event.respondWith(
        fetch(request, { cache: 'no-store', signal: AbortSignal.timeout?.(8000) }).catch(() =>
            caches.match(fallback, { cacheName })
        )
    )
})
