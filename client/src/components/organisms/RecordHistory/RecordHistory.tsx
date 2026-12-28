import { useState } from 'react'
import { message } from '../../../app/apiSlice'
import type { Connection } from '../../../app/connection'
import { compareNoteText } from '../../../features/records/comparison'
import { recordsApi, type LocalRecord } from '../../../features/records/recordsApi'
import { Button } from '../../atoms/Button/Button'
import { Icon } from '../../atoms/Icon/Icon'
import styles from './RecordHistory.module.scss'

const labels: Record<string, string> = {
  create: 'Created', edit: 'Edited', restore: 'Restored', archive: 'Archived',
  unarchive: 'Recovered from Archive', trash: 'Moved to Trash', recover: 'Recovered from Trash',
}

export function RecordHistory({ connection, record, onClose, onRestore, disabled, timezone }: {
  connection: Connection
  record: LocalRecord
  onClose: () => void
  onRestore: (version: number) => void
  disabled: boolean
  timezone: string
}) {
  const [page, setPage] = useState(1)
  const [leftVersion, setLeftVersion] = useState<LocalRecord>()
  const [rightVersion, setRightVersion] = useState<LocalRecord>()
  const request = recordsApi.useHistoryQuery({ connection, id: record.id, page })
  const entries = request.currentData ?? []
  const left = leftVersion ?? entries.find(({ snapshot }) => snapshot.version !== record.version)?.snapshot ?? record
  const right = rightVersion ?? record
  const choices = [...new Map([record, ...entries.map(({ snapshot }) => snapshot), left, right]
    .map((item) => [item.version, item])).values()].sort((a, b) => b.version - a.version)
  const diff = compareNoteText(left.body, right.body)
  const timestamp = (item: LocalRecord) => new Date(item.updated_at).toLocaleString('en-IN', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: timezone,
  })
  const option = (item: LocalRecord) => <option key={item.version} value={item.version}>
    v{item.version} · {timestamp(item)}{item.version === record.version ? ' (current)' : ''}
  </option>

  return <section className={styles.history} aria-label="Note history">
    <div className={styles.heading}>
      <div><h2>Note history</h2><p className={styles.muted}>{record.title}</p></div>
      <Button onClick={onClose}><Icon name="arrow-left" />Back to note</Button>
    </div>
    {request.isFetching && <p role="status">Loading history…</p>}
    {request.isError && <p role="alert">{message(request.error, 'Could not load history.')} <Button onClick={() => void request.refetch()}>Retry</Button></p>}
    <div className={styles.layout}>
      <aside className={styles.versions} aria-label="Versions">
        <h3>Versions</h3>
        {!request.isFetching && !request.isError && entries.length === 0 && <p>No versions on this page.</p>}
        {entries.map(({ snapshot, operation }) => <Button key={snapshot.version}
          aria-pressed={left.version === snapshot.version} onClick={() => setLeftVersion(snapshot)}>
          <strong>v{snapshot.version}{snapshot.version === record.version ? ' · Current' : ''}</strong>
          <small>{timestamp(snapshot)} · {labels[operation] ?? operation}</small>
        </Button>)}
        {(page > 1 || entries.length === 50) && <div className={styles.actions}>
          <Button disabled={page === 1 || request.isFetching} onClick={() => setPage(page - 1)}>Newer</Button>
          <Button disabled={entries.length < 50 || request.isFetching} onClick={() => setPage(page + 1)}>Older</Button>
        </div>}
      </aside>
      <div className={styles.comparison}>
        <h3>Compare</h3>
        <div className={styles.controls}>
          <label>Version to compare<select value={left.version}
            onChange={(event) => setLeftVersion(choices.find(({ version }) => version === Number(event.target.value)))}>
            {choices.map(option)}
          </select></label>
          <label>Compare with<select value={right.version}
            onChange={(event) => setRightVersion(choices.find(({ version }) => version === Number(event.target.value)))}>
            {choices.map(option)}
          </select></label>
          <Button className={styles.restore} disabled={disabled || left.version === record.version} onClick={() => onRestore(left.version)}>Restore v{left.version}</Button>
        </div>
        <p role="status"><span className={styles.added}>+{diff.addedCount} added</span> · <span className={styles.removed}>−{diff.removedCount} removed</span></p>
        <div className={styles.compare}>
          <section aria-label={`Version ${left.version}`}>
            <h3>{left.title}</h3><pre>{diff.removed.map(({ line, changed }, index) =>
              <span key={index} className={changed ? styles.removed : undefined}>{changed && '− '}{line || ' '}<br /></span>)}</pre>
          </section>
          <section aria-label={`Version ${right.version}`}>
            <h3>{right.title}</h3><pre>{diff.added.map(({ line, changed }, index) =>
              <span key={index} className={changed ? styles.added : undefined}>{changed && '+ '}{line || ' '}<br /></span>)}</pre>
          </section>
        </div>
        <p className={styles.muted}>Restoring creates a new version and keeps the history.</p>
      </div>
    </div>
  </section>
}
