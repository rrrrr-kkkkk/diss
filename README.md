# Lumi

I built Lumi as a local desktop workspace for tasks, notes, calendars, documents and assistants. FastAPI runs the backend, React runs the interface, and SQLite keeps workspace data on the laptop. I use a configurable model provider for generated answers and drafts. M8 adds the controls I need before an assistant reads restricted folders, spends money on model calls or proposes a workspace change.

## Start on Windows

From the project root, use one command to install missing dependencies, build the interface and start the local server:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1
```

Open [Lumi on port 8000](http://127.0.0.1:8000) and enter the value of `LOCAL_API_TOKEN` from the root `.env`. The setup below explains the prerequisites and the separate development servers.

Use **Python 3.12 or 3.13** and **Node.js 22.12+ in the 22 series, or Node.js 24**. Open the project folder in VS Code. The project root is the folder containing this README, `server`, `client` and `scripts`.

### 1. Install or update once

From the project root in PowerShell, with the backend stopped:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

Setup installs the backend and frontend dependencies, creates the root `.env` and a local access token on a fresh install, and applies Alembic migrations. It preserves an existing `.env`. On another laptop, use the same project source and run setup there to create that laptop’s virtual environment and install its dependencies.

For a database-only update or to confirm its version:

```powershell
.\.venv\Scripts\python.exe -m alembic -c server/alembic.ini upgrade head
.\.venv\Scripts\python.exe -m alembic -c server/alembic.ini current
```

Expected migration head is **`0011_monitoring (head)`**.

### 2. Start the backend and frontend

Open two PowerShell terminals in the project root and keep both open.

**Terminal 1 — Backend**

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run.ps1 -Service Backend
```

**Terminal 2 — Frontend**

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run.ps1 -Service Frontend
```

Open [Lumi](http://127.0.0.1:5173). Use backend address `127.0.0.1:8000` and the value of `LOCAL_API_TOKEN` from the root `.env`. This token connects the browser to Lumi. Model API keys belong in the backend’s `.env`. Reconnect after restarting the backend. [Swagger](http://127.0.0.1:8000/docs) is available while the backend is running.

### 3. Configure a model for M5–M8

Tasks, Notes, Calendar, Files, and local document search are available before a model is set up. For generated Chat replies, RAG answers and M7 assistant runs, configure an authorized provider and select a default model.

For an OpenAI-compatible company gateway, set the following in the **root `.env`** using the gateway’s approved URL and your issued key:

```dotenv
LUMI_COMPATIBLE_BASE_URL=https://your-approved-gateway.example/v1
LUMI_COMPATIBLE_API_KEY=your-issued-key
```

Restart the backend. Open **Models**, add provider **Compatible**, enter the exact model ID issued by the gateway, and select it as the default. Use the same model ID as the working SDK example. Set the provider’s input and output prices per million tokens if you want local cost tracking and M8 spend limits. The **Models** default selection makes a short provider check.

For a focused gateway check, run this from the project root after replacing the sample model ID:

```powershell
Set-Location server
..\.venv\Scripts\python.exe -m app --check-provider 'your-gateway-model-id'
Set-Location ..
```

If a backend port is busy, stop the existing Lumi terminal or add `-Port 8001` to the backend run command, then enter `127.0.0.1:8001` on Connect. If Vite uses a different frontend port, open the **Local** URL printed in Terminal 2. For a failed provider check, confirm the selected model ID, URL, credentials, and company-approved network and certificate configuration. Keep TLS verification enabled. Keep `.env`, API keys and access tokens out of Git and screenshots.

## What I built and what to check

These are manual checks for the target laptop. The expected results below are a checklist to follow when you run the project there.

| Milestone | Why I added it | One browser check |
| --- | --- | --- |
| **M1 — Connect and settings** | Keep the workspace behind a local session and make settings visible. | Connect with the token, open **Settings**, switch appearance, and reload the page. |
| **M2 — Tasks and Notes** | Keep work and notes searchable with revision history and recovery. | Create a task and a note. Edit one, open its history, then move it to **Trash** and restore it. |
| **M3 — Calendar and Files** | Add recurring events and explicit folder access. | Create a weekly event in **Calendar**. In **Files**, allow a test folder and open its file list. |
| **M4 — Background work** | Keep long-running work visible and controllable. | Send a Chat message, open **Jobs**, then create a reminder in **Reminders**. Check its status and the top-bar bell. |
| **M5 — Models and assistants** | Route model calls through one gateway and show usage and errors. | Select a default in **Models**, send a Chat message, and expand **Model usage** below the reply. |
| **M6 — Documents and RAG** | Answer questions using indexed sources and show the evidence. | Index a test folder in **Documents**, ask a question, and open the cited passage. Use **Contradictions & quality** to compare disagreements and run the built-in benchmark. |
| **M7 — Runs and memory** | Save multi-step work so it can be resumed, replayed and compared. | Run **Assistants → Meeting notes**. In **Runs**, review the result, add a commitment to Tasks, and compare a replay. In **Memory**, save a test fact and open **Why?**. |
| **M8 — Safety and data controls** | Let the user review actions, narrow access, inspect the audit record, and manage workspace data. | Open **Approvals**, **Rules**, **Audit**, and **Privacy & data**. Use the dry-run check below first. |
| **M9 — Ask and workflow builder** | Route requests and build versioned routines with simulation and review. | Open **Ask** or **Workflows**. See the [M9 walkthrough](docs/M9.md). |
| **M10 — Monitoring and release** | Inspect runs, forecast spending, compare prompts and ship one local build. | Open **Monitoring**. See the [M10 guide](docs/M10.md). |

### M6 example

Create a test folder containing `project.txt` with `Launch deadline: 20 January.` Allow that folder under **Files**. Go to **Documents → Indexing & repair**, select the folder, and choose **Index folder**. After **Finished**, open **Ask documents** and ask **“Rollout ki deadline kya hai?”**. **Sources** should show the line from `project.txt`. Keep the model option checked for a generated answer, or switch it off for local excerpts. If you change files, run indexing again.

### M7 example

Open **Assistants → Meeting notes**. Use title `Weekly review` and paste `Asha: I will send the report.`. Start the run. In **Runs**, wait for **Finished**, then open **Add to Tasks**, review the approval and approve it. In Tasks, confirm the owner, notes and source link. If you trash that task, the meeting can offer a replacement. Active runs can be cancelled before deletion. Restore deleted runs under **Jobs → Deleted**.

### M8 example

1. In **Chat**, select **Task** and ask Lumi to create a test task. Open **Approvals** and switch on **Dry run**. Review the request and choose **Preview only**. The preview shows the intended change and Tasks stays unchanged.
2. Switch off Dry run. Review the pending request again and choose **Approve** or **Deny**. In a separate test request, let the configured timeout pass and confirm it shows **Expired**.
3. In **Rules**, select an assistant and set a test blocked action. Use **Test rule** before saving. For a folder check, select a test grant and verify that a folder outside that assistant’s rule is blocked.
4. In **Audit**, search for the decision and select **Verify audit log**. In **Privacy & data**, try a fake email address in a model request to see a substitution. Review alerts and test **Export my data**.
5. Test **Erase my data** only in a disposable workspace. Type `ERASE EVERYTHING` in the confirmation dialog. Lumi clears the active workspace database and its managed logs and returns to Connect. Source files, exports saved elsewhere and provider-side copies remain outside that erase.

## Checks available in this project

Backend and browser tests use isolated workspaces. Model integration tests use a mock provider. This is separate from the manual checks on the second laptop and from a live company gateway check.

```powershell
.\.venv\Scripts\python.exe -m pytest server
npm.cmd --prefix client run lint
npm.cmd --prefix client test
npm.cmd --prefix client run build
Set-Location client
npx.cmd playwright install chromium
npx.cmd playwright test --workers=1
Set-Location ..
```

For a production frontend preview, run `npm.cmd --prefix client run build` followed by `npm.cmd --prefix client run preview` while the backend is running. Open [the preview](http://127.0.0.1:4173).

## Local data and implementation notes

The Settings screen shows where each value comes from. Command line settings take precedence over process environment and `.env`, followed by saved settings and defaults. Changing the data folder, port or job concurrency needs a backend restart. The active data folder contains the SQLite database and logs. Selecting a different data folder opens a separate workspace. The original database stays at its original path.

On macOS or Linux, create `.venv` with a supported Python, install from `server/requirements.txt` and `server/constraints.txt`, and run `npm --prefix client ci`. Copy `.env.example` to `.env` and set `LOCAL_API_TOKEN` to a securely generated value. Run `.venv/bin/python -m alembic -c server/alembic.ini upgrade head` from the root. Start `../.venv/bin/python -m app` from `server/` and `npm --prefix client run dev` from the root.

[M1 setup](docs/M1-guide.md) · [M2 records](docs/M2.md) · [M3 calendar and files](docs/calendar-and-files.md) · [M4 background work](docs/background-work.md) · [M5 models](docs/models-and-assistants.md) · [M6 documents](docs/M6.md) · [M7 assistants](docs/M7.md) · [M8 safety](docs/M8.md) · [M8 API review](docs/M8-api-review.md)
