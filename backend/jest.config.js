/** Общие настройки трансформации TypeScript и алиасов для всех проектов Jest. */
const base = {
  moduleFileExtensions: ['ts', 'js', 'json'],
  // Jest 29 запускает CommonJS; пакет дробной индексации поставляется как ESM.
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
    '[/\\\\]fractional-indexing[/\\\\].+\\.js$': ['ts-jest', { tsconfig: { allowJs: true } }],
  },
  transformIgnorePatterns: ['[/\\\\]node_modules[/\\\\](?!fractional-indexing[/\\\\])'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@hlopushka/shared$': '<rootDir>/../shared/src',
  },
  testEnvironment: 'node',
};

/** @type {import('jest').Config} */
module.exports = {
  projects: [
    // Юнит-тесты ООП-ядра: без БД и сети (принцип I).
    { ...base, displayName: 'core', rootDir: __dirname, testMatch: ['<rootDir>/src/core/**/*.spec.ts'] },
    // Юнит-тесты модулей, инфраструктуры и common (доменные классы, guards, адаптеры), тоже без БД.
    {
      ...base,
      displayName: 'unit',
      rootDir: __dirname,
      testMatch: [
        '<rootDir>/src/config/**/*.spec.ts',
        '<rootDir>/src/modules/**/*.spec.ts',
        '<rootDir>/src/common/**/*.spec.ts',
        '<rootDir>/src/infrastructure/**/*.spec.ts',
      ],
    },
    // Интеграционные тесты с тестовой БД PostgreSQL.
    {
      ...base,
      displayName: 'e2e',
      rootDir: __dirname,
      testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
      globalSetup: '<rootDir>/test/setup/global-setup.ts',
      setupFiles: ['<rootDir>/test/setup/apply-env.ts'],
    },
  ],
};
