import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Icon } from '../../components/atoms/Icon/Icon'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { addDays, zonedDay } from '../../features/m3/calendarDates'
import { TimeZone } from '../CalendarPage/EventEditor'
import { useWorkFeed } from '../../features/work/WorkFeed'
import { PendingReviewStatus } from '../../features/work/ReminderNotifications'
import { FeedNotice, JobBadge, localDate } from '../../features/work/WorkStatus'
import { workApi, type Job, type Schedule, type ScheduleAction, type ScheduleInput, type Upload } from '../../features/work/workApi'
import styles from '../../features/work/Workspace.module.scss'

const uploadStates = {
  uploading: 'Uploading', paused: 'Paused', importing: 'Importing', finished: 'Imported',
  failed: 'Import failed', cancelled: 'Cancelled',
}

function UploadRow({ upload, job }: { upload: Upload; job?: Job }) {
  const { controlFile, hasFile, selectFile } = useWorkFeed()
  const picker = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const progress = upload.state === 'importing' ? job?.progress ?? 0 : upload.offset * 100 / upload.size
  const continueFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) await selectFile(file, upload)
  }
  async function act(action: 'pause' | 'resume' | 'cancel') {
    setBusy(true)
    try { await controlFile(upload, action) }
    finally { setBusy(false) }
  }
  const ongoing = ['uploading', 'paused', 'importing', 'failed'].includes(upload.state)
  return <article className={styles.uploadRow}>
    <div className={styles.rowTitle}><Icon name="file-text" /><strong>{upload.name}</strong>
      <span className={styles.badge} data-state={upload.state}>{uploadStates[upload.state]}</span></div>
    {ongoing && <div className={styles.uploadProgress}><progress value={progress} max={100} aria-label={'Progress for ' + upload.name} />
      <span>{Math.floor(progress)}%</span></div>}
    {job?.error && <p className={styles.error}>{job.error}</p>}
    {upload.state === 'finished' && job?.output && <p>{job.output}</p>}
    {ongoing && <div className={styles.actions}>
      {upload.state === 'uploading' && <button disabled={busy} onClick={() => void act('pause')}>Pause</button>}
      {upload.state === 'paused' && <button disabled={busy} onClick={() => hasFile(upload.id) ? void act('resume') : picker.current?.click()}>Resume</button>}
      {upload.state === 'uploading' && !hasFile(upload.id) && <button disabled={busy} onClick={() => picker.current?.click()}>Select original file</button>}
      <input type="file" ref={picker} hidden onChange={(event) => void continueFile(event)} accept=".txt,.md,.csv,.json,.log" />
      <button className={styles.dangerQuiet} disabled={busy} onClick={() => void act('cancel')}>{upload.state === 'importing' ? 'Cancel import' : 'Cancel upload'}</button>
    </div>}
  </article>
}

function wallMinute(now: Date, timezone: string) {
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(now)
  return zonedDay(now, timezone) + 'T' + hour
}

function ScheduleDialog({ connection, initial, existing, onClose }: {
  connection: Connection; initial: ScheduleInput; existing?: Schedule; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [values, setValues] = useState(initial)
  const [retry, setRetry] = useState<{ signature: string; id: string }>()
  const [error, setError] = useState('')
  const [allowPast, setAllowPast] = useState(false)
  const [save, saving] = workApi.useSaveScheduleMutation()
  const notify = useToast()
  const name = values.kind === 'briefing' ? 'daily briefing' : 'reminder'
  const timingChanged = values.start_local !== initial.start_local
    || values.timezone !== initial.timezone || values.repeat !== initial.repeat
  const rescheduling = !existing || !existing.enabled || timingChanged
  const effectiveStart = existing && !timingChanged ? existing.next_local?.slice(0, 16) : values.start_local
  const startsInPast = values.enabled && rescheduling && !!effectiveStart
    && effectiveStart < wallMinute(new Date(), values.timezone)
  useEffect(() => { dialog.current?.showModal() }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    const normalized = { ...values, title: values.title.trim() }
    if (!normalized.title) {
      setError('Enter a title for the schedule.')
      return
    }
    if (normalized.enabled && rescheduling && !effectiveStart) {
      setError('This schedule has no remaining runs. Choose a new start time to enable it.')
      return
    }
    if (normalized.enabled && rescheduling && effectiveStart && effectiveStart < wallMinute(new Date(), normalized.timezone) && !allowPast) {
      setError('Choose a future time or confirm that you want to queue the missed run.')
      return
    }
    const signature = JSON.stringify(normalized)
    const id = retry?.signature === signature ? retry.id : crypto.randomUUID()
    setRetry({ signature, id })
    try {
      await save({ connection, values: normalized, id: existing?.id, version: existing?.version, operation_id: id }).unwrap()
      notify({ text: existing ? 'Schedule updated.' : 'Schedule created.' })
      onClose()
    } catch (error) {
      setError(message(error, 'Could not save the schedule.'))
    }
  }

  return <dialog className={styles.dialog} ref={dialog} aria-labelledby="schedule-title" onCancel={(event) => { event.preventDefault(); onClose() }}>
    <form className={styles.form} onSubmit={(event) => void submit(event)}>
      <div className={styles.header}><h2 id="schedule-title">{existing ? 'Edit ' : 'New '}{name}</h2>
        <button aria-label="Close editor" type="button" onClick={onClose}>×</button></div>
      <label>Title<input value={values.title} required maxLength={160} onChange={(event) => { setError(''); setValues({ ...values, title: event.target.value }) }} /></label>
      <div className={styles.formGrid}>
        <label>Starts<input type="datetime-local" required min="1970-01-01T00:00" max="9997-12-31T23:59" value={values.start_local} onChange={(event) => { setAllowPast(false); setError(''); setValues({ ...values, start_local: event.target.value }) }} /></label>
        <TimeZone label="Time zone" value={values.timezone} onChange={(timezone) => { setAllowPast(false); setError(''); setValues({ ...values, timezone }) }} />
        {values.kind === 'reminder' && <label>Repeat<select aria-label="Repeat" value={values.repeat} onChange={(event) => { setAllowPast(false); setValues({ ...values, repeat: event.target.value as ScheduleInput['repeat'] }) }}>
          <option value="none">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label>}
        <label className={styles.toggle}><input type="checkbox" checked={values.enabled} onChange={(event) => setValues({ ...values, enabled: event.target.checked })} /> Schedule enabled</label>
      </div>
      {startsInPast && <div className={styles.incomplete}>
        <p>That time has already passed in {values.timezone}. Saving this enabled schedule queues a late run.</p>
        <label className={styles.toggle}><input type="checkbox" checked={allowPast} onChange={(event) => {
          setAllowPast(event.target.checked)
          setError('')
        }} /> Queue the missed run</label>
      </div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.footer}><button type="button" onClick={onClose}>Cancel</button><button className={styles.primary} disabled={saving.isLoading}>Save {name}</button></div>
    </form>
  </dialog>
}

export function RemindersPage({ connection }: { connection: Connection }) {
  const { workspace, status, selectFile } = useWorkFeed()
  const { data: settings } = api.useSettingsQuery(connection)
  const zone = settings?.find(({ key }) => key === 'default_timezone')?.active_value
  const briefingTime = settings?.find(({ key }) => key === 'daily_briefing_time')?.active_value
  const timezone = typeof zone === 'string' ? zone : 'Asia/Kolkata'
  const [editor, setEditor] = useState<{ initial: ScheduleInput; existing?: Schedule }>()
  const [confirm, setConfirm] = useState<{ schedule: Schedule; action: 'stop' | 'delete' }>()
  const [control, controlling] = workApi.useControlScheduleMutation()
  const notify = useToast()
  const picker = useRef<HTMLInputElement>(null)
  const schedules = (workspace?.schedules ?? []).filter((schedule) => !schedule.deleted_at)
  const deleted = (workspace?.schedules ?? []).filter((schedule) => schedule.deleted_at)
  const [search] = useSearchParams()
  const selectedSchedule = search.get('schedule')
  const selectedRun = search.get('job')
  const selectedIsAvailable = schedules.some((schedule) => schedule.id === selectedSchedule)
  const uploads = workspace?.uploads ?? []
  const jobs = workspace?.jobs ?? []

  useEffect(() => {
    if (selectedSchedule && selectedIsAvailable) {
      document.getElementById('schedule-' + selectedSchedule)?.focus()
    }
  }, [selectedSchedule, selectedIsAvailable])

  function open(kind: ScheduleInput['kind'], existing?: Schedule) {
    const now = new Date()
    const day = zonedDay(now, timezone)
    const hour = kind === 'briefing' && typeof briefingTime === 'string' ? briefingTime : '09:00'
    const todayStart = day + 'T' + hour
    const start = todayStart > wallMinute(now, timezone) ? todayStart : addDays(day, 1) + 'T' + hour
    const initial: ScheduleInput = existing ? {
      kind, title: existing.title, timezone: existing.timezone, start_local: existing.start_local.slice(0, 16),
      repeat: existing.repeat, enabled: !!existing.enabled,
    } : {
      kind, title: kind === 'briefing' ? 'Daily briefing' : '', timezone, start_local: start,
      repeat: kind === 'briefing' ? 'daily' : 'none', enabled: true,
    }
    setEditor({ initial, existing })
  }

  async function act(schedule: Schedule, action: ScheduleAction) {
    try {
      const result = await control({ connection, id: schedule.id, version: schedule.version, action }).unwrap()
      setConfirm(undefined)
      if (action === 'delete') {
        notify({ text: 'Schedule moved to Deleted.', undo: () =>
          control({ connection, id: result.id, version: result.version, action: 'restore' }).unwrap() })
      } else {
        notify({ text: action === 'stop' ? 'Schedule stopped. Pending runs were cancelled.' : 'Schedule restored. Edit it to enable future runs.' })
      }
    } catch (error) {
      setConfirm(undefined)
      notify({ tone: 'error', text: message(error, 'Could not update this schedule.') })
    }
  }

  return <section className={styles.page} aria-labelledby="reminders-title">
    <header className={styles.header}><div><h1 id="reminders-title">Reminders, briefing &amp; uploads</h1><p>Pick when a reminder or briefing should happen. Each due occurrence gets a run in the Job Queue.</p></div>
      <Link className={styles.linkButton} to="/jobs">Job queue</Link></header>
    <FeedNotice />
    <div className={styles.dashboard}>
      <div className={styles.stack}>
        {(['reminder', 'briefing'] as const).map((kind) => <section className={styles.card} key={kind} aria-labelledby={kind + '-title'}>
          <div className={styles.header}><h2 id={kind + '-title'}>{kind === 'reminder' ? 'Reminders' : 'Daily briefing'}</h2>
            <button disabled={status !== 'live'} onClick={() => open(kind)}>{kind === 'reminder' ? '+ New reminder' : '+ Add briefing'}</button></div>
          {!schedules.some((schedule) => schedule.kind === kind) && <p className={styles.muted}>{kind === 'reminder' ? 'No reminders scheduled.' : 'No daily briefing scheduled.'}</p>}
          {schedules.filter((schedule) => schedule.kind === kind).map((schedule) => {
            const runs = jobs.filter((job) => !job.deleted_at && job.payload.schedule_id === schedule.id).sort((a, b) => b.updated_at.localeCompare(a.updated_at))
            const latest = runs.find((job) => job.id === selectedRun) ?? runs[0]
            const scheduled = !!schedule.next_at
            const inQueue = runs.some((job) => ['waiting', 'running', 'retrying'].includes(job.state))
            const canStop = scheduled || inQueue
            const awaiting = confirm?.schedule.id === schedule.id
            return <article key={schedule.id} id={'schedule-' + schedule.id} tabIndex={-1}
              aria-label={schedule.title} className={styles.scheduleRow} data-selected={selectedSchedule === schedule.id}>
              <div className={styles.rowTitle}><Icon name={kind === 'reminder' ? 'bell' : 'calendar'} /><strong>{schedule.title}</strong>
                <span className={styles.badge} data-state={scheduled || inQueue ? 'waiting' : schedule.enabled ? 'finished' : 'stopped'}>
                  {scheduled ? 'Scheduled' : inQueue ? 'In Job Queue' : schedule.enabled ? 'No future dates' : 'Stopped'}
                </span></div>
              <p>{schedule.next_at ? 'Next · ' + localDate(schedule.next_at, schedule.timezone) : 'No future run'} · {
                schedule.repeat === 'daily' ? 'Daily' : schedule.repeat === 'weekly' ? 'Weekly' : 'Once'
              } · {schedule.timezone}</p>
              {scheduled && <p>{kind === 'briefing' ? 'Combines missed briefings into one.' : schedule.repeat === 'none'
                ? 'Runs late if missed.' : 'Runs the latest missed reminder and skips older runs.'}</p>}
              {latest && <div className={styles.lastRun}><JobBadge job={latest} />
                <PendingReviewStatus job={latest} />
                {latest.payload.late && <span>Ran late{latest.payload.missed_count ? ' · ' + latest.payload.missed_count + ' earlier occurrences missed' : ''}</span>}
              </div>}
              {latest?.output && (kind === 'briefing' || latest.id === selectedRun) &&
                <div className={styles.reviewSummary}><strong>{latest.id === selectedRun ? 'Selected run' : 'Latest briefing'}</strong>
                  <p className={styles.replyText}>{latest.output}</p></div>}
              <div className={styles.actions}>
                <button aria-label={'Edit ' + schedule.title} onClick={() => open(kind, schedule)}>Edit</button>
                {canStop && <button className={styles.dangerQuiet} disabled={controlling.isLoading || status !== 'live'}
                  onClick={() => setConfirm({ schedule, action: 'stop' })}>Stop schedule</button>}
                <button className={styles.dangerQuiet} disabled={controlling.isLoading || status !== 'live'}
                  onClick={() => setConfirm({ schedule, action: 'delete' })}>Delete</button>
              </div>
              {awaiting && <div className={styles.incomplete}>
                <p>{confirm.action === 'stop' ? 'Stop future runs and cancel unfinished occurrences?' : 'Move this schedule to Deleted and stop future runs?'}</p>
                <div className={styles.actions}>
                  <button disabled={controlling.isLoading} onClick={() => setConfirm(undefined)}>Keep schedule</button>
                  <button className={styles.danger} disabled={controlling.isLoading} onClick={() => void act(confirm.schedule, confirm.action)}>
                    {confirm.action === 'stop' ? 'Confirm stop' : 'Confirm delete'}
                  </button>
                </div>
              </div>}
            </article>
          })}
        </section>)}
        {deleted.length > 0 && <details className={styles.card}><summary>Deleted schedules ({deleted.length})</summary>
          {deleted.map((schedule) => <div key={schedule.id} className={styles.rowTitle}>
            <strong>{schedule.title}</strong>
            <button disabled={controlling.isLoading || status !== 'live'} onClick={() => void act(schedule, 'restore')}>Restore</button>
          </div>)}
        </details>}
      </div>
      <section className={styles.card} aria-labelledby="uploads-title">
        <div className={styles.header}><h2 id="uploads-title">Uploads &amp; imports</h2>
          <button className={styles.primary} disabled={status !== 'live'} onClick={() => picker.current?.click()}>+ Add files</button>
          <input type="file" ref={picker} aria-label="Upload text files" hidden multiple accept=".txt,.md,.csv,.json,.log" onChange={(event) => {
            const selected = [...(event.currentTarget.files ?? [])]
            event.currentTarget.value = ''
            for (const file of selected) void selectFile(file)
          }} />
        </div>
        <p className={styles.muted}>UTF-8 text, Markdown, CSV, JSON or LOG · up to 8 MB per file.</p>
        <div className={styles.dropEmpty} onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
          event.preventDefault()
          if (status === 'live') for (const file of event.dataTransfer.files) void selectFile(file)
        }}>Drop text files here or choose Add files.</div>
        {uploads.map((upload) => <UploadRow key={upload.id} upload={upload} job={jobs.find((job) => job.id === upload.job_id)} />)}
      </section>
    </div>
    {editor && <ScheduleDialog connection={connection} initial={editor.initial} existing={editor.existing} onClose={() => setEditor(undefined)} />}
  </section>
}
