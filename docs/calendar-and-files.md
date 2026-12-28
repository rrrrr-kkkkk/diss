# Calendar and files

Add Calendar and Files using design pages 27–30. Calendar uses the existing versioned record storage, with local time, recurrence rules, and per-occurrence exceptions. Files starts with no allowed folders and only browses directories explicitly granted by the user. Existing settings, records, and sessions keep their M1/M2 entry points.

Date ambiguity, stale edits, path traversal, and partial writes are the main risks. Use named IANA zones, specify a clock-change policy, and keep an occurrence's original date as its exception key. Series splits and history writes run in the same transaction. Folder access rejects links, junctions, network drives, and paths outside the selected grant.

The versioned local API uses the existing token login and JWT. Rate and body limits bound requests. A durable task and calendar change feed gives local scripts a cursor to resume. Tests cover DST, midnight boundaries, series scopes, folder permissions, migration, retry, conflict, and live browser journeys using disposable data.

## Run Calendar and Files

On an existing Windows install, copy the updated `client`, `server` and `docs` folders, including all of `server/migrations`. Stop the backend before upgrading. Run this from the Lumi root if you want to apply the migration explicitly. Backend startup also runs the same upgrade.

```powershell
.\.venv\Scripts\python.exe -m alembic -c server/alembic.ini upgrade head
```

Calendar and Files first appeared in revision `0003_m3`. Restart the backend and frontend with the commands in the [README](../README.md) and reconnect with your local token. Folder grants contain laptop-specific absolute paths. Add the matching folders on the new laptop.

## Calendar and files

- Calendar has Day, Week and Month views. Weeks start on Monday by default. Use the toolbar to switch to Sunday. Change the display zone in the toolbar and select an event to see its source time. Repeat daily or weekly, optionally through an inclusive end date. Select the edit scope before saving a series change. Single-occurrence edits and skipped dates appear in **Series exceptions** with Undo.
- The date phrase preview uses the selected event zone. It supports phrases such as `next Friday 5pm`, `tomorrow at 09:30`, `today 9am` and `every Wednesday 3pm`. Next weekday means the next matching day strictly after today. The preview must be applied with **Use time**.
- If a clock change repeats a local time, Lumi uses the earlier instant. Direct edits in a DST gap require another time. Recurring occurrences that land in a gap move forward by the gap for that occurrence. The original series wall time continues on subsequent dates.
- A selected local folder grants access to that directory and its ordinary subdirectories. The browser lists names, sizes and modification dates. It rejects paths outside the grant, symlinks, junctions and Windows network drives. Removing access revokes the grant. **Read / write** records permission for future operations. The file browser lists directory metadata.

### Browse a folder on Windows

1. Open **Files** and click **Add folder**.
2. Click **Browse for folder**, choose the folder in Windows, and check the displayed path. Use **Enter path manually** if you already have the full path or the picker cannot open.
3. Leave **Read only** selected for browsing. Click **Allow folder** to grant access.
4. Click a subfolder in the table. Click a breadcrumb to go back up. The left panel switches between allowed roots.
5. Use **Remove → Remove access** to revoke a grant. Lumi leaves the folder and its files on disk.

## Local API

In [Swagger](http://127.0.0.1:8000/docs), authorize **LocalAccessToken** with the token from your environment. Call `POST /api/session`, then authorize **LumiSession** with the returned JWT. Calendar, folder grants, record operations and the task/event change feed are under `/api/v1`. Each request carries an `X-Run-ID` that can be matched in the application log.

For hooks, poll `GET /api/v1/changes?after=0` and resume with the response's `next_after` after processing the batch. A task or event change and its hook are committed in the same transaction. Replays of a successful record write return the saved version. Use a fresh operation ID for a different change. A stale record version returns 409 with the current record.

The local instance allows 360 API requests per fixed minute and returns 429 with `Retry-After` on overflow. Write bodies are limited to 1 MiB and return 413 when exceeded. `/api/records` remains a compatibility alias for existing clients. Future breaking versions will run alongside the previous version, with a documented sunset date and deprecation headers before removal.

## Swagger sample JSON

Use the [Calendar and Files Swagger examples](swagger/calendar-files/README.md) to paste sample request bodies into Swagger and check recurrence, clashes, date phrases, folder access and the change feed.
