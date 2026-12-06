import { defineConfig } from '@playwright/test'

// The server is started separately (see README); the test only needs its address.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  use: { baseURL: process.env.BASE_URL ?? 'http://localhost:8000' },
})
