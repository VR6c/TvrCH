import { defineConfig } from 'vitest/config'

// Node by default (main-process tests); renderer component tests opt in with `// @vitest-environment jsdom`.
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: { include: ['src/**/*.test.{ts,tsx}'], restoreMocks: true }
})
