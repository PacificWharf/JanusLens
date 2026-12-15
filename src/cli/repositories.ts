import { existsSync, realpathSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { readConfig, writeConfig } from '../config.ts'
import { repositoryRoot } from '../repository.ts'
import type { Result } from './commands.ts'

const sameRoot = (saved: string, root: string) => {
    if (relative(saved, root) === '') return true
    try {
        return relative(realpathSync.native(saved), root) === ''
    } catch {
        // Unavailable entries still belong in the configuration.
        return false
    }
}

const describe = (root: string) => {
    const marker = existsSync(join(root, '.git')) ? '' : ' [unavailable]'
    return `${basename(root) || root}  ${root}${marker}`
}

/**
 * Show or update the saved working-tree roots without contacting the server.
 *
 * @param action - Repository management command.
 * @param input - Optional file or directory supplied to track or untrack.
 * @returns CLI output or an operation failure.
 */
export function repositories(action: 'track' | 'untrack' | 'list', input = '.'): Result {
    try {
        if (action === 'list') {
            const { tracked } = readConfig().config
            return {
                code: 0,
                message: tracked.map(describe).join('\n') || 'No repositories tracked.'
            }
        }

        // Prefer the saved path when removing a missing root, even inside another repository.
        const path = resolve(input)
        const saved =
            action === 'untrack' &&
            readConfig().config.tracked.some((entry) => relative(entry, path) === '')
        const root = saved ? path : repositoryRoot(path)
        const { tracked } = readConfig().config
        if (action === 'track') {
            if (tracked.some((entry) => sameRoot(entry, root))) {
                return { code: 0, message: `Already tracking ${root}` }
            }
            writeConfig({ tracked: [...tracked, root] })
            return { code: 0, message: `Tracking ${root}` }
        }

        const remaining = tracked.filter((entry) => !sameRoot(entry, root))
        if (remaining.length === tracked.length) return { code: 0, message: `Not tracking ${root}` }
        writeConfig({ tracked: remaining })
        return { code: 0, message: `Stopped tracking ${root}` }
    } catch (error) {
        return { code: 1, message: (error as Error).message }
    }
}
