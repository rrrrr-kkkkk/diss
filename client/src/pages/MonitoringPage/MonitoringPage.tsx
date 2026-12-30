import { useState } from 'react'
import { Link } from 'react-router-dom'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Pagination } from '../../components/molecules/Pagination/Pagination'
import { monitoring, versions } from './monitoringApi'
import styles from './MonitoringPage.module.scss'

const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })
const labels = { baseline: 'Baseline', grounded: 'Grounded' }
const verdicts = { candidate_better: 'Candidate scored higher on this benchmark.', candidate_worse: 'Candidate scored lower on this benchmark.', inconclusive: 'The difference is inconclusive.' }
const timestamp = (value?: string | null) => value ? new Date(value).toLocaleString() : '—'

function band(values: number[]) {
  const at = (position: number) => values[Math.floor((values.length - 1) * position)]
  return values.length ? { low: at(.1), midpoint: at(.5), high: at(.9) } : undefined
}

function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function MonitoringPage({ connection }: { connection: Connection }) {
  const overview = monitoring.useMonitoringOverviewQuery(connection, { refetchOnMountOrArgChange: true })
  const [budget, setBudget] = useState(50)
  const [horizon, setHorizon] = useState<'month' | 'quarter'>('quarter')
  const cost = overview.data?.cost
  const samples = cost?.[horizon] ?? []
  const forecast = band(samples)
  const peak = Math.max(0.01, ...(cost?.days.map((day) => day.cost) ?? []))
  const budgetLimit = Math.max(100, Math.ceil((forecast?.high ?? 0) * 2), budget)
  const forecastScale = Math.max(1, forecast?.high ?? 0, budget)

  return <section className={styles.page} aria-labelledby="monitoring-heading">
    <header className={styles.actions}><h1 id="monitoring-heading">Monitoring</h1><Link to="/usage">Usage details</Link>
      <button disabled={overview.isFetching} onClick={() => void overview.refetch()}>Refresh</button>
    </header>
    {overview.error && <p role="alert">{message(overview.error, 'Could not load monitoring.')}</p>}
    {cost && <>
      <dl className={styles.stats}>
        <div><dt>Recorded this month</dt><dd>{money.format(cost.month_to_date)}</dd></div>
        <div><dt>Complete forecast days</dt><dd>{cost.training_days}</dd></div>
        <div><dt>Unpriced attempts in 90 days</dt><dd>{cost.unknown}</dd></div>
      </dl>
      <div className={styles.grid}>
        <section className={styles.card}><h2>Recorded daily cost</h2>
          {cost.days.length ? <>
            <ul className={styles.chart} aria-hidden="true">{cost.days.map((day) =>
              <li key={day.date} title={day.date + ' · ' + money.format(day.cost)}
                style={{ height: Math.max(day.cost === 0 ? 1 : 2, day.cost / peak * 100) + '%' }} />)}</ul>
            <details><summary>Daily cost table</summary><div className={styles.table}><table>
              <thead><tr><th scope="col">Date</th><th scope="col">USD</th><th scope="col">Unpriced attempts</th></tr></thead>
              <tbody>{cost.days.map((day) => <tr key={day.date}><td>{day.date}</td><td>{money.format(day.cost)}</td><td>{day.unknown}</td></tr>)}</tbody>
            </table></div></details>
          </> : <p>No provider usage recorded yet.</p>}
        </section>
        <section className={styles.card}><h2>What-if budget</h2>
          <label>Forecast period<select value={horizon} onChange={(event) => setHorizon(event.target.value === 'month' ? 'month' : 'quarter')}>
            <option value="quarter">Next calendar quarter</option><option value="month">This month</option>
          </select></label>
          {forecast ? <>
            {horizon === 'quarter' && <p>Starting {cost.quarter_start}</p>}
            <p><strong>{money.format(forecast.midpoint)}</strong> · 80% modeled range {money.format(forecast.low)}–{money.format(forecast.high)}</p>
            <div className={styles.forecastScale} aria-hidden="true">
              <span className={styles.forecastBand} style={{ left: (forecast.low / forecastScale * 100) + '%',
                width: ((forecast.high - forecast.low) / forecastScale * 100) + '%' }} />
              <span className={styles.forecastMedian} style={{ left: (forecast.midpoint / forecastScale * 100) + '%' }} />
              <span className={styles.forecastBudget} style={{ left: (budget / forecastScale * 100) + '%' }} />
            </div>
            <p className={styles.foot}>Shaded range · solid forecast marker · dashed budget marker</p>
            <label>What-if budget in USD<input type="range" min={0} max={budgetLimit} step={1} value={budget} onChange={(event) => setBudget(event.target.valueAsNumber)} /></label>
            <label>Exact budget in USD<input type="number" min={0} max={1000000} value={budget} onChange={(event) => setBudget(Math.max(0, Math.min(1000000, Number(event.target.value))))} /></label>
            <p role="status">{percent.format(samples.filter((value) => value <= budget).length / samples.length)} of modeled totals fit {money.format(budget)}.</p>
          </> : <p>At least seven completed days with priced usage coverage are needed for a forecast.</p>}
          <p className={styles.foot}>Estimates use recorded prices and recent daily spending. They assume similar usage ahead and exclude unknown charges.</p>
          <button onClick={() => download('lumi-cost-forecast.json', { period: horizon, budget, generated_at: new Date().toISOString(),
            forecast: forecast ?? null, fraction_under_budget: samples.length ? samples.filter((value) => value <= budget).length / samples.length : null, ...cost })}>Export forecast</button>
        </section>
      </div>
    </>}
    <div className={styles.grid}><RunLookup connection={connection} /><CrashReports connection={connection} /></div>
    <Quality connection={connection} />
    {overview.data && <section className={styles.card}><h2>Health and recovery</h2>
      <p>Backend healthy · started {timestamp(overview.data.health.started_at)}</p>
      <p>{overview.data.health.recovered_jobs} interrupted jobs processed at startup in {overview.data.health.recovery_ms} ms.</p>
    </section>}
  </section>
}

function RunLookup({ connection }: { connection: Connection }) {
  const [id, setId] = useState('')
  const [attemptOffset, setAttemptOffset] = useState(0)
  const [traceOffset, setTraceOffset] = useState(0)
  const [showAttempts, setShowAttempts] = useState(false)
  const [find, found] = monitoring.useFindRunMutation()
  const result = found.data
  const pages = monitoring.useRunAttemptsQuery({
    connection, id: result?.id ?? '', through: result?.attempt_summary.through ?? 0, offset: attemptOffset,
  }, { skip: !showAttempts || !result?.attempt_summary.total })

  return <section className={styles.card}><h2>Find a run by ID</h2>
    <form className={styles.actions} onSubmit={(event) => {
      event.preventDefault()
      setAttemptOffset(0)
      setTraceOffset(0)
      setShowAttempts(false)
      void find({ connection, id: id.trim() })
    }}>
      <label>Run ID<input required maxLength={46} value={id} onChange={(event) => { setId(event.target.value); found.reset() }} /></label>
      <button disabled={found.isLoading || !id.trim()}>Look up</button>
    </form>
    {found.error && <p role="alert">{message(found.error, 'Could not find this run.')}</p>}
    {result && <>
      <p>{result.assistant ?? 'Request'} · {result.status ?? 'Trace available'}</p>
      {result.started_at && <p>{timestamp(result.started_at)}{result.updated_at && ` → ${timestamp(result.updated_at)}`}</p>}
      <p>{money.format(result.attempt_summary.cost)} recorded · {result.attempt_summary.unknown} unpriced attempts</p>
      <ol start={traceOffset + 1}>{result.trace.slice(traceOffset, traceOffset + 20).map((item, index) => <li key={traceOffset + index}>{item.operation.replaceAll('_', ' ')} · {item.state ?? item.status ?? 'recorded'}
        {item.duration_ms !== undefined && ` · ${item.duration_ms} ms`}{item.timestamp && ` · ${timestamp(item.timestamp)}`}</li>)}</ol>
      {result.trace.length > 20 && <Pagination label="Run trace pages" total={result.trace.length} offset={traceOffset}
        limit={20} busy={false} onPage={setTraceOffset} />}
      {!!result.attempt_summary.total && <details key={result.id} open={showAttempts} onToggle={(event) => setShowAttempts(event.currentTarget.open)}>
        <summary>Provider attempts ({result.attempt_summary.total})</summary>
        {pages.error && <p role="alert">{message(pages.error, 'Could not load provider attempts.')}</p>}
        {pages.isFetching && !pages.currentData && <p role="status">Loading attempts…</p>}
        {pages.currentData && <div className={styles.table}><table>
        <thead><tr><th scope="col">Provider</th><th scope="col">Result</th><th scope="col">Recorded cost</th><th scope="col">Time</th></tr></thead>
        <tbody>{pages.currentData.items.map((item, index) => <tr key={index}><td>{item.provider}</td><td>{item.state}</td>
          <td>{item.cost === null ? 'Unknown' : money.format(Number(item.cost))}</td><td>{timestamp(item.timestamp)}</td></tr>)}</tbody>
        </table></div>}
        {pages.data && <Pagination label="Provider attempt pages" {...pages.data} limit={25}
          busy={!pages.currentData || pages.isFetching} onPage={setAttemptOffset} />}
      </details>}
    </>}
  </section>
}

function CrashReports({ connection }: { connection: Connection }) {
  const query = monitoring.useCrashReportQuery(connection, { pollingInterval: 15000 })
  const [setConsent, saving] = monitoring.useSetCrashConsentMutation()
  const data = query.data
  async function toggle(enabled: boolean) {
    const result = await setConsent({ connection, enabled })
    if ('data' in result) void query.refetch()
  }
  return <section className={styles.card}><h2>Crash reports</h2>
    <label><input type="checkbox" checked={data?.enabled ?? false} disabled={!data || saving.isLoading}
      onChange={(event) => void toggle(event.target.checked)} /> Enable local crash report previews</label>
    <p>A report includes the error type, operation, status, app version and operating system. Reports stay local unless you export and share them.</p>
    {(query.error || saving.error) && <p role="alert">{message(query.error ?? saving.error, 'Could not read crash report settings.')}</p>}
    {data?.report ? <><pre>{JSON.stringify(data.report, null, 2)}</pre>
      <button onClick={() => download('lumi-crash-report.json', data.report)}>Export last report</button></> :
      <p role="status">{data?.enabled ? 'No report since opt-in.' : 'Crash report previews are off.'}</p>}
  </section>
}

function Quality({ connection }: { connection: Connection }) {
  const history = monitoring.useQualityHistoryQuery(connection)
  const [compare, comparison] = monitoring.useCompareQualityMutation()
  const [generate, dataset] = monitoring.useSyntheticCasesMutation()
  const [before, setBefore] = useState<typeof versions[number]>('baseline')
  const [after, setAfter] = useState<typeof versions[number]>('grounded')
  const [count, setCount] = useState(2)
  const report = comparison.data ?? history.data?.report
  return <section className={styles.card}><h2>Quality and prompt comparison</h2>
    <form className={styles.actions} onSubmit={(event) => { event.preventDefault(); void compare({ connection, body: { baseline: before, candidate: after, per_category: count } }) }}>
      <label>Baseline prompt<select value={before} disabled={comparison.isLoading} onChange={(event) => setBefore(event.target.value as typeof before)}>
        {versions.map((version) => <option key={version} value={version}>{labels[version]}</option>)}</select></label>
      <label>Candidate prompt<select value={after} disabled={comparison.isLoading} onChange={(event) => setAfter(event.target.value as typeof after)}>
        {versions.map((version) => <option key={version} value={version}>{labels[version]}</option>)}</select></label>
      <label>Cases per category<select value={count} disabled={comparison.isLoading} onChange={(event) => setCount(Number(event.target.value))}>
        {[1, 2, 3, 4].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <button className={styles.primary} disabled={comparison.isLoading || before === after}>{comparison.isLoading ? 'Comparing…' : 'Run comparison'}</button>
      <button type="button" disabled={dataset.isLoading} onClick={() => void generate({ connection, count })}>Generate test cases</button>
    </form>
    <p className={styles.foot}>This sends synthetic requests to the default model and uses it as the judge. A run makes up to {count * 15} billed model calls. No workspace records are used.</p>
    {(comparison.error || dataset.error || history.error) && <p role="alert">{message(comparison.error ?? dataset.error ?? history.error, 'Monitoring request failed.')}</p>}
    {dataset.data && <details><summary>{dataset.data.cases.length} synthetic test cases</summary>
      <button onClick={() => download('lumi-evaluation-cases.json', dataset.data)}>Export test cases</button>
      <ol>{dataset.data.cases.map((item, index) => <li key={index}>{item.category} · {item.request}<p>Rubric: {item.rubric}</p></li>)}</ol>
    </details>}
    {report && <>
      <p role="status">{verdicts[report.verdict]} Paired test p = {report.p_value.toFixed(3)}.</p>
      <dl className={styles.stats}>{[[report.baseline_version, report.baseline], [report.candidate_version, report.candidate]].map(([version, value], index) =>
        typeof version === 'string' && typeof value === 'object' && <div key={index}><dt>{labels[version as keyof typeof labels]}</dt>
          <dd>{percent.format(value.score)}<br /><small>{value.samples} cases · 95% interval {percent.format(value.low)}–{percent.format(value.high)}</small></dd></div>)}</dl>
      {report.categories.map(({ key, label, score }) => <div key={key} className={styles.score}>
        <span>{label}</span><meter aria-label={label + ' candidate pass rate'} min={0} max={1} value={score.score} />
        <span>{percent.format(score.score)} · {percent.format(score.low)}–{percent.format(score.high)}</span>
      </div>)}
      <button onClick={() => download('lumi-quality-report.json', report)}>Export quality report</button>
    </>}
  </section>
}
