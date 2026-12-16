import { createPrivateKey, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import { connect, createServer } from 'node:tls'
import { beforeAll, beforeEach, expect, jest, test } from '@jest/globals'
import forge from 'node-forge'
import {
    generateAuthority,
    generateServerCertificate,
    type CertificatePair
} from '../src/certificates.ts'
import { hostnameLabel } from '../src/config.ts'

let authority: CertificatePair
let server: CertificatePair
let ca: X509Certificate
let leaf: X509Certificate

const mockNetwork = () => {
    jest.spyOn(os, 'hostname').mockReturnValue('Mars')
    const info = { mac: '00:00:00:00:00:00', internal: false, cidr: null, netmask: '' }
    jest.spyOn(os, 'networkInterfaces').mockReturnValue({
        lan: [
            { ...info, family: 'IPv4', address: '192.0.2.10' },
            { ...info, family: 'IPv6', address: '2001:db8::a', scopeid: 0 }
        ],
        virtual: [{ ...info, family: 'IPv4', address: '100.64.0.9' }],
        loopback: [{ ...info, family: 'IPv6', address: '0:0:0:0:0:0:0:1', scopeid: 0 }],
        missing: undefined
    })
}

beforeAll(async () => {
    mockNetwork()
    authority = await generateAuthority()
    server = await generateServerCertificate(authority, '0.0.0.0')
    ca = new X509Certificate(authority.cert)
    leaf = new X509Certificate(server.cert)
})
beforeEach(mockNetwork)

test('labels both certificates with the machine hostname and preserves its case', () => {
    expect(ca.subject).toBe('CN=JanusLens Local CA (Mars)')
    expect(leaf.subject).toBe('CN=JanusLens (Mars)')
    expect(leaf.issuer).toBe(ca.subject)
})

test('keeps unusual hostnames safe for setup HTML and attachment headers', () => {
    jest.spyOn(os, 'hostname').mockReturnValue('Lab"><test>\r\nHost')
    expect(hostnameLabel()).toBe('Lab-test-Host')
    jest.spyOn(os, 'hostname').mockReturnValue('')
    expect(hostnameLabel()).toBe('localhost')
})

test('shortens long common names without truncating DNS coverage or changing the issuer', async () => {
    const machine = `${'a'.repeat(60)}.example`
    jest.spyOn(os, 'hostname').mockReturnValue(machine)
    const next = new X509Certificate((await generateServerCertificate(authority, '::')).cert)
    expect(next.subject).toBe(`CN=JanusLens (${machine.slice(0, 52)})`)
    expect(next.issuer).toBe(ca.subject)
    expect(next.checkHost(machine, { subject: 'never' })).toBe(machine)
})

test('uses distinct RSA keys, positive random serials and SHA-256 signatures', () => {
    expect(ca.verify(ca.publicKey)).toBe(true)
    expect(leaf.checkIssued(ca)).toBe(true)
    expect(leaf.verify(ca.publicKey)).toBe(true)
    expect(leaf.verify(leaf.publicKey)).toBe(false)
    expect(leaf.serialNumber).not.toBe(ca.serialNumber)
    const pairs = [
        [ca, authority],
        [leaf, server]
    ] as const
    for (const [cert, pair] of pairs) {
        expect(cert.checkPrivateKey(createPrivateKey(pair.key))).toBe(true)
        expect(cert.publicKey.asymmetricKeyType).toBe('rsa')
        expect(cert.publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048)
        expect(cert.signatureAlgorithmOid).toBe('1.2.840.113549.1.1.11')
        expect(cert.serialNumber).toMatch(/^01[0-9A-F]{32}$/)
    }
})

test('restricts certificate signing to the CA and server authentication to the leaf', () => {
    const root = forge.pki.certificateFromPem(authority.cert)
    const issued = forge.pki.certificateFromPem(server.cert)
    expect(ca.ca).toBe(true)
    expect(root.getExtension('basicConstraints')).toMatchObject({
        critical: true,
        cA: true,
        pathLenConstraint: 0
    })
    expect(root.getExtension('keyUsage')).toMatchObject({ critical: true, keyCertSign: true })
    expect(leaf.ca).toBe(false)
    expect(issued.getExtension('basicConstraints')).toMatchObject({ critical: true, cA: false })
    expect(issued.getExtension('keyUsage')).toMatchObject({
        critical: true,
        digitalSignature: true,
        keyEncipherment: true,
        keyCertSign: false
    })
    expect(leaf.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1'])
})

test('issues a ten-year CA and a 365-day server certificate', () => {
    const end = ca.validFromDate
    end.setUTCFullYear(end.getUTCFullYear() + 10)
    expect(ca.validToDate).toEqual(end)
    expect(leaf.validToDate.getTime() - leaf.validFromDate.getTime()).toBe(365 * 86400000)
})

test('covers local names and LAN and virtual addresses without wildcard listener identities', () => {
    for (const name of ['mars', 'mars.local', 'localhost']) {
        expect(leaf.checkHost(name, { subject: 'never' })).toBe(name)
    }
    for (const ip of ['127.0.0.1', '::1', '192.0.2.10', '2001:db8::a', '100.64.0.9']) {
        expect(leaf.checkIP(ip)).toBe(ip)
    }
    expect(leaf.subjectAltName?.split(', ')).toHaveLength(8)
    expect(leaf.checkIP('0.0.0.0')).toBeUndefined()
    expect(leaf.checkIP('::')).toBeUndefined()
})

test('reissuing with the same CA covers a configured DNS name and generates fresh keys', async () => {
    const next = await generateServerCertificate(authority, 'Review.Example.')
    const cert = new X509Certificate(next.cert)
    expect(cert.checkHost('review.example')).toBe('review.example')
    expect(cert.verify(ca.publicKey)).toBe(true)
    expect(cert.serialNumber).not.toBe(leaf.serialNumber)
    expect(cert.publicKey.equals(leaf.publicKey)).toBe(false)
})

test('rejects an unrelated private key and a non-CA issuer', async () => {
    const mismatch = { cert: authority.cert, key: server.key }
    await expect(generateServerCertificate(mismatch, '::')).rejects.toThrow('do not match')
    await expect(generateServerCertificate(server, '::')).rejects.toThrow('Invalid certificate')
})

test('caps validity at CA expiry and refuses issuance after expiry', async () => {
    const tomorrow = new Date(Date.now() + 86400000)
    const root = forge.pki.certificateFromPem(authority.cert)
    root.validity.notAfter = tomorrow
    root.sign(forge.pki.privateKeyFromPem(authority.key), forge.md.sha256.create())
    const temporary = { cert: forge.pki.certificateToPem(root), key: authority.key }
    const issued = await generateServerCertificate(temporary, '::')
    const cert = new X509Certificate(issued.cert)
    expect(cert.validToDate).toEqual(new X509Certificate(temporary.cert).validToDate)
    expect(cert.checkIP('::')).toBeUndefined()
    jest.spyOn(Date, 'now').mockReturnValue(tomorrow.getTime())
    await expect(generateServerCertificate(temporary, '::')).rejects.toThrow('validity period')
})

test('completes a verified TLS handshake for mars and rejects an unrelated hostname', async () => {
    const listener = createServer(server, (socket) => socket.end()).listen(0, '127.0.0.1')
    try {
        await once(listener, 'listening')
        const { port } = listener.address() as AddressInfo
        const handshake = async (servername: string) => {
            const client = connect({ host: '127.0.0.1', port, servername, ca: authority.cert })
            try {
                await once(client, 'secureConnect')
                return client.authorized
            } finally {
                client.destroy()
            }
        }
        await expect(handshake('mars')).resolves.toBe(true)
        await expect(handshake('unrelated.invalid')).rejects.toMatchObject({
            code: 'ERR_TLS_CERT_ALTNAME_INVALID'
        })
    } finally {
        await listener[Symbol.asyncDispose]()
    }
})
