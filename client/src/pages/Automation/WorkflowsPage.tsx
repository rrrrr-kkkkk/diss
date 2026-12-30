import { useState } from 'react'
import type { Connection } from '../../app/connection'
import { Pagination } from '../../components/molecules/Pagination/Pagination'
import { serviceApi } from '../../features/m3/serviceApi'
import styles from '../../features/safety/Safety.module.scss'
import { automation, errorMessage, kinds, workflowTemplate, type Definition, type Step, type Version } from './automationApi'
import canvas from './WorkflowCanvas.module.scss'

const labels: Record<Step['kind'], string> = { set: 'Set variable', condition: 'Condition', loop: 'Loop', subworkflow: 'Sub-workflow',
  assert: 'Assert value', approval: 'Approval', create_task: 'Create task', weekly_summary: 'Weekly summary', email_draft: 'Email', plugin: 'Run plug-in' }
const newStep = (): Step => ({ id: crypto.randomUUID(), kind: 'set', variable: 'value', value: '', count: 1, loop_steps: 0, skip: 1,
  workflow_id: null, workflow_version: null, subject: 'Weekly recap', approval_minutes: null,
  alternate_reviewer: null, recipient: null, program: '' })
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

export default function WorkflowsPage({ connection }: { connection: Connection }) {
  const list = automation.useWorkflowsQuery(connection, { refetchOnMountOrArgChange: true })
  const [selection, select] = useState<Version>()
  const [importError, setImportError] = useState('')
  async function importTemplate(file: File) {
    setImportError('')
    try {
      if (file.size > 65536) throw new Error()
      const template = workflowTemplate.parse(JSON.parse(await file.text()))
      select({ id: crypto.randomUUID(), version: 0, definition: { ...template, timezone: browserZone,
        steps: template.steps.map((step) => ({ ...step, id: step.id ?? crypto.randomUUID() })) } })
    } catch {
      setImportError('Choose a workflow JSON template with a name and 1–40 supported steps. Templates load as manual drafts.')
    }
  }
  function create(weekly: boolean) {
    const friday = new Date()
    friday.setDate(friday.getDate() + ((5 - friday.getDay() + 7) % 7))
    friday.setHours(16, 0, 0, 0)
    if (friday <= new Date()) friday.setDate(friday.getDate() + 7)
    select({ id: crypto.randomUUID(), version: 0, definition: {
      name: weekly ? 'Weekly recap' : '',
      steps: weekly ? [{ ...newStep(), kind: 'weekly_summary', variable: 'summary' },
        { ...newStep(), kind: 'approval' }, { ...newStep(), kind: 'email_draft', value: '${summary}' }] : [newStep()],
      schedule_at: weekly ? friday.toISOString() : null, repeat: weekly ? 'weekly' : 'once', timezone: browserZone,
      event: null, source_workflow: null, folder_id: null,
    } })
  }
  return <section className={styles.page}>
    <header className={styles.header}><h1>Workflows</h1><div className={styles.actions}>
      <button onClick={() => create(false)}>New workflow</button>
      <button onClick={() => create(true)}>Weekly recap template</button>
    </div></header>
    <label>Import a workflow plug-in (JSON) <input type="file" accept=".json,application/json" onChange={(event) => {
      const file = event.currentTarget.files?.[0]
      if (file) void importTemplate(file)
      event.currentTarget.value = ''
    }} /></label>
    {importError && <p role="alert">{importError}</p>}
    {list.error && <p role="alert">{errorMessage(list.error)}</p>}
    <div className={styles.actions} aria-label="Saved workflows">{list.data?.map((item) =>
      <button key={item.id} aria-pressed={selection?.id === item.id} onClick={() => select(item)}>{item.definition.name}</button>)}</div>
    {selection ? <Builder key={selection.id} connection={connection} initial={selection} workflows={list.data ?? []} refresh={() => void list.refetch()} />
      : <p>Select a workflow or create a new one.</p>}
  </section>
}

function Builder({ connection, initial, workflows, refresh }: { connection: Connection; initial: Version; workflows: Version[]; refresh: () => void }) {
  const id = initial.id
  const [saved, setSaved] = useState(initial)
  const [timeline, setTimeline] = useState({ entries: [initial.definition], index: 0 })
  const [selected, setSelected] = useState<string>(initial.definition.steps[0].id)
  const [source, setSource] = useState(0)
  const [compareTarget, setCompareTarget] = useState(0)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [save, saving] = automation.useSaveWorkflowMutation()
  const [validate, validating] = automation.useValidateWorkflowMutation()
  const [restore, restoring] = automation.useRestoreWorkflowMutation()
  const [execute, executing] = automation.useExecuteWorkflowMutation()
  const [review, reviewing] = automation.useReviewWorkflowMutation()
  const versions = automation.useWorkflowVersionsQuery({ connection, id }, { skip: !saved.version })
  const [historyOffset, setHistoryOffset] = useState(0)
  const history = automation.useWorkflowRunsQuery({ connection, id, offset: historyOffset }, { skip: !saved.version, pollingInterval: 5000 })
  const draft = timeline.entries[timeline.index]
  const folders = serviceApi.useFoldersQuery(connection, { skip: draft.event !== 'file_changed' })
  const activeIndex = draft.steps.findIndex((step) => step.id === selected)
  const active = draft.steps[Math.max(0, activeIndex)]
  const dirty = !saved.version || JSON.stringify(saved.definition) !== JSON.stringify(draft)
  const busy = saving.isLoading || validating.isLoading || restoring.isLoading || executing.isLoading || reviewing.isLoading

  function edit(next: Definition) {
    setNotice('')
    setError('')
    setTimeline((current) => ({ entries: [...current.entries.slice(0, current.index + 1), next], index: current.index + 1 }))
  }

  function editStep(changes: Partial<Step>) {
    edit({ ...draft, steps: draft.steps.map((step) => step.id === active.id ? { ...step, ...changes } : step) })
  }

  function move(direction: number) {
    const index = Math.max(0, activeIndex)
    const steps = [...draft.steps]
    const [step] = steps.splice(index, 1)
    steps.splice(index + direction, 0, step)
    edit({ ...draft, steps })
  }

  function accept(result: Version) {
    setSaved(result)
    edit(result.definition)
    refresh()
    if (saved.version) void versions.refetch()
  }

  async function persist() {
    setError('')
    try {
      accept(await save({ connection, id, body: { ...draft, version: saved.version } }).unwrap())
      setNotice('Workflow version saved.')
    } catch (problem) { setError(errorMessage(problem)) }
  }

  async function check() {
    setError('')
    setNotice('')
    try {
      await validate({ connection, id, body: draft }).unwrap()
      setNotice('Workflow validation passed.')
    } catch (problem) { setError(errorMessage(problem)) }
  }

  async function restoreVersion() {
    setError('')
    try {
      accept(await restore({ connection, id, body: { version: saved.version, source } }).unwrap())
      setNotice('Older version restored as a new version.')
    } catch (problem) { setError(errorMessage(problem)) }
  }

  async function run(mode: 'simulate' | 'run') {
    setError('')
    setNotice('')
    try {
      const outcome = await execute({ connection, id, body: { id: crypto.randomUUID(), version: saved.version, mode } }).unwrap()
      setNotice(outcome.mode === 'simulate' ? 'Simulation recorded.' : 'Run recorded.')
      if (historyOffset) setHistoryOffset(0)
      else await history.refetch()
    } catch (problem) { setError(errorMessage(problem)) }
  }

  async function reviewRun(runId: string, decision: 'approve' | 'deny') {
    setError('')
    try {
      await review({ connection, id, runId, decision }).unwrap()
      await history.refetch()
    } catch (problem) { setError(errorMessage(problem)) }
  }

  const older = versions.data?.find((item) => item.version === source)
  const comparison = versions.data?.find((item) => item.version === compareTarget) ?? saved
  const scheduled = draft.schedule_at ? new Date(draft.schedule_at) : null
  const localSchedule = scheduled ? new Date(+scheduled - scheduled.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ''
  return <>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className={styles.columns}>
      <form className={styles.card} onSubmit={(event) => { event.preventDefault(); void persist() }}>
        <h2>Builder {saved.version ? '· Version ' + saved.version : ''}</h2>
        <label>Workflow name<input required maxLength={120} value={draft.name} disabled={busy}
          onChange={(event) => edit({ ...draft, name: event.target.value })} /></label>
        <label>Event trigger<select value={draft.event ?? ''} disabled={busy} onChange={(event) => edit({
          ...draft, event: (event.target.value || null) as Definition['event'], schedule_at: null, source_workflow: null, folder_id: null,
          repeat: 'once',
        })}>
          <option value="">Manual or scheduled</option>
          <option value="inbox">New local message</option><option value="calendar">New calendar event</option>
          <option value="workflow_finished">Workflow finished</option>
          <option value="file_changed">File changed in an allowed folder</option>
        </select></label>
        {draft.event === 'file_changed' && <label>Allowed folder<select required value={draft.folder_id ?? ''}
          disabled={busy} onChange={(event) => edit({ ...draft, folder_id: event.target.value || null })}>
          <option value="">Select a folder</option>{folders.data?.map((folder) =>
            <option key={folder.id} value={folder.id}>{folder.label}</option>)}
        </select></label>}
        {draft.event === 'workflow_finished' && <label>Source workflow<select required value={draft.source_workflow ?? ''}
          disabled={busy} onChange={(event) => edit({ ...draft, source_workflow: event.target.value || null })}>
          <option value="">Select a workflow</option>{workflows.filter((item) => item.id !== id).map((item) =>
            <option key={item.id} value={item.id}>{item.definition.name}</option>)}
        </select></label>}
        {!draft.event && <>
          <label>Start schedule (local time)<input type="datetime-local" value={localSchedule} disabled={busy} onChange={(event) =>
            edit({ ...draft, schedule_at: event.target.value ? new Date(event.target.value).toISOString() : null,
              timezone: browserZone, repeat: event.target.value ? draft.repeat : 'once' })} /></label>
          {draft.schedule_at && <label>Repeat ({draft.timezone})<select value={draft.repeat} disabled={busy}
            onChange={(event) => edit({ ...draft, repeat: event.target.value as Definition['repeat'] })}>
            <option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option>
          </select></label>}
        </>}
        <div className={styles.actions}>
          <button type="button" disabled={busy || timeline.index === 0} onClick={() => setTimeline({ ...timeline, index: timeline.index - 1 })}>Undo edit</button>
          <button type="button" disabled={busy || timeline.index === timeline.entries.length - 1} onClick={() => setTimeline({ ...timeline, index: timeline.index + 1 })}>Redo edit</button>
          <button type="button" disabled={busy || draft.steps.length === 40} onClick={() => {
            const step = newStep()
            edit({ ...draft, steps: [...draft.steps, step] })
            setSelected(step.id)
          }}>Add step</button>
        </div>
        <ol aria-label="Workflow path" className={canvas.path}>{draft.steps.map((step, index) =>
          <li key={step.id}><button type="button" aria-pressed={active.id === step.id} disabled={busy} onClick={() => setSelected(step.id)}>
            {index + 1}. {labels[step.kind]}
          </button>
            {step.kind === 'condition' && <small className={canvas.branch}>If false → {index + step.skip + 1 >= draft.steps.length ? 'End' : `Step ${index + step.skip + 2}`}</small>}
            {step.kind === 'loop' && step.loop_steps > 0 && <small className={canvas.branch}>Repeat steps {index + 2}–{index + step.loop_steps + 1} · {step.count} times</small>}
          </li>)}<li>End</li></ol>
        <div className={styles.actions}>
          <button type="button" disabled={busy || !draft.name.trim()} onClick={() => void check()}>Validate</button>
          <button className={styles.primary} disabled={busy || !dirty}>Save version</button>
          <button type="button" disabled={busy || dirty} onClick={() => void run('simulate')}>Simulate</button>
          <button type="button" disabled={busy || dirty} onClick={() => void run('run')}>Run workflow</button>
        </div>
      </form>
      <section className={styles.card}>
        <h2>Step {Math.max(0, activeIndex) + 1}</h2>
        <label>Step type<select value={active.kind} disabled={busy} onChange={(event) => editStep({ kind: event.target.value as Step['kind'] })}>
          {kinds.map((kind) => <option key={kind} value={kind}>{labels[kind]}</option>)}
        </select></label>
        {active.kind === 'subworkflow' ? <>
          <label>Saved workflow<select value={active.workflow_id ?? ''} disabled={busy} onChange={(event) => {
            const item = workflows.find((entry) => entry.id === event.target.value)
            editStep({ workflow_id: item?.id ?? null, workflow_version: item?.version ?? null })
          }}><option value="">Select a workflow</option>{workflows.filter((item) => item.id !== id).map((item) =>
            <option key={item.id} value={item.id}>{item.definition.name} · v{item.version}</option>)}</select></label>
          {active.workflow_version && <p>Pinned to version {active.workflow_version}.</p>}
        </> : active.kind === 'approval' ? <>
          <p>The run waits for review before saving workspace changes.</p>
          <label>Review timeout in minutes<input type="number" min={1} max={1440} value={active.approval_minutes ?? ''}
            placeholder="Use workspace limit" disabled={busy} onChange={(event) => editStep({
              approval_minutes: event.target.value === '' ? null : Number(event.target.value),
            })} /></label>
          <label>Alternate reviewer email<input type="email" maxLength={254} value={active.alternate_reviewer ?? ''}
            disabled={busy} onChange={(event) => editStep({ alternate_reviewer: event.target.value || null })} /></label>
        </> : <>
          {active.kind === 'email_draft' && <label>Email subject<input maxLength={160} value={active.subject} disabled={busy}
            onChange={(event) => editStep({ subject: event.target.value })} /></label>}
          {active.kind === 'email_draft' && <label>Send to after approval<input type="email" maxLength={254}
            placeholder="Leave empty for a desktop draft" value={active.recipient ?? ''} disabled={busy}
            onChange={(event) => editStep({ recipient: event.target.value || null })} /></label>}
          {active.kind === 'plugin' && <label>Plug-in program<textarea maxLength={6000} rows={5} value={active.program} disabled={busy}
            placeholder={'{"steps":[{"op":"trim"},{"op":"upper"}]}'}
            onChange={(event) => editStep({ program: event.target.value })} /></label>}
          {active.kind !== 'create_task' && active.kind !== 'email_draft' &&
          <label>Variable<input maxLength={40} value={active.variable} disabled={busy} onChange={(event) => editStep({ variable: event.target.value })} /></label>
          }{active.kind !== 'weekly_summary' && <label>{active.kind === 'create_task' ? 'Task title' : active.kind === 'email_draft' ? 'Email body' : 'Value'}
            <textarea rows={2} maxLength={1000} value={active.value} disabled={busy} onChange={(event) => editStep({ value: event.target.value })} /></label>}
          {active.kind === 'loop' && <>
            <label>Iterations<input type="number" min={1} max={20} value={active.count || ''} disabled={busy}
              onChange={(event) => editStep({ count: Number(event.target.value) })} /></label>
            <label>Following steps to repeat<input type="number" min={0} max={40} value={active.loop_steps} disabled={busy}
              onChange={(event) => editStep({ loop_steps: Number(event.target.value) })} /></label>
          </>}
          {active.kind === 'condition' && <label>Steps to skip if false<input type="number" min={1} max={40} value={active.skip || ''} disabled={busy}
            onChange={(event) => editStep({ skip: Number(event.target.value) })} /></label>}
        </>}
        <div className={styles.actions}>
          <button disabled={busy || activeIndex <= 0} onClick={() => move(-1)}>Move up</button>
          <button disabled={busy || Math.max(0, activeIndex) >= draft.steps.length - 1} onClick={() => move(1)}>Move down</button>
          <button disabled={busy || draft.steps.length <= 1} onClick={() => edit({ ...draft, steps: draft.steps.filter((step) => step.id !== active.id) })}>Remove step</button>
        </div>
      </section>
    </div>
    {saved.version > 0 && <div className={styles.columns}>
      <section className={styles.card}>
        <h2>Version history</h2>
        <label>Compare with<select value={source} disabled={busy} onChange={(event) => setSource(Number(event.target.value))}>
          <option value={0}>Select a saved version</option>{versions.data?.map((item) =>
            <option key={item.version} value={item.version}>Version {item.version}</option>)}
        </select></label>
        <label>Compare against<select value={compareTarget} disabled={busy} onChange={(event) => setCompareTarget(Number(event.target.value))}>
          <option value={0}>Current version</option>{versions.data?.map((item) =>
            <option key={item.version} value={item.version}>Version {item.version}</option>)}
        </select></label>
        {older && <><div className={styles.columns}>{[older, comparison].map((item, side) => <div key={side}>
          <h3>Version {item.version}</h3><p>{item.definition.name}</p>
          <p>{item.definition.schedule_at ? `${item.definition.repeat} · ${new Date(item.definition.schedule_at).toLocaleString()}`
            : item.definition.event?.replaceAll('_', ' ') ?? 'Manual trigger'}</p>
          <ol>{item.definition.steps.map((step) =>
            <li key={step.id}>{labels[step.kind]} · {step.variable} {step.value}</li>)}</ol>
        </div>)}</div><button disabled={busy || dirty || source === saved.version} onClick={() => void restoreVersion()}>Restore version {source}</button></>}
      </section>
      <section className={styles.card}>
        <h2>Run history</h2>
        <button type="button" disabled={history.isFetching} onClick={() => void history.refetch()}>Refresh runs</button>
        {history.error && <p role="alert">{errorMessage(history.error)}</p>}
        {!history.currentData?.items.length && <p>{history.isFetching ? 'Loading runs…' : 'No workflow runs yet.'}</p>}
        {history.currentData?.items.map((item) => <details key={item.id}>
          <summary>{item.mode} · v{item.version} · {item.result.status} · {new Date(item.created_at).toLocaleString()}</summary>
          <ol>{item.result.steps.map((step, index) => <li key={index}>{labels[step.kind as Step['kind']]} · {step.status} · {step.detail}</li>)}</ol>
          {item.result.error && <p>{item.result.error}</p>}
          {!!item.result.tasks.length && <ul>{item.result.tasks.map((title, index) => <li key={index}>Task · {title}</li>)}</ul>}
          {item.result.emails.map((draft, index) => <section key={index} className={styles.reviewInfo}>
            {draft.recipient && <p>Send to {draft.recipient}</p>}
            <strong>{draft.subject}</strong><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{draft.body}</pre>
            {item.result.status === 'applied' && !draft.recipient && <a href={`mailto:?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`}>Open approved draft in email app</a>}
          </section>)}
          {!!item.result.deliveries.length && <ul>{item.result.deliveries.map((entry) => <li key={entry.id}>
            {entry.kind === 'review' ? 'Review invitation' : 'Email'} to {entry.recipient} · {entry.status}
            {entry.status === 'uncertain' && ' · Check the mail server before resending'}
          </li>)}</ul>}
          {item.result.status === 'escalated' && <p>Waiting for alternate reviewer {item.result.alternate_reviewer}.</p>}
          {item.result.status === 'pending' && <div className={styles.actions}>
            <p>Review expires {new Date(item.result.expires_at ?? '').toLocaleString()}.</p>
            <button disabled={busy} onClick={() => void reviewRun(item.id, 'approve')}>Approve run</button>
            <button disabled={busy} onClick={() => void reviewRun(item.id, 'deny')}>Decline run</button>
          </div>}
        </details>)}
        {history.data && <Pagination label="Workflow run pages" {...history.data} limit={10}
          busy={!history.currentData || history.isFetching} onPage={setHistoryOffset} />}
      </section>
    </div>}
  </>
}
