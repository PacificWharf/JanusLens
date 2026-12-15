import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import metadata from '../package.json' with { type: 'json' }
import { dispatch } from '../src/cli/dispatch.ts'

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
        expect(message.includes('not yet implemented')).toBe(!['help', 'version'].includes(name))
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
        ['config'],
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
    test.each([[], ['help', 'logs'], ['version'], ['start'], ['--version'], ['logs', 'bad']])(
        'routes output and sets the exit code for case %#',
        (...args) => {
            const result = spawnSync(process.execPath, [entry, ...args], {
                cwd: tmpdir(),
                encoding: 'utf8'
            })
            const { code, message } = dispatch(args)
            expect(result.error).toBeUndefined()
            expect(result.status).toBe(code)
            expect(result.stdout).toBe(code === 0 ? `${message}\n` : '')
            expect(result.stderr).toBe(code === 0 ? '' : `${message}\n`)
        }
    )
})
