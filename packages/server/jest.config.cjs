/** @type {import('jest').Config} */
module.exports = {
  maxWorkers: '50%',
  workerIdleMemoryLimit: '50MB',
  resetModules: true,
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testRegex: ['src/.*\\.spec\\.ts$', 'test/swagger\\.e2e-spec\\.ts$'],
  transform: { '^.+\\.(t|j)s$': 'ts-jest' },
  transformIgnorePatterns: ['node_modules/(?!(kysely|nestjs-kysely)/)'],
  moduleNameMapper: {
    '^@mastra/core$': '<rootDir>/test/mastra-stub.ts',
    '^@mastra/core/agent$': '<rootDir>/test/mastra-stub.ts',
    '^@mastra/core/workflows$': '<rootDir>/test/mastra-stub.ts',
    '^@mastra/libsql$': '<rootDir>/test/mastra-stub.ts',
    // @mastra/core's CJS bundle requires zod's ESM-only locale file (Node 22+
    // loads it; Jest's CJS runtime cannot). zod ships a CJS twin next to it.
    '^zod/v4/locales/(.*)\\.js$':
      '<rootDir>/../../node_modules/zod/v4/locales/$1.cjs',
  },
  collectCoverageFrom: ['src/**/*.(t|j)s'],
  coverageDirectory: 'coverage',
  testEnvironment: 'node',
};
