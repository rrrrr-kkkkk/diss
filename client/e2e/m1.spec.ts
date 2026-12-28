import { expect, test } from '@playwright/test'

const backend = 'http://127.0.0.1:8123'
const frontend = 'http://127.0.0.1:15173'
const jwt = 'test-header.test-payload.test-signature'

test('connects securely, saves settings, switches appearance and forgets the token', async ({ page }) => {
  const outside: string[] = []
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.origin !== backend && url.origin !== frontend && url.protocol !== 'data:') outside.push(request.url())
    expect(request.url()).not.toContain('local-test-token')
    expect(request.url()).not.toContain(jwt)
  })
  let jobs: number | null = 2
  let testCalls = 0
  let chosenFolder: string | null = "C:/Lumi Test Data"
  await page.route(backend + '/api/**', async (route) => {
    const request = route.request()
    const headers = { 'access-control-allow-origin': frontend, 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS', 'access-control-allow-headers': 'authorization,content-type' }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (request.url().endsWith('/session')) {
      expect(request.method()).toBe('POST')
      return request.headers().authorization === 'Bearer local-test-token'
        ? route.fulfill({ headers, json: { token: jwt } })
        : route.fulfill({ status: 401, headers, json: {} })
    }
    expect(request.headers().authorization).toBe('Bearer ' + jwt)
    if (request.url().endsWith('/folder-picker')) {
      expect(request.method()).toBe('POST')
      return route.fulfill({ headers, json: { path: chosenFolder } })
    }
    if (request.url().endsWith('/health')) testCalls++
    if (request.url().endsWith('/health')) return route.fulfill({ headers, json: {
      service: 'lumi', status: 'connected', profile: { name: 'Test Operator', display_name: 'Operator', language: 'en-IN' },
      llm_key_configured: false, today_cost_usd: 0, dry_run: false,
    } })
    if (request.method() === 'PATCH') jobs = request.postDataJSON().values.max_parallel_jobs
    return route.fulfill({ headers, json: [
      { key: 'request_timeout_seconds', value: 30, active_value: 30, default_value: 30, source: 'env', restart: false, pending: false },
      { key: 'data_folder', value: './data', active_value: './data', default_value: './data', source: 'default', restart: true, pending: false },
      { key: 'max_parallel_jobs', value: jobs ?? 2, active_value: 2, default_value: 2, source: jobs === null ? 'default' : 'file', restart: true, pending: jobs !== null && jobs !== 2 },
    ] })
  })
  await page.goto('/')
  await page.getByLabel('Backend address').fill('https://example.com')
  await page.getByLabel('Access token').fill('bad')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText('Enter a local backend address', { exact: false })).toBeVisible()
  await page.getByLabel('Backend address').fill(backend)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText('The token was rejected.')).toBeVisible()
  await page.getByLabel('Access token').fill('local-test-token')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText('Test Operator')).toBeVisible()
  await expect(page.getByText('The LLM key is missing.')).toBeVisible()
  await expect(page.getByText('Connected · 127.0.0.1:8123')).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('lumi.connection')!))).toEqual({ origin: backend, token: jwt })
  await page.keyboard.press('Control+k')
  const search = page.getByRole('combobox', { name: 'Search commands' })
  await expect(search).toBeFocused()
  await search.fill('calendar')
  await expect(page.getByRole('listbox', { name: 'Search results' }).getByRole('option', { name: 'Calendar Open page' })).toBeVisible()
  await search.fill('timeout')
  await search.press('Enter')
  await expect(page.getByRole('row').filter({ hasText: 'Request time-out' })).toBeFocused()
  await page.keyboard.press('Control+k')
  await search.fill('  data PATH  ')
  await expect(page.getByRole('option', { name: 'Data folder Go to this setting' })).toBeVisible()
  await search.press('Enter')
  await expect(page).toHaveURL(/settings#data_folder$/)
  const dataFolder = page.getByRole('textbox', { name: 'Data folder', exact: true })
  await expect(dataFolder).toBeFocused()
  await page.getByRole('button', { name: 'Browse' }).click()
  await expect(dataFolder).toHaveValue('C:/Lumi Test Data')
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(dataFolder).toHaveValue('./data')
  chosenFolder = null
  await page.getByRole('button', { name: 'Browse' }).click()
  await expect(page.getByRole('button', { name: 'Browse' })).toBeEnabled()
  await expect(dataFolder).toHaveValue('./data')
  await page.getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText('Connected to Lumi.')).toBeVisible()
  expect(testCalls).toBeGreaterThanOrEqual(2)
  await expect(page.getByLabel('Time zone')).toHaveCount(0)
  await expect(page.getByText('As defined by your backend.', { exact: true })).toBeVisible()
  await expect(page.getByText('Restart the updated Lumi backend and reconnect to load this setting.')).toBeVisible()
  const jobsInput = page.getByRole('textbox', { name: 'Max parallel background jobs', exact: true })
  await jobsInput.fill('abc')
  await expect(page.getByText('Enter a whole number between 1 and 16.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  await jobsInput.fill('4')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Restart pending')).toBeVisible()
  await page.getByRole('button', { name: 'Ask or search', exact: false }).click()
  await search.fill('theme')
  await expect(page.getByRole('option', { name: 'Light theme Appearance' })).toHaveAttribute('aria-selected', 'true')
  await search.press('ArrowDown')
  await expect(page.getByRole('option', { name: 'Dark theme Appearance' })).toHaveAttribute('aria-selected', 'true')
  await search.press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  let releaseHealth!: () => void
  const holdHealth = new Promise<void>((resolve) => { releaseHealth = resolve })
  await page.route(backend + '/api/health', async (route) => {
    await holdHealth
    await route.fallback()
  }, { times: 1 })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Verifying session' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Settings' })).toHaveCount(0)
  releaseHealth()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(jobsInput).toHaveValue('4')
  await page.getByRole('button', { name: 'Reset Max parallel background jobs to default' }).click()
  await expect(jobsInput).toHaveValue('2')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Restart pending')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reset Max parallel background jobs to default' })).toBeDisabled()

  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.getByRole('button', { name: 'Forget this token' }).click()
  await expect(page.getByRole('heading', { name: 'Connect to Lumi' })).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('lumi.connection'))).toBeNull()
  expect(outside).toEqual([])
  expect(errors).toEqual([])
})

test('distinguishes an unreachable backend from a slow one', async ({ page }) => {
  await page.route(backend + '/api/session', (route) => route.abort())
  await page.goto('/')
  await page.getByLabel('Backend address').fill(backend)
  await page.getByLabel('Access token').fill('local-test-token')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText('Nothing answered', { exact: false })).toBeVisible()
  await page.unroute(backend + '/api/session')
  await page.route(backend + '/api/session', async () => {})
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
  await expect(page.getByText('Connection timed out.')).toBeVisible({ timeout: 12_000 })
})


