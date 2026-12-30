import { expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from './workspace'

test('reviews Ask routing and simulates and approves a workflow', async ({ page, connected, request, workspace }) => {
  expect(connected).toBe(true)
  await page.getByRole('link', { name: 'Ask', exact: true }).click()
  await page.getByRole('textbox', { name: 'What can Lumi help with?' }).fill('Schedule an event and create a task')
  await page.getByRole('button', { name: 'Find assistants' }).click()
  await expect(page.getByText('Your message mentions scheduling or events.', { exact: false })).toBeVisible()
  await expect(page.getByText('Your message mentions tasks or a checklist.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Wrong assistant' }).click()
  await page.getByRole('combobox', { name: 'Correct route' }).selectOption('none')
  await page.getByRole('button', { name: 'Save correction' }).click()
  await expect(page.getByRole('heading', { name: 'No assistant fits this request' })).toBeVisible()
  await page.getByRole('button', { name: 'Find assistants' }).click()
  await expect(page.getByRole('heading', { name: 'No assistant fits this request' })).toBeVisible()
  await page.getByRole('button', { name: 'New assistant' }).click()
  await page.getByRole('textbox', { name: 'Assistant name' }).fill('Report reviewer')
  await page.getByRole('textbox', { name: 'Routing keyword' }).fill('proofread')
  await page.getByRole('textbox', { name: 'Assistant instructions' }).fill('Check spelling and clarity.')
  await page.getByRole('button', { name: 'Save assistant' }).click()
  await expect(page.getByRole('button', { name: 'Report reviewer' })).toBeVisible()
  await page.getByRole('textbox', { name: 'What can Lumi help with?' }).fill('Proofread my report.')
  await page.getByRole('button', { name: 'Find assistants' }).click()
  await expect(page.getByText('Your request matches the profile', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Send request' }).click()
  await expect(page.getByText(/Local workspace reply/)).toBeVisible({ timeout: 15_000 })

  await page.getByRole('link', { name: 'Workflows', exact: true }).click()
  await page.getByRole('button', { name: 'New workflow' }).click()
  await page.getByRole('textbox', { name: 'Workflow name' }).fill('Weekly review')
  await page.getByRole('combobox', { name: 'Step type' }).selectOption('create_task')
  await page.getByRole('textbox', { name: 'Task title' }).fill('Review the weekly report')
  await page.getByRole('button', { name: 'Undo edit' }).click()
  await expect(page.getByRole('textbox', { name: 'Task title' })).toHaveValue('')
  await page.getByRole('button', { name: 'Redo edit' }).click()
  await expect(page.getByRole('textbox', { name: 'Task title' })).toHaveValue('Review the weekly report')
  await page.getByRole('button', { name: 'Validate', exact: true }).click()
  await expect(page.getByText('Workflow validation passed.')).toBeVisible()
  await page.getByRole('button', { name: 'Save version' }).click()
  await expect(page.getByRole('heading', { name: 'Builder · Version 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Simulate', exact: true }).click()
  await expect(page.getByText('Simulation recorded.')).toBeVisible()
  await expect(page.getByText(/simulate · v1 · finished/)).toBeVisible()
  const session = await request.post(workspace.backend + '/api/session', {
    headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
  })
  const headers = { Authorization: `Bearer ${(await session.json()).token}` }
  expect((await request.patch(workspace.backend + '/api/settings', { headers, data: { values: { dry_run_default: false } } })).ok()).toBe(true)
  await page.getByRole('button', { name: 'Run workflow' }).click()
  await page.getByText(/run · v1 · pending/).click()
  await expect(page.locator('details[open]').getByText('Task · Review the weekly report', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Approve run' }).click()
  await expect(page.getByText(/run · v1 · applied/)).toBeVisible()
  const tasks = await request.get(workspace.backend + '/api/v1/records?kind=task', { headers })
  expect((await tasks.json()).items.map((item: { title: string }) => item.title)).toContain('Review the weekly report')
  const workflowList = await request.get(workspace.backend + '/api/v1/workflows', { headers })
  const workflow = (await workflowList.json()).find(({ definition }: { definition: { name: string } }) => definition.name === 'Weekly review')
  for (let i = 0; i < 9; i++) {
    const extra = await request.post(`${workspace.backend}/api/v1/workflows/${workflow.id}/runs`, {
      headers, data: { id: randomUUID(), version: 1, mode: 'simulate' },
    })
    expect(extra.ok()).toBe(true)
  }
  const pages = page.getByRole('navigation', { name: 'Workflow run pages' })
  await page.getByRole('button', { name: 'Refresh runs', exact: true }).click()
  await expect(pages.getByRole('status')).toHaveText('Page 1 of 2 · 1–10 of 11')
  await pages.getByRole('button', { name: 'Last' }).click()
  await expect(pages.getByRole('status')).toHaveText('Page 2 of 2 · 11–11 of 11')

  await page.getByRole('button', { name: 'Weekly recap template' }).click()
  await expect(page.getByRole('combobox', { name: /Repeat/ })).toHaveValue('weekly')
  await page.getByRole('button', { name: 'Save version' }).click()
  await page.getByRole('button', { name: 'Simulate', exact: true }).click()
  await expect(page.getByText(/simulate · v1 · finished/)).toBeVisible()
  await page.getByRole('button', { name: 'Run workflow' }).click()
  await page.getByText(/run · v1 · pending/).click()
  await expect(page.getByRole('link', { name: 'Open approved draft in email app' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Approve run' }).click()
  await expect(page.getByRole('link', { name: 'Open approved draft in email app' })).toHaveAttribute('href', /^mailto:\?subject=Weekly%20recap/)
  const schedule = page.getByLabel('Start schedule (local time)')
  const friday = new Date(await schedule.inputValue())
  expect(friday.getDay()).toBe(5)
  friday.setDate(friday.getDate() - 1)
  const thursday = new Date(+friday - friday.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  await schedule.fill(thursday)
  await page.getByRole('button', { name: 'Save version' }).click()
  await expect(page.getByRole('heading', { name: 'Builder · Version 2' })).toBeVisible()
  await page.getByLabel('Import a workflow plug-in (JSON)').setInputFiles({
    name: 'fixture.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ name: 'Imported draft', steps: [{ kind: 'create_task', value: 'Draft task' }] })),
  })
  await expect(page.getByRole('textbox', { name: 'Workflow name' })).toHaveValue('Imported draft')
  await expect(page.getByRole('button', { name: 'Simulate', exact: true })).toBeDisabled()
})

test.describe('approved workflow mail', () => {
  test.use({ mockMail: true })

  test('escalates a plug-in generated email and delivers it only after alternate review', async ({ page, connected, request, workspace }) => {
    expect(connected).toBe(true)
    const session = await request.post(workspace.backend + '/api/session', {
      headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
    })
    const headers = { Authorization: `Bearer ${(await session.json()).token}` }
    await request.patch(workspace.backend + '/api/settings', { headers, data: { values: { dry_run_default: false } } })
    const workflow = '/api/v1/workflows/' + randomUUID()
    const saved = await request.patch(workspace.backend + workflow, { headers, data: { name: 'Reviewed plug-in mail', version: 0, steps: [
      { id: randomUUID(), kind: 'plugin', variable: 'output', value: '  weekly notes  ', program: '{"steps":[{"op":"trim"},{"op":"upper"}]}' },
      { id: randomUUID(), kind: 'approval', alternate_reviewer: 'alternate@example.test' },
      { id: randomUUID(), kind: 'email_draft', value: '${output}', recipient: 'team@example.test' },
    ] } })
    expect(saved.ok()).toBe(true)
    await page.getByRole('link', { name: 'Workflows', exact: true }).click()
    await page.getByRole('button', { name: 'Reviewed plug-in mail', exact: true }).click()
    await page.getByRole('button', { name: 'Simulate', exact: true }).click()
    await expect(page.getByText(/simulate · v1 · finished/)).toBeVisible()
    await page.getByRole('button', { name: 'Run workflow' }).click()
    await expect(page.getByText(/run · v1 · pending/)).toBeVisible()
    const history = await request.get(workspace.backend + workflow + '/runs', { headers })
    const runId = (await history.json()).find((run: { mode: string }) => run.mode === 'run').id
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const python = join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    execFileSync(python, ['-c', [
      'import sqlite3, sys',
      'with sqlite3.connect(sys.argv[1]) as db:',
      '    db.execute("UPDATE workflow_runs SET result = json_set(result, ?, ?) WHERE id = ?",',
      '               ("$.expires_at", "2020-01-01T00:00:00+00:00", sys.argv[2]))',
    ].join('\n'), join(workspace.folder, 'test.db'), runId], { windowsHide: true })
    const mailbox = join(workspace.folder, 'test-mail.jsonl')
    await expect.poll(async () => {
      try { return await readFile(mailbox, 'utf8') } catch { return '' }
    }).toContain('alternate@example.test')
    const invitation = JSON.parse((await readFile(mailbox, 'utf8')).trim()) as { body: string }
    const code = /Review code: ([a-f0-9]{32})/.exec(invitation.body)?.[1]
    expect(code).toBeTruthy()
    const reviewer = await page.context().newPage()
    await reviewer.goto(workspace.backend + '/workflow-review')
    await reviewer.getByLabel('Run ID').fill(runId)
    await reviewer.getByLabel('Review code').fill(code!)
    await reviewer.getByRole('button', { name: 'Load proposed changes' }).click()
    await expect(reviewer.getByText(/WEEKLY NOTES/)).toBeVisible()
    await reviewer.getByRole('button', { name: 'Approve run' }).click()
    await expect(reviewer.getByRole('status')).toHaveText('Workflow run: applied')
    await expect.poll(() => readFile(mailbox, 'utf8')).toContain('team@example.test')
    await expect(page.getByText(/run · v1 · applied/)).toBeVisible()
    await page.getByText(/run · v1 · applied/).click()
    await expect(page.getByText('Email to team@example.test · sent')).toBeVisible()
  })
})
