import { describe, expect, test } from '@jest/globals'

describe('development tooling', () => {
    test('loads the TypeScript CLI entry point', async () => {
        await expect(import('../src/cli.ts')).resolves.toBeDefined()
    })
})
