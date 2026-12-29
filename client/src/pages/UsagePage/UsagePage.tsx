import { useState } from 'react'
import { Link } from 'react-router-dom'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { llmApi } from '../../features/llm/llmApi'
import { AttemptsTable } from '../../features/llm/ReplyDetails'
import styles from '../../features/llm/Models.module.scss'

const pageSize = 10

export function UsagePage({ connection }: { connection: Connection }) {
  const [page, setPage] = useState(1)
  const offset = (page - 1) * pageSize
  const query = llmApi.useUsageQuery({ connection, limit: pageSize, offset }, { refetchOnMountOrArgChange: true, pollingInterval: 6000 })
  const data = query.data
  const attempts = query.currentData?.attempts
  const peak = Math.max(0, ...(data?.daily_usd.map(({ cost }) => Number(cost)) ?? []))
  return <section className={styles.page} aria-labelledby="usage-heading">
    <header className={styles.header}><div><h1 id="usage-heading">Usage &amp; cost</h1><p>Recorded provider attempts, including retries and fallback models.</p></div>
      <div className={styles.actions}><Link to="/models">Models</Link><button disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh</button></div></header>
    {query.isError && <p role="alert" className={styles.error}>{message(query.error, 'Could not load usage.')}</p>}
    {query.isLoading && <p role="status">Loading usage…</p>}
    {data && <>
      <dl className={styles.stats}><div><dt>Today</dt><dd>${data.today_usd}</dd></div>
        <div><dt>Total recorded</dt><dd>${data.total_usd}</dd></div>
        <div><dt>Failed attempts</dt><dd>{data.failed_attempts}</dd></div></dl>
      <section className={styles.card} aria-label="Daily recorded cost">
        <h2>Daily recorded cost</h2>
        <ul className={styles.costChart}>
          {data.daily_usd.map(({ date, cost }) => <li key={date} aria-label={date + ' · USD ' + cost} title={date + ' · $' + cost}>
            <div><span style={{ height: (peak ? Number(cost) / peak * 100 : 0) + '%' }} /></div>
            <time dateTime={date}>{date.slice(5)}</time>
          </li>)}
        </ul>
      </section>
      <section className={styles.surface} aria-label="Recent attempts">
        {attempts?.length ? <AttemptsTable items={attempts} /> : !query.isError &&
          <p className={styles.empty} role="status">{!attempts ? 'Loading attempts…' : data.total_attempts ? 'No attempts on this page.' : 'No provider usage recorded yet.'}</p>}
        {(data.total_attempts > pageSize || page > 1) && <nav className={styles.tableFooter} aria-label="Usage pages">
          <span aria-live="polite">{attempts?.length ? `${offset + 1}–${offset + attempts.length} of ${data.total_attempts} attempts` : `Page ${page}`}</span>
          <div className={styles.actions}>
            <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
            <button type="button" disabled={!attempts || offset + pageSize >= data.total_attempts} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </nav>}
      </section>
      <p className={styles.muted}>Costs use the saved rates and provider-reported token counts. {data.unknown_cost_attempts} attempts have unknown usage.</p>
    </>}
  </section>
}
