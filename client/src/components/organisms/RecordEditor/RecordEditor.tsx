import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { message, type ApiError } from '../../../app/apiSlice'
import type { Connection } from '../../../app/connection'
import { useAppDispatch } from '../../../app/store'
import { combineFields, editable, readDraft, writeDraft } from '../../../features/records/draft'
import { isOverdue } from '../../../features/records/dates'
import { meetingTask } from '../../../features/records/meetingTask'
import { fieldsSchema, recordsApi, recordSchema, type LocalRecord, type RecordFields, type RecordKind } from '../../../features/records/recordsApi'
import { Button } from '../../atoms/Button/Button'
import { Icon } from '../../atoms/Icon/Icon'
import { Banner } from '../../molecules/Banner/Banner'
import { RecordHistory } from '../RecordHistory/RecordHistory'
import { useToast } from '../ToastHost/ToastHost'
import styles from './RecordEditor.module.scss'

const maxAttempts = 3
const autosaveDelay = 2_000

function retryable(error: unknown) {
  if (typeof error !== 'object' || !error || !('kind' in error)) return false
  const failure = error as ApiError
  return failure.kind === 'offline' || failure.kind === 'timeout' || (failure.status ?? 0) >= 500
}

type Action = 'archive' | 'unarchive' | 'trash' | 'recover' | 'restore'

export function RecordEditor({ connection, kind, initial, onSaved, onClose, today, timezone, offline }: {
  connection: Connection
  kind: RecordKind
  initial: LocalRecord | null
  onSaved: (record: LocalRecord) => void
  onClose: () => void
  today?: string
  timezone: string
  offline: boolean
}) {
  const notify = useToast()
  const dispatch = useAppDispatch()
  const storageKey = `lumi.draft.${connection.origin}.${kind}.${initial?.id ?? 'new'}`
  const [draft, setDraft] = useState(() => readDraft(storageKey, initial))
  const [problem, setProblem] = useState('')
  const [review, setReview] = useState(false)
  const [storageProblem, setStorageProblem] = useState(false)
  const [conflict, setConflict] = useState<LocalRecord>()
  const [showHistory, setShowHistory] = useState(false)
  const [retryAttempt, setRetryAttempt] = useState<number>()
  const [saved, setSaved] = useState(false)
  const [saveRecord, saveState] = recordsApi.useSaveRecordMutation()
  const [act, actionState] = recordsApi.useActOnRecordMutation()
  const lastAction = useRef<{ signature: string; id: string } | null>(null)
  const saving = useRef(false)
  const mounted = useRef(false)
  const conflictDialog = useRef<HTMLDialogElement>(null)
  const container = useRef<HTMLElement>(null)

  useEffect(() => {
    mounted.current = true
    if (window.matchMedia('(max-width: 970px)').matches) container.current?.scrollIntoView({ block: 'nearest' })
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    const dialog = conflictDialog.current
    if (!conflict || !dialog) return
    dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  }, [conflict])
  const { fields, base, pending } = draft
  const dirty = JSON.stringify(fields) !== JSON.stringify(editable(base))
  const busy = saveState.isLoading || actionState.isLoading || retryAttempt !== undefined
  const locked = busy || !!base?.deleted_at || !!pending
  const overdue = kind === 'task' && !base?.deleted_at && !base?.archived_at && isOverdue(fields, today)
  const meeting = kind === 'task' ? meetingTask(fields.details) : null
  const stale = Boolean(base && initial && initial.version > base.version)
  const combined = conflict ? combineFields(editable(base), fields, editable(conflict)) : undefined
  const maxBody = kind === 'task' ? 2000 : 50_000

  useEffect(() => {
    setStorageProblem(!writeDraft(storageKey, dirty || pending ? draft : null))
  }, [dirty, draft, pending, storageKey])

  function change<K extends keyof RecordFields>(key: K, value: RecordFields[K]) {
    setDraft((old) => ({ ...old, fields: { ...old.fields, [key]: value } }))
    setProblem('')
    setSaved(false)
  }

  const save = useCallback(async (manual: boolean) => {
    if (saving.current || conflict || base?.deleted_at || offline) return
    const parsed = fieldsSchema.safeParse(fields)
    if (!pending && (!parsed.success || fields.body.length > maxBody)) {
      setProblem(parsed.success ? `Text is limited to ${maxBody} characters.` : parsed.error.issues[0].message)
      return
    }
    if (!pending && !parsed.success) return
    const request = pending ?? {
      operation_id: crypto.randomUUID(),
      fields: parsed.success ? parsed.data : fields,
      version: base?.version,
    }
    const inFlight = { ...draft, pending: request }
    saving.current = true
    setDraft(inFlight)
    setStorageProblem(!writeDraft(storageKey, inFlight))
    setProblem('')
    setReview(false)
    try {
      const payload = { connection, kind, id: base?.id, ...request }
      let record: LocalRecord
      for (let attempt = 1; ; attempt += 1) {
        try {
          record = await saveRecord(payload).unwrap()
          break
        } catch (error) {
          if (!retryable(error) || attempt >= maxAttempts || !mounted.current) throw error
          setRetryAttempt(attempt + 1)
          await new Promise((done) => window.setTimeout(done, 250 * 2 ** (attempt - 1)))
          if (!mounted.current) throw error
        }
      }
      writeDraft(storageKey, null)
      if (!mounted.current) return
      setDraft({ base: record, fields: editable(record) })
      setSaved(true)
      if (manual) notify({ text: 'Saved successfully.' })
      onSaved(record)
    } catch (error) {
      if (!mounted.current) return
      const data = typeof error === 'object' && error && 'current' in error ? error.current : null
      const current = recordSchema.safeParse(data)
      if (current.success) setConflict(current.data)
      const rejected = typeof error === 'object' && error && (
        ('status' in error && typeof error.status === 'number' && error.status >= 400 && error.status < 500) ||
        ('kind' in error && error.kind === 'token')
      )
      if (current.success || rejected) setDraft({ ...draft, pending: undefined })
      setProblem(message(error, 'Could not save. Try again.'))
    } finally {
      saving.current = false
      if (mounted.current) setRetryAttempt(undefined)
    }
  }, [base, conflict, connection, draft, fields, kind, maxBody, offline, onSaved, pending, saveRecord, storageKey, notify])

  useEffect(() => {
    if (kind !== 'note' || !base || locked || !dirty || offline || stale || problem || review || conflict || !fieldsSchema.safeParse(fields).success) return
    const timer = window.setTimeout(() => void save(false), autosaveDelay)
    return () => window.clearTimeout(timer)
  }, [kind, base, locked, dirty, offline, stale, problem, review, conflict, fields, save])

  async function perform(action: Action, restore_version?: number) {
    if (!base || busy || dirty || pending || saving.current || offline) return
    setProblem('')
    const signature = JSON.stringify([base.id, base.version, action, restore_version])
    const id = lastAction.current?.signature === signature ? lastAction.current.id : crypto.randomUUID()
    lastAction.current = { signature, id }
    saving.current = true
    try {
      const record = await act({ connection, id: base.id, version: base.version, action, restore_version, operation_id: id }).unwrap()
      lastAction.current = null
      setDraft({ base: record, fields: editable(record) })
      setSaved(true)
      if (action === 'trash') {
        notify({
          text: 'Moved to Trash.',
          undo: () => dispatch(recordsApi.endpoints.actOnRecord.initiate({
            connection, id: record.id, version: record.version, action: 'recover', operation_id: crypto.randomUUID(),
          }, { track: false })).unwrap(),
        })
      } else {
        notify({ text: action === 'archive' ? 'Item archived.' : 'Item restored.' })
      }
      onSaved(record)
      if (action === 'archive' || action === 'trash' || action === 'recover' || action === 'unarchive') onClose()
    } catch (error) {
      const current = recordSchema.safeParse(typeof error === 'object' && error && 'current' in error ? error.current : null)
      if (current.success) {
        setDraft({ base: current.data, fields: editable(current.data) })
        setProblem('This record changed elsewhere. Review the latest version before trying again.')
      } else {
        setProblem(message(error, 'Could not save the change. Try again.'))
      }
    } finally {
      saving.current = false
    }
  }

  function resolve(choice: 'mine' | 'theirs' | 'combine') {
    if (!conflict) return
    const latest = editable(conflict)
    const next = choice === 'theirs' ? latest : choice === 'mine' ? fields : combined ?? fields
    setDraft({ base: conflict, fields: next })
    setConflict(undefined)
    setProblem('')
    setReview(choice === 'combine')
  }

  const state = retryAttempt ? `Retrying ${retryAttempt} of ${maxAttempts}…` : busy ? 'Saving…' : pending ? 'Not saved · Retry to confirm' : dirty ? 'Unsaved draft' : saved ? 'Saved just now' : base ? `Version ${base.version}` : 'New draft'

  const historyOpen = showHistory && !conflict && !!base

  return <section ref={container} className={styles.editor} data-record-panel={historyOpen ? 'history' : undefined}
    aria-label={kind === 'task' ? 'Task editor' : 'Note editor'}>
    {!historyOpen && <div className={styles.header}>
      <h2>{base ? (kind === 'task' ? 'Edit task' : base.title) : `New ${kind}`}</h2>
      <div className={styles.headerActions}>
        {kind === 'note' && <p role="status" className={`${styles.saveStatus} ${pending ? styles.unsaved : base && !dirty && !busy ? styles.saved : ''}`}>{state}</p>}
        {base && kind === 'note' && <Button aria-label="History" onClick={() => setShowHistory(true)}>
          <Icon name="history" />History ({base.version})
        </Button>}
        {base && kind === 'note' && !base.deleted_at && <Button aria-label="Move to Trash" disabled={busy || offline || dirty || !!pending}
          onClick={() => void perform('trash')}><Icon name="trash-2" />Trash</Button>}
        <Button onClick={onClose}>Close</Button>
      </div>
    </div>}
    {offline && <Banner tone="warning">Offline. You can edit the draft. Save when the backend reconnects.</Banner>}
    {stale && !conflict && <Banner tone="assist" action={<Button disabled={busy || !!pending} onClick={() => {
      if (!initial) return
      if (dirty) setConflict(initial)
      else setDraft({ base: initial, fields: editable(initial) })
    }}>Refresh version</Button>}>Out of date. This record changed elsewhere.</Banner>}
    {problem && <Banner tone={conflict || pending ? 'warning' : 'error'}>{problem}</Banner>}
    {review && <Banner tone="assist">Review the combined draft before saving.</Banner>}
    {storageProblem && <Banner tone="warning">Browser draft storage is unavailable. Save before closing.</Banner>}
    {conflict ? <dialog ref={conflictDialog} className={styles.conflictDialog} aria-labelledby="record-conflict-title"
      onCancel={(event) => { event.preventDefault(); setConflict(undefined) }}>
      <div className={styles.conflict}>
      <h3 id="record-conflict-title">This {kind} changed elsewhere</h3>
      <p>Version {conflict.version} was saved while you were editing version {base?.version}.</p>
      <div className={styles.compare}>
        <section><strong>Yours · version {base?.version}</strong><p>{fields.title}</p>{kind === 'task' && <p>{fields.project || 'No project'} · {fields.status} · {fields.priority} · {fields.due || 'No due date'}</p>}<pre>{fields.body}</pre></section>
        <section><strong>Elsewhere · version {conflict.version}</strong><small>Saved {new Date(conflict.updated_at).toLocaleString('en-IN', { timeZone: timezone })}</small><p>{conflict.title}</p>{kind === 'task' && <p>{conflict.project || 'No project'} · {conflict.status} · {conflict.priority} · {conflict.due || 'No due date'}</p>}<pre>{conflict.body}</pre></section>
      </div>
      {!conflict.deleted_at && combined && <details><summary>Preview combined result</summary><pre>{combined.body}</pre></details>}
      <div className={styles.actions}>
        {!conflict.deleted_at && <Button onClick={() => resolve('mine')}>Keep mine</Button>}
        <Button onClick={() => resolve('theirs')}>Take theirs</Button>
        {!conflict.deleted_at && <Button primary onClick={() => resolve('combine')}>Combine</Button>}
      </div>
      </div>
    </dialog> : showHistory && base ? <RecordHistory connection={connection} record={base}
      disabled={busy || offline || dirty || !!pending || !!base.deleted_at} timezone={timezone} onClose={() => setShowHistory(false)} onRestore={(version) => void perform('restore', version)} />
      : <form onSubmit={(event) => { event.preventDefault(); void save(true) }}>
        <fieldset disabled={locked}>
          <label>Title <input value={fields.title} maxLength={240} onChange={(event) => change('title', event.target.value)} required /></label>
          {meeting && <>
              <label>Owner <input value={meeting.owner} maxLength={120} placeholder="Unassigned"
                onChange={(event) => change('details', { ...fields.details, meeting_task: {
                  owner: event.target.value || null, run_id: meeting.runId,
                } })} /></label>
              {meeting.runId && <Link to={`/runs?${new URLSearchParams({ id: meeting.runId })}`}>Open source meeting</Link>}
          </>}
          {kind === 'task' && <label>Due <input type="date" aria-label="Due" aria-describedby={overdue ? "task-due-overdue" : undefined}
            value={fields.due ?? ''} onChange={(event) => change('due', event.target.value || null)} />
            {overdue && <small id="task-due-overdue" className={styles.overdue}>Overdue</small>}</label>}
          <div className={styles.fields}>
            <label>Project <input value={fields.project} maxLength={80} onChange={(event) => change('project', event.target.value)} /></label>
            {kind === 'task' && <label>Priority <select value={fields.priority} onChange={(event) => change('priority', event.target.value as RecordFields['priority'])}>
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
            </select></label>}
          </div>
          {kind === 'task' && <label>Status <select value={fields.status} onChange={(event) => change('status', event.target.value as RecordFields['status'])}>
            <option value="open">Open</option><option value="done">Done</option>
          </select></label>}
          {kind === 'note' && <label className={styles.check}><input type="checkbox" checked={fields.pinned} onChange={(event) => change('pinned', event.target.checked)} />Pinned</label>}
          <label>{kind === 'task' ? 'Notes' : 'Content'}<textarea rows={kind === 'note' ? 9 : 4} value={fields.body} maxLength={maxBody}
            onChange={(event) => change('body', event.target.value)} /></label>
          {kind === 'task' && <small className={styles.hint}>Notes are limited to 2,000 characters.</small>}
        </fieldset>
        <div className={styles.footer}>
          {kind === 'task' && <p role="status" className={styles.hint}>{state}</p>}
          <div className={styles.actions}>
          {base?.deleted_at ? <Button disabled={busy || offline} onClick={() => void perform('recover')}>Restore from Trash</Button> : base && <>
            <Button disabled={busy || offline || dirty || !!pending} onClick={() => void perform(base.archived_at ? 'unarchive' : 'archive')}>{base.archived_at ? 'Restore from Archive' : 'Archive'}</Button>
            {kind === 'task' && <Button disabled={busy || offline || dirty || !!pending} onClick={() => void perform('trash')}><Icon name="trash-2" />Move to Trash</Button>}
          </>}
          {kind === 'task' && <Button onClick={onClose}>Cancel</Button>}
          {!base?.deleted_at && <Button primary type="submit" disabled={busy || offline || (!pending && !dirty)}>{pending ? 'Retry save' : 'Save'}</Button>}
          </div>
        </div>
      </form>}
  </section>
}
