export default {
    testEnvironment: 'node',
    roots: ['<rootDir>/src', '<rootDir>/tests'],
    testMatch: ['<rootDir>/tests/**/*.test.ts'],
    reporters: ['default'],
    verbose: true,
    collectCoverage: true,
    collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts'],
    coverageProvider: 'v8',
    coverageReporters: ['text'],
    extensionsToTreatAsEsm: ['.ts'],
    transform: {},
    injectGlobals: false,
    clearMocks: true,
    restoreMocks: true
}
