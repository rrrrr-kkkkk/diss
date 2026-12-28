# Calendar and Files Swagger examples

Open [Swagger](http://127.0.0.1:8000/docs) with Lumi's backend running. In **Authorize**, set **LocalAccessToken** to your `LOCAL_API_TOKEN`. Run `POST /api/session` and copy the response's `token` into **LumiSession** in the same dialog.

For each POST below, select **Try it out**, paste the entire linked JSON file into the request body, and select **Execute**. The examples create sample records in the database of the backend you connect to.

| JSON body | Swagger endpoint | Expected result |
| --- | --- | --- |
| [Weekly sync](01-recurring-event.json) | `POST /api/v1/calendar/events` | `201`. Save the returned `id` and `version` for exception tests. |
| [Overlapping review](02-overlapping-event.json) | `POST /api/v1/calendar/events` | `201`. It overlaps the weekly sync on March 31. |
| [Date phrase](03-date-phrase.json) | `POST /api/v1/calendar/interpret` | `200`. Check the interpreted local time and UTC instant. |
| [Allow folder](04-allow-folder.json) | `POST /api/v1/files/folders` | `201`. Replace the path with an existing local folder. Save the returned `id`. |

## Check the results

- Run `GET /api/v1/calendar` with `start=2027-03-24`, `end=2027-04-01`, and `timezone=Asia/Kolkata`. Look for `dst_change: true` on the March 31 sync and `clash: true` on both March 31 events.
- To skip March 31, use `POST /api/v1/calendar/events/{event_id}/exceptions` with the sync's ID. Paste [Skip occurrence](05-skip-occurrence.json). Replace `1` with the current version if the sync has already been edited.
- Run `GET /api/v1/files/folders/{folder_id}/entries` with the saved folder ID and leave `path` blank. A known subfolder name lists that subfolder. To check the access boundary, use a path outside the grant and expect `403`.
- Run `POST /api/v1/files/folders/{folder_id}/revoke` to remove access. The folder stays on disk.
- Run `GET /api/v1/changes` with `after=0` to see event changes. Save `next_after` for the next poll.

Reusing the exact same write body demonstrates a safe retry. To create a fresh sample or change a write body, generate a new ID in PowerShell with `[guid]::NewGuid().ToString()` and replace `operation_id`.

The backend test suite runs these JSON files against a temporary database. The folder example uses a temporary local path during the test.
