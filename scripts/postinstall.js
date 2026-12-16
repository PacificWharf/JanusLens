import process from 'node:process'

// Local development installs can run before dist exists. Only a global install targets a CLI user.
if (process.env.npm_config_global === 'true' || process.env.npm_config_location === 'global') {
    let initialized = false
    try {
        const { initializeConfig } = await import('../dist/config.js')
        initializeConfig()
        initialized = true
        const { initializeCertificates } = await import('../dist/certificate-store.js')
        await initializeCertificates()
    } catch (error) {
        const what = initialized ? 'certificates' : 'configuration'
        process.stderr.write(
            `JanusLens could not initialize ${what} during installation: ${error.message}\n`
        )
        if (!initialized) process.stderr.write('The CLI will retry on first use.\n')
    }
}
