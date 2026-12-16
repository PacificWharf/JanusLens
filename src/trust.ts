import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { initializeCertificates } from './certificate-store.ts'
import { certificateHostname } from './certificates.ts'
import { certificateDirectory, readConfig } from './config.ts'
import { allowedRequest } from './monitor.ts'
import { endpoint } from './status.ts'

/**
 * Start a standalone HTTP listener for device setup without mounting the workspace.
 *
 * @param file - Initialized per-user configuration file.
 * @param port - Temporary listener port, independent of the workspace port.
 * @returns The ready listener, configured host, machine name and public CA fingerprint.
 */
export async function startTrustServer(file: string, port: number) {
    const { host } = readConfig(file).config
    await initializeCertificates(file)
    // Serialize only the parsed public certificate. Keep the download and fingerprint in
    // sync for this invocation even if another command replaces the files on disk.
    const ca = new X509Certificate(readFileSync(join(certificateDirectory(file), 'ca.crt')))
    const certificate = ca.toString()
    const fingerprint = ca.fingerprint256
    const machine = certificateHostname()
    const filename = `januslens-${machine}-ca.crt`
    const logo = readFileSync(new URL('../docs/januslens.svg', import.meta.url), 'utf8')
    const page = readFileSync(new URL('../public/trust.html', import.meta.url), 'utf8')
        .replace('{{logo}}', logo)
        .replace('{{hostname}}', machine)
        .replaceAll('{{filename}}', filename)
        // Wrap after groups of eight bytes without breaking the copied fingerprint.
        .replace('{{fingerprint}}', fingerprint.replace(/((?:[A-F0-9]{2}:){8})/g, '$1<wbr>'))

    const server = createServer((request, response) => {
        response.setHeader('Cache-Control', 'no-store')
        response.setHeader('X-Content-Type-Options', 'nosniff')
        response.setHeader(
            'Content-Security-Policy',
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
        )
        if (!allowedRequest(request, host)) return response.writeHead(403).end()
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            return response.writeHead(405, { Allow: 'GET, HEAD' }).end()
        }
        if (request.url === '/') {
            return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
        }
        if (request.url === '/ca.crt') {
            return response
                .writeHead(200, {
                    'Content-Type': 'application/x-x509-ca-cert',
                    'Content-Disposition': `attachment; filename="${filename}"`
                })
                .end(certificate)
        }
        return response.writeHead(404).end()
    })
    try {
        server.listen(port, host)
        await once(server, 'listening')
    } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw cause
        throw new Error(
            `Port already in use at ${endpoint(host, port)}. Choose another port with --port.`,
            { cause }
        )
    }
    return { server, host, machine, fingerprint }
}
