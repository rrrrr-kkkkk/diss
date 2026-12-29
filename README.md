# Lumi

Lumi is a local FastAPI and React application. M1 includes local connection and authentication, navigation, runtime settings, appearance, structured request logging, and the SQLite migration baseline. M2 adds versioned local records and the Tasks and Notes screens. Calendar and Files add recurrence and folder access controls. Background Work adds live Chat, a Job Queue, Reminders, Daily Briefing, and File Imports.

[M1 implementation guide](docs/M1-guide.md) · [M1 plan](docs/M1.md) · [M2 guide and plan](docs/M2.md) · [Calendar and Files](docs/calendar-and-files.md) · [Background Work](docs/background-work.md) · [Models and Assistants](docs/models-and-assistants.md)

## Start on Windows

Use Python 3.12 or 3.13 and Node.js 22.12+ in the Node 22 series or Node.js 24. The initial install needs network access for dependencies.

A source copy includes `client/`, `server/`, `scripts/`, `seed-data/`, `docs/`, `reference/`, `.env.example`, `.gitignore` and this README. Keep the committed migrations and `client/package-lock.json`. For a fresh install, regenerate `.venv/`, `node_modules/`, `dist/`, `.env`, and the database locally. Preserve original artwork under `client/src/assets/` when available.

From the project root in PowerShell:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

Setup installs the pinned dependencies, creates a local `.env` with an access token if needed, and applies the committed Alembic revisions. Rerunning setup preserves existing environment values and settings.

Run the server and client in separate terminals from the project root:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run.ps1 -Service Backend
```

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\run.ps1 -Service Frontend
```

If a default port is in use, pass `-Port` to the relevant run command and use that port in the browser or Connect form.

Open [Lumi](http://127.0.0.1:5173), enter `127.0.0.1:8000`, and paste the token from your local `.env`. The access token is exchanged for a signed JWT. Lumi verifies the JWT on every protected request and stores only the JWT and backend address in browser session storage. A saved session is verified with the backend before protected screens open after reload. The session lasts up to eight hours. After a backend restart, connect again. **Forget this token** clears the browser session. [Swagger](http://127.0.0.1:8000/docs) uses files installed with the client dependencies.

On macOS and Linux, create a virtual environment with `python3.13 -m venv .venv` and install with `.venv/bin/python -m pip install -r server/requirements.txt -c server/constraints.txt`. Copy `.env.example` to `.env` and set a token generated with `python3.13 -c 'import secrets; print(secrets.token_urlsafe(32))'`. Run `npm --prefix client ci` and `.venv/bin/python -m alembic -c server/alembic.ini upgrade head` from the project root. Start `../.venv/bin/python -m app` from `server/` and `npm --prefix client run dev` from the project root.

## Local profile

Set `LOCAL_PROFILE_NAME` in `.env` for the sidebar and greeting. Optionally set `LOCAL_PROFILE_DISPLAY_NAME` for a shorter greeting. Restart the backend for changes to apply. Set `PROFILE_FILE` to opt into a profile JSON file, and comment out `LOCAL_PROFILE_NAME` to use the name from that file.

## Runtime settings and local data

Command-line options take precedence over process environment and `.env`, followed by the settings file and built-in defaults. Use `python -m app --port 8001` from `server/` to override the port. The Settings page shows each effective source and locks fields controlled by command line or environment. Saved edits live in `data/settings.json`. Set `SETTINGS_FILE` in `.env` to relocate that file. Relative paths resolve from the project root.

The server applies safe settings immediately. Port, data folder and job concurrency apply on restart. Use a row’s reset button and save to restore its built-in default. After restarting with a new Data folder, Lumi initializes its SQLite database and writes new logs inside that folder. Relative DATABASE_URL filenames resolve inside that folder. The settings file records the selected location. Existing database and log files stay in their original location unless you move them while the backend is stopped. Supply the Lumi artwork and tokens under `client/src/assets/`.

## Preview the production frontend

Keep the backend running and run these commands from the project root:

```powershell
npm.cmd --prefix client run build
npm.cmd --prefix client run preview
```

Open [the production preview](http://127.0.0.1:4173) for Lighthouse checks. Choose the relevant screen and desktop or mobile profile when comparing results.

## Verify

```powershell
.\.venv\Scripts\python -m pytest server
.\.venv\Scripts\python -m alembic -c server/alembic.ini current
npm --prefix client run lint
npm --prefix client test
npm --prefix client run build
Set-Location client
npx playwright install chromium
npm run test:e2e
```

Run `alembic upgrade head` against the committed revisions when updating an existing database. The current head is `0008_assistant_runs`.

## Assistants, Runs and Memory

Select a default model in **Models**, then open **Assistants** to analyze meeting notes, create a standalone HTML presentation, or draft an email. **Runs** shows live progress and saved step output, with controls for resuming, replaying, branching and comparing runs. Review meeting commitments before adding tasks. **Memory** lets you control which facts assistants can use. See the [M7 plan](docs/M7.md).

## Documents

Allow a local folder in **Files**, then select it in **Documents** and choose **Index folder**. Watch progress in Documents or Jobs. Ask questions with source passages, compare conflicting evidence, and run the built-in retrieval benchmark from **Contradictions & quality**. See the [M6 plan and verification notes](docs/M6.md).
