# Background work plan

Use Gallery design pages 31–34 for Chat, Jobs, and Reminders, briefing and uploads. The backend brief requires resumable streaming, durable scheduled and background work, bounded concurrency, resumable validated uploads, a shared progress feed, caching and observability. Model providers belong to M5. Chat streams a deterministic local reply that exercises the full lifecycle without requiring keys or network access.

Store queue state, schedules, upload offsets and progress in the existing SQLite database. Run work outside the request loop with the configured concurrency limit. Persist chat text as it is produced. A Stop action prevents further output from that run. Intentional stops and interrupted streams keep their partial text available for continuation. Retry starts a new attempt at the beginning of that reply. Recover interrupted imports from their persisted upload, and resume scheduled work according to its policy.

Interpret schedule times in IANA zones. Reminders run late. A daily briefing merges missed occurrences into one fresh briefing. A chat interrupted by a backend restart waits for the user to continue. Missed occurrences remain visible in the Jobs history. Failed jobs retry with increasing delays and stop after a bounded number of attempts.

Accept explicit browser uploads into managed SQLite storage. Treat names and text as data and never use the names as filesystem paths. Keep folder grants in place for browsing external folders. Limit uploads to validated UTF-8 text with a bounded size. Verify the offset and digest before completing the import. Use a single authenticated SSE feed for chat, job and upload updates and recover the current snapshot after disconnect. Cache only results whose inputs determine their contents.

Verify migration from the Calendar and Files revision, offline scheduling, retries, cancellation, restart persistence, authenticated streaming, upload recovery and the documentation samples against disposable data. Verify the actual Chat, Jobs and reminders/upload screens in a browser at desktop and mobile sizes.

## Run and verify

Upgrade to Alembic head `0005_work_item_lifecycle` or restart the backend to apply the migration. Restart the frontend and reconnect using your configured local token.

- **Chat** shows saved turns and incremental local replies. Stop keeps an incomplete reply visible. Continue preserves already received text and Retry starts that reply over. If the browser connection drops, the same authenticated progress feed reconnects and restores the saved state.
- **Job Queue** shows the work limit, status, priority, attempts, retry time and result. Chat replies use high priority, reminders use higher priority than briefing and imports, and equally ranked jobs run in order. Transient failures retry after 2 and 4 seconds, then stop after three attempts. Invalid imports fail with a specific cause.
- **Reminders & briefing** uses the schedule's wall time and IANA time zone. One-time reminders run late. For repeating reminders, the latest missed occurrence runs late and older ones are recorded as skipped in job history. A daily briefing merges earlier missed runs into one fresh result. A restart requeues interrupted background work and preserves interrupted chat replies as stopped.
- **File Imports** accepts local UTF-8 TXT, Markdown, CSV, JSON and LOG files up to 8 MiB. It saves chunks in the Lumi database, checks the content and original digest, and reports the import result. To resume after a reload, select the same file. Cancel discards staged chunks. External folders still require a separate folder grant in Files.

Use the [Swagger request samples](swagger/background-work/README.md) for four ready-to-paste JSON requests and the upload follow-up steps.

## Notifications and use cases

- **Reminder:** Schedule an item such as sending an invoice. When its run finishes, a centered popup appears on whichever Lumi page is open. Choose **Show** to open details while keeping it pending, **Remind later** to snooze it for 10 minutes, or **Done** to clear it. Closing the popup keeps the item in the **Pending** button.
- **Daily briefing:** Schedule a morning overview of open and overdue tasks, today's calendar events and active notes. The popup shows the summary and gives the same **Show**, **Remind later** and **Done** choices. Pending and snoozed items are saved with the job and survive page or backend restarts.
- **Upload and import:** Use this for files such as meeting notes in Markdown or an exported CSV. Upload transfers the selected file to Lumi in resumable chunks. Import is the background job that validates the saved file and records its result. Watch upload and import progress in **Uploads & imports** and **Job Queue**.

## Manage jobs and reminders

- A **schedule** stores when a reminder or briefing should happen. A **job** is one run. A future reminder appears under **Upcoming schedules** and enters the queue at its due time. If you pick a past start for a new or rescheduled item, the editor asks you to confirm before queuing a late run.
- **Job Queue** has **Pause new jobs**, **Resume queue**, and filters for waiting, running, failed, finished, cancelled, missed and deleted work. Cancel stops active work. Delete hides a stopped or finished job. Use **Undo** or **Deleted → Restore** to recover it without running it again.
- **Reminders** can be stopped, deleted or restored. Stop cancels unfinished runs and clears pending alerts for that schedule. A restored schedule stays stopped until you edit and enable it.
- In a reminder popup, **Done** acknowledges the current occurrence, **Show** opens the exact run and **Cancel this reminder** clears that occurrence. **Mark pending again** reopens its review without re-running the job. Future occurrences continue according to the schedule unless you stop it.
