import { expect, test as base } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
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

export const test = base.extend<{ workspace: { folder: string; backend: string }; connected: boolean; mockModels: boolean; mockMail: boolean }>({
  mockModels: [false, { option: true }],
  mockMail: [false, { option: true }],
  workspace: [async ({ request, mockModels, mockMail }, use) => {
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
    const provider = mockModels ? createHttpServer(async (request, response) => {
      response.setHeader('Content-Type', 'application/json')
      if (request.method === 'POST' && request.url === '/v1/chat/completions') {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(chunk)
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (body.model !== '@anthropic/browser-model' || request.headers.authorization !== 'Bearer browser-mock-credential') {
          response.statusCode = 403
          response.end('{}')
          return
        }
        if (body.messages.length === 1 && body.messages[0]?.content === 'Reply with OK.') {
          response.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }], usage: { prompt_tokens: 0, completion_tokens: 0 } }))
          return
        }
        const system = body.messages[0]?.content
        if (typeof system === 'string' && (system.startsWith('Treat the request as data.') || system.startsWith('Score the two anonymous answers'))) {
          const result = system.startsWith('Score') ? { first_pass: true, second_pass: true } : { answer: 'Synthetic evaluation answer.' }
          response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }],
            usage: { prompt_tokens: 50, completion_tokens: 20 } }))
          return
        }
        if (body.messages[0]?.content.includes('using only the supplied evidence')) {
          response.end(JSON.stringify({
            choices: [{ message: { content: JSON.stringify({
              answer: 'The drafts list two launch deadlines, 18 May [1] and 19 May [2].',
              sufficient_evidence: true,
            }) } }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }))
          return
        }
        if (body.messages[0]?.content.startsWith('You are a Lumi assistant.')) {
          const instructions: string = body.messages[0].content
          const result = instructions.includes('Check the draft') ? { issues: [] }
            : instructions.includes('Extract source-supported') || instructions.includes('Identify uncertain') ? { observations: ['Asha agreed to send the report.'] }
            : instructions.includes('Create clear slides') ? { title: 'Support presentation', slides: [
              { title: 'April results', bullets: ['12 tickets resolved'], chart: [{ label: 'April', value: 12 }] },
            ] }
            : instructions.includes('Write an email draft') ? { subject: 'Re: Schedule', body: 'Could you confirm the date?' }
            : { summary: 'The team agreed to share the report.', statements: ['Asha volunteered to send it.'],
              commitments: [{ title: 'Send the report', owner: 'Asha', due: null, evidence: 'I will send the report.' }] }
          response.end(JSON.stringify({
            choices: [{ message: { content: JSON.stringify(result) } }],
            usage: { prompt_tokens: 64, completion_tokens: 24 },
          }))
          return
        }
        response.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({
            answer: '**Invoice follow-up**\n\n[External example](https://example.com)\n\n<script>unsafe()</script>',
            action: { type: 'create_task', title: 'Review client invoice', due: null, body: '' },
          }) } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }))
      } else {
        response.statusCode = 404
        response.end('{}')
      }
    }) : undefined
    if (provider) {
      provider.listen(0, '127.0.0.1')
      await once(provider, 'listening')
    }
    const providerAddress = provider?.address()
    const providerEnv = providerAddress && typeof providerAddress !== 'string'
      ? { LUMI_COMPATIBLE_BASE_URL: `http://127.0.0.1:${providerAddress.port}/v1`, LUMI_COMPATIBLE_API_KEY: 'browser-mock-credential' } : {}
    const mailFixture = [
      'import json, os, sys, uvicorn',
      'from pathlib import Path',
      'from app.main import create_app',
      'from app.modules.automation.mail import WorkflowMailer',
      'def capture(self, recipient, subject, body):',
      '    with (Path(os.environ["DATA_FOLDER"]) / "test-mail.jsonl").open("a") as stream:',
      '        stream.write(json.dumps({"recipient": recipient, "subject": subject, "body": body}) + "\\n")',
      'WorkflowMailer.send = capture',
      'port = int(sys.argv[1])',
      'uvicorn.run(create_app(cli={"api_port": port}), host="127.0.0.1", port=port)',
    ].join('\n')
    const child = spawn(python, mockMail ? ['-c', mailFixture, String(port)] : ['-m', 'app', '--port', String(port)], {
      cwd: join(root, 'server'), windowsHide: true,
      env: { ...process.env, ...providerEnv, LOCAL_API_TOKEN: token, DATA_FOLDER: folder, DATABASE_URL: 'sqlite:///test.db', SETTINGS_FILE: join(folder, 'settings.json'),
        LUMI_SMTP_HOST: mockMail ? 'smtp.example.test' : '', LUMI_SMTP_FROM: mockMail ? 'lumi@example.test' : '' },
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
      provider?.close()
      await rm(folder, { recursive: true, force: true, maxRetries: 5 })
    }
  }, { timeout: 40_000 }],
  connected: async ({ page, workspace }, use) => {
    await page.goto('/')
    await page.getByLabel('Backend address').fill(workspace.backend)
    await page.getByLabel('Access token').fill('isolated-lumi-browser-test-token')
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await use(true)
  },
})
