#!/usr/bin/env node

import { dispatch } from './cli/dispatch.ts'

const { code, message } = dispatch(process.argv.slice(2))

if (code === 0) console.log(message)
else console.error(message)

process.exitCode = code
