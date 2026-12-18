import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
    readdirSync,
    renameSync,
    statSync,
    symlinkSync,
    utimesSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from '@jest/globals'
import metadata from '../package.json' with { type: 'json' }
import { dispatch } from '../src/cli/dispatch.ts'
import { configPath } from '../src/config.ts'
import { emptyRepository } from './repository.ts'

const topics = [
    'start',
    'stop',
    'restart',
    'status',
    'track',
    'untrack',
    'list',
    'logs',
    'monitor',
    'config',
    'trust',
    'version',
    'help'
]

describe('command discovery', () => {
    test('bare invocation and help show the same ordered command groups', async () => {
        const menu = await dispatch([])
        expect(menu.code).toBe(0)
        expect(menu).toEqual(await dispatch(['help']))
        const rows = menu.message.split('\n')
        expect(rows.filter((row) => row.endsWith(':'))).toEqual([
            'Server management:',
            'Repository management:',
            'Diagnostics:',
            'Application management:'
        ])
        expect(
            rows.filter((row) => row.startsWith('  ')).map((row) => row.trim().split(/  +/)[0])
        ).toEqual([
            'start [--insecure]',
            'stop',
            'restart [--insecure]',
            'status',
            'track [path]',
            'untrack [path]',
            'list',
            'logs [count] [--port <port>]',
            'logs all [--port <port>]',
            'monitor [--port <port>]',
            'config',
            'config --path',
            'config --host <host>',
            'config --port <port>',
            'config --secure <true|false>',
            'config --recert',
            'config --recert-ca',
            'trust [--port <port>]',
            'version',
            'help [command]'
        ])
        expect(menu.message).toContain('januslens help <command>')
    })

    test.each(topics)('provides specific usage and availability for %s', async (name) => {
        const { code, message } = await dispatch(['help', name])
        expect(code).toBe(0)
        expect(message).toContain(`Usage: januslens ${name}`)
        expect(message).not.toContain('not yet implemented')
    })

    test.each(['start', 'restart'])('explains the temporary HTTP override for %s', async (name) => {
        const { message } = await dispatch(['help', name])
        expect(message).toContain(`Usage: januslens ${name} [--insecure]`)
        expect(message).toContain('HTTP on this launch only')
    })

    test('explains the default log count, all form and monitor interruption', async () => {
        const { message } = await dispatch(['help', 'logs'])
        expect(message).toContain('20 entries')
        expect(message).toContain('januslens logs all [--port <port>]')
        expect(message).toContain('> debug.log')
        const monitor = await dispatch(['help', 'monitor'])
        expect(monitor.message).toContain('Ctrl+C')
        expect(monitor.message).toContain('januslens monitor [--port <port>]')
    })

    test('explains how to show the file, locate it and change settings together', async () => {
        const { message } = await dispatch(['help', 'config'])
        expect(message).toContain('Show the saved configuration JSON.')
        expect(message).toContain('januslens config --path')
        expect(message).toContain('januslens config --host 127.0.0.1 --port 9448 --secure false')
        expect(message).toContain('true for HTTPS (default) or false for HTTP')
        expect(message).toContain('januslens config --recert-ca')
        expect(message).toContain('Neither command restarts running servers.')
    })

    test('reads the package version', async () => {
        expect(await dispatch(['version'])).toEqual({ code: 0, message: metadata.version })
    })
})

describe('argument validation', () => {
    test.each([
        ['1'],
        ['all'],
        ['--port'],
        ['--port', '0'],
        ['--port', '65536'],
        ['--port', '20.5'],
        ['--port', '80', '--port', '81'],
        ['--port', '80', 'all']
    ])('rejects invalid monitor arguments (case %#)', async (...args) => {
        const { code, message } = await dispatch(['monitor', ...args])
        expect(code).toBe(2)
        expect(message).toContain('Usage: januslens monitor [--port <port>]')
    })

    test.each([
        ['--port'],
        ['--port', '0'],
        ['--port', '65536'],
        ['--port', '1.5'],
        ['--port', '1e3'],
        ['--port', 'all'],
        ['--port', '80', '--port', '81'],
        ['1', 'all'],
        ['all', '--port', '80', '2'],
        ['--port', '80', '0']
    ])('rejects invalid log arguments (case %#)', async (...args) => {
        const { code, message } = await dispatch(['logs', ...args])
        expect(code).toBe(2)
        expect(message).toContain('Usage: januslens logs [count] [--port <port>]')
    })

    test.each(['--help', '--version', '-h', '-v', 'unknown', 'toString', '__proto__', '', 'HELP'])(
        'rejects %j as both a command and a help topic',
        async (name) => {
            const result = await dispatch([name])
            expect(result.code).toBe(2)
            expect(result.message).toContain('Unknown command')
            expect(result.message).toContain('januslens help')
            expect(await dispatch(['help', name])).toEqual(result)
        }
    )

    test.each(topics)('rejects surplus arguments to %s before dispatch', async (name) => {
        const args = ['track', 'untrack', 'logs', 'help'].includes(name) ? ['one', 'two'] : ['one']
        const { code, message } = await dispatch([name, ...args])
        expect(code).toBe(2)
        expect(message).toContain(`Usage: januslens ${name}`)
    })

    test.each(['0', '-1', '+2', '1.5', '1e2', '4x', ' 4', '', 'ALL', '--help', '--version'])(
        'rejects invalid log count %j',
        async (count) => {
            const { code, message } = await dispatch(['logs', count])
            expect(code).toBe(2)
            expect(message).toContain('positive integer')
            expect(message).toContain('januslens logs all')
        }
    )

    test.each(['track', 'untrack'])('rejects blank paths and flags for %s', async (name) => {
        for (const value of ['', '  ', '--help', '--version']) {
            expect((await dispatch([name, value])).code).toBe(2)
        }
    })
})

describe('CLI process outside the project', () => {
    const entry = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let env: NodeJS.ProcessEnv
    let file: string

    beforeEach(() => {
        sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens cli-'))
        env = {
            PATH: process.env.PATH,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CEILING_DIRECTORIES: sandbox.path,
            HOME: sandbox.path,
            USERPROFILE: sandbox.path,
            XDG_CONFIG_HOME: join(sandbox.path, 'xdg'),
            APPDATA: join(sandbox.path, 'Roaming')
        }
        file = configPath(process.platform, env, sandbox.path)
    })
    afterEach(() => sandbox.remove())

    const run = (args: string[], cwd = sandbox.path) =>
        spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' })

    const createRepository = (name = 'Example Project') => emptyRepository(join(sandbox.path, name))

    const saved = () => JSON.parse(readFileSync(file, 'utf8'))

    test('list explicitly reports an empty configuration without Git', () => {
        env.PATH = sandbox.path
        expect(run([entry, 'list'])).toMatchObject({
            status: 0,
            stdout: 'No repositories tracked.\n',
            stderr: ''
        })
    })

    test('track resolves current directory, file, relative and linked paths once without rewriting', () => {
        const root = createRepository()
        const nested = join(root, 'sub & dir')
        const source = join(nested, 'example file.ts')
        const link = join(sandbox.path, 'alias')
        mkdirSync(nested)
        writeFileSync(source, 'untouched')
        symlinkSync(root, link, 'junction')
        const gitFiles = readdirSync(join(root, '.git'))
        const head = readFileSync(join(root, '.git', 'HEAD'), 'utf8')
        expect(run([entry, 'track'], nested)).toMatchObject({
            status: 0,
            stdout: `Tracking ${root}\n`
        })
        expect(saved().tracked).toEqual([root])
        utimesSync(file, 1000000000, 1000000000)
        const before = statSync(file).mtimeMs
        for (const path of [source, 'Example Project', link, nested]) {
            expect(run([entry, 'track', path])).toMatchObject({
                status: 0,
                stdout: `Already tracking ${root}\n`,
                stderr: ''
            })
        }
        expect(statSync(file).mtimeMs).toBe(before)
        expect(run([entry, 'untrack', source]).status).toBe(0)
        expect(saved().tracked).toEqual([])
        utimesSync(file, 1000000000, 1000000000)
        expect(run([entry, 'untrack'], nested)).toMatchObject({
            status: 0,
            stdout: `Not tracking ${root}\n`
        })
        expect(statSync(file).mtimeMs).toBe(before)
        expect(readFileSync(source, 'utf8')).toBe('untouched')
        expect(readdirSync(join(root, '.git'))).toEqual(gitFiles)
        expect(readFileSync(join(root, '.git', 'HEAD'), 'utf8')).toBe(head)
    })

    test('tracks distinct same-named roots and preserves current settings and unknown data', () => {
        const first = createRepository('one/project')
        const second = createRepository('two/project')
        mkdirSync(dirname(file), { recursive: true })
        const settings = { port: 9000, secure: false, extra: { keep: true }, tracked: [first] }
        writeFileSync(file, JSON.stringify(settings))
        env.GIT_DIR = join(first, '.git')
        env.GIT_WORK_TREE = first
        expect(run([entry, 'track', second]).status).toBe(0)
        expect(saved()).toEqual({ ...settings, tracked: [first, second] })
        expect(run([entry, 'list']).stdout).toBe(`project  ${first}\nproject  ${second}\n`)
        const latest = { ...saved(), port: 8123, host: '::1' }
        writeFileSync(file, JSON.stringify(latest))
        expect(run([entry, 'untrack'], first).status).toBe(0)
        expect(saved()).toEqual({ ...latest, tracked: [second] })
    })

    test('lists and removes unavailable saved roots without Git or expensive discovery', () => {
        const root = createRepository()
        expect(run([entry, 'track', root]).status).toBe(0)
        renameSync(root, join(sandbox.path, 'moved'))
        env.PATH = sandbox.path
        expect(run([entry, 'list'])).toMatchObject({
            status: 0,
            stdout: `Example Project  ${root} [unavailable]\n`
        })
        expect(saved().tracked).toEqual([root])
        expect(run([entry, 'untrack', root])).toMatchObject({ status: 0, stderr: '' })
        expect(saved().tracked).toEqual([])
    })

    test('tracking commands report invalid settings without replacing them', () => {
        const root = createRepository()
        mkdirSync(dirname(file), { recursive: true })
        const text = '{"tracked":false}'
        writeFileSync(file, text)
        for (const command of ['track', 'untrack', 'list']) {
            expect(run([entry, command], root)).toMatchObject({
                status: 1,
                stdout: '',
                stderr: expect.stringContaining(file)
            })
        }
        expect(readFileSync(file, 'utf8')).toBe(text)
    })

    test('invalid paths, non-Git directories and missing Git leave settings untouched', () => {
        mkdirSync(dirname(file), { recursive: true })
        const text = '{"extra":true}'
        writeFileSync(file, text)
        const folder = join(sandbox.path, 'plain')
        mkdirSync(folder)
        for (const command of ['track', 'untrack']) {
            expect(run([entry, command, 'missing'])).toMatchObject({
                status: 1,
                stdout: '',
                stderr: expect.stringContaining('existing file or directory')
            })
            expect(run([entry, command, folder])).toMatchObject({
                status: 1,
                stdout: '',
                stderr: expect.stringContaining('Git working tree')
            })
        }
        env.PATH = sandbox.path
        expect(run([entry, 'track', folder])).toMatchObject({
            status: 1,
            stdout: '',
            stderr: expect.stringContaining('Git was not found')
        })
        expect(readFileSync(file, 'utf8')).toBe(text)
    })

    test.each([
        [],
        ['help', 'logs'],
        ['version'],
        ['monitor', 'bad'],
        ['--version'],
        ['logs', 'bad']
    ])('routes output and sets the exit code for case %#', async (...args) => {
        const result = run([entry, ...args])
        const { code, message } = await dispatch(args)
        expect(result.error).toBeUndefined()
        expect(result.status).toBe(code)
        expect(result.stdout).toBe(code === 0 ? `${message}\n` : '')
        expect(result.stderr).toBe(code === 0 ? '' : `${message}\n`)
        expect(existsSync(file)).toBe(true)
    })

    test('config --path prints only the absolute path from different working directories', () => {
        const other = join(sandbox.path, 'another directory')
        mkdirSync(other)
        for (const cwd of [sandbox.path, other]) {
            expect(run([entry, 'config', '--path'], cwd)).toMatchObject({
                status: 0,
                stdout: `${file}\n`,
                stderr: ''
            })
        }
    })

    test('config prints the stored text without defaults, reformatting or extra newlines', () => {
        mkdirSync(dirname(file), { recursive: true })
        for (const text of ['{ "extra": true }\r\n', '{"port":8080}', '{"bad":', '']) {
            writeFileSync(file, text)
            expect(run([entry, 'config'])).toMatchObject({ status: 0, stdout: text, stderr: '' })
            expect(readFileSync(file, 'utf8')).toBe(text)
        }
    })

    test('config setters preserve unrelated fields and skip equivalent updates', () => {
        mkdirSync(dirname(file), { recursive: true })
        const initial = { tracked: [sandbox.path], custom: { keep: true } }
        writeFileSync(file, JSON.stringify(initial))
        const updated = { status: 0, stdout: 'Configuration updated.\n', stderr: '' }
        expect(run([entry, 'config', '--host', '::1'])).toMatchObject(updated)
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...initial, host: '::1' })
        expect(run([entry, 'config', '--port', '65535'])).toMatchObject(updated)
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
            ...initial,
            host: '::1',
            port: 65535
        })
        const args = [entry, 'config', '--port', '1', '--host', 'example.test']
        expect(run(args)).toMatchObject(updated)
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
            ...initial,
            host: 'example.test',
            port: 1
        })
        utimesSync(file, 1000000000, 1000000000)
        const before = statSync(file)
        expect(run(args)).toMatchObject({ ...updated, stdout: 'Configuration unchanged.\n' })
        expect(statSync(file).mtimeMs).toBe(before.mtimeMs)
    })

    test('config --secure updates a legacy file only when the effective value changes', () => {
        mkdirSync(dirname(file), { recursive: true })
        const settings = { tracked: [sandbox.path], extra: 'keep' }
        const original = JSON.stringify(settings)
        writeFileSync(file, original)
        const args = [entry, 'config', '--secure']
        const unchanged = { status: 0, stdout: 'Configuration unchanged.\n', stderr: '' }
        expect(run([...args, 'true'])).toMatchObject(unchanged)
        expect(readFileSync(file, 'utf8')).toBe(original)
        expect(run([...args, 'false']).status).toBe(0)
        expect(saved()).toEqual({ ...settings, secure: false })
        expect(run([...args, 'false'])).toMatchObject(unchanged)
        expect(run([...args, 'true']).status).toBe(0)
        expect(saved()).toEqual({ ...settings, secure: true })
    })

    test.each([
        ['--host'],
        ['--port'],
        ['--secure'],
        ['--recert', '--recert-ca'],
        ['--recert-ca', 'yes'],
        ['--recert', '--path'],
        ['--port', '8080', '--recert-ca'],
        ['--recert-ca', '--secure', 'false'],
        ['--secure', 'false', '--secure', 'true'],
        ['--secure', 'true', '--path'],
        ['--secure', '1'],
        ['--secure', 'False'],
        ['--port', '8080', '--secure', 'yes'],
        ['--secure', 'false', '--port', '0'],
        ['--host', '--port', '8080'],
        ['--path', '--host', 'localhost'],
        ['--port', '8080', '--path'],
        ['--path', '--path'],
        ['--host', 'one', '--host', 'two'],
        ['--port', '80', '--port', '81'],
        ['--tracked', '[]'],
        ['--help'],
        ['--host', 'localhost', '--port', '0'],
        ['--port', '65536'],
        ['--port', '1.5'],
        ['--port', '1e3'],
        ['--port', '0x50'],
        ['--port', ''],
        ['--port', '8080', '--host', 'bad host'],
        ['--host', ''],
        ['--host', 'http://localhost']
    ])('rejects invalid config arguments without partial changes (case %#)', (...args) => {
        mkdirSync(dirname(file), { recursive: true })
        const text = '{"host":"127.0.0.1","port":9448}'
        writeFileSync(file, text)
        const result = run([entry, 'config', ...args])
        expect(result.status).toBe(2)
        expect(result.stdout).toBe('')
        expect(result.stderr).toContain('Usage: januslens config')
        expect(readFileSync(file, 'utf8')).toBe(text)
    })

    test('config --path remains available when the file is unreadable as UTF-8', () => {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, Buffer.from([0xff]))
        expect(run([entry, 'config', '--path'])).toMatchObject({
            status: 0,
            stdout: `${file}\n`,
            stderr: ''
        })
        expect(run([entry, 'config'])).toMatchObject({
            status: 1,
            stdout: '',
            stderr: expect.stringContaining('Cannot read configuration')
        })
    })

    test('a blocked configuration directory reports the failure only on stderr', () => {
        mkdirSync(dirname(dirname(file)), { recursive: true })
        writeFileSync(dirname(file), 'obstruction')
        const result = run([entry, 'config'])
        expect(result.status).toBe(1)
        expect(result.stdout).toBe('')
        expect(result.stderr).toContain('Could not initialize JanusLens configuration')
        expect(result.stderr).toContain(dirname(file))
        expect(readFileSync(dirname(file), 'utf8')).toBe('obstruction')
    })

    describe('compiled package', () => {
        let pkg: ReturnType<typeof mkdtempDisposableSync>
        let hook: string

        beforeAll(() => {
            pkg = mkdtempDisposableSync(join(tmpdir(), 'januslens-package-'))
            const compiler = fileURLToPath(
                new URL('../node_modules/typescript/bin/tsc', import.meta.url)
            )
            const project = fileURLToPath(new URL('../tsconfig.json', import.meta.url))
            execFileSync(
                process.execPath,
                [compiler, '--project', project, '--outDir', join(pkg.path, 'dist')],
                { cwd: pkg.path, stdio: 'inherit' }
            )
            copyFileSync(
                new URL('../package.json', import.meta.url),
                join(pkg.path, 'package.json')
            )
            hook = join(pkg.path, 'scripts', 'postinstall.js')
            symlinkSync(
                fileURLToPath(new URL('../node_modules', import.meta.url)),
                join(pkg.path, 'node_modules'),
                'junction'
            )
            mkdirSync(dirname(hook))
            copyFileSync(new URL('../scripts/postinstall.js', import.meta.url), hook)
        }, 30000)
        afterAll(() => pkg.remove())

        test('compiled tracking commands accept a relative file and untrack from a nested directory', () => {
            const cli = join(pkg.path, metadata.bin.januslens)
            const root = createRepository()
            const nested = join(root, 'sub')
            mkdirSync(nested)
            writeFileSync(join(nested, 'file.txt'), 'sample')
            expect(run([cli, 'track', 'Example Project/sub/file.txt']).status).toBe(0)
            expect(run([cli, 'list'])).toMatchObject({
                status: 0,
                stdout: `Example Project  ${root}\n`,
                stderr: ''
            })
            expect(run([cli, 'untrack'], nested).status).toBe(0)
            expect(saved().tracked).toEqual([])
        })

        test('compiled config initializes, displays, updates and refuses to overwrite invalid files', () => {
            const args = [join(pkg.path, metadata.bin.januslens), 'config']
            const first = run(args)
            expect(first).toMatchObject({
                status: 0,
                stdout: readFileSync(file, 'utf8'),
                stderr: ''
            })
            expect(JSON.parse(first.stdout)).toEqual({
                host: '0.0.0.0',
                port: 9448,
                secure: true,
                tracked: []
            })
            const update = ['--host', '127.0.0.1', '--secure', 'false', '--port', '8080']
            expect(run([...args, ...update])).toMatchObject({
                status: 0,
                stdout: 'Configuration updated.\n',
                stderr: ''
            })
            expect(JSON.parse(run(args, pkg.path).stdout)).toEqual({
                host: '127.0.0.1',
                port: 8080,
                secure: false,
                tracked: []
            })
            for (const invalid of ['malformed JSON', '{"port":0,"tracked":null}']) {
                writeFileSync(file, invalid)
                expect(run(args, pkg.path)).toMatchObject({
                    status: 0,
                    stdout: invalid,
                    stderr: ''
                })
                expect(run([...args, '--path'])).toMatchObject({
                    status: 0,
                    stdout: `${file}\n`,
                    stderr: ''
                })
                expect(run([...args, '--port', '8123'])).toMatchObject({
                    status: 1,
                    stdout: '',
                    stderr: expect.stringContaining(file)
                })
                expect(readFileSync(file, 'utf8')).toBe(invalid)
            }
        })

        test('compiled renewal preserves the CA and requires interactive approval to replace it', () => {
            const args = [join(pkg.path, metadata.bin.januslens), 'config']
            const directory = join(dirname(file), 'certificates')
            const certificate = (name: string) =>
                new X509Certificate(readFileSync(join(directory, name)))
            const snapshot = () =>
                readdirSync(directory)
                    .sort()
                    .map((name) => {
                        const path = join(directory, name)
                        return [
                            name,
                            createHash('sha256').update(readFileSync(path)).digest('hex'),
                            statSync(path).mtimeMs
                        ]
                    })
            expect(run([...args, '--recert']).status).toBe(0)
            const initial = snapshot()
            const ca = certificate('ca.crt')
            const original = readFileSync(file, 'utf8')
            const renewed = run([...args, '--recert'])
            expect(renewed.status).toBe(0)
            expect(renewed.stdout).toContain('The CA is unchanged.')
            const before = snapshot()
            expect(before.slice(0, 2)).toEqual(initial.slice(0, 2))
            expect(certificate('server.crt').verify(ca.publicKey)).toBe(true)
            // Simulate terminal streams in the child only. A real pipe must never authorize replacement.
            const tty = 'process.stdin.isTTY = process.stderr.isTTY = true'
            const replace = (input: string, interactive = true) => {
                const flags = interactive
                    ? ['--import', `data:text/javascript,${encodeURIComponent(tty)}`]
                    : []
                return spawnSync(process.execPath, [...flags, ...args, '--recert-ca'], {
                    cwd: sandbox.path,
                    env,
                    input,
                    encoding: 'utf8',
                    timeout: 10000
                })
            }
            const warning =
                'Replacing the certificate authority will invalidate existing device trust for new server certificates. You will need to install the new CA certificate on each reviewing device. Continue? [y/N]'
            expect(replace('y\n', false)).toMatchObject({
                status: 1,
                stdout: '',
                stderr: expect.stringContaining('interactive terminal')
            })
            expect(snapshot()).toEqual(before)
            for (const input of ['\n', 'n\n', 'maybe\n', '', '\x03']) {
                const cancelled = replace(input)
                expect(cancelled).toMatchObject({ status: 1, stdout: '' })
                expect(cancelled.stderr).toContain(warning)
                expect(cancelled.stderr).toContain('cancelled')
                expect(snapshot()).toEqual(before)
            }
            const confirmed = replace('Y\n')
            expect(confirmed.status).toBe(0)
            expect(confirmed.stderr).toContain(warning)
            expect(confirmed.stdout).toContain('Install the new ca.crt')
            expect(confirmed.stdout).toContain('Restart')
            const next = certificate('ca.crt')
            expect(next.fingerprint256).not.toBe(ca.fingerprint256)
            expect(certificate('server.crt').verify(next.publicKey)).toBe(true)
            expect(certificate('server.crt').verify(ca.publicKey)).toBe(false)
            expect(readFileSync(file, 'utf8')).toBe(original)
        }, 30000)

        test('the install hook skips local installs, initializes globally and preserves upgrades', () => {
            const silent = { status: 0, stdout: '', stderr: '' }
            expect(run([hook])).toMatchObject(silent)
            expect(existsSync(file)).toBe(false)
            env.npm_config_global = 'true'
            expect(run([hook])).toMatchObject(silent)
            const directory = join(dirname(file), 'certificates')
            const server = () => new X509Certificate(readFileSync(join(directory, 'server.crt')))
            const ca = new X509Certificate(readFileSync(join(directory, 'ca.crt')))
            const original = server()
            expect(original.verify(ca.publicKey)).toBe(true)
            expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
                host: '0.0.0.0',
                port: 9448,
                secure: true,
                tracked: []
            })
            writeFileSync(file, 'user settings')
            expect(run([hook])).toMatchObject(silent)
            expect(readFileSync(file, 'utf8')).toBe('user settings')
            expect(server().fingerprint256).toBe(original.fingerprint256)
            writeFileSync(join(directory, 'ca.key'), 'damaged private material')
            const warning = run([hook])
            expect(warning.status).toBe(0)
            expect(warning.stderr).toContain('Restore the matching, valid ca.crt and ca.key')
            expect(warning.stderr).not.toContain('damaged private material')
            expect(server().fingerprint256).toBe(original.fingerprint256)
        })

        test('a blocked global install warns and leaves initialization to the CLI', () => {
            mkdirSync(file, { recursive: true })
            env.npm_config_location = 'global'
            expect(run([hook])).toMatchObject({
                status: 0,
                stdout: '',
                stderr: expect.stringContaining('retry on first use')
            })
        })
    })
})
