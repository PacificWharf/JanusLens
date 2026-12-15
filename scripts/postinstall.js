import process from 'node:process'

// Local development installs can run before dist exists. Only a global install targets a CLI user.
if (process.env.npm_config_global === 'true' || process.env.npm_config_location === 'global') {
    try {
        const { initializeConfig } = await import('../dist/config.js')
        initializeConfig()
    } catch (error) {
        process.stderr.write(
            `JanusLens could not initialize configuration during installation: ${error.message}\n` +
                'The CLI will retry on first use.\n'
        )
    }
}
