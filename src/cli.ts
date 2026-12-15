#!/usr/bin/env node

import { initializeConfig } from './config.ts'
import { dispatch } from './cli/dispatch.ts'
import type { Result } from './cli/commands.ts'

/**
 * Prepare settings before handling any invocation, including bare help.
 *
 * @returns A configuration failure or the requested command's result.
 */
async function run(): Promise<Result> {
    try {
        initializeConfig()
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return { code: 1, message: `Could not initialize JanusLens configuration: ${reason}` }
    }
    return dispatch(process.argv.slice(2))
}

const { code, message, verbatim } = await run()

if (code === 0) process.stdout.write(verbatim ? message : `${message}\n`)
else console.error(message)

process.exitCode = code
