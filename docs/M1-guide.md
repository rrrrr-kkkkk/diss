# Lumi Milestone 1 guide

M1 is the foundation for running Lumi locally. It connects a React and TypeScript client to FastAPI, verifies a local session, and provides runtime settings, appearance, SQLite migrations, and request logging. The implementation plan is in [M1.md](M1.md).

## Project structure

| Path | Responsibility |
| --- | --- |
| `client/src/pages/` | Connect, Chat landing, and Runtime Settings screens |
| `client/src/components/` | Reusable controls, App Shell, and Command Palette |
| `client/src/app/` | Redux state, session storage helpers, and the RTK Query API layer |
| `client/src/assets/` | Local artwork and theme tokens |
| `server/app/core/` | Configuration, JWT verification, SQLite paths, and request logging |
| `server/app/modules/` | Connection and Runtime Settings endpoints |
| `server/migrations/` | Versioned Alembic revisions |
| `seed-data/` | Optional sample profile and seed material |
| `scripts/` | Windows setup and start commands |

## Run Lumi on Windows

Follow the [first-time setup](../README.md#start-on-windows) to install dependencies, generate a local `.env`, and apply migrations.

For later runs, open two PowerShell terminals at the project root. In the backend terminal run:

```powershell
cd server
..\.venv\Scripts\python.exe -m app
```

If the backend terminal is already in `server/`, run only the Python command. In the frontend terminal, stay at the project root and run:

```powershell
npm.cmd --prefix client run dev
```

Open [Lumi](http://127.0.0.1:5173). Enter `127.0.0.1:8000` as the backend address and paste the `LOCAL_API_TOKEN` from the root `.env`. Keep both terminals running while using the app. [Swagger](http://127.0.0.1:8000/docs) shows the local API.

## Frontend behavior

| Area | What to check |
| --- | --- |
| Connect | A valid token opens the app. Invalid credentials, a slow reply, and an unreachable backend have distinct messages. |
| App Shell | The top bar shows the backend address and connection status. A separate banner explains a missing LLM key. The sidebar shows the configured local profile. |
| Command Palette | Press `Ctrl+K` or click **Ask or search**. Try `storage path`, `log level`, or `dark theme`. Use the arrow keys to move, Enter to select, and Esc to close. |
| Runtime Settings | Inspect the value, source, and restart badge for each row. Change a value or use its reset control, then select **Save changes**. |
| Data folder | Use **Browse** to select a directory from the backend host's folder picker, or type the path. Save the selection and restart the backend. |
| Appearance | Light, Dark, and System are available. The browser remembers the selected theme. |

Set `LOCAL_PROFILE_NAME` in `.env` to customize the sidebar and greeting. To use the sample profile, set `PROFILE_FILE=./seed-data/profile/profile.json` and comment out the name override.

## Authentication and API

Connect sends the local access token to the backend in the Authorization header. The backend issues a signed JWT and checks it before serving protected endpoints. The browser stores the backend address and JWT in `sessionStorage`. Reloading verifies the saved session before opening protected screens. JWTs expire after eight hours, and restarting the backend starts a new signing session. **Forget this token** clears the browser session.

| Method and path | Purpose |
| --- | --- |
| `POST /api/session` | Exchange the local access token for a session JWT |
| `GET /api/health` | Verify the session and read connection and profile status |
| `GET /api/settings` | Read settings, sources, defaults, and active values |
| `PATCH /api/settings` | Save validated settings or reset an override |
| `POST /api/settings/folder-picker` | Open the native folder chooser and return the selected path or a cancel result |

## Settings, SQLite, and Alembic

Settings precedence runs from **command line** to **environment**, **settings file**, and then **built-in default**. Values owned by the command line or environment are read-only in the Settings screen.

| Applies now | Needs restart |
| --- | --- |
| Request timeout, log level, daily briefing time | Max parallel background jobs, API port, Data folder |

Alembic revision `0001_m1` establishes the SQLite baseline. Setup and backend startup apply committed migrations. On startup, the active Data folder contains `lumi.db` and `logs/app.log` by default. Changing the folder affects new writes after restart. The settings file records the selected folder and defaults to `data/settings.json`. Existing database and log files stay at their previous path.

Structured request logs record the run ID, timestamp, operation, duration, and HTTP status. The cost field is empty when a request has no metered cost.

## Verification

From the project root:

```powershell
.\.venv\Scripts\python.exe -m pytest server
.\.venv\Scripts\python.exe -m alembic -c server/alembic.ini current
npm.cmd --prefix client test
npm.cmd --prefix client run lint
npm.cmd --prefix client run build
```

For browser tests, open `client/`, run `npx.cmd playwright install chromium` once, then run `npm.cmd run test:e2e`. Those tests cover the connection flow, the Command Palette, settings, and session restore. The backend tests cover JWT rejection, settings, the folder picker API, and an Alembic upgrade/downgrade round trip.

The M1 baseline is `0001_m1`. See the [M2 guide](M2.md) for the current migration head. Final visual verification requires the original artwork and tokens under `client/src/assets/`.
