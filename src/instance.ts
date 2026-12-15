import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { createConnection, createServer, isIP, type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { configPath } from './config.ts'

interface Instance {
    pid: number
    id: string
    address: string
    port: number
    identityPort: number
}

const loopback = '127.0.0.1'
const recordPath = (file: string) => join(dirname(file), 'runtime', 'instance.json')
const greeting = ({ id, pid, address, port, identityPort }: Instance) =>
    `JanusLens ${id} ${pid} ${address} ${port} ${identityPort}\n`
const validPort = (port: number) => Number.isInteger(port) && port > 0 && port <= 65535

/**
 * Publish a ready server once. Its loopback socket only announces identity and accepts no commands.
 *
 * @param server - Listening HTTP server that owns the identity socket.
 * @param file - Configuration path identifying this user's runtime directory.
 * @returns The live instance's bound address, process ID and identity information.
 */
export async function registerInstance(server: Server, file = configPath()): Promise<Instance> {
    const { address, port } = server.address() as AddressInfo
    const record = recordPath(file)
    mkdirSync(dirname(record), { recursive: true, mode: 0o700 })
    const id = randomUUID()
    const temporary = join(dirname(record), id)
    const identity = createServer().listen(0, loopback)
    await once(identity, 'listening')
    const identityPort = (identity.address() as AddressInfo).port
    const instance = { pid: process.pid, id, address, port, identityPort }
    identity.on('connection', (socket) => {
        socket.on('error', () => socket.destroy())
        socket.end(greeting(instance))
        socket.destroySoon()
    })
    try {
        writeFileSync(temporary, `${JSON.stringify(instance, null, 4)}\n`, {
            flag: 'wx',
            mode: 0o600
        })
        renameSync(temporary, record)
    } catch (error) {
        identity.close()
        rmSync(temporary, { force: true })
        throw error
    }
    server.once('close', () => identity.close())
    return instance
}

/**
 * Check a runtime record against its live, host-local greeting without sending data or signals.
 *
 * @param file - Configuration path whose running instance to look up.
 * @returns The verified instance, or undefined for missing, stale or malformed metadata.
 */
export async function findInstance(file = configPath()): Promise<Instance | undefined> {
    let instance: Instance
    try {
        instance = JSON.parse(readFileSync(recordPath(file), 'utf8'))
    } catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
            return undefined
        }
        throw error
    }
    if (
        !instance ||
        !Number.isSafeInteger(instance.pid) ||
        instance.pid <= 0 ||
        typeof instance.id !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(instance.id) ||
        !isIP(instance.address) ||
        !validPort(instance.port) ||
        !validPort(instance.identityPort)
    ) {
        return undefined
    }

    const expected = greeting(instance)
    const socket = createConnection(instance.identityPort, loopback)
    const timeout = setTimeout(() => socket.destroy(), 1000)
    try {
        let reply = ''
        for await (const data of socket) {
            reply += data
            if (!expected.startsWith(reply)) return undefined
            if (reply === expected) return instance
        }
    } catch (error) {
        const { code } = error as NodeJS.ErrnoException
        if (
            code !== 'ECONNREFUSED' &&
            code !== 'ECONNRESET' &&
            code !== 'ERR_STREAM_PREMATURE_CLOSE'
        ) {
            throw error
        }
    } finally {
        clearTimeout(timeout)
        socket.destroy()
    }
    return undefined
}
