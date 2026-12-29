import { expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from './workspace'

test.use({ mockModels: true })

test('indexes a folder and compares cited passages on desktop and mobile', async ({ page, request, workspace, connected }) => {
  expect(connected).toBe(true)
  const folder = join(workspace.folder, 'Research')
  await mkdir(folder)
  await writeFile(join(folder, 'draft.md'), 'Launch deadline: 18 May.')
  await writeFile(join(folder, 'release.md'), 'Launch deadline: 19 May.')
  const session = await request.post(workspace.backend + '/api/session', {
    headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
  })
  const { token } = await session.json()
  const headers = { Authorization: `Bearer ${token}` }
  const otherFolder = join(workspace.folder, 'Other files')
  await mkdir(otherFolder)
  const otherGrant = await request.post(workspace.backend + '/api/v1/files/folders', {
    headers,
    data: { operation_id: randomUUID(), path: otherFolder },
  })
  expect(otherGrant.status()).toBe(201)
  const grant = await request.post(workspace.backend + '/api/v1/files/folders', {
    headers,
    data: { operation_id: randomUUID(), path: folder },
  })
  expect(grant.status()).toBe(201)
  const model = await request.post(workspace.backend + '/api/v1/llm/models', {
    headers,
    data: { operation_id: randomUUID(), provider: 'compatible', model: '@anthropic/browser-model', label: 'Browser model' },
  })
  expect(model.status()).toBe(201)
  const selected = await request.post(workspace.backend + '/api/v1/llm/default', {
    headers, data: { model_id: (await model.json()).id },
  })
  expect(selected.status()).toBe(200)

  await page.getByRole('link', { name: 'Documents', exact: true }).click()
  const folderId = (await grant.json()).id
  await page.getByRole('combobox', { name: 'Allowed folder' }).selectOption(folderId)
  await page.getByRole('button', { name: 'Index folder', exact: true }).click()
  await expect(page.getByText('draft.md', { exact: true })).toBeVisible({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Ask documents', exact: true }).click()
  await page.getByRole('combobox', { name: 'Assistant', exact: true }).selectOption('research')
  await page.getByRole('textbox', { name: 'Question', exact: true }).fill('What is the rollout deadline?')
  let resumeRequest!: () => void
  const hold = new Promise<void>((resolve) => { resumeRequest = resolve })
  let requests = 0
  await page.route('**/api/v1/knowledge/ask', async (route) => {
    requests += 1
    await hold
    await route.continue()
  })
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect.poll(() => requests).toBe(1)
  await page.getByRole('link', { name: 'Files', exact: true }).click()
  const answered = page.waitForResponse('**/api/v1/knowledge/ask')
  resumeRequest()
  expect((await answered).ok()).toBe(true)
  await page.getByRole('link', { name: 'Documents', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Allowed folder' })).toHaveValue(folderId)
  await expect(page.getByRole('combobox', { name: 'Assistant', exact: true })).toHaveValue('research')
  await expect(page.getByRole('textbox', { name: 'Question', exact: true })).toHaveValue('What is the rollout deadline?')
  await expect(page.getByText('The drafts list two launch deadlines, 18 May [1] and 19 May [2].')).toBeVisible()
  await expect(page.getByText('Model used: Browser model')).toBeVisible()
  await page.getByText('[1] draft.md', { exact: false }).click()
  await expect(page.getByText('Launch deadline: 18 May.', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Files', exact: true }).click()
  await page.getByRole('link', { name: 'Documents', exact: true }).click()
  await expect(page.getByText('The drafts list two launch deadlines, 18 May [1] and 19 May [2].')).toBeVisible()
  expect(requests).toBe(1)

  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.getByRole('button', { name: 'Contradictions & quality', exact: true }).click()
  await expect(page.getByText('Launch deadline', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Run benchmark', exact: true }).click()
  await expect(page.getByText('6 / 6 correct')).toBeVisible()
})
