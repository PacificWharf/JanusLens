import { execFileSync } from 'node:child_process'
import {
    chmodSync,
    copyFileSync,
    linkSync,
    lstatSync,
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import {
    generateAuthority,
    generateServerCertificate,
    verifyPair,
    type CertificatePair
} from './certificates.ts'
import { certificateDirectory, configPath, readConfig } from './config.ts'

const names = ['ca.crt', 'ca.key', 'server.crt', 'server.key'] as const
type Material = Partial<Record<(typeof names)[number], string>>
type Renewal = 'server' | 'ca'

/**
 * Check whether CA replacement needs confirmation before touching permissions or files.
 *
 * @param file - Active configuration path.
 * @returns Whether any certificate material remains, including a partial or damaged set.
 */
export function hasCertificateMaterial(file: string) {
    const directory = certificateDirectory(file)
    const folder = lstatSync(directory, { throwIfNoEntry: false })
    if (!folder) return false
    if (!folder.isDirectory()) throw new Error('Expected a physical certificate directory.')
    return names.some((name) => !!lstatSync(join(directory, name), { throwIfNoEntry: false }))
}

/**
 * Restrict access to the certificate directory and private keys to the current Windows user.
 *
 * Node's chmod on Windows only controls write access. Enforcing the equivalent of POSIX 0700
 * and 0600 requires a Windows access control list (ACL). Use built-in PowerShell and identify
 * the account by its security identifier (SID) so account names and localization do not matter.
 *
 * In the security descriptor below, D:P blocks inherited permissions from the parent. The single
 * allow rule (A) grants full control (FA) to that SID. OI and CI let new files and subdirectories
 * inherit the rule, including keys created in staging. Existing keys may have their own explicit
 * grants, so replace their ACLs separately and verify each change before reading key material.
 *
 * @param directory - Physical certificate directory passed as data via the environment so special
 * characters in the path cannot become PowerShell syntax.
 * @throws If PowerShell cannot apply or verify the restrictions. Stop initialization in that case
 * to keep the CA signing key and server key private.
 */
const protectWindows = (directory: string) => {
    const script = `
        $ErrorActionPreference = 'Stop'
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $dir = $env:JANUSLENS_CERTIFICATES
        foreach ($path in @($dir, (Join-Path $dir 'ca.key'), (Join-Path $dir 'server.key'))) {
            if (Test-Path -LiteralPath $path) {
                $acl = Get-Acl -LiteralPath $path
                $flags = if ($path -eq $dir) { 'OICI' } else { '' }
                $section = [System.Security.AccessControl.AccessControlSections]::Access
                $before = $acl.GetSecurityDescriptorSddlForm($section)
                $acl.SetSecurityDescriptorSddlForm("D:P(A;$flags;FA;;;$sid)", $section)
                $required = $acl.GetSecurityDescriptorSddlForm($section)
                if ($before -ne $required) {
                    Set-Acl -LiteralPath $path -AclObject $acl
                    if ((Get-Acl -LiteralPath $path).GetSecurityDescriptorSddlForm($section) -ne $required) {
                        throw 'Could not verify certificate permissions.'
                    }
                }
            }
        }
    `
    const shell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, JANUSLENS_CERTIFICATES: directory },
        stdio: 'ignore',
        windowsHide: true,
        timeout: 10000
    })
}

/**
 * Reject redirected paths before changing permissions or reading any certificate material.
 *
 * @param directory - Private directory beneath the application configuration directory.
 * @returns Only the files that are actually present, including empty or damaged files.
 */
function readMaterial(directory: string): Material {
    const folder = lstatSync(directory)
    if (!folder.isDirectory()) throw new Error('Expected a physical certificate directory.')
    const windows = process.platform === 'win32'
    if (!windows && folder.mode % 0o1000 !== 0o700) chmodSync(directory, 0o700)
    const present = names.filter((name) => {
        const path = join(directory, name)
        const stat = lstatSync(path, { throwIfNoEntry: false })
        if (!stat) return false
        if (!stat.isFile() || stat.nlink !== 1)
            throw new Error(`Expected a regular file at ${path}.`)
        if (!windows && name.endsWith('.key') && stat.mode % 0o1000 !== 0o600)
            chmodSync(path, 0o600)
        return true
    })
    if (windows) {
        try {
            protectWindows(directory)
        } catch (cause) {
            throw new Error(
                'Could not restrict Windows permissions. Check directory ownership and ACL support.',
                { cause }
            )
        }
    }
    const material: Material = {}
    for (const name of present) material[name] = readFileSync(join(directory, name), 'utf8')
    return material
}

/**
 * Stage complete files privately. Publish missing files exclusively and keep temporary
 * copies of existing ones until every replacement succeeds.
 *
 * @param directory - Protected certificate directory.
 * @param current - Files present before generation.
 * @param generated - Validated new pairs.
 */
function publish(directory: string, current: Material, generated: Material) {
    const temporary = mkdtempDisposableSync(join(directory, '.new-'))
    const created: string[] = []
    const replaced: string[] = []
    const pending = names.filter((name) => generated[name] !== undefined)
    const backup = (name: string) => join(temporary.path, `previous-${name}`)
    let keepTemporary = false
    try {
        for (const name of pending) {
            writeFileSync(join(temporary.path, name), generated[name]!, { mode: 0o600, flag: 'wx' })
            if (current[name] !== undefined) copyFileSync(join(directory, name), backup(name))
        }
        for (const name of pending) {
            if (current[name] === undefined) {
                const path = join(directory, name)
                linkSync(join(temporary.path, name), path)
                created.push(path)
            }
        }
        for (const name of pending) {
            if (current[name] !== undefined) {
                renameSync(join(temporary.path, name), join(directory, name))
                replaced.push(name)
            }
        }
    } catch (error) {
        try {
            for (const name of replaced.reverse()) renameSync(backup(name), join(directory, name))
            for (const path of created) unlinkSync(path)
        } catch (cause) {
            keepTemporary = true
            throw new Error(`Rollback failed. Check the recovery files in ${temporary.path}.`, {
                cause
            })
        }
        throw error
    } finally {
        if (!keepTemporary) temporary.remove()
    }
}

/**
 * Validate existing material before deciding whether anything can be generated.
 *
 * @param current - Files read from the private directory.
 * @param renewal - Ignore only pairs explicitly selected for replacement.
 * @returns A verified CA and server pair when present.
 */
function existingPairs(current: Material, renewal?: Renewal) {
    if (renewal === 'ca' || !Object.keys(current).length) return {}
    const cert = current['ca.crt']
    const key = current['ca.key']
    if (!cert || !key) {
        throw new Error(
            'Restore the original ca.crt and ca.key together before retrying, or run januslens config --recert-ca to replace the CA.'
        )
    }
    const authority = { cert, key }
    let ca
    try {
        ca = verifyPair(authority)
    } catch (cause) {
        throw new Error(
            'Invalid CA. Restore the matching, valid ca.crt and ca.key together or run januslens config --recert-ca.',
            {
                cause
            }
        )
    }
    if (
        renewal === 'server' ||
        current['server.crt'] === undefined ||
        current['server.key'] === undefined
    ) {
        return { authority }
    }
    const server = { cert: current['server.crt'], key: current['server.key'] }
    try {
        verifyPair(server, ca)
    } catch (cause) {
        throw new Error(
            'Invalid server certificate or key. Restore the server pair or run januslens config --recert.',
            { cause }
        )
    }
    return { authority, server }
}

/**
 * Initialize missing pairs or renew explicitly requested certificates.
 *
 * @param file - Configuration path, initialized by the caller.
 * @param renewal - Replace the server pair or, after caller confirmation, the CA and server pairs.
 * @returns Only the server certificate and key needed by a TLS listener.
 */
export async function initializeCertificates(
    file = configPath(),
    renewal?: Renewal
): Promise<CertificatePair> {
    const directory = certificateDirectory(file)
    try {
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        const current = readMaterial(directory)
        const { authority, server } = existingPairs(current, renewal)
        if (server) return server
        let host
        try {
            ;({ host } = readConfig(file).config)
        } catch (cause) {
            throw new Error(
                `Check the configuration at ${file} before issuing a server certificate.`,
                { cause }
            )
        }
        const ca = authority ?? (await generateAuthority())
        const pair = await generateServerCertificate(ca, host)
        const generated: Material = { 'server.crt': pair.cert, 'server.key': pair.key }
        if (!authority) {
            generated['ca.crt'] = ca.cert
            generated['ca.key'] = ca.key
        }
        try {
            publish(directory, current, generated)
        } catch (error) {
            if (renewal || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            // A concurrent initializer may have published a complete set first.
            const winner = existingPairs(readMaterial(directory))
            if (!winner.server) throw error
            return winner.server
        }
        return pair
    } catch (cause) {
        throw new Error(
            `Cannot initialize certificates at ${directory}: ${(cause as Error).message}`,
            {
                cause
            }
        )
    }
}
