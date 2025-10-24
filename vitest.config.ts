// back/vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.spec.ts'],
    deps: { inline: ['hono'] },
    coverage: {
      reporter: ['text', 'lcov', 'html'],
      provider: 'v8',
      all: true,
      thresholds: { lines: 0.85, functions: 0.85, branches: 0.8, statements: 0.85 }
    }
  }
})
