import {
    existsSync,
    mkdirSync,
    mkdtempDisposableSync,
    readFileSync,
    statSync,
    utimesSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals'
import {
    configPath,
    initializeConfig,
    parseConfig,
    readConfig,
    validateConfig
} from '../src/config.ts'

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
        expect(JSON.parse(original)).toEqual({
            host: '0.0.0.0',
            port: 9448,
            secure: true,
            tracked: []
        })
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

describe('read-only configuration', () => {
    let sandbox: ReturnType<typeof mkdtempDisposableSync>
    let file: string

    beforeEach(() => {
        sandbox = mkdtempDisposableSync(join(tmpdir(), 'januslens settings-'))
        file = join(sandbox.path, 'config.json')
    })
    afterEach(() => sandbox.remove())

    // Backdate each fixture so even a rewrite of identical bytes is observable.
    const read = (source: string) => {
        writeFileSync(file, source)
        utimesSync(file, 1000000000, 1000000000)
        const before = statSync(file)
        try {
            return readConfig(file)
        } finally {
            expect(readFileSync(file, 'utf8')).toBe(source)
            expect(statSync(file).mtimeMs).toBe(before.mtimeMs)
        }
    }

    test('distinguishes a missing file from an unreadable path without initializing either', () => {
        expect(() => readConfig(file)).toThrow(`Configuration file not found at ${file}`)
        expect(existsSync(file)).toBe(false)
        mkdirSync(file)
        expect(() => readConfig(file)).toThrow(`Cannot read configuration at ${file}`)
        expect(statSync(file).isDirectory()).toBe(true)
    })

    test('supplies independent defaults for missing properties', () => {
        const first = read('{}')
        expect(first).toStrictEqual({
            config: { host: '0.0.0.0', port: 9448, secure: true, tracked: [] },
            unknownProperties: {}
        })
        first.config.tracked.push(sandbox.path)
        expect(read('{\r\n  "port": 8080\r\n}\r\n').config).toEqual({
            host: '0.0.0.0',
            port: 8080,
            secure: true,
            tracked: []
        })
    })

    test('preserves unknown data including special keys separately from effective settings', () => {
        const extra =
            '{"__proto__":{"host":"ignored"},"constructor":null,"future":[{"a":false},1,"two"]}'
        const { config, unknownProperties } = read(extra)
        expect(unknownProperties).toStrictEqual(JSON.parse(extra))
        expect(Object.hasOwn(unknownProperties, '__proto__')).toBe(true)
        expect(config).toStrictEqual({ host: '0.0.0.0', port: 9448, secure: true, tracked: [] })
    })

    test('keeps first occurrences and spelling without resolving or probing tracked paths', () => {
        const first = join(sandbox.path, 'missing directory')
        const second = join(sandbox.path, 'Other')
        const alias = `${first}${sep}..${sep}Other`
        const tracked = [second, first, first, alias, second, `${first}${sep}`]
        const host = 'unresolvable.invalid'
        const port = 1
        expect(read(JSON.stringify({ host, port, tracked })).config).toEqual({
            host,
            port,
            secure: true,
            tracked: [second, first, alias, `${first}${sep}`]
        })
        expect(existsSync(first)).toBe(false)
        expect(existsSync(second)).toBe(false)
    })

    test.each(['', ' ', 'not json', '{"port":', '{"host":"localhost",}', '{} {}'])(
        'reports malformed JSON with the path (case %#)',
        (text) => {
            expect(() => read(text)).toThrow(`Malformed JSON in ${file}`)
        }
    )

    test('reports syntax locations when available and omits excerpts of settings', () => {
        expect(() => read('{\n  "port": 80,\n}')).toThrow(/line 3 column 1/)
        expect(() => read('{"extra":private}')).toThrow(
            new SyntaxError(`Malformed JSON in ${file}: Unexpected token in JSON input`)
        )
    })

    test.each(['null', 'false', '0', '"text"', '[]', '[{}]'])(
        'rejects a non-object root %s',
        (text) => {
            expect(() => read(text)).toThrow(
                `Invalid configuration at ${file}: expected a JSON object`
            )
        }
    )

    test('reports every invalid property and array index together without dumping unrelated data', () => {
        const text = JSON.stringify({
            host: 'bad\nhost',
            port: '9448',
            secure: 'false',
            tracked: [false, sandbox.path, 'relative', null],
            extra: 'private'
        })
        expect(() => read(text)).toThrow(
            new TypeError(
                [
                    `Invalid configuration at ${file}:`,
                    'host: expected an IP address or hostname, received "bad\\nhost"',
                    'port: expected an integer from 1 to 65535, received "9448"',
                    'secure: expected a boolean, received "false"',
                    'tracked[0]: expected an absolute path, received false',
                    'tracked[2]: expected an absolute path, received "relative"',
                    'tracked[3]: expected an absolute path, received null'
                ].join('\n')
            )
        )
    })

    test('rejects explicit nulls instead of applying defaults', () => {
        expect(() => read('{"host":null,"port":null,"tracked":null}')).toThrow(
            /host: .*received null\nport: .*received null\ntracked: .*received null/
        )
    })

    const longestName = [63, 63, 63, 61].map((size) => 'a'.repeat(size)).join('.')
    test.each([
        '0.0.0.0',
        '192.0.2.1',
        '::',
        '::1',
        '2001:db8::1',
        '::ffff:192.0.2.1',
        'localhost',
        'a',
        '123-node.local',
        'Server.Example.',
        'münchen.example',
        longestName
    ])('accepts host %s without changing it', (host) => {
        expect(read(JSON.stringify({ host })).config.host).toBe(host)
    })

    test.each([
        '',
        ' ',
        'host name',
        'a\nb',
        'localhost ',
        'https://host',
        'host:80',
        'test/path',
        'a%62',
        '[::1]',
        '2001:::1',
        '256.1.2.3',
        '127.1',
        '01.2.3.4',
        'a_b',
        '-bad',
        'bad-.test',
        '.test',
        'a..b',
        'a..',
        'a'.repeat(64),
        `${longestName}a`,
        true,
        123,
        {}
    ])('rejects an invalid host (case %#)', (host) => {
        expect(() => read(JSON.stringify({ host }))).toThrow(
            'host: expected an IP address or hostname'
        )
    })

    test.each([1, 9448, 65535])('accepts port %i', (port) => {
        expect(read(JSON.stringify({ port })).config.port).toBe(port)
    })

    test.each(['0', '-1', '65536', '1.5', '"80"', 'false', '[]', '{}', '1e999'])(
        'rejects port %s without coercion',
        (port) => {
            expect(() => read(`{"port":${port}}`)).toThrow(
                'port: expected an integer from 1 to 65535'
            )
        }
    )

    test.each([true, false])('recognizes secure=%s as a known setting', (secure) => {
        const { config, unknownProperties } = read(JSON.stringify({ secure }))
        expect(config.secure).toBe(secure)
        expect(unknownProperties).toEqual({})
    })

    test.each([null, 0, 1, 'true', 'false', [], {}])(
        'rejects non-boolean secure values without coercion (case %#)',
        (secure) => {
            expect(() => read(JSON.stringify({ secure }))).toThrow('secure: expected a boolean')
        }
    )

    test.each([true, 0, {}, 'directory'])(
        'rejects a non-array tracked value (case %#)',
        (tracked) => {
            expect(() => read(JSON.stringify({ tracked }))).toThrow(
                'tracked: expected an array of absolute paths'
            )
        }
    )

    test('rejects relative, empty, NUL-containing and non-string paths', () => {
        const tracked = [
            '',
            '.',
            '../repo',
            '~/repo',
            'C:relative',
            `${sandbox.path}\0bad`,
            {},
            [],
            12
        ]
        expect(() => read(JSON.stringify({ tracked }))).toThrow(
            new RegExp(
                tracked.map((_, i) => `tracked\\[${i}\\]: expected an absolute path`).join('.*\\n')
            )
        )
    })

    test('text and object validation work independently of disk and leave input intact', () => {
        const tracked = Object.freeze([sandbox.path, sandbox.path])
        const input = Object.freeze({ tracked, custom: { enabled: true } })
        const result = validateConfig(input, file)
        expect(result).toEqual(parseConfig(JSON.stringify(input), file))
        expect(result.config.tracked).toEqual([sandbox.path])
        expect(result.unknownProperties).toEqual({ custom: { enabled: true } })
        expect(existsSync(file)).toBe(false)
    })
})
