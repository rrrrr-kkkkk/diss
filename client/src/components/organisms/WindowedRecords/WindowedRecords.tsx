import { useState } from 'react'
import { dueLabel, isOverdue, recordDate } from '../../../features/records/dates'
import { meetingTask } from '../../../features/records/meetingTask'
import type { LocalRecord, RecordKind } from '../../../features/records/recordsApi'
import { Button } from '../../atoms/Button/Button'
import styles from './WindowedRecords.module.scss'

const height = 62
const viewport = 372
const overscan = 3

function highlight(value: string, query: string) {
  const words = query.match(/[\p{L}\p{N}]+/gu) ?? []
  if (!words.length) return value.slice(0, 140)
  const pattern = new RegExp(`(${words.join('|')})`, 'iu')
  const offset = Math.max(0, value.search(pattern) - 24)
  return <>{offset > 0 && '…'}{value.slice(offset, offset + 140).split(new RegExp(pattern.source, 'giu')).map((text, index) =>
    index % 2 ? <mark key={index}>{text}</mark> : text,
  )}</>
}

function MeetingOwner({ details, done }: { details: LocalRecord['details']; done: boolean }) {
  const meeting = meetingTask(details)
  if (!meeting) return done ? <small>Done</small> : null
  return <small>{done ? 'Done · ' : ''}Owner: {meeting.owner || 'Unassigned'}</small>
}

export function WindowedRecords({ records, kind, query, selected, onSelect, today, timezone, onRecover, recovering }: {
  records: LocalRecord[]
  kind: RecordKind
  query: string
  selected: string | null
  onSelect: (id: string) => void
  today?: string
  timezone: string
  onRecover: (record: LocalRecord) => void
  recovering: boolean
}) {
  const [scroll, setScroll] = useState(0)
  const start = Math.min(Math.max(0, Math.floor(scroll / height) - overscan), Math.max(0, records.length - 1))
  const end = Math.min(records.length, Math.ceil((scroll + viewport) / height) + overscan)
  return <div className={styles.list}>
    {kind === 'task' && <div className={styles.columns} aria-hidden="true"><span>Task</span><span>Project</span><span>Due</span><span>Priority</span></div>}
    <div className={styles.viewport} style={{ maxHeight: viewport }} role="list" aria-label={kind === 'task' ? 'Tasks' : 'Notes'}
      onScroll={(event) => setScroll(event.currentTarget.scrollTop)}>
      <div role="presentation" style={{ height: start * height }} />
      {records.slice(start, end).map((record, index) => <div key={record.id} className={styles.row} role="listitem" aria-posinset={start + index + 1} aria-setsize={records.length}>
        <button type="button" style={{ height }} className={styles[kind]} aria-current={record.id === selected}
          onClick={() => onSelect(record.id)}>
          <span className={styles.label}>
            <strong>{highlight(record.title, query)}</strong>
            {kind === 'note' && <small>{highlight(record.body || 'Empty note', query)}</small>}
            {kind === 'task' && <MeetingOwner details={record.details} done={record.status === 'done'} />}
            {kind === 'task' && (record.deleted_at || record.archived_at) && <small>{recordDate(record, timezone)}</small>}
          </span>
          {kind === 'task' ? <>
            <span className={styles.metadata}>{record.project || '—'}</span>
            <span className={`${styles.metadata} ${styles.due}`}>
              {record.due ? <time dateTime={record.due}>{dueLabel(record.due, today)}</time> : '—'}
              {!record.deleted_at && !record.archived_at && isOverdue(record, today) && <strong className={styles.overdue}>Overdue</strong>}
            </span>
            <span className={styles[record.priority]}>{record.priority}</span>
          </> : <span className={styles.date}>{record.pinned ? 'Pinned · ' : ''}{recordDate(record, timezone)}</span>}
        </button>
        {record.deleted_at && <Button className={styles.recover} aria-label={`Restore ${record.title}`} disabled={recovering}
          onClick={() => onRecover(record)}>Restore</Button>}
      </div>)}
      <div role="presentation" style={{ height: (records.length - end) * height }} />
    </div>
  </div>
}
