import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals'
import { configPath, initializeConfig } from '../src/config.ts'

describe('platform configuration paths', () => {
    test('Linux honors an absolute XDG override', () => {
        expect(configPath('linux', { XDG_CONFIG_HOME: '/custom settings/' }, '/home/test')).toBe(
            '/custom settings/januslens/config.json'
        )
    })

    test.each([undefined, '', 'relative/path'])(
        'Linux falls back to home for XDG value %j',
        (value) => {
            expect(configPath('linux', { XDG_CONFIG_HOME: value }, '/home/test')).toBe(
                '/home/test/.config/januslens/config.json'
            )
        }
    )

    test('macOS uses Application Support even with an XDG override', () => {
        expect(configPath('darwin', { XDG_CONFIG_HOME: '/ignored' }, '/Users/Test User')).toBe(
            '/Users/Test User/Library/Application Support/januslens/config.json'
        )
    })

    test.each([String.raw`C:\Users\Test User\AppData\Roaming`, String.raw`\\host\share\user`])(
        'Windows uses the roaming directory %s',
        (APPDATA) => {
            expect(configPath('win32', { APPDATA }, 'ignored')).toBe(
                String.raw`${APPDATA}\januslens\config.json`
            )
        }
    )

    test.each([undefined, '', 'relative', 'C:relative', '\\relative'])(
        'Windows rejects missing or drive-dependent APPDATA %j',
        (APPDATA) => {
            expect(() => configPath('win32', { APPDATA }, 'ignored')).toThrow('APPDATA')
        }
    )

    test('never resolves a relative home directory against the working directory', () => {
        expect(() => configPath('linux', {}, 'relative')).toThrow('absolute home directory')
    })

    test('reports unsupported platforms', () => {
        expect(() => configPath('freebsd', {}, '/home/test')).toThrow('Unsupported platform')
    })
})

describe('configuration initialization', () => {
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let file: string

    beforeEach(() => {
        sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens-config-'))
        file = join(sandbox.path, 'nested', 'januslens', 'config.json')
    })
    afterEach(() => sandbox.remove())

    test('creates missing directories and writes defaults once', () => {
        initializeConfig(file)
        const original = readFileSync(file, 'utf8')
        expect(JSON.parse(original)).toEqual({ host: '0.0.0.0', port: 9448, tracked: [] })
        initializeConfig(file)
        expect(readFileSync(file, 'utf8')).toBe(original)
    })

    test.each(['', 'not JSON', '{ "port": 1234 }\r\n'])(
        'leaves existing bytes intact (case %#)',
        (contents) => {
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(file, contents)
            initializeConfig(file)
            expect(readFileSync(file, 'utf8')).toBe(contents)
        }
    )

    test('rejects a directory occupying the configuration file path', () => {
        mkdirSync(file, { recursive: true })
        expect(() => initializeConfig(file)).toThrow(file)
    })
})
