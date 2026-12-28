import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  use: { baseURL: 'http://127.0.0.1:15173', browserName: 'chromium', screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm run dev -- --port 15173',
    url: 'http://127.0.0.1:15173',
    reuseExistingServer: false,
  },
})

