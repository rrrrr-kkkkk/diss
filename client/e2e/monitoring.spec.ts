import { expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { test } from './workspace'

test.use({ mockModels: true })

test('monitors a private trace, runs a synthetic comparison and checks keyboard accessibility', async ({ page, request, workspace, connected }) => {
  expect(connected).toBe(true)
  const session = await request.post(workspace.backend + '/api/session', {
    headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
  })
  const headers = { Authorization: `Bearer ${(await session.json()).token}` }
  const model = await request.post(workspace.backend + '/api/v1/llm/models', {
    headers, data: { operation_id: randomUUID(), provider: 'compatible', model: '@anthropic/browser-model',
      label: 'Benchmark model', input_price: '1', output_price: '2' },
  })
  expect(model.ok()).toBe(true)
  expect((await request.post(workspace.backend + '/api/v1/llm/default', { headers, data: { model_id: (await model.json()).id } })).ok()).toBe(true)
  const privateTrace = await request.get(workspace.backend + '/api/v1/records?name=private-marker-should-not-appear', { headers })
  await page.getByRole('link', { name: 'Monitoring' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Monitoring', exact: true })).toBeVisible()
  const run = page.getByRole('textbox', { name: 'Run ID' })
  await run.fill(privateTrace.headers()['x-run-id'])
  await run.press('Enter')
  await expect(page.getByText(/· 200 ·/)).toBeVisible()
  await expect(page.getByText('private-marker-should-not-appear')).toHaveCount(0)

  const consent = page.getByRole('checkbox', { name: 'Enable local crash report previews' })
  await expect(consent).not.toBeChecked()
  await consent.focus()
  await page.keyboard.press('Space')
  await expect(consent).toBeChecked()
  await expect(page.getByText('No report since opt-in.')).toBeVisible()
  await page.getByRole('combobox', { name: 'Cases per category' }).selectOption('1')
  await page.getByRole('button', { name: 'Generate test cases' }).click()
  await expect(page.getByText('5 synthetic test cases')).toBeVisible()
  await page.getByRole('combobox', { name: 'Cases per category' }).selectOption('2')
  await page.getByRole('button', { name: 'Run comparison' }).click()
  await expect(page.getByText(/difference is inconclusive/)).toBeVisible({ timeout: 15000 })
  await expect(page.getByRole('meter', { name: 'Calendar candidate pass rate' })).toBeVisible()
  const quality = await request.get(workspace.backend + '/api/v1/monitoring/quality', { headers })
  await run.fill((await quality.json()).report.id)
  await run.press('Enter')
  await page.getByText('Provider attempts (30)', { exact: true }).click()
  const attempts = page.getByRole('navigation', { name: 'Provider attempt pages' })
  await expect(attempts.getByRole('status')).toHaveText('Page 1 of 2 · 1–25 of 30')
  await attempts.getByRole('button', { name: 'Next' }).click()
  await expect(attempts.getByRole('status')).toHaveText('Page 2 of 2 · 26–30 of 30')

  await page.route('**/__test-axe.js', (route) => route.fulfill({
    path: fileURLToPath(new URL('../node_modules/axe-core/axe.min.js', import.meta.url)), contentType: 'application/javascript',
  }))
  await page.addScriptTag({ url: '/__test-axe.js' })
  const issues = await page.evaluate(async () => {
    const installed = window as typeof window & { axe: { run: () => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }
    return (await installed.axe.run()).violations.filter((item) => item.impact === 'critical' || item.impact === 'serious')
      .map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))
  })
  expect(issues).toEqual([])
  await page.route('**/api/v1/monitoring/overview', async (route) => {
    const response = await route.fetch()
    const current = await response.json()
    await route.fulfill({ response, json: { ...current, cost: { ...current.cost, training_days: 10, quarter: [25, 50, 75] } } })
  })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await page.getByLabel('Exact budget in USD').fill('80')
  await expect(page.getByText('100% of modeled totals fit $80.00.')).toBeVisible()
  await page.getByLabel('Exact budget in USD').fill('10')
  await expect(page.getByText('0% of modeled totals fit $10.00.')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('serves the production app and nested routes from the backend alone', async ({ page, request, workspace }) => {
  const root = await request.get(workspace.backend)
  expect(root.headers()['content-type']).toContain('text/html')
  expect((await request.get(workspace.backend + '/api/v1/missing')).status()).toBe(404)
  await page.goto(workspace.backend + '/monitoring')
  await expect(page.getByLabel('Backend address')).toHaveValue(workspace.backend)
  await page.getByLabel('Access token').fill('isolated-lumi-browser-test-token')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await page.getByRole('link', { name: 'Monitoring' }).click()
  await expect(page.getByRole('heading', { name: 'Monitoring', exact: true })).toBeVisible()
  await expect(page.getByText('No provider usage recorded yet.')).toBeVisible()
})
