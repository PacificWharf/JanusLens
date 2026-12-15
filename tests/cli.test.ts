import { execFileSync, spawnSync } from 'node:child_process'
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
    statSync,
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
            'start',
            'stop',
            'restart',
            'status',
            'track [path]',
            'untrack [path]',
            'list',
            'logs [count]',
            'logs all',
            'monitor',
            'config',
            'config --path',
            'config --host <host>',
            'config --port <port>',
            'version',
            'help [command]'
        ])
        expect(menu.message).toContain('januslens help <command>')
    })

    test.each(topics)('provides specific usage and availability for %s', async (name) => {
        const { code, message } = await dispatch(['help', name])
        expect(code).toBe(0)
        expect(message).toContain(`Usage: januslens ${name}`)
        expect(message.includes('not yet implemented')).toBe(
            !['help', 'version', 'config', 'start'].includes(name)
        )
    })

    test('explains the default log count, all form and monitor interruption', async () => {
        const { message } = await dispatch(['help', 'logs'])
        expect(message).toContain('20 entries')
        expect(message).toContain('januslens logs all')
        expect((await dispatch(['help', 'monitor'])).message).toContain('Ctrl+C')
    })

    test('explains how to show the file, locate it and change both settings together', async () => {
        const { message } = await dispatch(['help', 'config'])
        expect(message).toContain('Show the saved configuration JSON.')
        expect(message).toContain('januslens config --path')
        expect(message).toContain('januslens config --host 127.0.0.1 --port 9448')
    })

    test('reads the package version', async () => {
        expect(await dispatch(['version'])).toEqual({ code: 0, message: metadata.version })
    })
})

describe('argument validation', () => {
    test.each([
        ['stop'],
        ['restart'],
        ['status'],
        ['track'],
        ['track', 'folder with spaces'],
        ['untrack'],
        ['untrack', './-name'],
        ['list'],
        ['monitor'],
        ['logs'],
        ['logs', '1'],
        ['logs', '2000'],
        ['logs', 'all']
    ])('recognizes %s without claiming success (case %#)', async (...args) => {
        const { code, message } = await dispatch(args)
        expect(code).toBe(1)
        expect(message).toContain(`januslens ${args[0]}`)
        expect(message).toContain('not yet implemented')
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

    test.each([[], ['help', 'logs'], ['version'], ['stop'], ['--version'], ['logs', 'bad']])(
        'routes output and sets the exit code for case %#',
        async (...args) => {
            const result = run([entry, ...args])
            const { code, message } = await dispatch(args)
            expect(result.error).toBeUndefined()
            expect(result.status).toBe(code)
            expect(result.stdout).toBe(code === 0 ? `${message}\n` : '')
            expect(result.stderr).toBe(code === 0 ? '' : `${message}\n`)
            expect(existsSync(file)).toBe(true)
        }
    )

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

    test.each([
        ['--host'],
        ['--port'],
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
            mkdirSync(dirname(hook))
            copyFileSync(new URL('../scripts/postinstall.js', import.meta.url), hook)
        }, 30000)
        afterAll(() => pkg.remove())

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
                tracked: []
            })
            expect(run([...args, '--host', '127.0.0.1', '--port', '8080'])).toMatchObject({
                status: 0,
                stdout: 'Configuration updated.\n',
                stderr: ''
            })
            expect(JSON.parse(run(args, pkg.path).stdout)).toEqual({
                host: '127.0.0.1',
                port: 8080,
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

        test('the install hook skips local installs, initializes globally and preserves upgrades', () => {
            const silent = { status: 0, stdout: '', stderr: '' }
            expect(run([hook])).toMatchObject(silent)
            expect(existsSync(file)).toBe(false)
            env.npm_config_global = 'true'
            expect(run([hook])).toMatchObject(silent)
            expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
                host: '0.0.0.0',
                port: 9448,
                tracked: []
            })
            writeFileSync(file, 'user settings')
            expect(run([hook])).toMatchObject(silent)
            expect(readFileSync(file, 'utf8')).toBe('user settings')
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
