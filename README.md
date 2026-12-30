# Lumi

I built Lumi as a local workspace for tasks, notes, calendar events, documents, and AI-assisted workflows. You can start with the local tools and add a model when you want AI-generated replies.

## Milestones

| Milestone | What I built |
| --- | --- |
| [M1](docs/M1-guide.md) | A local app with a protected backend connection and workspace settings. |
| [M2](docs/M2.md) | Tasks and notes with search, history, and Trash. |
| [M3](docs/calendar-and-files.md) | A calendar with recurring events and file access limited to folders you approve. |
| [M4](docs/background-work.md) | Background jobs, imports, reminders, a reminder bell, and daily briefings. |
| [M5](docs/models-and-assistants.md) | Chat assistants, model configuration, fallback, and token cost tracking. |
| [M6](docs/M6.md) | Document indexing with pagination, source retrieval, cited answers, and contradiction checks. |
| [M7](docs/M7.md) | Meeting notes, email drafts, presentation assistance, assistant runs, and memory controls. |
| [M8](docs/M8.md) | Approval rules, dry runs, a paginated audit log, privacy controls, and workspace export and erase. |
| [M9](docs/M9.md) | Ask, versioned workflows with simulation and approval, alternate review, email delivery, and approved MCP tools. |
| [M10](docs/M10.md) | Monitoring with paginated provider attempts, spend forecasts, prompt benchmarks, and opt-in local crash reports. |

## Run the whole project on Windows

Install Python 3.12 or 3.13 and Node.js 22.12+ in the 22 series or Node.js 24. Use PowerShell and open the project root, the folder containing `server`, `client`, and `scripts`. The first setup downloads dependencies.

```powershell
python --version
node --version
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1
```

1. Wait for `Application startup complete` and open [Lumi](http://127.0.0.1:8000).
2. On **Connect**, enter `http://127.0.0.1:8000` and copy the value of `LOCAL_API_TOKEN` from the root `.env` file.
3. Try creating a task or note. Press **Ctrl+C** in the server terminal when you want to stop Lumi.

The start script installs dependencies, creates `.env` and a token when needed, builds the frontend, and starts the backend. The backend applies database migrations at startup. Keep `.env` and its keys private. If a session expires after a restart, reconnect with the same token.

## Run in development mode

Run setup from the project root before the first development run and after dependency changes.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

Start the backend and frontend in **two separate PowerShell terminals**, both at the project root.

```powershell
# Terminal 1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run.ps1 -Service Backend
```

```powershell
# Terminal 2
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run.ps1 -Service Frontend
```

Open the [development UI](http://127.0.0.1:5173) and connect it to `http://127.0.0.1:8000`. The backend has [interactive API docs](http://127.0.0.1:8000/docs).

If port 8000 is already in use, stop the old Lumi server in its terminal with **Ctrl+C**. If you need a different backend port, run the backend with `-Port 8001` and enter `http://127.0.0.1:8001` on **Connect**.

### Database migrations

Run these from the project root after setup. Stop the backend first if you are applying migrations manually.

```powershell
.\.venv\Scripts\python.exe -m alembic -c server/alembic.ini upgrade head
.\.venv\Scripts\python.exe -m alembic -c server/alembic.ini current
```

For M10, the expected revision is `0011_monitoring (head)`. The default local workspace lives under `data/`. See [.env.example](.env.example) for an alternate data folder, database URL, and settings file.

## Enable AI replies

Tasks, notes, calendar, and local document indexing work without an API key. To get real model replies in Chat, Ask, document Q&A, and assistants, configure a provider and select a default model. The model benchmark also needs configured models.

For an OpenAI-compatible gateway, edit the root `.env` using the gateway URL and key issued to you.

```dotenv
LUMI_COMPATIBLE_BASE_URL=https://your-approved-gateway.example/v1
LUMI_COMPATIBLE_API_KEY=your-issued-key
```

For direct providers, set the applicable key in `.env`: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY`. Restart the backend after editing `.env`. In **Models**, add the exact model ID your provider gave you and set it as the default. For a compatible gateway, select **Compatible** as the provider. Enter input and output rates in **USD per million tokens** if you want Lumi to estimate model costs.

To check a compatible connection from the project root, replace `your-gateway-model-id` with the exact model ID.

```powershell
Push-Location server
..\.venv\Scripts\python.exe -m app --check-provider 'your-gateway-model-id'
Pop-Location
```

If the check reports a TLS certificate error, run from the same terminal and Python environment where your approved SDK example works, using its approved certificate settings. Keep TLS verification enabled.

For M9 email delivery and alternate review, see the [workflow setup guide](docs/M9.md) and the SMTP and reviewer variables in [.env.example](.env.example). The same guide covers configuring approved MCP servers and approving their tools in **Ask → Outside tools (MCP)**.

## Try the main features

- **Tasks and calendar.** Create a task and a note, then create a recurring calendar event. Set a reminder and check the bell.
- **Documents and indexing.** Use a test folder with 14 small supported files. Approve the folder in **Files**, start indexing in **Documents**, and set the page size to 10. You should see 10 files on page 1 and 4 on page 2. Select files and ask a question whose answer is in them. Check the cited passage against the original file.
- **Assistants and safety.** Try a meeting note with a named owner and a clear action item. Review the extracted task before saving. Use **Rules** and **Audit** to see how approvals and recorded actions work.
- **Workflows.** In **Workflows**, create a workflow with a **Create task** step and a title. Save the version and click **Simulate**. To create a real test task, turn off **Dry run** in **Rules**, run the saved workflow, and approve the pending run from its history. Check **Tasks** for the result.
- **Monitoring.** Copy a workflow run ID and look it up in **Monitoring**. For a run with provider calls, look up its run ID to see the attempts and costs. A run with more than 25 attempts spans multiple pages. The spend forecast requires at least seven eligible completed days of priced activity. Prompt benchmarks make real provider calls and may incur charges.

## Run the tests

Run the commands below from the project root after setup. The browser tests use Chromium and their own test workspace.

```powershell
.\.venv\Scripts\python.exe -m pytest server -q
npm.cmd --prefix client run lint
npm.cmd --prefix client test
npm.cmd --prefix client run build
node.exe client/scripts/check-build.mjs

Push-Location client
npx.cmd playwright install chromium
npx.cmd playwright test --workers=1
Pop-Location
```

For a focused check of document indexing and Monitoring after building the UI, run the following from the project root.

```powershell
Push-Location client
npx.cmd playwright test knowledge.spec.ts monitoring.spec.ts --workers=1
Pop-Location
```

## Create a release ZIP

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\package.ps1
```

The script creates `dist/Lumi-M10.zip`. Extract it and follow the Windows setup steps above. The ZIP excludes `.env` and workspace data. See the [M10 release review](docs/M10-release-review.md) for release checks.

## Run from source on macOS or Linux

From the project root, use the Python and Node.js versions listed above.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r server/requirements.txt -c server/constraints.txt
npm --prefix client ci
[ -f .env ] || cp .env.example .env
.venv/bin/python -c 'from secrets import token_urlsafe; print(token_urlsafe(32))'
```

For a new workspace, put the generated value in `LOCAL_API_TOKEN` in the root `.env`. Keep the existing token if you already have one. Then build and start Lumi.

```sh
.venv/bin/python -m alembic -c server/alembic.ini upgrade head
npm --prefix client run build
(cd server && ../.venv/bin/python -m app)
```

Open [Lumi](http://127.0.0.1:8000) and connect with the token from `.env`.
