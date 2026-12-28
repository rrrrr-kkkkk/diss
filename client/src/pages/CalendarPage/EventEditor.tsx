import { useEffect, useRef, useState, type FormEvent } from 'react'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { addDays, addMinutes } from '../../features/m3/calendarDates'
import { serviceApi, type EventInput, type Occurrence, type Scope } from '../../features/m3/serviceApi'
import { recordsApi } from '../../features/records/recordsApi'
import styles from '../ServicePages.module.scss'

const zones = [...new Set(['UTC', 'Asia/Kolkata', ...(Intl.supportedValuesOf?.('timeZone') ?? ['Europe/London', 'America/New_York'])])]

export function TimeZone({ label, value, onChange, compact }: { label: string; value: string; onChange: (value: string) => void; compact?: boolean }) {
  return <label className={compact ? styles.compactZone : undefined}>
    <span className={compact ? styles.srOnly : undefined}>{label}</span>
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {!zones.includes(value) && <option>{value}</option>}
      {zones.map((item) => <option key={item}>{item}</option>)}
    </select>
  </label>
}

function editValues(initial: EventInput, occurrence?: Occurrence) {
  if (!occurrence || occurrence.exception === 'changed') return initial
  const originalDay = initial.start_local.slice(0, 10)
  const durationDays = Math.round((Date.parse(initial.end_local.slice(0, 10)) - Date.parse(originalDay)) / 86_400_000)
  return { ...initial, start_local: occurrence.occurrence + initial.start_local.slice(10),
    end_local: addDays(occurrence.occurrence, durationDays) + initial.end_local.slice(10) }
}

type Props = {
  connection: Connection; initial: EventInput; occurrence?: Occurrence; displayZone: string
  onClose: () => void; onRefresh: () => void; onException?: (action: 'skip' | 'undo') => void; busy: boolean
}

export function EventEditor({ connection, initial, occurrence, displayZone, onClose, onRefresh, onException, busy }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [fields, setFields] = useState(() => editValues(initial, occurrence))
  const [phrase, setPhrase] = useState('')
  const [scope, setScope] = useState<Scope>('this')
  const [error, setError] = useState('')
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [trashId] = useState(() => crypto.randomUUID())
  const [conflict, setConflict] = useState(false)
  const [retry, setRetry] = useState<{ signature: string; id: string }>()
  const [preview, setPreview] = useState<{ local: string; timezone: string; instant: string; repeat?: 'weekly' }>()
  const [interpret, interpreting] = serviceApi.useInterpretMutation()
  const [clashes, setClashes] = useState<string[]>()
  const [checkClashes, checking] = serviceApi.usePreviewEventMutation()
  const [save, saving] = serviceApi.useSaveEventMutation()
  const [changeRecord, changing] = recordsApi.useActOnRecordMutation()
  const notify = useToast()
  const recurring = occurrence && occurrence.series.repeat !== 'none'

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  function field<K extends keyof EventInput>(key: K, value: EventInput[K]) {
    setFields((current) => ({ ...current, [key]: value }))
    setClashes(undefined)
    if (key === 'timezone') setPreview(undefined)
  }

  async function parsePhrase() {
    setError('')
    try {
      setPreview(await interpret({ connection, phrase, timezone: fields.timezone }).unwrap())
    } catch (error) {
      setError(message(error, 'Could not interpret the time.'))
    }
  }

  function eventValues(): EventInput {
    const repeat = recurring && scope === 'this' ? 'none' : fields.repeat
    return { ...fields, title: fields.title.trim(), repeat, ends_on: repeat === 'none' ? null : fields.ends_on }
  }

  async function previewClashes() {
    setError('')
    try {
      const result = await checkClashes({ connection, event: eventValues(), id: occurrence?.id, occurrence: occurrence?.occurrence }).unwrap()
      setClashes(result.clashes)
    } catch (error) {
      setError(message(error, 'Could not check for clashes.'))
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (confirmTrash) return
    setError('')
    const values = eventValues()
    if (!values.title || values.end_local <= values.start_local) {
      setError('Enter a title and an end time after the start.')
      return
    }
    const edit = occurrence && { id: occurrence.id, version: occurrence.version, occurrence: occurrence.occurrence, scope: recurring ? scope : 'all' as const }
    const signature = JSON.stringify([values, edit])
    const id = retry?.signature === signature ? retry.id : crypto.randomUUID()
    setRetry({ signature, id })
    try {
      await save({ connection, event: values, operation_id: id, edit }).unwrap()
      notify({ text: occurrence ? 'Event updated.' : 'Event created.' })
      onClose()
    } catch (error) {
      setError(message(error, 'Could not save the event.'))
      setConflict(typeof error === 'object' && error !== null && 'status' in error && error.status === 409)
    }
  }

  async function moveToTrash() {
    if (!occurrence) return
    setError('')
    try {
      const record = await changeRecord({
        connection, id: occurrence.id, version: occurrence.version, action: 'trash', operation_id: trashId,
      }).unwrap()
      notify({
        text: 'Event moved to Trash.',
        undo: () => changeRecord({
          connection, id: record.id, version: record.version, action: 'recover', operation_id: crypto.randomUUID(),
        }).unwrap(),
      })
      onClose()
    } catch (error) {
      setError(message(error, 'Could not move the event to Trash.'))
      setConflict(typeof error === 'object' && error !== null && 'status' in error && error.status === 409)
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="event-editor-title" onCancel={(event) => { event.preventDefault(); onClose() }}>
    <form className={styles.form + ' ' + styles.eventForm} data-confirm={confirmTrash} onSubmit={(event) => void submit(event)}>
      <div className={styles.dialogHeader}>
        <h2 id="event-editor-title">{confirmTrash ? 'Move to Trash' : occurrence ? 'Edit event' : 'New event'}</h2>
        <button type="button" className={styles.iconButton} aria-label="Close editor" onClick={onClose}><span aria-hidden="true">×</span></button>
      </div>
      {occurrence && <div className={styles.detailBox}>
        <span><strong>Your time</strong> {occurrence.local_start.slice(0, 16).replace('T', ' ')} · {displayZone}</span>
        <span><strong>Source time</strong> {occurrence.source_start.slice(0, 16).replace('T', ' ')} · {occurrence.event.timezone}</span>
        {(occurrence.clash || occurrence.dst_change || occurrence.exception) && <span className={styles.warning}>
          {[occurrence.clash && 'Overlaps another event', occurrence.dst_change && 'Daylight saving transition', occurrence.exception && 'Occurrence ' + occurrence.exception].filter(Boolean).join(' · ')}
        </span>}
      </div>}
      <label><span>Title <span className={styles.error}>*</span></span><input required maxLength={200} value={fields.title} onChange={(event) => field('title', event.target.value)} placeholder="e.g. Weekly planning" /></label>
      <div className={styles.phraseBlock}>
        <label>When (type it in words) <div className={styles.actions}>
          <input aria-label="Date phrase" value={phrase} maxLength={120} onChange={(event) => { setPhrase(event.target.value); setPreview(undefined) }} placeholder="next Friday 5pm" />
          <button type="button" disabled={!phrase.trim() || interpreting.isLoading} onClick={() => void parsePhrase()}>Preview</button>
        </div></label>
        {preview && <div className={styles.phrasePreview} role="status">
          <span><strong>Understood as</strong> {preview.repeat && 'Repeats weekly starting '}{preview.local.replace('T', ' ')} · {preview.timezone} ({preview.instant.slice(11, 16)} UTC)</span>
          <button type="button" onClick={() => { setClashes(undefined); setFields((current) => ({ ...current, start_local: preview.local, end_local: addMinutes(preview.local, 60), repeat: preview.repeat ?? current.repeat })) }}>Use time</button>
        </div>}
      </div>
      <div className={styles.formGrid}>
        <label>Starts<input required type="datetime-local" value={fields.start_local.slice(0, 16)} onChange={(event) => field('start_local', event.target.value)} /></label>
        <label>Ends<input required type="datetime-local" value={fields.end_local.slice(0, 16)} onChange={(event) => field('end_local', event.target.value)} /></label>
        <div className={styles.fullField}><TimeZone label="Event time zone" value={fields.timezone} onChange={(value) => field('timezone', value)} /></div>
        <label>Repeat<select aria-label="Repeat" value={fields.repeat} disabled={!!recurring && scope === 'this'} onChange={(event) => field('repeat', event.target.value as EventInput['repeat'])}>
          <option value="none">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option>
        </select></label>
        {fields.repeat !== 'none' && (!recurring || scope !== 'this') && <label>Repeat until<input type="date" value={fields.ends_on ?? ''} onChange={(event) => field('ends_on', event.target.value || null)} /></label>}
      </div>
      {recurring && <fieldset className={styles.scope}><legend>Apply changes to</legend>
        {([['this', 'Only this event', 'Keep the other dates as scheduled.'], ['following', 'This and following events', 'Start a new series from this date.'], ['all', 'All events', 'Apply changes to the entire series.']] as const).map(([value, label, detail]) =>
          <label key={value} data-selected={scope === value}><input type="radio" name="scope" checked={scope === value} onChange={() => {
            setScope(value)
            if (occurrence?.exception === 'changed') {
              setFields((current) => ({ ...current, repeat: value === 'this' ? 'none' : occurrence.series.repeat, ends_on: occurrence.series.ends_on }))
            }
          }} /><span><strong>{label}</strong><small>{detail}</small></span></label>)}
      </fieldset>}
      <div className={styles.actions}>
        <button type="button" disabled={checking.isLoading || !fields.title.trim() || !fields.start_local || !fields.end_local} onClick={() => void previewClashes()}>Check clashes</button>
        {clashes && <span role="status" className={clashes.length ? styles.errorPanel : styles.phrasePreview}>
          {clashes.length ? 'Clashes with ' + [...new Set(clashes)].join(', ') + '. You can still save.' : 'No overlaps for this date.'}
        </span>}
      </div>
      {confirmTrash && <section className={styles.errorPanel + ' ' + styles.confirmPanel} aria-label="Confirm move to Trash">
        <strong>{recurring ? 'Move the entire series to Trash?' : 'Move this event to Trash?'}</strong>
        <p>{occurrence?.event.title}</p>
        <div className={styles.actions}>
          <button type="button" disabled={changing.isLoading} onClick={() => setConfirmTrash(false)}>Keep event</button>
          <button className={styles.danger} type="button" disabled={changing.isLoading} onClick={() => void moveToTrash()}>Confirm move to Trash</button>
        </div>
      </section>}
      {error && <div role="alert" className={styles.error}>{error}
        {conflict && <button type="button" onClick={() => { onRefresh(); onClose() }}>Reload event</button>}
      </div>}
      <div className={styles.footer}>
        {occurrence && !confirmTrash && <button className={styles.dangerQuiet} type="button" disabled={busy || saving.isLoading} onClick={() => setConfirmTrash(true)}>
          {recurring ? 'Move series to Trash' : 'Move to Trash'}
        </button>}
        {recurring && <button disabled={confirmTrash || busy || saving.isLoading} type="button" onClick={() => onException?.(occurrence.exception ? 'undo' : 'skip')}>
          {occurrence.exception ? 'Undo exception' : 'Skip occurrence'}
        </button>}
        <button type="button" onClick={onClose}>Cancel</button>
        <button className={styles.primary} type="submit" disabled={confirmTrash || saving.isLoading}>{saving.isLoading ? 'Saving…' : 'Save event'}</button>
      </div>
    </form>
  </dialog>
}
