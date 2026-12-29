import { Banner } from '../../components/molecules/Banner/Banner'
import { Button } from '../../components/atoms/Button/Button'
import { useWorkFeed } from './WorkFeed'
import type { Job } from './workApi'
import styles from './Workspace.module.scss'

export const jobLabels: Record<Job['state'], string> = {
  waiting: 'Waiting', running: 'Running', retrying: 'Waiting to retry', stopped: 'Stopped',
  cancelled: 'Cancelled', finished: 'Finished', failed: 'Failed', missed: 'Missed',
}
export const jobKinds: Record<Job['kind'], string> = {
  chat: 'Chat reply', reminder: 'Reminder', briefing: 'Daily briefing', import: 'File import', knowledge: 'Document indexing', assistant: 'Assistant run',
}
export const isActive = (job: Job) => ['waiting', 'running', 'retrying'].includes(job.state)

export function JobBadge({ job }: { job: Job }) {
  return <span className={styles.badge} data-state={job.state}>{jobLabels[job.state]}</span>
}

export function FeedNotice() {
  const { status, reconnect } = useWorkFeed()
  if (status === 'live') return null
  if (status === 'connecting') return <p className={styles.muted} role="status">Connecting to live updates…</p>
  return <Banner tone="warning" action={<Button onClick={reconnect}>Reconnect</Button>}>
    Connection lost. Live updates will resume when the backend reconnects.
  </Banner>
}

export function localDate(value: string, zone?: string) {
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(new Date(value))
}
