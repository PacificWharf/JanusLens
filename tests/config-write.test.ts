import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'

// Keep real files and inject one-shot failures at the same boundaries on every platform.
const open = jest.fn(fs.openSync)
const write = jest.fn(fs.writeFileSync)
const setMode = jest.fn(fs.fchmodSync)
const flush = jest.fn(fs.fsyncSync)
const close = jest.fn(fs.closeSync)
const rename = jest.fn(fs.renameSync)
const remove = jest.fn(fs.rmSync)
jest.unstable_mockModule('node:fs', () => ({
    ...fs,
    openSync: open,
    writeFileSync: write,
    fchmodSync: setMode,
    fsyncSync: flush,
    closeSync: close,
    renameSync: rename,
    rmSync: remove
}))

const { readConfig, writeConfig } = await import('../src/config.ts')

describe('atomic configuration writes', () => {
    let sandbox: ReturnType<typeof fs.mkdtempDisposableSync>
    let file: string
    const original = '{ "port": 8080, "extra": true }\r\n'

    beforeEach(() => {
        sandbox = fs.mkdtempDisposableSync(join(tmpdir(), 'januslens write-'))
        file = join(fs.realpathSync(sandbox.path), 'config.json')
        fs.writeFileSync(file, original, { mode: 0o600 })
        fs.utimesSync(file, 1000000000, 1000000000)
    })
    afterEach(() => sandbox.remove())

    const expectOriginal = (text = original) => {
        expect(fs.readFileSync(file, 'utf8')).toBe(text)
        expect(fs.readdirSync(sandbox.path)).toEqual(['config.json'])
    }

    test('writes and closes a complete, formatted sibling before replacing the original', () => {
        const expected = '{\n    "port": 9000,\n    "extra": true\n}\n'
        rename.mockImplementationOnce((from, to) => {
            expect(dirname(String(from))).toBe(dirname(file))
            expect(from).not.toBe(file)
            expect(to).toBe(file)
            expect(fs.readFileSync(file, 'utf8')).toBe(original)
            expect(fs.readFileSync(from, 'utf8')).toBe(expected)
            expect(flush).toHaveBeenCalledTimes(1)
            expect(close).toHaveBeenCalledTimes(1)
            fs.renameSync(from, to)
        })
        expect(writeConfig({ port: 9000 }, file)).toBe(true)
        expect(open).toHaveBeenCalledWith(rename.mock.calls[0][0], 'wx', 0o600)
        expect(fs.readFileSync(file, 'utf8')).toBe(expected)
        expect(readConfig(file).config.port).toBe(9000)
        expect(fs.readdirSync(sandbox.path)).toEqual(['config.json'])
        expect(remove).not.toHaveBeenCalled()
    })

    test('uses distinct temporary names and preserves unknown fields across updates', () => {
        const source = '{"__proto__":{"port":1},"extra":[null,{"field":"café"}],"port":8080}'
        fs.writeFileSync(file, source)
        const tracked = [join(sandbox.path, 'missing repository')]
        expect(writeConfig({ host: '::1' }, file)).toBe(true)
        expect(writeConfig({ tracked }, file)).toBe(true)
        expect(rename.mock.calls[0][0]).not.toBe(rename.mock.calls[1][0])
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toStrictEqual({
            ...JSON.parse(source),
            host: '::1',
            tracked
        })
        expect(fs.readdirSync(sandbox.path)).toEqual(['config.json'])
    })

    test('preserves numeric values outside JavaScript precision in unknown fields', () => {
        const source = '{"future":{"id":123456789012345678901,"values":[1e999,-0]}}'
        fs.writeFileSync(file, source)
        expect(writeConfig({ port: 9000 }, file)).toBe(true)
        const text = fs.readFileSync(file, 'utf8')
        expect(text).toContain('123456789012345678901')
        expect(text).toContain('1e999')
        expect(text).toContain('-0')
    })

    test('preserves omitted defaults and duplicate paths on unrelated edits', () => {
        const tracked = [sandbox.path, sandbox.path]
        fs.writeFileSync(file, JSON.stringify({ tracked }))
        const { config } = readConfig(file)
        expect(writeConfig({ ...config, port: 8123 }, file)).toBe(true)
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ tracked, port: 8123 })
    })

    test('skips all writes for equivalent settings including defaults and duplicate paths', () => {
        const before = fs.statSync(file)
        expect(writeConfig({}, file)).toBe(false)
        expect(writeConfig({ secure: true }, file)).toBe(false)
        expect(writeConfig({ tracked: [], host: '0.0.0.0', port: 8080 }, file)).toBe(false)
        expectOriginal()
        expect(fs.statSync(file).mtimeMs).toBe(before.mtimeMs)
        const source = JSON.stringify({ tracked: [sandbox.path, sandbox.path] })
        fs.writeFileSync(file, source)
        expect(writeConfig({ tracked: [sandbox.path] }, file)).toBe(false)
        expectOriginal(source)
        expect(open).not.toHaveBeenCalled()
        expect(write).not.toHaveBeenCalled()
        expect(rename).not.toHaveBeenCalled()
    })

    test('refuses invalid modifications before creating a temporary file', () => {
        expect(() =>
            writeConfig({ host: 'bad host', port: 0, tracked: ['relative'] }, file)
        ).toThrow(/host: .*\nport: .*\ntracked\[0\]: /)
        expect(open).not.toHaveBeenCalled()
        expectOriginal()
    })

    test.each(['{', 'null', '[]', '{"port":0}', '{"secure":1}', '{"tracked":["relative"]}'])(
        'does not repair invalid existing content %s',
        (source) => {
            fs.writeFileSync(file, source)
            expect(() => writeConfig({ port: 9000, tracked: [] }, file)).toThrow(file)
            expect(open).not.toHaveBeenCalled()
            expectOriginal(source)
        }
    )

    test('does not replace invalid UTF-8 bytes inside a JSON string', () => {
        const bytes = Buffer.concat([
            Buffer.from('{"extra":"'),
            Buffer.from([0xff]),
            Buffer.from('"}')
        ])
        fs.writeFileSync(file, bytes)
        expect(() => writeConfig({ port: 9000 }, file)).toThrow(file)
        expect(open).not.toHaveBeenCalled()
        expect(fs.readFileSync(file)).toEqual(bytes)
    })

    test('leaves a missing destination to the initializer', () => {
        const missing = join(sandbox.path, 'missing.json')
        expect(() => writeConfig({ port: 9000 }, missing)).toThrow('Configuration file not found')
        expect(open).not.toHaveBeenCalled()
        expectOriginal()
    })

    test('never removes a file belonging to another caller after a temporary name collision', () => {
        open.mockImplementationOnce((path, flags, mode) => {
            fs.writeFileSync(path, 'occupied', { flag: 'wx' })
            return fs.openSync(path, flags, mode)
        })
        expect(() => writeConfig({ port: 9000 }, file)).toThrow(/create temporary file.*EEXIST/)
        expect(fs.readFileSync(open.mock.calls[0][0], 'utf8')).toBe('occupied')
        expect(fs.readFileSync(file, 'utf8')).toBe(original)
        expect(remove).not.toHaveBeenCalled()
    })

    test('closes and removes a partially written temporary file', () => {
        write.mockImplementationOnce((fd) => {
            fs.writeFileSync(fd, '{"port":')
            throw new Error('disk full')
        })
        expect(() => writeConfig({ port: 9000 }, file)).toThrow(/write temporary file.*disk full/)
        expect(close).toHaveBeenCalledTimes(1)
        expect(rename).not.toHaveBeenCalled()
        expectOriginal()
    })

    test('aborts replacement when flushing fails', () => {
        flush.mockImplementationOnce(() => {
            throw new Error('flush failed')
        })
        expect(() => writeConfig({ port: 9000 }, file)).toThrow('flush failed')
        expect(close).toHaveBeenCalledTimes(1)
        expect(rename).not.toHaveBeenCalled()
        expectOriginal()
    })

    test('does not rename a temporary file if closing it reports an error', () => {
        close.mockImplementationOnce((fd) => {
            fs.closeSync(fd)
            throw new Error('close failed')
        })
        expect(() => writeConfig({ port: 9000 }, file)).toThrow('close failed')
        expect(rename).not.toHaveBeenCalled()
        expectOriginal()
    })

    test('cleans up after a failed rename without deleting or retrying the destination', () => {
        rename.mockImplementationOnce(() => {
            throw new Error('access denied')
        })
        expect(() => writeConfig({ port: 9000 }, file)).toThrow(
            `Cannot replace configuration at ${file}: access denied`
        )
        expect(rename).toHaveBeenCalledTimes(1)
        expect(remove).toHaveBeenCalledTimes(1)
        expect(remove.mock.calls[0][0]).toBe(open.mock.calls[0][0])
        expectOriginal()
    })

    test('reports both a replacement failure and unsuccessful cleanup', () => {
        rename.mockImplementationOnce(() => {
            throw new Error('replacement failed')
        })
        remove.mockImplementationOnce(() => {
            throw new Error('cleanup failed')
        })
        expect(() => writeConfig({ port: 9000 }, file)).toThrow(
            /replacement failed.*cleanup failed/
        )
        expect(fs.readFileSync(file, 'utf8')).toBe(original)
        expect(fs.existsSync(open.mock.calls[0][0])).toBe(true)
    })

    if (process.platform !== 'win32') {
        test('aborts if the original permissions cannot be applied', () => {
            setMode.mockImplementationOnce(() => {
                throw new Error('permission change failed')
            })
            expect(() => writeConfig({ port: 9000 }, file)).toThrow('permission change failed')
            expect(rename).not.toHaveBeenCalled()
            expectOriginal()
        })

        test.each([0o600, 0o640])('retains POSIX permission bits (case %#)', (mode) => {
            fs.chmodSync(file, mode)
            expect(writeConfig({ port: 9000 }, file)).toBe(true)
            expect(fs.statSync(file).mode % 0o1000).toBe(mode)
        })

        test('preserves a symlink and replaces its target in the target directory', () => {
            const folder = join(dirname(file), 'settings')
            fs.mkdirSync(folder)
            const target = join(folder, 'settings.json')
            fs.renameSync(file, target)
            fs.symlinkSync(target, file)
            expect(writeConfig({ port: 9000 }, file)).toBe(true)
            expect(fs.lstatSync(file).isSymbolicLink()).toBe(true)
            expect(readConfig(target).config.port).toBe(9000)
            expect(dirname(String(rename.mock.calls[0][0]))).toBe(folder)
            expect(fs.readdirSync(folder)).toEqual(['settings.json'])
        })
    }
})
