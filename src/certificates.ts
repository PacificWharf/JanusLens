import { createPrivateKey, generateKeyPair, randomBytes, X509Certificate } from 'node:crypto'
import { isIP, isIPv6 } from 'node:net'
import os from 'node:os'
import { domainToASCII } from 'node:url'
import { promisify } from 'node:util'
import forge from 'node-forge'
import { validHost } from './config.ts'

export interface CertificatePair {
    cert: string
    key: string
}

const generateKeys = promisify(generateKeyPair)
const { pki } = forge

/**
 * Identify the issuing machine independently of the listener address or HTTP Host header.
 *
 * @returns A hostname safe for certificate labels, setup HTML and download filenames.
 */
export function certificateHostname() {
    const name = os.hostname().replace(/[^a-zA-Z0-9.-]+/g, '-')
    return /[a-zA-Z0-9]/.test(name) ? name : 'localhost'
}

/**
 * Collect local identities without resolving names or probing the network.
 *
 * @param host - Validated listener address or hostname.
 * @returns Unique DNS and IP entries for the subject alternative name extension.
 */
function serverNames(host: string) {
    const names = new Set(['localhost', '127.0.0.1', '::1'])
    const machine = os.hostname()
    const addresses = Object.values(os.networkInterfaces()).flat()
    const candidates = [machine, host]
    if (!machine.includes('.')) candidates.push(`${machine}.local`)
    for (const entry of addresses) {
        if (entry) candidates.push(entry.address)
    }
    for (const name of candidates) {
        if (validHost(name)) {
            // Normalize IPv6 spellings, including embedded IPv4, and omit interface scope IDs.
            const address = isIPv6(name)
                ? new URL(`http://[${name.split('%')[0]}]`).hostname.slice(1, -1)
                : domainToASCII(name).replace(/\.$/, '')
            if (address !== '0.0.0.0' && address !== '::') names.add(address)
        }
    }
    return Array.from(names, (name) =>
        isIP(name) ? { type: 7, ip: name } : { type: 2, value: name }
    )
}

/**
 * Create an unsigned certificate and an independent RSA key pair for each issuance.
 *
 * @param label - JanusLens name for the authority or server.
 * @returns A certificate with the public key and a separate PKCS#8 private key.
 */
async function newCertificate(label: string) {
    const { publicKey, privateKey } = await generateKeys('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    })
    const certificate = pki.createCertificate()
    certificate.publicKey = pki.publicKeyFromPem(publicKey)
    // A positive leading octet keeps all 128 random bits in the DER integer.
    certificate.serialNumber = `01${randomBytes(16).toString('hex')}`
    // Keep the common name within 64 characters without shortening any DNS names in the SAN.
    const machine = certificateHostname().slice(0, 64 - label.length - 3)
    certificate.setSubject([{ name: 'commonName', value: `${label} (${machine})` }])
    certificate.validity.notBefore = new Date()
    return { certificate, key: privateKey }
}

/**
 * Check the PEM pair and its signature using Node's independent X.509 implementation.
 *
 * @param pair - Certificate and private key to verify.
 * @param issuer - Expected CA for a server certificate. Omit to verify a self-signed CA.
 * @returns The verified certificate, including its validity dates.
 */
export function verifyPair(pair: CertificatePair, issuer?: X509Certificate) {
    const parsed = new X509Certificate(pair.cert)
    const signer = issuer ?? parsed
    if (!parsed.checkPrivateKey(createPrivateKey(pair.key))) {
        throw new Error('Certificate and private key do not match.')
    }
    const expectCA = issuer === undefined
    if (parsed.ca !== expectCA || !parsed.checkIssued(signer) || !parsed.verify(signer.publicKey)) {
        throw new Error('Invalid certificate role, issuer or signature.')
    }
    const now = Date.now()
    if (now < parsed.validFromDate.getTime() || now >= parsed.validToDate.getTime()) {
        const subject = expectCA ? 'CA' : 'server certificate'
        throw new Error(`The JanusLens ${subject} is outside its validity period.`)
    }
    return parsed
}

/**
 * Create a self-signed JanusLens CA for issuing server certificates.
 *
 * @returns The public CA certificate and its private key as in-memory PEM strings.
 */
export async function generateAuthority(): Promise<CertificatePair> {
    const { certificate, key } = await newCertificate('JanusLens Local CA')
    const { notBefore } = certificate.validity
    const expiry = new Date(notBefore)
    expiry.setUTCFullYear(expiry.getUTCFullYear() + 10)
    certificate.validity.notAfter = expiry
    certificate.setIssuer(certificate.subject.attributes)
    certificate.setExtensions([
        { name: 'basicConstraints', critical: true, cA: true, pathLenConstraint: 0 },
        { name: 'keyUsage', critical: true, keyCertSign: true, cRLSign: true },
        { name: 'subjectKeyIdentifier' }
    ])
    certificate.sign(pki.privateKeyFromPem(key), forge.md.sha256.create())
    const pair = { cert: pki.certificateToPem(certificate), key }
    verifyPair(pair)
    return pair
}

/**
 * Issue a server certificate for this machine without changing the supplied authority.
 *
 * @param authority - JanusLens CA certificate and matching private key.
 * @param host - Configured listener address or hostname.
 * @returns A new server certificate and private key as in-memory PEM strings.
 */
export async function generateServerCertificate(
    authority: CertificatePair,
    host: string
): Promise<CertificatePair> {
    const ca = verifyPair(authority)
    const issuer = pki.certificateFromPem(authority.cert)
    const { certificate, key } = await newCertificate('JanusLens')
    const expiry = new Date(certificate.validity.notBefore)
    expiry.setUTCDate(expiry.getUTCDate() + 365)
    certificate.validity.notAfter = expiry < ca.validToDate ? expiry : ca.validToDate
    certificate.setIssuer(issuer.subject.attributes)
    certificate.setExtensions([
        { name: 'basicConstraints', critical: true, cA: false },
        { name: 'keyUsage', critical: true, digitalSignature: true, keyEncipherment: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectKeyIdentifier' },
        {
            name: 'authorityKeyIdentifier',
            keyIdentifier: issuer.generateSubjectKeyIdentifier().getBytes()
        },
        { name: 'subjectAltName', altNames: serverNames(host) }
    ])
    certificate.sign(pki.privateKeyFromPem(authority.key), forge.md.sha256.create())
    const pair = { cert: pki.certificateToPem(certificate), key }
    verifyPair(pair, ca)
    return pair
}
