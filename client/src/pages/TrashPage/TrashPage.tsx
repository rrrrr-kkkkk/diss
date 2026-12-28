import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { recordsApi, type LocalRecord } from '../../features/records/recordsApi'
import { useRecovery } from '../../features/records/useRecovery'
import { Button } from '../../components/atoms/Button/Button'
import { Banner } from '../../components/molecules/Banner/Banner'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import styles from './TrashPage.module.scss'

const limit = 40
const dayMillis = 86_400_000
const kinds = ['task', 'note', 'event', 'conversation', 'message', 'workflow', 'memory'] as const

export function TrashPage({ connection }: { connection: Connection }) {
  const [kind, setKind] = useState<LocalRecord['kind'] | ''>('')
  const [page, setPage] = useState(1)
  const [preview, setPreview] = useState<{ eligible: number; days: number }>()
  const settings = api.endpoints.settings.useQueryState(connection)
  const zone = settings.data?.find(({ key }) => key === 'default_timezone')?.active_value
  const retentionSetting = settings.data?.find(({ key }) => key === 'trash_retention_days')?.active_value
  const days = typeof retentionSetting === 'number' ? retentionSetting : 30
  const formatter = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: typeof zone === 'string' ? zone : 'Asia/Kolkata',
  })
  const query = recordsApi.useRecordsQuery({
    connection, view: 'trash', q: '', page, limit, sort: 'updated', ...(kind ? { kind } : {}),
  }, { refetchOnMountOrArgChange: true })
  const [retention, cleanup] = recordsApi.useRetentionMutation()
  const { restore, isRestoring } = useRecovery(connection)
  const notify = useToast()
  const results = query.currentData
  const lastPage = Math.max(1, Math.ceil((results?.total ?? 0) / limit))

  useEffect(() => {
    if (results && page > lastPage) setPage(lastPage)
  }, [lastPage, page, results])

  async function runCleanup(confirm: boolean) {
    try {
      const result = await retention({ connection, confirm }).unwrap()
      if (confirm) {
        setPreview(undefined)
        setPage(1)
        notify({ text: result.removed === 1 ? 'Removed 1 expired item.' : `Removed ${result.removed} expired items.` })
      } else {
        setPreview(result)
      }
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Cleanup could not finish.') })
    }
  }

  const currentPreview = preview?.days === days ? preview : undefined

  return <section className={styles.page} aria-labelledby="trash-title">
    <header className={styles.header}>
      <div><h1 id="trash-title">Trash</h1><p>Deleted items from your local workspace.</p></div>
      <Link to="/settings#trash_retention_days">Retention settings</Link>
    </header>
    <section className={styles.card} aria-label="Retention">
      <p>Items become eligible for permanent cleanup after <strong>{days} {days === 1 ? 'day' : 'days'}</strong>.</p>
      <div className={styles.actions}>
        <Button disabled={cleanup.isLoading || query.isError} onClick={() => void runCleanup(false)}>Preview cleanup</Button>
        {currentPreview && <span role="status">{currentPreview.eligible} eligible across all record types.</span>}
        {!!currentPreview?.eligible && <Button disabled={cleanup.isLoading || query.isError} onClick={() => void runCleanup(true)}>
          Permanently remove eligible items
        </Button>}
      </div>
    </section>
    <div className={styles.toolbar}>
      <label>Record type <select value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setPage(1) }}>
        <option value="">All</option>
        {kinds.map((item) => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}
      </select></label>
      {results && <span>{results.total} deleted {results.total === 1 ? 'item' : 'items'}</span>}
    </div>
    {query.isError && <Banner tone="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>
      {message(query.error, 'Could not load Trash.')}
    </Banner>}
    {query.isFetching && !results && <p role="status">Loading Trash…</p>}
    {results?.items.length === 0 && !query.isFetching && !query.isError && <p className={styles.card}>No items in Trash{kind ? ' for this record type' : ''}.</p>}
    {!!results?.items.length && <ul className={styles.list} aria-label="Deleted items">
      {results.items.map((item) => {
        const deleted = new Date(item.deleted_at ?? item.updated_at)
        const eligible = new Date(deleted.getTime() + days * dayMillis)
        return <li key={item.id}>
          <div>
            <strong>{item.title}</strong>
            <p className={styles.metadata}>
              <span className={styles.kind}>{item.kind}</span> · Deleted <time dateTime={deleted.toISOString()}>{formatter.format(deleted)}</time>
            </p>
            <p className={styles.metadata}>Retention ends <time dateTime={eligible.toISOString()}>{formatter.format(eligible)}</time></p>
          </div>
          <Button aria-label={`Restore ${item.title}`} disabled={isRestoring || query.isError}
            onClick={() => { void restore(item).then((ok) => { if (!ok) void query.refetch() }) }}>Restore</Button>
        </li>
      })}
    </ul>}
    {(lastPage > 1 || page > 1) && <nav className={styles.actions} aria-label="Trash pages">
      <Button disabled={page <= 1 || query.isFetching} onClick={() => setPage(page - 1)}>Previous</Button>
      <span>Page {page} of {lastPage}</span>
      <Button disabled={page >= lastPage || query.isFetching} onClick={() => setPage(page + 1)}>Next</Button>
    </nav>}
  </section>
}
