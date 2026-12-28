import { useCallback, useDeferredValue, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { recordsApi, type LocalRecord, type RecordKind, type RecordView } from '../../features/records/recordsApi'
import { useRecovery } from '../../features/records/useRecovery'
import { Button } from '../../components/atoms/Button/Button'
import { Icon } from '../../components/atoms/Icon/Icon'
import { Banner } from '../../components/molecules/Banner/Banner'
import { RecordEditor } from '../../components/organisms/RecordEditor/RecordEditor'
import { WindowedRecords } from '../../components/organisms/WindowedRecords/WindowedRecords'
import styles from './RecordsPage.module.scss'

const limit = 40

export function RecordsPage({ connection, kind }: { connection: Connection; kind: RecordKind }) {
  const [params, setParams] = useSearchParams()
  const selected = params.get('id')
  const [query, setQuery] = useState('')
  const [view, setView] = useState<RecordView>('active')
  const [filter, setFilter] = useState('all')
  const [project, setProject] = useState('')
  const [sort, setSort] = useState<'updated' | 'title' | 'due' | 'priority'>(kind === 'task' ? 'due' : 'updated')
  const [page, setPage] = useState(1)
  const lastListTime = useRef<number | undefined>(undefined)
  const { restore, isRestoring } = useRecovery(connection)
  const health = api.useHealthQuery(connection)
  const settings = api.endpoints.settings.useQueryState(connection)
  const zone = settings.data?.find(({ key }) => key === 'default_timezone')?.active_value
  const timezone = typeof zone === 'string' ? zone : 'Asia/Kolkata'
  const deferred = useDeferredValue(query)
  const name = kind === 'task' ? 'Tasks' : 'Notes'
  const filters = {
    connection, kind, view, q: deferred, page, limit, sort,
    ...(filter === 'open' || filter === 'done' ? { status: filter } : {}),
    ...(filter === 'pinned' ? { pinned: true } : {}),
    ...(filter === 'today' ? { due_today: true } : {}),
    ...(filter === 'overdue' ? { overdue: true } : {}),
    ...(project ? { project } : {}),
  } as Parameters<typeof recordsApi.useRecordsQuery>[0]
  const list = recordsApi.useRecordsQuery(filters, { refetchOnMountOrArgChange: true })
  const record = recordsApi.useRecordQuery({ connection, id: selected ?? '' }, { skip: !selected || selected === 'new', pollingInterval: 5000 })
  const data = list.currentData ?? list.data
  const offline = [health.error, list.error].some((failure) => failure && 'kind' in failure && failure.kind === 'offline')
  const total = data?.total ?? 0
  const filtered = Boolean(query || filter !== 'all' || project)
  useEffect(() => {
    if (list.currentData && list.fulfilledTimeStamp) lastListTime.current = list.fulfilledTimeStamp
  }, [list.currentData, list.fulfilledTimeStamp])
  const listTime = list.fulfilledTimeStamp ?? lastListTime.current
  const updatedAt = listTime
    ? new Date(listTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: timezone })
    : null
  const pageCount = Math.max(1, Math.ceil(total / limit))
  useEffect(() => {
    if (list.currentData && page > pageCount) setPage(pageCount)
  }, [list.currentData, page, pageCount])

  const choose = useCallback((id: string) => setParams({ id }), [setParams])
  const close = useCallback(() => setParams({}), [setParams])
  const onSaved = useCallback((saved: LocalRecord) => {
    if (selected === 'new') choose(saved.id)
  }, [choose, selected])

  function selectView(next: RecordView) {
    setView(next)
    setFilter('all')
    setProject('')
    setPage(1)
    close()
  }

  function clearFilters() {
    setQuery('')
    setProject('')
    setFilter('all')
    setPage(1)
  }

  async function recoverRecord(item: LocalRecord) {
    if (await restore(item)) {
      if (selected === item.id) close()
    } else {
      void list.refetch()
    }
  }

  function retryList() {
    if (offline) void health.refetch()
    void list.refetch()
  }

  return <section className={`${styles.page} ${kind === 'note' ? styles.notesPage : ''}`} aria-label={name}>
    <div className={styles.layout}>
      <section className={styles.collection} aria-label={`${name} list`}>
        <div className={styles.heading}>
          <div><h1>{name}</h1><p>{total} {total === 1 ? kind : name.toLowerCase()}</p></div>
          <Button primary onClick={() => choose('new')}><Icon name="plus" />New {kind}</Button>
        </div>
        <div className={styles.filterBar}>
          <label className={styles.search}><Icon name="search" />
            <input type="search" aria-label={`Search ${name.toLowerCase()}`} placeholder={`Search ${name.toLowerCase()}…`}
              value={query} maxLength={200} onChange={(event) => { setQuery(event.target.value); setPage(1) }} />
          </label>
          <div className={styles.tabs} role="group" aria-label="Record view">
            <Button aria-pressed={view === 'active' && filter === 'all'} onClick={() => selectView('active')}>All</Button>
            {view === 'active' && (kind === 'task'
              ? [['open', 'Open'], ['today', 'Due today'], ['overdue', 'Overdue'], ['done', 'Done']]
              : [['pinned', 'Pinned']]).map(([key, label]) => <Button key={key}
              aria-pressed={filter === key} onClick={() => { setFilter(filter === key ? 'all' : key); setPage(1) }}>{label}</Button>)}
            <Button aria-pressed={view === 'archived'} onClick={() => selectView('archived')}>Archive</Button>
            <Button aria-pressed={view === 'trash'} onClick={() => selectView('trash')}>Trash</Button>
          </div>
          <label className={styles.control}>Project <select value={project} onChange={(event) => { setProject(event.target.value); setPage(1) }}>
            <option value="">All</option>
            {data?.projects.map((option) => <option key={option}>{option}</option>)}
          </select></label>
          <label className={styles.control}>Sort <select value={sort} onChange={(event) => { setSort(event.target.value as typeof sort); setPage(1) }}>
            <option value="updated">Recently edited</option><option value="title">Title</option>
            {kind === 'task' && <><option value="due">Due date ↑</option><option value="priority">Priority</option></>}
          </select></label>
        </div>
        {view === 'trash' && <p className={styles.listStatus}>Use <Link to="/trash">all deleted items</Link> to view retention dates and preview cleanup.</p>}
        {(list.isError || offline) && (data
          ? <Banner tone={offline ? 'warning' : 'error'} action={<Button disabled={list.isFetching} onClick={retryList}>
              {offline ? 'Retry now' : 'Retry'}
            </Button>}>
              {offline ? 'Backend not reachable.' : message(list.error, `Could not load ${name.toLowerCase()}.`)}
              {updatedAt ? ` Showing the last list from ${updatedAt}.` : ' Showing the last list.'}
              {offline && ' Draft edits stay in this browser until you can save.'}
            </Banner>
          : <div className={styles.empty} data-state={offline ? 'offline' : 'error'} role="alert">
              <strong>{offline ? 'Backend not reachable' : `Could not load ${name.toLowerCase()}`}</strong>
              <p>{offline ? 'Draft edits stay in this browser until you can save.' : message(list.error, 'Try again to load the list.')}</p>
              <Button primary={!offline} disabled={list.isFetching} onClick={retryList}>{offline ? 'Retry now' : 'Try again'}</Button>
            </div>)}
        {!data && !list.isError && <div className={styles.skeleton} role="status" aria-label="Loading records">
          {Array.from({ length: 5 }, (_, index) => <div key={index} />)}
        </div>}
        {data && list.isFetching && <p className={styles.listStatus} role="status">Refreshing {name.toLowerCase()}…</p>}
        {kind === 'note' && deferred.trim() && !!list.currentData?.total && <p className={styles.listStatus}>
          {list.currentData.total} {list.currentData.total === 1 ? 'result' : 'results'} for “{deferred.trim()}”
        </p>}
        {!!data?.items.length && <WindowedRecords key={JSON.stringify([view, filter, project, sort, page, deferred])}
          records={data.items} kind={kind} query={deferred} selected={selected} onSelect={choose}
          today={data.today} timezone={timezone} onRecover={(item) => void recoverRecord(item)}
          recovering={offline || isRestoring} />}
        {data && data.items.length === 0 && !list.isFetching && !list.isError && !offline && <div className={styles.empty}>
          <strong>{filtered ? 'No matching records' : `No ${name.toLowerCase()} ${view === 'active' ? 'yet' : view === 'trash' ? 'in Trash' : 'in Archive'}`}</strong>
          {filtered ? <>
            <p>Try fewer search words or clear a filter.</p>
            <Button onClick={clearFilters}>Clear filters</Button>
          </> : view === 'active' && <Button onClick={() => choose('new')}>New {kind}</Button>}
        </div>}
        {(pageCount > 1 || page > 1) && <div className={styles.pagination}>
          <Button disabled={page === 1 || list.isFetching} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>{(page - 1) * limit + 1}–{Math.min(page * limit, total)} of {total}</span>
          <Button disabled={page >= pageCount || list.isFetching} onClick={() => setPage(page + 1)}>Next</Button>
        </div>}
      </section>
      {selected === 'new' && <RecordEditor key="new" connection={connection} kind={kind} initial={null} onSaved={onSaved} onClose={close} today={data?.today} timezone={timezone} offline={offline} />}
      {selected && selected !== 'new' && <>
        {record.currentData && <RecordEditor key={record.currentData.id} connection={connection} kind={kind}
          initial={record.currentData} onSaved={onSaved} onClose={close} today={data?.today} timezone={timezone} offline={offline} />}
        {!record.currentData && record.isFetching && <p role="status">Loading record…</p>}
        {record.isError && <Banner tone="error" action={<Button onClick={() => void record.refetch()}>Retry</Button>}>{message(record.error, 'Could not load record.')}</Banner>}
      </>}
    </div>
  </section>
}
