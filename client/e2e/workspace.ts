import { expect, test as base } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

async function availablePort() {
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  listener.close()
  if (!address || typeof address === 'string') throw new Error('Could not reserve a local test port')
  return address.port
}

export const test = base.extend<{ workspace: { folder: string; backend: string }; connected: boolean }>({
  workspace: async ({ request }, use) => {
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const temporaryRoot = await realpath(tmpdir())
    const folder = await realpath(await mkdtemp(join(temporaryRoot, 'lumi-browser-e2e-')))
    if (dirname(folder) !== temporaryRoot || !basename(folder).startsWith('lumi-browser-e2e-')) throw new Error('Unexpected test data directory')
    const port = await availablePort()
    const backend = `http://127.0.0.1:${port}`
    const token = 'isolated-lumi-browser-test-token'
    const python = process.platform === 'win32'
      ? join(root, '.venv', 'Scripts', 'python.exe')
      : join(root, '.venv', 'bin', 'python')
    const child = spawn(python, ['-m', 'app', '--port', String(port)], {
      cwd: join(root, 'server'), windowsHide: true,
      env: { ...process.env, LOCAL_API_TOKEN: token, DATA_FOLDER: folder, DATABASE_URL: 'sqlite:///test.db', SETTINGS_FILE: join(folder, 'settings.json') },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let serverLog = ''
    child.stderr?.on('data', (data) => { serverLog = (serverLog + data).slice(-3000) })
    child.on('error', (error) => { serverLog = String(error) })
    const stopped = once(child, 'close').catch(() => undefined)
    try {
      await expect.poll(async () => {
        if (child.exitCode !== null) throw new Error(serverLog)
        try { return (await request.get(`${backend}/docs`, { timeout: 1000 })).status() } catch { return 0 }
      }, { timeout: 10_000 }).toBe(200)
      await use({ folder, backend })
    } finally {
      if (child.pid && child.exitCode === null) {
        if (process.platform === 'win32') {
          try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { child.kill() }
        } else {
          child.kill()
        }
      }
      await stopped
      await rm(folder, { recursive: true, force: true, maxRetries: 5 })
    }
  },
  connected: async ({ page, workspace }, use) => {
    await page.goto('/')
    await page.getByLabel('Backend address').fill(workspace.backend)
    await page.getByLabel('Access token').fill('isolated-lumi-browser-test-token')
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await use(true)
  },
})
