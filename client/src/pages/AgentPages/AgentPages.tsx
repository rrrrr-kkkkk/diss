import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Banner } from '../../components/molecules/Banner/Banner'
import { useWorkFeed } from '../../features/work/WorkFeed'
import { FeedNotice, isActive, JobBadge, localDate } from '../../features/work/WorkStatus'
import { workApi } from '../../features/work/workApi'
import { ApprovalDialog } from '../../features/safety/ApprovalDialog'
import type { Approval } from '../../features/safety/safetyApi'
import w from '../../features/work/Workspace.module.scss'
import { agentApi, type AssistantKind, type AssistantRun, type FactInput, type MemoryFact } from './agentApi'
import s from './AgentPages.module.scss'

const names: Record<AssistantKind, string> = { meeting: 'Meeting notes', presentation: 'Presentation', email: 'Email draft' }
const stepNames: Record<string, string> = {
  evidence: 'Find evidence', constraints: 'Identify gaps and constraints', draft: 'Write draft',
  critique: 'Check draft', revision: 'Finalize',
}
const emptyFact: FactInput = { subject: '', value: '', source: '', confidence: 100, expires_on: null }
const timeline = [['evidence', 'constraints'], ['draft'], ['critique'], ['revision']]

export function AssistantsPage({ connection }: { connection: Connection }) {
  const navigate = useNavigate()
  const [kind, setKind] = useState<AssistantKind>('meeting')
  const [title, setTitle] = useState('')
  const [input, setInput] = useState('')
  const [template, setTemplate] = useState('standard')
  const [error, setError] = useState('')
  const [start, starting] = agentApi.useStartAssistantMutation()
  const runs = agentApi.useAssistantRunsQuery(connection, { refetchOnMountOrArgChange: true })
  const trends = agentApi.useMeetingTrendsQuery(connection, { skip: kind !== 'meeting', refetchOnMountOrArgChange: true })
  async function submit() {
    setError('')
    try {
      const result = await start({ connection, kind, title, input, template, operation_id: crypto.randomUUID() }).unwrap()
      navigate(`/runs?id=${result.id}`)
    } catch (problem) { setError(message(problem, 'Could not start the assistant.')) }
  }
  const inputLabel = kind === 'meeting' ? 'Meeting transcript' : kind === 'presentation' ? 'Topic or document text' : 'Email and reply instructions'
  async function loadText(file?: File) {
    if (!file) return
    setError('')
    try {
      if (file.size > 96000) throw new Error()
      const text = await file.text()
      if (!text.trim() || text.length > 24000) throw new Error()
      setInput(text)
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, '').slice(0, 120))
    } catch { setError('Choose a nonempty text file with at most 24,000 characters.') }
  }
  return <section className={w.page}>
    <header className={w.header}><h1>Assistants</h1><Link to="/chat">Open Chat</Link></header>
    <nav className={`${w.surface} ${w.filters}`} aria-label="Assistant types">
      {(Object.entries(names) as [AssistantKind, string][]).map(([key, name]) =>
        <button key={key} aria-pressed={kind === key} onClick={() => setKind(key)}>{name}</button>)}
    </nav>
    {error && <Banner tone="error">{error}</Banner>}
    <div className={s.columns}>
      <form className={w.card} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <h2>{names[kind]}</h2>
        <label className={s.field}>Title<input required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className={s.field}>{inputLabel}
          <textarea required maxLength={24000} rows={10} value={input} onChange={(event) => setInput(event.target.value)} />
        </label>
        {kind !== 'email' && <label className={s.field}>Choose a text file
          <input type="file" accept=".txt,.md,text/plain,text/markdown" onChange={(event) => {
            void loadText(event.target.files?.[0])
            event.target.value = ''
          }} />
        </label>}
        {kind === 'presentation' && <label className={s.field}>Template
          <select value={template} onChange={(event) => setTemplate(event.target.value)}>
            <option value="standard">Lumi standard</option><option value="briefing">Executive briefing</option>
          </select>
        </label>}
        <p className={w.muted}>The assistant uses your default model. The input is sent to its configured provider.</p>
        <button className={w.primary} disabled={starting.isLoading || !title.trim() || !input.trim()}>Start run</button>
      </form>
      <div className={w.stack}>
        <section className={w.card}><h2>Recent {names[kind].toLowerCase()} runs</h2>
          {runs.data?.filter((run) => run.kind === kind).slice(0, 8).map((run) =>
            <Link key={run.id} to={`/runs?id=${run.id}`}>{run.title} · {run.state}</Link>)}
          {!runs.data?.some((run) => run.kind === kind) && <p className={w.muted}>No runs yet.</p>}
        </section>
        {kind === 'meeting' && <section className={w.card}><h2>Meeting trends</h2>
          <p>{trends.data?.meetings ?? 0} distinct completed meetings</p>
          {trends.data?.recurring.map((row) => <p key={`${row.title}/${row.owner}`}>{row.title}{row.owner && ` · ${row.owner}`} · {row.count} meetings</p>)}
          {!trends.data?.recurring.length && <p className={w.muted}>Recurring commitments appear here.</p>}
        </section>}
      </div>
    </div>
  </section>
}

function RunResult({ run, onTask, onDownload, onPreview, preview }: {
  run: AssistantRun; onTask?: (index: number) => void; onDownload?: () => void; onPreview?: () => void; preview?: string
}) {
  const result = run.result
  if (!result) return <p className={w.muted}>Results appear after drafting.</p>
  if ('summary' in result) return <div className={w.stack}>
    <p>{result.summary}</p>
    <h3>Who said what</h3>
    <ul className={s.list}>{result.statements.map((line, i) => <li key={i}>{line}</li>)}</ul>
    <h3>Commitments</h3>
    {run.commitments.map((item, i) => <article className={s.row} key={i}>
      <strong>{item.title}</strong><p>{item.owner ?? 'Owner not stated'} · {item.due ?? 'No date stated'}</p>
      <blockquote>{item.evidence}</blockquote>
      {item.task_id ? <Link to={`/tasks?id=${item.task_id}`}>Open task · {item.task_state}</Link>
        : <>
          {item.task_state === 'trashed' && <p className={w.muted}>Previous task moved to Trash.</p>}
          {onTask && run.job.state === 'finished' && <button type="button" onClick={() => onTask(i)}>Add to Tasks</button>}
        </>}
    </article>)}
    {!run.commitments.length && <p className={w.muted}>No explicit commitments found.</p>}
  </div>
  if ('slides' in result) return <div className={w.stack}>
    <h3>{result.title}</h3>
    {onDownload && run.job.state === 'finished' && <div className={s.actions}>
      <button onClick={onPreview}>Preview HTML presentation</button>
      <button onClick={onDownload}>Download HTML presentation</button>
    </div>}
    {preview && <iframe className={s.preview} title="Sandboxed presentation preview" sandbox="" srcDoc={preview} />}
    {result.slides.map((slide, i) => <article className={s.slide} key={i}>
      <h4>{slide.title}</h4><ul>{slide.bullets.map((bullet, j) => <li key={j}>{bullet}</li>)}</ul>
      {!!slide.chart?.length && <ul className={s.chart} aria-label="Bar chart">{slide.chart.map((point, j, chart) =>
        <li key={j}>{point.label} · {point.value}
          <meter aria-label={point.label} max={Math.max(1, ...chart.map(({ value }) => value))} value={point.value} />
        </li>)}</ul>}
    </article>)}
  </div>
  return <div className={w.stack}>
    <h3>{result.subject}</h3><p className={s.prewrap}>{result.body}</p>
    {onDownload && <button onClick={() => onDownload()}>Download email draft</button>}
  </div>
}

function downloadFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function RunMetrics({ run }: { run: AssistantRun }) {
  const { seconds, cost, unknown_cost, models } = run.metrics
  return <p className={w.muted}>{models.join(', ') || 'Awaiting model'} · {seconds.toFixed(1)} s elapsed · {'$' + cost}
    {unknown_cost ? ` + ${unknown_cost} unknown` : ''}</p>
}

export function RunsPage({ connection }: { connection: Connection }) {
  const { workspace } = useWorkFeed()
  const [params, setParams] = useSearchParams()
  const [compareId, setCompareId] = useState('')
  const [branch, setBranch] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [approval, setApproval] = useState<Approval>()
  const [confirmDelete, setConfirmDelete] = useState<string>()
  const [preview, setPreview] = useState<{ id: string; html: string }>()
  const runs = agentApi.useAssistantRunsQuery(connection, { pollingInterval: 3000, refetchOnMountOrArgChange: true })
  const id = params.get('id') || runs.data?.[0]?.id || ''
  const detail = agentApi.useAssistantRunQuery({ connection, id }, { skip: !id, pollingInterval: 1500, refetchOnMountOrArgChange: true })
  const compare = agentApi.useAssistantRunQuery({ connection, id: compareId }, {
    skip: !compareId, pollingInterval: 1500, refetchOnMountOrArgChange: true,
  })
  const [derive, deriving] = agentApi.useDeriveAssistantMutation()
  const [control, controlling] = workApi.useControlJobMutation()
  const [previewTask] = agentApi.usePreviewCommitmentMutation()
  const run = detail.currentData
  const activeJob = workspace?.jobs.find((job) => job.id === id) ?? run?.job
  function selectRun(id: string) {
    setParams(id ? { id } : {})
    setBranch(null)
    setCompareId('')
    setConfirmDelete(undefined)
    setError('')
    setNotice('')
    setPreview(undefined)
  }
  async function deriveRun(action: 'replay' | 'branch') {
    setError('')
    try {
      const child = await derive({ connection, id, operation_id: crypto.randomUUID(), action,
        ...(action === 'branch' && branch !== run?.input ? { input: branch ?? undefined } : {}) }).unwrap()
      selectRun(child.id)
      await runs.refetch()
    } catch (problem) { setError(message(problem, 'Could not create the run.')) }
  }
  async function changeRun(action: 'retry' | 'cancel' | 'delete') {
    if (!activeJob) return
    setError('')
    try {
      await control({ connection, id, version: activeJob.run, action }).unwrap()
      if (action === 'delete') {
        setConfirmDelete(undefined)
        await runs.refetch()
        selectRun('')
        setNotice('Run moved to Deleted in Jobs.')
      } else {
        await detail.refetch()
      }
    } catch (problem) { setError(message(problem, 'Could not update the run.')) }
  }
  async function task(index: number) {
    setError('')
    setNotice('')
    try {
      const item = await previewTask({ connection, id, index }).unwrap()
      if ('expires_at' in item) setApproval(item)
      else await detail.refetch()
    } catch (problem) { setError(message(problem, 'Could not create the task.')) }
  }
  async function download(showPreview = false) {
    if (!run?.result) return
    if ('subject' in run.result) {
      downloadFile(new Blob([run.result.subject, '\n\n', run.result.body], { type: 'text/plain' }), 'lumi-email-draft.txt')
      return
    }
    try {
      const response = await fetch(`${connection.origin}/api/v1/assistants/runs/${id}/presentation`, {
        headers: { Authorization: `Bearer ${connection.token}` }, redirect: 'error', cache: 'no-store',
      })
      if (!response.ok) throw new Error('Download failed')
      if (showPreview) setPreview({ id, html: await response.text() })
      else downloadFile(await response.blob(), 'lumi-presentation.html')
    } catch { setError('Could not download the presentation.') }
  }
  return <section className={w.page}>
    <header className={w.header}><h1>Runs</h1><Link to="/assistants">New assistant run</Link></header>
    <FeedNotice />
    {(error || detail.error) && <Banner tone="error">{error || message(detail.error, 'Could not open this run.')}</Banner>}
    {notice && <p role="status">{notice}</p>}
    {approval && <ApprovalDialog key={approval.id} item={approval} connection={connection} onClose={() => setApproval(undefined)}
      onResolved={() => void detail.refetch()} />}
    <div className={s.runLayout}>
      <section className={`${w.card} ${s.runList}`}><h2>All runs</h2>
        {runs.data?.map((item) => <button type="button" key={item.id} aria-pressed={id === item.id}
          className={s.runPick} onClick={() => selectRun(item.id)}><strong>{item.title}</strong>
          <span>{names[item.kind]} · {item.state}</span></button>)}
        {!runs.data?.length && <p className={w.muted}>No assistant runs yet.</p>}
      </section>
      {run && activeJob && <div className={w.stack}>
        <section className={w.card}>
          <header className={w.header}><h2>{run.title}</h2><JobBadge job={activeJob} /></header>
          {run.parent_visible && run.parent_id && <Link to={`/runs?id=${run.parent_id}`}>Original run · {run.relation}</Link>}
          <progress aria-label="Run progress" value={activeJob.progress} max={100} />
          <div className={s.actions}>
            {isActive(activeJob) && <button disabled={controlling.isLoading} onClick={() => void changeRun('cancel')}>Cancel run</button>}
            {['failed', 'cancelled', 'stopped'].includes(activeJob.state) &&
              <button disabled={controlling.isLoading} onClick={() => void changeRun('retry')}>Resume</button>}
            <button disabled={deriving.isLoading} onClick={() => void deriveRun('replay')}>Replay</button>
            <button onClick={() => setBranch(run.input)}>Branch</button>
            {!isActive(activeJob) && <button className={w.dangerQuiet} onClick={() => setConfirmDelete(id)}>Delete run</button>}
          </div>
          {confirmDelete === id && <div className={w.stack}>
            <p>Move this run to Deleted in Jobs?</p>
            <div className={s.actions}>
              <button className={w.danger} disabled={controlling.isLoading} onClick={() => void changeRun('delete')}>Confirm delete run</button>
              <button disabled={controlling.isLoading} onClick={() => setConfirmDelete(undefined)}>Keep run</button>
            </div>
          </div>}
          {activeJob.error && <Banner tone="error">{activeJob.error}</Banner>}
          {branch !== null && <form className={w.stack} onSubmit={(event) => { event.preventDefault(); void deriveRun('branch') }}>
            <label className={s.field}>Branch input<textarea required rows={5} maxLength={24000} value={branch}
              onChange={(event) => setBranch(event.target.value)} /></label>
            <div className={s.actions}><button disabled={deriving.isLoading || !branch.trim()}>Start branch</button>
              <button type="button" onClick={() => setBranch(null)}>Cancel</button></div>
          </form>}
        </section>
        <section className={w.card}><h2>Timeline</h2>
          <ol className={s.timeline}>{timeline.map((group) => <li key={group[0]}>
            {group.length > 1 && <p className={w.muted}>Parallel analysis</p>}
            <div className={group.length > 1 ? s.columns : undefined}>{group.map((key) => {
              const step = run.steps.find((item) => item.name === key)
              const status = step?.status === 'running' && !isActive(activeJob) ? 'interrupted' : step?.status ?? 'waiting'
              return <div key={key} className={s.step} data-state={status}>
                <div className={s.stepHeader}><strong>{stepNames[key]}</strong><span>{status}</span></div>
                {step?.error && <p className={w.error}>{step.error}</p>}
                {step?.result !== undefined && step.result !== null && <details><summary>Step output</summary>
                  <pre>{JSON.stringify(step.result, null, 2)}</pre></details>}
              </div>
            })}</div>
          </li>)}</ol>
        </section>
        <label className={s.field}>Compare with another run
          <select value={compareId} onChange={(event) => setCompareId(event.target.value)}>
            <option value="">Choose a run</option>
            {runs.data?.filter((other) => other.id !== id && other.kind === run.kind).map((other) =>
              <option key={other.id} value={other.id}>{other.title} · {other.relation ?? 'original'} · {localDate(other.created_at)}</option>)}
          </select>
        </label>
        <div className={compareId ? s.columns : undefined}>
          <section className={w.card}><h2>{compareId ? run.title : 'Result'}</h2>
            <RunMetrics run={run} />
            <RunResult run={run} onTask={(index) => void task(index)} onDownload={() => void download()}
              onPreview={() => void download(true)} preview={preview?.id === id ? preview.html : undefined} />
          </section>
          {compareId && <section className={w.card}><h2>{compare.currentData?.title ?? 'Comparison'}</h2>
            {compare.currentData ? <><RunMetrics run={compare.currentData} /><RunResult run={compare.currentData} /></>
              : <p>{compare.error ? message(compare.error, 'Could not load comparison.') : 'Loading comparison…'}</p>}
          </section>}
        </div>
      </div>}
    </div>
  </section>
}

export function MemoryPage({ connection }: { connection: Connection }) {
  const history = agentApi.useAssistantMemoryQuery(connection, { refetchOnMountOrArgChange: true })
  const [save, saving] = agentApi.useSaveMemoryMutation()
  const [remove, removing] = agentApi.useDeleteMemoryMutation()
  const [resolve, resolving] = agentApi.useResolveMemoryMutation()
  const [editing, setEditing] = useState<string>()
  const [selected, setSelected] = useState<string>()
  const [confirm, setConfirm] = useState<MemoryFact>()
  const [draft, setDraft] = useState<FactInput>(emptyFact)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const fact = history.data?.find(({ id }) => id === selected)
  const visible = history.data?.filter((item) => [item.subject, item.value, item.source].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  async function submit() {
    setError('')
    try {
      const result = await save({ connection, id: editing, body: draft }).unwrap()
      setSelected(result.id)
      setEditing(undefined)
      setDraft(emptyFact)
      await history.refetch()
    } catch (problem) { setError(message(problem, 'Could not save this fact.')) }
  }
  async function erase() {
    if (!confirm) return
    setError('')
    try {
      await remove({ connection, id: confirm.id }).unwrap()
      if (selected === confirm.id) setSelected(undefined)
      if (editing === confirm.id) { setEditing(undefined); setDraft(emptyFact) }
      setConfirm(undefined)
      await history.refetch()
    } catch (problem) { setError(message(problem, 'Could not delete this fact.')) }
  }
  function edit(item: MemoryFact) {
    setEditing(item.id)
    setDraft({ subject: item.subject, value: item.value, source: item.source, confidence: item.confidence, expires_on: item.expires_on })
  }
  async function keep(item: MemoryFact) {
    setError('')
    try {
      await resolve({ connection, id: item.id }).unwrap()
      setSelected(item.id)
      await history.refetch()
    } catch (problem) { setError(message(problem, 'Could not resolve the conflict.')) }
  }
  return <section className={w.page}>
    <header className={w.header}><h1>Memory</h1></header>
    {(error || history.error) && <Banner tone="error">{error || message(history.error, 'Could not load memory.')}</Banner>}
    <div className={s.columns}>
      <section className={w.card}><h2>Remembered facts</h2>
        <p className={w.muted}>Active facts can be used by Chat and Assistants. Conflicting and expired facts are excluded.</p>
        <label className={s.field}>Search memory<input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>
        {!history.data?.length && <p className={w.muted}>No facts saved yet.</p>}
        {history.data?.length && !visible?.length ? <p className={w.muted}>No matching facts.</p> : null}
        {visible?.map((item) => <article className={s.row} key={item.id}>
          <strong>{item.subject}</strong><p>{item.value}</p>
          <p className={w.muted}>{item.expired ? 'Expired' : item.conflict ? 'Conflicts with another value' : 'Active'} · {item.confidence}% confidence</p>
          {item.merged_count > 0 && <p className={w.muted}>{item.merged_count} matching {item.merged_count === 1 ? 'entry merged' : 'entries merged'}</p>}
          <div className={s.actions}><button onClick={() => setSelected(item.id)}>Why?</button>
            {item.conflict && <button disabled={resolving.isLoading} onClick={() => void keep(item)}>Keep this value</button>}
            <button onClick={() => edit(item)}>Edit</button><button onClick={() => setConfirm(item)}>Delete</button></div>
        </article>)}
        {confirm && <section className={w.card} aria-label="Confirm deletion">
          <p>Delete “{confirm.subject}” from Memory?</p><div className={s.actions}>
            <button disabled={removing.isLoading} className={w.danger} onClick={() => void erase()}>Confirm delete</button>
            <button onClick={() => setConfirm(undefined)}>Cancel</button></div>
        </section>}
      </section>
      <div className={w.stack}>
        <form className={w.card} onSubmit={(event) => { event.preventDefault(); void submit() }}>
          <h2>{editing ? 'Edit fact' : 'Remember a fact'}</h2>
          <label className={s.field}>Subject<input required maxLength={100} value={draft.subject}
            onChange={(event) => setDraft({ ...draft, subject: event.target.value })} /></label>
          <label className={s.field}>Fact<textarea required maxLength={1500} value={draft.value}
            onChange={(event) => setDraft({ ...draft, value: event.target.value })} /></label>
          <label className={s.field}>Source<input required maxLength={1500} value={draft.source}
            onChange={(event) => setDraft({ ...draft, source: event.target.value })} /></label>
          <label className={s.field}>Confidence (%)<input type="number" required min={0} max={100} value={draft.confidence}
            onChange={(event) => setDraft({ ...draft, confidence: event.target.valueAsNumber })} /></label>
          <label className={s.field}>Expires on<input type="date" value={draft.expires_on ?? ''}
            onChange={(event) => setDraft({ ...draft, expires_on: event.target.value || null })} /></label>
          <div className={s.actions}><button className={w.primary} disabled={saving.isLoading}>Save fact</button>
            {editing && <button type="button" onClick={() => { setEditing(undefined); setDraft(emptyFact) }}>Cancel edit</button>}</div>
        </form>
        {fact && <section className={w.card}><h2>Why does Lumi know this?</h2>
          <strong>{fact.subject}</strong><blockquote>{fact.value}</blockquote>
          <p>Source · {fact.source}</p><p>Confidence · {fact.confidence}%</p>
          <p>Updated · {localDate(fact.updated_at)}</p>
        </section>}
      </div>
    </div>
  </section>
}
