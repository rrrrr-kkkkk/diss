# Background Work Swagger examples

Open [Swagger](http://127.0.0.1:8000/docs). In **Authorize**, supply the local configuration token under **LocalAccessToken**. Execute `POST /api/session` and authorize the returned JWT under **LumiSession**. In each endpoint below, choose **Try it out** and paste the linked JSON into the request body.

| Sample | Endpoint | Result |
| --- | --- | --- |
| [Start chat](01-start-chat.json) | `POST /api/v1/work/chat` | `201` with a job ID. The reply progresses through waiting, running and finished. |
| [Weekly reminder](02-schedule-reminder.json) | `POST /api/v1/work/schedules` | `201` with an upcoming local date and corresponding UTC instant. |
| [Daily briefing](03-schedule-briefing.json) | `POST /api/v1/work/schedules` | `201` with a daily schedule in Europe/Zurich. |
| [Start an upload](04-start-upload.json) | `POST /api/v1/work/uploads` | `201` with an upload ID and byte offset 0. |

The schedule examples use fixed dates. To see a job immediately, set a start time near the current time in the selected zone and generate a new operation ID. Read `GET /api/v1/work` to see jobs, schedules, uploads and current queue capacity. The Chat, Job Queue and Reminders screens use the authenticated `GET /api/v1/work/events` stream. Swagger can start this request but buffers the response, so use the workspace screens for live updates.

### Stop and continue a reply

While a reply is running, find its current `run` number in `GET /api/v1/work`. Use `POST /api/v1/work/jobs/{job_id}/actions` with `{"action":"stop","version":1}`, replacing `1` with that run number. Use `"continue"` to keep the existing text or `"retry"` to start that reply over. Refresh the job before using a new run number.

### Finish the sample upload

1. With the upload ID from step four, use `POST /api/v1/work/uploads/{upload_id}/chunks` with `{"offset":0,"data":"THVtaSBzYW1wbGUgaW1wb3J0Cg=="}`. Check that the next offset is 19.
2. Optional pause and resume use `POST /api/v1/work/uploads/{upload_id}/actions` with `{"action":"pause"}` and then `{"action":"resume"}`.
3. Call the actions endpoint with `{"action":"import"}`. Use the returned `job_id` in the workspace result to find the import progress. A successful import reports **19 characters** and **1 newline character**.

The body samples are replay-safe with the same operation ID. For a fresh sample, replace it with `[guid]::NewGuid().ToString()` from PowerShell. The backend tests load these four files directly and execute them against a temporary database.
