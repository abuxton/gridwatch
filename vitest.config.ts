import { defineConfig } from 'vitest/config'

// Separate from vite.config.ts so the Electron build plugins aren't loaded during tests.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['electron/**/*.test.ts', 'src/**/*.test.ts'],
  },
})
