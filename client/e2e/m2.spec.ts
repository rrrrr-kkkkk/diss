import { expect, test } from '@playwright/test'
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

test('uses the live M2 backend for retries, search, history, conflict resolution, and Trash', async ({ page, request }) => {
  test.setTimeout(60_000)
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const temporaryRoot = await realpath(tmpdir())
  const folder = await realpath(await mkdtemp(join(temporaryRoot, 'lumi-m2-e2e-')))
  if (dirname(folder) !== temporaryRoot || !basename(folder).startsWith('lumi-m2-e2e-')) throw new Error('Unexpected test data directory')
  const port = await availablePort()
  const backend = `http://127.0.0.1:${port}`
  const token = 'isolated-m2-browser-test-token'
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
    }, { timeout: 25_000 }).toBe(200)
    await page.goto('/')
    await page.getByLabel('Backend address').fill(backend)
    await page.getByLabel('Access token').fill(token)
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    const firstTasks = (url: URL) => url.origin === backend && url.pathname === '/api/records' && url.searchParams.get('kind') === 'task'
    let releaseList!: () => void
    const initialList = new Promise<void>((resolve) => { releaseList = resolve })
    await page.route(firstTasks, async (route) => {
      await initialList
      await route.continue()
    }, { times: 1 })
    await page.getByRole('link', { name: 'Tasks', exact: true }).click()
    try {
      await expect(page.getByRole('status', { name: 'Loading records' })).toBeVisible()
    } finally {
      releaseList()
    }
    await expect(page.getByText('No tasks yet')).toBeVisible()

    const attempts: string[] = []
    await page.route(`${backend}/api/records`, async (route) => {
      if (route.request().method() === 'POST' && route.request().postDataJSON().kind === 'task' && attempts.length < 4) {
        attempts.push(route.request().postDataJSON().operation_id)
        if (attempts.length < 4) {
          await route.fetch()
          await route.abort()
        } else {
          await route.continue()
        }
      } else {
        await route.continue()
      }
    })
    await page.getByRole('button', { name: 'New task', exact: true }).first().click()
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Send M2 report')
    await page.getByLabel('Due', { exact: true }).fill('1999-12-31')
    await expect(page.getByRole('region', { name: 'Task editor' }).getByText('Overdue', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText(/Retrying [23] of 3/)).toBeVisible()
    await page.getByRole('button', { name: 'Retry save' }).click()
    expect(new Set(attempts).size).toBe(1)
    expect(attempts).toHaveLength(4)
    await expect(page.getByText('1 task', { exact: true })).toBeVisible()
    await expect(page.getByRole('list', { name: 'Tasks' }).getByText('Overdue', { exact: true })).toBeVisible()
    let listFailure: 'offline' | 'server' | null = 'offline'
    await page.route((url) => url.origin === backend && url.pathname === '/api/records' && url.searchParams.has('kind'), async (route) => {
      if (listFailure === 'offline') await route.abort()
      else if (listFailure === 'server') await route.fulfill({ status: 503, json: { detail: 'Database is locked.' }, headers: { 'access-control-allow-origin': 'http://127.0.0.1:15173' } })
      else await route.continue()
    })
    await page.getByRole('button', { name: 'Overdue', exact: true }).click()
    await expect(page.getByText(/Showing the last list/)).toBeVisible()
    await expect(page.getByRole('list', { name: 'Tasks' }).getByText('Send M2 report')).toBeVisible()
    listFailure = null
    await page.getByRole('button', { name: 'Retry now', exact: true }).click()
    await expect(page.getByText(/Showing the last list/)).toHaveCount(0)
    listFailure = 'server'
    await page.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(page.getByText(/Database is locked/)).toBeVisible()
    listFailure = null
    await page.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(page.getByText(/Database is locked/)).toHaveCount(0)
    await page.getByRole('searchbox', { name: 'Search tasks' }).fill('unmatched')
    await expect(page.getByText('No matching records')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('')
    await page.getByRole('searchbox', { name: 'Search tasks' }).fill('report')
    await expect(page.getByRole('button', { name: /Send M2 report/ })).toBeVisible()

    await page.getByRole('link', { name: 'Notes', exact: true }).click()
    await page.getByRole('button', { name: 'New note', exact: true }).first().click()
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Migration note')
    await page.getByRole('textbox', { name: 'Content', exact: true }).fill('First paragraph\nKeep this line')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Version 1', { exact: true })).toBeVisible()

    await page.getByRole('textbox', { name: 'Content', exact: true }).fill('Autosaved paragraph\nKeep this line')
    await expect(page.getByText('Unsaved draft', { exact: true })).toBeVisible()
    await expect(page.getByText('Saved just now', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Version 1' })).toContainText('First paragraph')
    await expect(page.getByRole('region', { name: 'Version 2' })).toContainText('Autosaved paragraph')
    await expect(page.getByText('+1 added')).toBeVisible()
    await expect(page.getByText('−1 removed')).toBeVisible()
    await page.getByRole('button', { name: 'Restore v1' }).click()
    await expect(page.getByRole('region', { name: 'Version 3' })).toContainText('First paragraph')
    await page.getByRole('button', { name: 'Back to note' }).click()

    const session = await request.post(`${backend}/api/session`, { headers: { Authorization: `Bearer ${token}` } })
    const { token: jwt } = await session.json()
    const id = new URL(page.url()).searchParams.get('id')
    const other = await request.patch(`${backend}/api/records/${id}`, {
      headers: { Authorization: `Bearer ${jwt}` },
      data: { operation_id: '38c1d739-8f1a-45cc-b3cd-0ebe0315f444', version: 3, fields: { title: 'Migration note', body: 'First paragraph\nChanged elsewhere' } },
    })
    expect(other.ok()).toBeTruthy()
    await page.getByRole('textbox', { name: 'Content', exact: true }).fill('My edit\nKeep this line')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'This note changed elsewhere' })).toBeVisible()
    await page.getByRole('button', { name: 'Combine', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Content', exact: true })).toHaveValue('My edit\nChanged elsewhere')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Saved just now', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Move to Trash' }).click()
    await expect(page.getByText('Moved to Trash.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.getByText('Item restored.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Migration note/ }).click()
    await page.getByRole('button', { name: 'Move to Trash' }).click()
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Trash', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Trash', exact: true })).toBeVisible()
    await expect(page.getByText('30 days', { exact: true })).toBeVisible()
    await expect(page.getByText(/Retention ends/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0, { timeout: 6_500 })
    await page.getByRole('link', { name: 'Retention settings' }).click()
    await page.getByRole('textbox', { name: 'Trash retention (days)', exact: true }).fill('60')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Trash', exact: true }).click()
    await expect(page.getByText('60 days', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Restore Migration note', exact: true }).click()
    await expect(page.getByText('No items in Trash.')).toBeVisible()
    await page.getByRole('link', { name: 'Notes', exact: true }).click()
    await expect(page.getByRole('button', { name: /Migration note/ })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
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
})
