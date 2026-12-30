import { expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { test } from './workspace'

test.use({ mockModels: true })

async function configureModel(request: import('@playwright/test').APIRequestContext, backend: string) {
  const login = await request.post(backend + '/api/session', {
    headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
  })
  const headers = { Authorization: `Bearer ${(await login.json()).token}` }
  const model = await request.post(backend + '/api/v1/llm/models', {
    headers, data: { operation_id: randomUUID(), provider: 'compatible', model: '@anthropic/browser-model', label: 'Browser model' },
  })
  expect(model.status()).toBe(201)
  const selected = await request.post(backend + '/api/v1/llm/default', {
    headers, data: { model_id: (await model.json()).id },
  })
  expect(selected.status()).toBe(200)
}

test('opens the reminder bell, runs and compares a meeting, and manages memory', async ({
  page, request, workspace, connected,
}, testInfo) => {
  test.setTimeout(60_000)
  expect(connected).toBe(true)
  await configureModel(request, workspace.backend)
  const bell = page.getByRole('button', { name: 'Open reminders' })
  const icon = bell.locator('[aria-hidden="true"]')
  await expect(icon).toBeVisible()
  await expect(icon).toHaveCSS('mask-image', /bell-ring\.svg/)
  await bell.click()
  await expect(page).toHaveURL(/\/reminders$/)
  await page.getByRole('link', { name: 'Assistants', exact: true }).click()
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Weekly meeting')
  await page.getByRole('textbox', { name: 'Meeting transcript' }).fill('Asha: I will send the report.')
  await page.getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByRole('button', { name: 'Add to Tasks' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Add to Tasks' }).click()
  await page.getByRole('dialog', { name: 'Review proposed change' }).getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByRole('link', { name: 'Open task · open' })).toBeVisible()
  await page.getByRole('link', { name: 'Open task · open' }).click()
  await expect(page.getByRole('textbox', { name: 'Owner', exact: true })).toHaveValue('Asha')
  await expect(page.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue(/Weekly meeting[\s\S]*I will send the report\./)
  await page.getByRole('link', { name: 'Open source meeting' }).click()
  await page.screenshot({ path: testInfo.outputPath('m7-run-desktop.png') })
  await page.getByRole('button', { name: 'Replay', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Original run · replay' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open task · open' })).toBeVisible({ timeout: 15_000 })
  const comparison = page.getByRole('combobox', { name: 'Compare with another run' })
  await expect(comparison.locator('option')).toHaveCount(2)
  await comparison.selectOption({ index: 1 })
  await expect(page.getByText('The team agreed to share the report.', { exact: true })).toHaveCount(2)
  await page.getByRole('button', { name: 'Delete run', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm delete run', exact: true }).click()
  await expect(page.getByText('Run moved to Deleted in Jobs.', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Original run · replay' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Open task · open' }).click()
  await page.getByRole('button', { name: 'Move to Trash', exact: true }).click()
  await expect(page.getByText('Moved to Trash.', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Runs', exact: true }).click()
  await expect(page.getByText('Previous task moved to Trash.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open task · trashed' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Add to Tasks' }).click()
  await page.getByRole('dialog', { name: 'Review proposed change' }).getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByRole('link', { name: 'Open task · open' })).toBeVisible()

  await page.getByRole('link', { name: 'Memory', exact: true }).click()
  await page.getByRole('textbox', { name: 'Subject' }).fill('Writing tone')
  await page.getByRole('textbox', { name: 'Fact', exact: true }).fill('Concise')
  await page.getByRole('textbox', { name: 'Source' }).fill('User preference')
  await page.getByRole('button', { name: 'Save fact' }).click()
  await expect(page.getByRole('heading', { name: 'Why does Lumi know this?' })).toBeVisible()
  await expect(page.getByText('Source · User preference')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.screenshot({ path: testInfo.outputPath('m7-memory-mobile.png') })
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(page.getByText('No facts saved yet.')).toBeVisible()
})

test('previews a sandboxed HTML presentation and downloads email drafts', async ({ page, request, workspace, connected }) => {
  test.setTimeout(50_000)
  expect(connected).toBe(true)
  await configureModel(request, workspace.backend)
  await page.getByRole('link', { name: 'Assistants', exact: true }).click()
  await page.getByRole('button', { name: 'Presentation', exact: true }).click()
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Support briefing')
  await page.getByLabel('Choose a text file').setInputFiles({
    name: 'support.txt', mimeType: 'text/plain', buffer: Buffer.from('April: 12 tickets resolved.'),
  })
  await page.getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByRole('button', { name: 'Preview HTML presentation' })).toBeVisible({ timeout: 12_000 })
  await page.getByRole('button', { name: 'Preview HTML presentation' }).click()
  const iframe = page.locator('iframe[title="Sandboxed presentation preview"]')
  await expect(iframe).toHaveAttribute('sandbox', '')
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'April results' })).toBeVisible()
  const presentation = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download HTML presentation' }).click()
  expect((await presentation).suggestedFilename()).toBe('lumi-presentation.html')

  await page.getByRole('link', { name: 'New assistant run' }).click()
  await page.getByRole('button', { name: 'Email draft', exact: true }).click()
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Schedule response')
  await page.getByRole('textbox', { name: 'Email and reply instructions' }).fill('Ask for confirmation of the date.')
  await page.getByRole('button', { name: 'Start run' }).click()
  await expect(page.getByText('Could you confirm the date?', { exact: true })).toBeVisible({ timeout: 12_000 })
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0)
  const draft = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download email draft' }).click()
  expect((await draft).suggestedFilename()).toBe('lumi-email-draft.txt')
})
