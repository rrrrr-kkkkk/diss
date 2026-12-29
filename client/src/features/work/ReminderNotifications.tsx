import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Icon } from '../../components/atoms/Icon/Icon'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { workApi, type Job, type Workspace } from './workApi'
import styles from './Workspace.module.scss'

const legacyWindow = 24 * 60 * 60 * 1000
const reviewTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
const ReviewContext = createContext<{ count: number; open: (id?: string) => void; reopen: (job: Job) => void; busy: boolean }>({
  count: 0, open: () => undefined, reopen: () => undefined, busy: false,
})
const reviewKey = (job: Job) => [job.id, job.payload.review_cycle, job.payload.review_after].join(':')
const detailsPath = (job: Job) => '/reminders?' + new URLSearchParams({ schedule: job.payload.schedule_id!, job: job.id })

export function PendingReviewsButton() {
  const { count, open } = useContext(ReviewContext)
  const navigate = useNavigate()
  return <button type="button" className={styles.reviewButton} aria-label={count ? undefined : 'Open reminders'}
    title={count ? 'Review pending reminders' : 'Open reminders'} onClick={() => count ? open() : navigate('/reminders')}>
    <Icon name={count ? 'bell-ring' : 'bell'} />{count > 0 && <span>{count} pending</span>}
  </button>
}

export function PendingReviewStatus({ job }: { job: Job }) {
  const { open, reopen, busy } = useContext(ReviewContext)
  if (job.payload.review_status === 'done' || job.payload.review_status === 'cancelled') return <>
    <span>{job.payload.review_status === 'done' ? 'Marked done' : 'Review cancelled'}</span>
    <button type="button" disabled={busy} onClick={() => reopen(job)}>Mark pending again</button>
  </>
  if (job.payload.review_status !== 'pending') return null
  return <button type="button" onClick={() => open(job.id)}>
    {job.payload.review_after && Date.parse(job.payload.review_after) > Date.now() ? 'Snoozed · Review' : 'Pending · Review'}
  </button>
}

function ReviewDialog({ job, busy, error, close, show, decide }: {
  job: Job; busy: boolean; error: string; close: () => void; show: () => void; decide: (action: 'done' | 'snooze' | 'cancel') => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const briefing = job.kind === 'briefing'
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [])

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="work-review-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) close() }}>
    <section className={styles.form}>
      <div className={styles.header}>
        <h2 id="work-review-title">{briefing ? 'Daily briefing ready' : 'Reminder due'}</h2>
        <button type="button" aria-label="Keep pending and close" disabled={busy} onClick={close}>×</button>
      </div>
      <strong>{job.title}</strong>
      {job.payload.scheduled_at && <p className={styles.muted}>Scheduled {reviewTime.format(new Date(job.payload.scheduled_at))}</p>}
      {briefing && job.output && <p className={styles.reviewSummary}>{job.output}</p>}
      {job.payload.review_after && Date.parse(job.payload.review_after) > Date.now() &&
        <p className={styles.muted}>Remind again at {reviewTime.format(new Date(job.payload.review_after))}</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.footer}>
        <button type="button" className={styles.dangerQuiet} disabled={busy} onClick={() => decide('cancel')}>Cancel this {briefing ? 'briefing' : 'reminder'}</button>
        <button type="button" disabled={busy} onClick={() => decide('snooze')}>Remind later</button>
        <button type="button" disabled={busy} onClick={show}>Show</button>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => decide('done')}>Done</button>
      </div>
      <p className={styles.muted}>Show keeps this pending. Cancel clears this occurrence. Manage future runs in Reminders.</p>
    </section>
  </dialog>
}

export function ReminderNotifications({ connection, workspace, children }: {
  connection: Connection; workspace?: Workspace; children: ReactNode
}) {
  const notify = useToast()
  const navigate = useNavigate()
  const [review, reviewing] = workApi.useReviewJobMutation()
  const [opened, setOpened] = useState<string>()
  const [hidden, setHidden] = useState(new Set<string>())
  const [error, setError] = useState('')
  const [clock, setClock] = useState(Date.now)
  const announced = useRef(new Set<string>())
  const now = Math.max(clock, Date.now())
  const pending = (workspace?.jobs ?? []).filter((job) =>
    (job.kind === 'reminder' || job.kind === 'briefing') && job.state === 'finished' && job.payload.schedule_id
    && !job.deleted_at && job.payload.review_status !== 'done' && job.payload.review_status !== 'cancelled'
    && (job.payload.review_status === 'pending' || Date.parse(job.updated_at) >= now - legacyWindow))
    .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
  const ready = pending.filter((job) => !job.payload.review_after || Date.parse(job.payload.review_after) <= now)
  const current = pending.find((job) => job.id === opened) ?? ready.find((job) => !hidden.has(reviewKey(job)))
  const nextWake = Math.min(...pending.map((job) => Date.parse(job.payload.review_after ?? '')).filter((time) => time > now))

  useEffect(() => {
    if (!Number.isFinite(nextWake)) return
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(0, nextWake - Date.now()) + 10)
    return () => window.clearTimeout(timer)
  }, [nextWake])

  useEffect(() => {
    if (!current || current.payload.review_after && Date.parse(current.payload.review_after) > Date.now()) return
    const key = reviewKey(current)
    if (announced.current.has(key)) return
    announced.current.add(key)
    notify({
      key: 'review:' + current.id,
      tone: 'info',
      text: (current.kind === 'briefing' ? 'Briefing ready · ' : 'Reminder due · ') + current.title,
      action: { label: 'Show', to: detailsPath(current) },
    })
  }, [current, notify])

  function close(job: Job) {
    if (!job.payload.review_after || Date.parse(job.payload.review_after) <= Date.now()) {
      setHidden((previous) => new Set(previous).add(reviewKey(job)))
    }
    setOpened(undefined)
    setError('')
  }

  function show(job: Job) {
    close(job)
    navigate(detailsPath(job))
  }

  async function decide(job: Job, action: 'done' | 'snooze' | 'cancel') {
    setError('')
    try {
      await review({ connection, id: job.id, action }).unwrap()
      close(job)
      notify({ key: 'review:' + job.id, text: action === 'done' ? 'Marked done.' : action === 'cancel' ? 'This occurrence was cancelled.' : 'Reminder set for 10 minutes from now.' })
    } catch (error) {
      const detail = message(error, 'Could not save your choice. Try again.')
      const routeMissing = typeof error === 'object' && error !== null && 'status' in error
        && error.status === 404 && detail === 'Not Found'
      setError(routeMissing
        ? 'This backend is missing the reminder review endpoint. Restart Lumi with the latest backend files, then reconnect.'
        : detail)
    }
  }

  function open(id?: string) {
    setError('')
    setOpened((pending.find((job) => job.id === id) ?? ready[0] ?? pending[0])?.id)
  }

  async function reopen(job: Job) {
    try {
      await review({ connection, id: job.id, action: 'reopen' }).unwrap()
      setError('')
      setOpened(job.id)
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not reopen this reminder.') })
    }
  }

  return <ReviewContext.Provider value={{ count: pending.length, open, reopen, busy: reviewing.isLoading }}>
    {children}
    {current && <ReviewDialog key={current.id} job={current} busy={reviewing.isLoading} error={error}
      close={() => close(current)} show={() => show(current)} decide={(action) => void decide(current, action)} />}
  </ReviewContext.Provider>
}
