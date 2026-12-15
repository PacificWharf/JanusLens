import { execFileSync, spawnSync } from 'node:child_process'
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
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
    test('bare invocation and help show the same ordered command groups', () => {
        const menu = dispatch([])
        expect(menu.code).toBe(0)
        expect(menu).toEqual(dispatch(['help']))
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
            'version',
            'help [command]'
        ])
        expect(menu.message).toContain('januslens help <command>')
    })

    test.each(topics)('provides specific usage and availability for %s', (name) => {
        const { code, message } = dispatch(['help', name])
        expect(code).toBe(0)
        expect(message).toContain(`Usage: januslens ${name}`)
        expect(message.includes('not yet implemented')).toBe(
            !['help', 'version', 'config'].includes(name)
        )
    })

    test('explains the default log count, all form and monitor interruption', () => {
        const { message } = dispatch(['help', 'logs'])
        expect(message).toContain('20 entries')
        expect(message).toContain('januslens logs all')
        expect(dispatch(['help', 'monitor']).message).toContain('Ctrl+C')
    })

    test('reads the package version', () => {
        expect(dispatch(['version'])).toEqual({ code: 0, message: metadata.version })
    })
})

describe('argument validation', () => {
    test.each([
        ['start'],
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
    ])('recognizes %s without claiming success (case %#)', (...args) => {
        const { code, message } = dispatch(args)
        expect(code).toBe(1)
        expect(message).toContain(`januslens ${args[0]}`)
        expect(message).toContain('not yet implemented')
    })

    test.each(['--help', '--version', '-h', '-v', 'unknown', 'toString', '__proto__', '', 'HELP'])(
        'rejects %j as both a command and a help topic',
        (name) => {
            const result = dispatch([name])
            expect(result.code).toBe(2)
            expect(result.message).toContain('Unknown command')
            expect(result.message).toContain('januslens help')
            expect(dispatch(['help', name])).toEqual(result)
        }
    )

    test.each(topics)('rejects surplus arguments to %s before dispatch', (name) => {
        const args = ['track', 'untrack', 'logs', 'help'].includes(name) ? ['one', 'two'] : ['one']
        const { code, message } = dispatch([name, ...args])
        expect(code).toBe(2)
        expect(message).toContain(`Usage: januslens ${name}`)
    })

    test.each(['0', '-1', '+2', '1.5', '1e2', '4x', ' 4', '', 'ALL', '--help', '--version'])(
        'rejects invalid log count %j',
        (count) => {
            const { code, message } = dispatch(['logs', count])
            expect(code).toBe(2)
            expect(message).toContain('positive integer')
            expect(message).toContain('januslens logs all')
        }
    )

    test.each(['track', 'untrack'])('rejects blank paths and flags for %s', (name) => {
        for (const value of ['', '  ', '--help', '--version']) {
            expect(dispatch([name, value]).code).toBe(2)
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

    test.each([[], ['help', 'logs'], ['version'], ['start'], ['--version'], ['logs', 'bad']])(
        'routes output and sets the exit code for case %#',
        (...args) => {
            const result = run([entry, ...args])
            const { code, message } = dispatch(args)
            expect(result.error).toBeUndefined()
            expect(result.status).toBe(code)
            expect(result.stdout).toBe(code === 0 ? `${message}\n` : '')
            expect(result.stderr).toBe(code === 0 ? '' : `${message}\n`)
            expect(existsSync(file)).toBe(true)
        }
    )

    test('config prints only the absolute path from different working directories', () => {
        const other = join(sandbox.path, 'another directory')
        mkdirSync(other)
        for (const cwd of [sandbox.path, other]) {
            expect(run([entry, 'config'], cwd)).toMatchObject({
                status: 0,
                stdout: `${file}\n`,
                stderr: ''
            })
        }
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

        test('config initializes without install scripts and preserves existing bytes', () => {
            const args = [join(pkg.path, metadata.bin.januslens), 'config']
            const success = { status: 0, stdout: `${file}\n`, stderr: '' }
            expect(run(args)).toMatchObject(success)
            expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
                host: '0.0.0.0',
                port: 9448,
                tracked: []
            })
            for (const invalid of ['malformed JSON', '{"port":0,"tracked":null}']) {
                writeFileSync(file, invalid)
                expect(run(args, pkg.path)).toMatchObject(success)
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
