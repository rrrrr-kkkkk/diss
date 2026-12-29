import { useState } from 'react'
import { Link } from 'react-router-dom'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { useWorkFeed } from '../../features/work/WorkFeed'
import { FeedNotice, isActive, JobBadge, jobKinds, localDate } from '../../features/work/WorkStatus'
import { PendingReviewStatus } from '../../features/work/ReminderNotifications'
import { workApi, type Job, type JobAction } from '../../features/work/workApi'
import styles from '../../features/work/Workspace.module.scss'

const filters = ['All', 'Running', 'Waiting', 'Failed', 'Finished', 'Cancelled', 'Missed', 'Deleted'] as const
const priority = ['Low', 'Low', 'Normal', 'High']
const belongs = (job: Job, filter: typeof filters[number]) => filter === 'Deleted' ? !!job.deleted_at : !job.deleted_at && (
  filter === 'All' || (filter === 'Waiting' && ['waiting', 'retrying'].includes(job.state)) || job.state === filter.toLowerCase()
)

export function JobsPage({ connection }: { connection: Connection }) {
  const { workspace, status } = useWorkFeed()
  const [filter, setFilter] = useState<typeof filters[number]>('All')
  const [selected, setSelected] = useState<string>()
  const [control, controlling] = workApi.useControlJobMutation()
  const [pauseQueue, pausing] = workApi.useSetQueuePausedMutation()
  const notify = useToast()
  const jobs = [...(workspace?.jobs ?? [])].sort((left, right) => right.updated_at.localeCompare(left.updated_at))
  const visible = jobs.filter((job) => belongs(job, filter))
  const details = jobs.find((job) => job.id === selected)
  const available = jobs.filter((job) => !job.deleted_at)
  const running = available.filter((job) => job.state === 'running').length
  const waiting = available.filter((job) => job.state === 'waiting').length
  const retrying = available.filter((job) => job.state === 'retrying').length
  const failed = available.filter((job) => job.state === 'failed').length
  const finishedToday = available.filter((job) => job.state === 'finished' && new Date(job.updated_at).toDateString() === new Date().toDateString()).length
  const upcoming = (workspace?.schedules ?? [])
    .filter((schedule) => !schedule.deleted_at && schedule.enabled && schedule.next_at)
    .sort((left, right) => left.next_at!.localeCompare(right.next_at!))
  const disabled = controlling.isLoading || status !== 'live'

  async function act(job: Job, action: JobAction) {
    try {
      const result = await control({ connection, id: job.id, version: job.run, action }).unwrap()
      if (action === 'delete') {
        notify({ text: 'Job moved to Deleted.', undo: () => control({ connection, id: result.id, version: result.run, action: 'restore' }).unwrap() })
      } else {
        notify({ text: action === 'cancel' ? 'Job cancelled.' : action === 'restore' ? 'Job restored.' : 'Job queued again.' })
      }
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not update this job.') })
    }
  }

  async function toggleQueue() {
    try {
      const result = await pauseQueue({ connection, paused: !workspace?.paused }).unwrap()
      notify({ text: result.paused ? 'New jobs paused. Running jobs will finish.' : 'Job queue resumed.' })
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not change the queue.') })
    }
  }

  return <section className={styles.page} aria-labelledby="jobs-title">
    <header className={styles.header}><div><h1 id="jobs-title">Job queue</h1><p>See work that is waiting, running or already finished.</p></div>
      <div className={styles.actions}>
        <Link className={styles.linkButton} to="/reminders">Reminders &amp; uploads</Link>
        <button disabled={pausing.isLoading || status !== 'live'} onClick={() => void toggleQueue()}>
          {workspace?.paused ? 'Resume queue' : 'Pause new jobs'}
        </button>
      </div>
    </header>
    <FeedNotice />
    <dl className={styles.stats}>
      <div><dt>Running</dt><dd>{running} <small>of {workspace?.capacity ?? '—'} allowed</small></dd></div>
      <div><dt>Waiting</dt><dd>{waiting}</dd></div>
      <div><dt>Failed</dt><dd>{failed} <small>· {retrying} retrying</small></dd></div>
      <div><dt>Finished today</dt><dd>{finishedToday}</dd></div>
    </dl>
    <section className={styles.card} aria-label="Upcoming schedules">
      <div className={styles.header}><h2>Upcoming schedules</h2><Link to="/reminders">Manage schedules</Link></div>
      <p className={styles.muted}>A schedule sets the time. A job appears in the queue when that time arrives.</p>
      {upcoming.length > 0 && <div className={styles.actions}>{upcoming.slice(0, 2).map((schedule) =>
        <Link className={styles.linkButton} key={schedule.id} to={'/reminders?' + new URLSearchParams({ schedule: schedule.id })}>
          {schedule.title} · {localDate(schedule.next_at!, schedule.timezone)}
        </Link>)}</div>}
    </section>
    <section className={styles.surface} aria-label="Jobs">
      <div className={styles.filters} aria-label="Filter jobs">{filters.map((option) =>
        <button key={option} aria-pressed={option === filter} onClick={() => setFilter(option)}>{option}</button>)}</div>
      {visible.length ? <div className={styles.scroll} tabIndex={0} aria-label="Job table">
        <table><thead><tr><th scope="col">Job ID</th><th scope="col">What</th><th scope="col">Priority</th><th scope="col">Status</th><th scope="col">Progress</th><th scope="col">Tries</th><th scope="col">Actions</th></tr></thead>
          <tbody>{visible.map((job) => <tr key={job.id}>
            <td><code title={job.id}>{job.id.slice(0, 8)}</code></td>
            <th scope="row"><button className={styles.textButton} onClick={() => setSelected(job.id)}>{job.title}</button><small>{
              job.kind === 'reminder' ? 'Reminder run' : job.kind === 'briefing' ? 'Briefing run' : jobKinds[job.kind]
            }</small>
              {job.error && <small className={styles.error}>{job.error}</small>}
            </th>
            <td>{priority[job.priority] ?? 'Normal'}</td>
            <td><JobBadge job={job} />{job.state === 'retrying' && <small>After {localDate(job.available_at)}</small>}
              {job.payload.review_status === 'done' ? <small>Reminder marked done</small>
                : job.payload.review_status === 'cancelled' ? <small>Reminder review cancelled</small>
                : job.state === 'finished' && job.payload.review_status === 'pending' ? <small>Awaiting your review</small>
                : isActive(job) && job.payload.scheduled_at && <small>Due {localDate(job.payload.scheduled_at, job.payload.timezone)}</small>}</td>
            <td>{job.progress ? <div className={styles.jobProgress}><progress max={100} value={job.progress} aria-label={'Progress for ' + job.title} /><small>{job.progress}%</small></div> : '—'}</td>
            <td>{job.attempts} of {workspace?.max_attempts ?? 3}</td>
            <td><div className={styles.actions}>
              {job.deleted_at ? <button disabled={disabled} onClick={() => void act(job, 'restore')}>Restore</button>
                : isActive(job) ? <button className={styles.dangerQuiet} disabled={disabled} onClick={() => void act(job, 'cancel')}>Cancel</button>
                  : <>
                    {(job.state === 'failed' || job.state === 'stopped') && <button disabled={disabled} onClick={() => void act(job, 'retry')}>Retry</button>}
                    <button className={styles.dangerQuiet} disabled={disabled} onClick={() => void act(job, 'delete')}>Delete</button>
                  </>}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className={styles.empty}>{workspace ? 'No jobs in this view.' : 'Waiting for job data…'}</p>}
    </section>
    {details && <section className={styles.card} aria-label="Job details">
      <div className={styles.header}><div><h2>{details.title}</h2><p>{jobKinds[details.kind]} · {localDate(details.updated_at)}</p></div><button onClick={() => setSelected(undefined)}>Close details</button></div>
      <JobBadge job={details} />
      {details.payload.scheduled_at && <p className={styles.muted}>Originally due {localDate(details.payload.scheduled_at, details.payload.timezone)}</p>}
      {!details.deleted_at && <PendingReviewStatus job={details} />}
      {details.output && <p className={styles.replyText}>{details.output}</p>}
      {details.error && <p className={styles.error}>{details.error}</p>}
    </section>}
  </section>
}
