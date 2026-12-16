import { createHash, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals'
import { generateAuthority, generateServerCertificate } from '../src/certificates.ts'

const link = jest.fn(fs.linkSync)
const rename = jest.fn(fs.renameSync)
jest.unstable_mockModule('node:fs', () => ({ ...fs, linkSync: link, renameSync: rename }))
const { initializeCertificates } = await import('../src/certificate-store.ts')

let sandbox: ReturnType<typeof fs.mkdtempDisposableSync>
let file: string
let directory: string
let fixture: Record<string, string>
const path = (name: string) => join(directory, name)
const digest = (name: string) =>
    createHash('sha256')
        .update(fs.readFileSync(path(name)))
        .digest('hex')
const snapshot = () =>
    fs
        .readdirSync(directory)
        .sort()
        .map((name) => [name, digest(name)])
const seed = () => {
    fs.mkdirSync(directory)
    for (const [name, text] of Object.entries(fixture)) fs.writeFileSync(path(name), text)
}

beforeAll(async () => {
    const ca = await generateAuthority()
    const server = await generateServerCertificate(ca, 'localhost')
    fixture = {
        'ca.crt': ca.cert,
        'ca.key': ca.key,
        'server.crt': server.cert,
        'server.key': server.key
    }
})

beforeEach(() => {
    sandbox = fs.mkdtempDisposableSync(join(tmpdir(), 'januslens keys-'))
    file = join(sandbox.path, 'config.json')
    directory = join(sandbox.path, 'certificates')
    fs.writeFileSync(file, '{"host":"review.example"}')
})
afterEach(() => sandbox.remove())

test('concurrent initialization converges on one CA and server without rewriting on reuse', async () => {
    const [first, second] = await Promise.all([
        initializeCertificates(file),
        initializeCertificates(file)
    ])
    const cert = new X509Certificate(first.cert)
    const ca = new X509Certificate(fs.readFileSync(path('ca.crt')))
    expect(cert.verify(ca.publicKey)).toBe(true)
    expect(cert.checkHost('review.example')).toBe('review.example')
    expect(new X509Certificate(second.cert).fingerprint256).toBe(cert.fingerprint256)
    expect(fs.readdirSync(directory).sort()).toEqual(Object.keys(fixture))
    const before = snapshot()
    for (const name of Object.keys(fixture)) fs.utimesSync(path(name), 1000000000, 1000000000)
    fs.writeFileSync(file, '{"host":"another.example"}')
    await initializeCertificates(file)
    expect(snapshot()).toEqual(before)
    for (const name of Object.keys(fixture))
        expect(fs.statSync(path(name)).mtimeMs).toBe(1000000000000)
})

test('restricts existing directory and key permissions without changing their contents', async () => {
    seed()
    const before = snapshot()
    await initializeCertificates(file)
    expect(snapshot()).toEqual(before)
    if (process.platform === 'win32') return
    expect(fs.statSync(directory).mode % 0o1000).toBe(0o700)
    for (const key of ['ca.key', 'server.key'])
        expect(fs.statSync(path(key)).mode % 0o1000).toBe(0o600)
})

test.each([['server.key'], ['server.crt'], ['server.key', 'server.crt']])(
    'issues a new server pair when server files are missing (case %#)',
    async (...missing) => {
        seed()
        const before = snapshot()
        for (const name of missing) fs.unlinkSync(path(name))
        const pair = await initializeCertificates(file)
        const cert = new X509Certificate(pair.cert)
        expect(cert.verify(new X509Certificate(fixture['ca.crt']).publicKey)).toBe(true)
        expect(cert.checkHost('review.example')).toBe('review.example')
        expect(snapshot().slice(0, 2)).toEqual(before.slice(0, 2))
        expect(snapshot().slice(2)).not.toEqual(before.slice(2))
    }
)

test.each(['ca.key', 'ca.crt'])('preserves remaining files if %s is missing', async (name) => {
    seed()
    fs.unlinkSync(path(name))
    const before = snapshot()
    await expect(initializeCertificates(file)).rejects.toThrow(
        'Restore the original ca.crt and ca.key'
    )
    expect(snapshot()).toEqual(before)
})

test.each(['ca.key', 'ca.crt', 'server.key', 'server.crt'])(
    'refuses to replace damaged %s or print its contents',
    async (name) => {
        seed()
        fs.writeFileSync(path(name), 'sensitive material')
        const before = snapshot()
        await expect(initializeCertificates(file)).rejects.toThrow(/Invalid .*Restore/)
        await expect(initializeCertificates(file)).rejects.not.toThrow('sensitive material')
        expect(snapshot()).toEqual(before)
    }
)

test('rejects a mismatched CA key even when the rest of the store is valid', async () => {
    seed()
    fs.writeFileSync(path('ca.key'), fixture['server.key'])
    const before = snapshot()
    await expect(initializeCertificates(file)).rejects.toThrow('Invalid CA')
    expect(snapshot()).toEqual(before)
})

test('refuses redirected directories and linked key files', async () => {
    const other = join(sandbox.path, 'outside')
    fs.mkdirSync(other)
    fs.symlinkSync(other, directory, 'junction')
    await expect(initializeCertificates(file)).rejects.toThrow('physical certificate directory')
    expect(fs.readdirSync(other)).toEqual([])
    fs.unlinkSync(directory)
    seed()
    fs.linkSync(path('ca.key'), join(other, 'alias'))
    await expect(initializeCertificates(file)).rejects.toThrow('regular file')
})

test('rolls back a failed first installation and removes staging files', async () => {
    link.mockImplementationOnce(fs.linkSync).mockImplementationOnce(() => {
        throw new Error('simulated write failure')
    })
    await expect(initializeCertificates(file)).rejects.toThrow('simulated write failure')
    expect(fs.readdirSync(directory)).toEqual([])
})

test('a failed server replacement preserves the orphan and both CA files', async () => {
    seed()
    fs.unlinkSync(path('server.key'))
    const before = snapshot()
    rename.mockImplementationOnce(() => {
        throw new Error('simulated rename failure')
    })
    await expect(initializeCertificates(file)).rejects.toThrow('simulated rename failure')
    expect(snapshot()).toEqual(before)
})

test('server renewal uses the latest host, replaces both server files and retains the CA', async () => {
    seed()
    const before = snapshot()
    const pair = await initializeCertificates(file, 'server')
    const after = snapshot()
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2))
    expect(after[2]).not.toEqual(before[2])
    expect(after[3]).not.toEqual(before[3])
    const cert = new X509Certificate(pair.cert)
    expect(cert.checkHost('review.example')).toBe('review.example')
    expect(cert.verify(new X509Certificate(fixture['ca.crt']).publicKey)).toBe(true)
    await initializeCertificates(file)
    expect(snapshot()).toEqual(after)
})

test('server renewal can repair a damaged leaf but cannot replace a damaged CA', async () => {
    seed()
    fs.writeFileSync(path('server.key'), 'damaged')
    await initializeCertificates(file, 'server')
    await initializeCertificates(file)
    fs.unlinkSync(path('ca.key'))
    const before = snapshot()
    await expect(initializeCertificates(file, 'server')).rejects.toThrow('--recert-ca')
    expect(snapshot()).toEqual(before)
    await initializeCertificates(file, 'ca')
    const after = snapshot()
    expect(after).toHaveLength(4)
    for (const item of after) expect(before).not.toContainEqual(item)
    await initializeCertificates(file)
    expect(snapshot()).toEqual(after)
})

test.each(['server', 'ca'] as const)(
    'rolls back a late failure during %s renewal',
    async (renewal) => {
        seed()
        const before = snapshot()
        const count = renewal === 'ca' ? 4 : 2
        for (let i = 1; i < count; i++) rename.mockImplementationOnce(fs.renameSync)
        rename.mockImplementationOnce(() => {
            throw new Error('last replacement failed')
        })
        await expect(initializeCertificates(file, renewal)).rejects.toThrow(
            'last replacement failed'
        )
        expect(snapshot()).toEqual(before)
    }
)

test('preserves the previous set if certificate issuance cannot start', async () => {
    seed()
    const before = snapshot()
    fs.writeFileSync(file, '{"host":null}')
    await expect(initializeCertificates(file, 'ca')).rejects.toThrow('Check the configuration')
    expect(snapshot()).toEqual(before)
})
