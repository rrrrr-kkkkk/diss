import { expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { test } from './workspace'

test.use({ mockModels: true })

test('reviews dry runs, rules, audit, privacy, export and confirmed erase', async ({
  page, request, workspace, connected,
}, testInfo) => {
  test.setTimeout(75_000)
  expect(connected).toBe(true)
  const session = await request.post(workspace.backend + '/api/session', {
    headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
  })
  const headers = { Authorization: `Bearer ${(await session.json()).token}` }
  const model = await request.post(workspace.backend + '/api/v1/llm/models', {
    headers, data: { operation_id: randomUUID(), provider: 'compatible', model: '@anthropic/browser-model', label: 'Browser model' },
  })
  expect(model.status()).toBe(201)
  const selected = await request.post(workspace.backend + '/api/v1/llm/default', {
    headers, data: { model_id: (await model.json()).id },
  })
  expect(selected.status()).toBe(200)

  await page.getByRole('link', { name: 'Chat', exact: true }).click()
  await page.getByRole('group', { name: 'Choose assistant' }).getByRole('button', { name: 'Task', exact: true }).click()
  await page.getByRole('textbox', { name: 'Message Lumi' }).fill('Please create a task to review the invoice for client@example.test.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Confirm change' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('link', { name: 'Approvals', exact: true }).click()
  const switcher = page.getByRole('checkbox', { name: 'Dry run' })
  await switcher.click()
  await expect(page.getByText('Dry run is on.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Review request' }).click()
  const approval = page.getByRole('dialog', { name: 'Review proposed change' })
  await expect(approval.getByText('Review client invoice')).toBeVisible()
  await approval.getByRole('button', { name: 'Preview only' }).click()
  await expect(approval.getByText('Dry-run preview. No workspace changes were saved.')).toBeVisible()
  expect((await (await request.get(workspace.backend + '/api/v1/records?kind=task', { headers })).json()).total).toBe(0)
  await approval.getByRole('button', { name: 'Close' }).click()
  await switcher.click()
  await expect(switcher).not.toBeChecked()
  await page.getByRole('button', { name: 'Review request' }).click()
  await approval.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByText('No approvals to review.')).toBeVisible()
  expect((await (await request.get(workspace.backend + '/api/v1/records?kind=task', { headers })).json()).total).toBe(1)

  await page.getByRole('link', { name: 'Rules', exact: true }).click()
  const expiry = page.getByRole('spinbutton', { name: 'Approval expires after (minutes)' })
  await expiry.fill('31')
  const rulesUrl = workspace.backend + '/api/v1/safety/rules'
  await page.getByRole('combobox', { name: 'Assistant', exact: true }).selectOption('task')
  await page.getByRole('combobox', { name: 'create task', exact: true }).selectOption('deny')
  await page.getByRole('combobox', { name: 'Sample action' }).selectOption('create_task')
  await page.getByRole('button', { name: 'Test rule' }).click()
  await expect(page.getByText('Blocked by the saved rule for task.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Save rules', exact: true }).click()
  await expect(page.getByText('Rules saved.', { exact: true })).toBeVisible()
  expect((await (await request.get(rulesUrl, { headers })).json()).approval_minutes).toBe(15)
  await expect(expiry).toHaveValue('31')
  const taskRule = page.getByRole('combobox', { name: 'create task', exact: true })
  await taskRule.selectOption('allow')
  await page.getByRole('button', { name: 'Save safety settings', exact: true }).click()
  await expect(page.getByText('Safety settings saved.', { exact: true })).toBeVisible()
  let saved = await (await request.get(rulesUrl, { headers })).json()
  expect(saved.approval_minutes).toBe(31)
  expect(saved.rules.find((rule: { assistant: string }) => rule.assistant === 'task').actions.create_task).toBe('deny')
  await expect(taskRule).toHaveValue('allow')
  await page.screenshot({ path: testInfo.outputPath('m8-rules-desktop.png') })

  for (let i = 0; i < 11; i++) {
    const update = await request.patch(rulesUrl + '/settings', { headers, data: { version: saved.version, approval_minutes: 31 } })
    expect(update.ok()).toBe(true)
    saved = await update.json()
  }
  await page.getByRole('link', { name: 'Audit', exact: true }).click()
  await page.getByRole('combobox', { name: 'Rows per page' }).selectOption('10')
  const pagination = page.getByRole('navigation', { name: 'Audit pagination' })
  await expect(page.getByRole('status').filter({ hasText: /Page 1 of/ })).toBeVisible()
  await expect(pagination.getByRole('button', { name: 'Previous' })).toBeDisabled()
  await pagination.getByRole('button', { name: 'Last' }).click()
  await expect(page.getByRole('status').filter({ hasText: /Page [2-9] of/ })).toBeVisible()
  await expect(pagination.getByRole('button', { name: 'Next' })).toBeDisabled()
  await page.getByRole('button', { name: 'Verify audit log' }).click()
  await expect(page.getByText(/Verified \d+ entries/)).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search audit' }).fill('edit_rules')
  await expect(page.getByRole('cell', { name: 'edit rules', exact: true })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: /Page 1 of 1/ })).toBeVisible()

  await page.getByRole('link', { name: 'Privacy & data', exact: true }).click()
  await expect(page.getByText(/\[LUMI_EMAIL_[a-f0-9]+\]/)).toBeVisible()
  await expect(page.getByText('client@example.test', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Reveal local original values' }).click()
  await expect(page.getByText('client@example.test', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Hide original values' }).click()
  await expect(page.getByText('client@example.test', { exact: true })).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.screenshot({ path: testInfo.outputPath('m8-privacy-mobile.png'), fullPage: true })
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export my data', exact: true }).click()
  expect((await downloaded).suggestedFilename()).toBe('lumi-workspace.json')

  await page.evaluate((backend) => localStorage.setItem(`lumi.draft.${backend}.task.new`, 'test-only draft'), workspace.backend)
  await page.getByRole('button', { name: 'Erase my data…' }).click()
  const erase = page.getByRole('dialog', { name: 'Erase your workspace data?' })
  await expect(erase.getByRole('button', { name: 'Erase everything' })).toBeDisabled()
  await erase.getByRole('textbox', { name: 'Type ERASE EVERYTHING' }).fill('ERASE EVERYTHING')
  await erase.getByRole('button', { name: 'Erase everything' }).click()
  await expect(page).toHaveURL(/\/connect$/, { timeout: 10_000 })
  expect(await page.evaluate((backend) => localStorage.getItem(`lumi.draft.${backend}.task.new`), workspace.backend)).toBeNull()
  expect((await request.get(workspace.backend + '/api/v1/records', { headers })).status()).toBe(401)
})
