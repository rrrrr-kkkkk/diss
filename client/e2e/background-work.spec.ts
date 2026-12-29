import { expect } from '@playwright/test'
import { test } from './workspace'

test('streams and continues a reply, schedules a reminder and imports a file', async ({ page, connected }, testInfo) => {
  expect(connected).toBe(true)
  test.setTimeout(45_000)
  await page.getByRole('textbox', { name: 'Message Lumi' }).fill('Help me plan my tasks — café and projects 🌱')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const reply = page.getByRole('article', { name: 'Lumi reply' })
  await expect(reply).toContainText('Local workspace reply')
  await page.screenshot({ path: testInfo.outputPath('chat-stream.png') })
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(reply.getByText('Stopped', { exact: true })).toBeVisible()
  await expect(reply).toContainText('This reply is incomplete.')
  await page.screenshot({ path: testInfo.outputPath('chat-stopped.png') })
  await page.getByRole('button', { name: 'Continue reply', exact: true }).click()
  await expect(reply.getByText('Finished', { exact: true })).toBeVisible()
  await expect(reply).toContainText('café and projects 🌱')

  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Job queue' })).toBeVisible()
  await expect(page.getByRole('table')).toContainText('Finished')
  await page.getByRole('button', { name: 'Finished', exact: true }).click()
  await expect(page.getByRole('table')).toContainText('Chat reply')
  await page.screenshot({ path: testInfo.outputPath('job-queue.png') })

  await page.getByRole('link', { name: 'Reminders & uploads' }).click()
  await page.getByRole('button', { name: 'New reminder' }).click()
  await page.getByRole('dialog').getByLabel('Title').fill('Review the import')
  await page.getByRole('dialog').getByLabel('Starts').fill('2032-04-06T09:00')
  await page.getByRole('dialog').getByRole('button', { name: 'Save reminder' }).click()
  await expect(page.getByText('Review the import', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Edit Review the import' }).click()
  await page.getByRole('dialog').getByLabel('Title').fill('Review the file import')
  await page.getByRole('dialog').getByRole('button', { name: 'Save reminder' }).click()
  await expect(page.getByText('Review the file import', { exact: true })).toBeVisible()

  await page.getByLabel('Upload text files').setInputFiles({
    name: 'sample-import.txt', mimeType: 'text/plain', buffer: Buffer.from('Local file import\n'),
  })
  await expect(page.getByText('Imported sample-import.txt:', { exact: false })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('reminders-uploads.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.screenshot({ path: testInfo.outputPath('reminders-mobile.png') })
})

test('reconnects live chat and pauses and resumes an in-progress upload', async ({ page, connected, workspace }, testInfo) => {
  expect(connected).toBe(true)
  test.setTimeout(45_000)
  await expect(page.getByRole('textbox', { name: 'Message Lumi' })).toBeVisible()
  await page.addInitScript(() => {
    const normalFetch = window.fetch.bind(window)
    let drop = false
    let active: AbortController | undefined
    window.addEventListener('test-work-feed-down', () => { drop = true; active?.abort() })
    window.addEventListener('test-work-feed-up', () => { drop = false })
    window.fetch = (input, init) => {
      if (typeof input !== 'string' || !input.endsWith('/api/v1/work/events')) return normalFetch(input, init)
      if (drop) return Promise.reject(new TypeError('Test connection offline'))
      active = new AbortController()
      const signal = init?.signal ? AbortSignal.any([init.signal, active.signal]) : active.signal
      return normalFetch(input, { ...init, signal })
    }
  })
  await page.reload()
  await page.getByRole('textbox', { name: 'Message Lumi' }).fill('Show me how to schedule a reminder.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const reply = page.getByRole('article', { name: 'Lumi reply' })
  await expect(reply).toContainText('Running')
  await page.evaluate(() => window.dispatchEvent(new Event('test-work-feed-down')))
  await expect(reply).toContainText('This reply may be incomplete.')
  await page.screenshot({ path: testInfo.outputPath('chat-disconnected.png') })
  await page.evaluate(() => window.dispatchEvent(new Event('test-work-feed-up')))
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click()
  await expect(reply).toContainText('Finished')

  await page.getByRole('link', { name: 'Reminders', exact: true }).click()
  let releaseChunk!: () => void
  const release = new Promise<void>((resolve) => { releaseChunk = resolve })
  let chunkStarted!: () => void
  const started = new Promise<void>((resolve) => { chunkStarted = resolve })
  await page.route((url) => url.origin === workspace.backend && url.pathname.endsWith('/chunks'), async (route) => {
    chunkStarted()
    await release
    await route.continue()
  }, { times: 1 })
  await page.getByLabel('Upload text files').setInputFiles({
    name: 'resumable.txt', mimeType: 'text/plain', buffer: Buffer.alloc(280_000, 'x'),
  })
  try {
    await started
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect(page.getByText('Paused', { exact: true })).toBeVisible()
  } finally {
    releaseChunk()
  }
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await expect(page.getByText('Imported resumable.txt:', { exact: false })).toBeVisible()
})

test('reviews reminders and daily briefings globally with durable pending and snooze', async ({ page, connected, workspace, request }, testInfo) => {
  expect(connected).toBe(true)
  await page.getByRole('link', { name: 'Calendar', exact: true }).click()
  const session = await request.post(workspace.backend + '/api/session', {
    headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
  })
  const { token } = await session.json()
  const headers = { Authorization: 'Bearer ' + token }
  const start = new Date(Date.now() - 2000).toISOString().slice(0, 19)

  async function schedule(kind: 'reminder' | 'briefing', title: string) {
    const response = await request.post(workspace.backend + '/api/v1/work/schedules', {
      headers,
      data: {
        operation_id: crypto.randomUUID(), kind, title, timezone: 'UTC', start_local: start,
        repeat: kind === 'briefing' ? 'daily' : 'none', enabled: true,
      },
    })
    expect(response.status()).toBe(201)
  }

  await schedule('reminder', 'Send client invoice')
  const reminder = page.getByRole('dialog', { name: 'Reminder due' })
  await expect(reminder).toContainText('Send client invoice')
  await expect(page.getByRole('heading', { name: 'Calendar', exact: true, includeHidden: true })).toBeAttached()
  await reminder.getByRole('button', { name: 'Show', exact: true }).click()
  await expect(page.getByRole('article', { name: 'Send client invoice' })).toBeFocused()
  await page.getByRole('button', { name: '1 pending', exact: true }).click()
  await reminder.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(reminder).toHaveCount(0)
  await expect(page.getByRole('button', { name: '1 pending', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  const completedRow = page.getByRole('row').filter({ hasText: 'Send client invoice' })
  await expect(completedRow).toContainText('Reminder marked done')
  await expect(completedRow.getByText(/^Due /)).toHaveCount(0)

  await page.getByRole('link', { name: 'Chat', exact: true }).click()
  await schedule('briefing', 'Morning workspace summary')
  const briefing = page.getByRole('dialog', { name: 'Daily briefing ready' })
  await expect(briefing).toContainText('Open tasks:')
  await page.screenshot({ path: testInfo.outputPath('daily-briefing-popup.png') })
  await briefing.getByRole('button', { name: 'Remind later', exact: true }).click()
  await expect(briefing).toHaveCount(0)
  await expect(page.getByRole('button', { name: '1 pending', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: '1 pending', exact: true })).toBeVisible()
  await expect(briefing).toHaveCount(0)

  await page.clock.setFixedTime(Date.now() + 11 * 60 * 1000)
  await page.reload()
  await expect(briefing).toContainText('Morning workspace summary')
  await briefing.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.getByRole('button', { name: '1 pending', exact: true })).toHaveCount(0)
})

test('cancels, deletes and restores jobs and schedules, and reopens a finished reminder', async ({ page, connected, workspace, request }, testInfo) => {
  expect(connected).toBe(true)
  test.setTimeout(45_000)
  const session = await request.post(workspace.backend + '/api/session', {
    headers: { Authorization: 'Bearer isolated-lumi-browser-test-token' },
  })
  const { token } = await session.json()
  const headers = { Authorization: 'Bearer ' + token }
  const start = new Date(Date.now() - 2000).toISOString().slice(0, 19)

  async function addReminder(title: string, startLocal = start) {
    const response = await request.post(workspace.backend + '/api/v1/work/schedules', {
      headers, data: {
        operation_id: crypto.randomUUID(), kind: 'reminder', title, timezone: 'UTC',
        start_local: startLocal, repeat: 'none', enabled: true,
      },
    })
    expect(response.status()).toBe(201)
  }

  await page.getByRole('link', { name: 'Jobs', exact: true }).click()
  await page.getByRole('button', { name: 'Pause new jobs' }).click()
  await expect(page.getByRole('button', { name: 'Resume queue' })).toBeVisible()
  await addReminder('Queued invoice check')
  const queued = page.getByRole('row').filter({ hasText: 'Queued invoice check' })
  await expect(queued).toContainText('Waiting')
  await page.screenshot({ path: testInfo.outputPath('job-queue-actions.png') })
  await queued.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(queued).toContainText('Cancelled')
  await queued.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(queued).toHaveCount(0)
  await page.getByRole('button', { name: 'Deleted', exact: true }).click()
  await queued.getByRole('button', { name: 'Restore' }).click()
  await expect(queued).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancelled', exact: true }).click()
  await expect(queued).toContainText('Cancelled')
  await page.getByRole('button', { name: 'Resume queue' }).click()

  await addReminder('Send the invoice')
  const popup = page.getByRole('dialog', { name: 'Reminder due' })
  await expect(popup).toContainText('Send the invoice')
  await popup.getByRole('button', { name: 'Show', exact: true }).click()
  const details = page.getByRole('article', { name: 'Send the invoice' })
  await expect(details).toContainText('Selected run')
  await expect(details).toContainText('Send the invoice')
  await details.getByRole('button', { name: 'Pending · Review' }).click()
  await popup.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(details).toContainText('Marked done')
  await details.getByRole('button', { name: 'Mark pending again' }).click()
  await expect(popup).toContainText('Send the invoice')
  await popup.getByRole('button', { name: 'Cancel this reminder' }).click()
  await expect(details).toContainText('Review cancelled')

  await addReminder('Upcoming follow-up', '2032-04-13T10:00:00')
  const upcoming = page.getByRole('article', { name: 'Upcoming follow-up' })
  await upcoming.getByRole('button', { name: 'Stop schedule' }).click()
  await upcoming.getByRole('button', { name: 'Confirm stop' }).click()
  await expect(upcoming).toContainText('Stopped')
  await upcoming.getByRole('button', { name: 'Delete', exact: true }).click()
  await upcoming.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(upcoming).toHaveCount(0)
  await page.getByText('Deleted schedules (1)', { exact: true }).click()
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(upcoming).toContainText('No future run')
  await page.screenshot({ path: testInfo.outputPath('schedule-actions.png') })
})

test('separates schedules from runs and asks before queuing a past date', async ({ page, connected }) => {
  expect(connected).toBe(true)
  await page.getByRole('link', { name: 'Reminders', exact: true }).click()
  await page.getByRole('button', { name: 'New reminder' }).click()
  const editor = page.getByRole('dialog', { name: 'New reminder' })
  const title = editor.getByLabel('Title', { exact: true })
  const start = editor.getByLabel('Starts', { exact: true })
  const save = editor.getByRole('button', { name: 'Save reminder' })
  await title.fill('   ')
  await save.click()
  await expect(editor.getByRole('alert')).toContainText('Enter a title')
  await title.fill('Check next invoice')
  await start.fill('2020-01-02T09:00')
  await save.click()
  await expect(editor.getByRole('alert')).toContainText(/queue the missed run/i)
  await expect(editor.getByRole('checkbox', { name: 'Queue the missed run' })).not.toBeChecked()

  await start.fill('2032-07-14T09:00')
  await expect(editor.getByRole('checkbox', { name: 'Queue the missed run' })).toHaveCount(0)
  await save.click()
  await expect(page.getByRole('article', { name: 'Check next invoice' })).toBeVisible()
  await page.getByRole('link', { name: 'Job queue', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Upcoming schedules' })).toContainText('Check next invoice')
  await expect(page.getByRole('region', { name: 'Jobs', exact: true })).toContainText('No jobs in this view')
})
