import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { Connection } from '../../app/connection'
import { ReplyDetails, SafeReply } from '../../features/llm/ReplyDetails'
import { useWorkFeed } from '../../features/work/WorkFeed'
import { automation, assistant, errorMessage, type Choice, type Profile, type Routing } from './automationApi'
import styles from '../../features/safety/Safety.module.scss'
import { OutsideTools } from './OutsideTools'

const routeKey = (match: Routing['matches'][number]) => match.profile_id ?? match.assistant

export function AskPage({ connection }: { connection: Connection }) {
  const { workspace } = useWorkFeed()
  const [route, routing] = automation.useRouteAskMutation()
  const [correct, correcting] = automation.useCorrectAskMutation()
  const [send, sending] = automation.useDispatchAskMutation()
  const [text, setText] = useState('')
  const [review, setReview] = useState<{ message: string; matches: Routing['matches']; ids: Record<string, { operation_id: string; thread_id: string }> }>()
  const [sent, setSent] = useState<string[]>([])
  const [edit, setEdit] = useState(false)
  const [choice, setChoice] = useState<Choice>('general')
  const [error, setError] = useState('')
  const busy = routing.isLoading || correcting.isLoading || sending.isLoading

  async function find() {
    setError('')
    setReview(undefined)
    setSent([])
    setEdit(false)
    try {
      const result = await route({ connection, message: text }).unwrap()
      setReview({ message: text, matches: result.matches,
        ids: Object.fromEntries([...assistant.options, ...result.matches.map(routeKey)].map((name) => [
          name, { operation_id: crypto.randomUUID(), thread_id: crypto.randomUUID() },
        ])) })
    } catch (problem) { setError(errorMessage(problem)) }
  }

  async function correction() {
    if (!review) return
    setError('')
    try {
      await correct({ connection, message: review.message, assistant: choice }).unwrap()
      setReview({ ...review, matches: choice === 'none' ? [] : [{ assistant: choice, reason: 'You selected this assistant.' }] })
      setEdit(false)
    } catch (problem) { setError(errorMessage(problem)) }
  }

  async function dispatch() {
    if (!review) return
    setError('')
    for (const match of review.matches.filter((item) => !sent.includes(routeKey(item)))) {
      try {
        await send({ connection, message: review.message, assistant: match.assistant,
          profileId: match.profile_id, ...review.ids[routeKey(match)] }).unwrap()
        setSent((current) => [...current, routeKey(match)])
      } catch (problem) { setError(errorMessage(problem)); break }
    }
  }

  return <section className={styles.page}>
    <h1>Ask Lumi</h1>
    <form className={styles.card} onSubmit={(event) => { event.preventDefault(); void find() }}>
      <label>What can Lumi help with?<textarea required maxLength={4000} rows={4} value={text} disabled={busy} onChange={(event) => {
        setText(event.target.value)
        setReview(undefined)
        setSent([])
        setEdit(false)
      }} /></label>
      <button className={styles.primary} disabled={busy || !text.trim()}>Find assistants</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {review && <section className={styles.card}>
      <h2>{review.matches.length ? 'Recommended assistants' : 'No assistant fits this request'}</h2>
      {review.matches.map((match) => {
        const key = routeKey(match)
        const job = workspace?.jobs.find((item) => item.id === review.ids[key].operation_id && !item.deleted_at)
        return <div key={key}><strong>{match.name ?? match.assistant}</strong> · {match.reason}
          {sent.includes(key) && <>
            <p role="status">{job?.state ?? 'Queued'}. <Link to="/chat">Open Chat</Link></p>
            {job?.output && <SafeReply text={job.output} />}
            {job?.error && <p role="alert">{job.error}</p>}
            {job && <ReplyDetails connection={connection} job={job} />}
          </>}
        </div>
      })}
      <div className={styles.actions}>
        <button disabled={busy} onClick={() => setEdit(!edit)}>{review.matches.length ? 'Wrong assistant' : 'Choose an assistant'}</button>
        {review.matches.some((match) => !sent.includes(routeKey(match))) && <button className={styles.primary} disabled={busy || edit} onClick={() => void dispatch()}>Send request</button>}
      </div>
      {edit && <div className={styles.actions}>
        <label>Correct route<select value={choice} disabled={busy} onChange={(event) => setChoice(event.target.value as Choice)}>
          {[...assistant.options, 'none'].map((name) => <option key={name} value={name}>{name}</option>)}
        </select></label>
        <button disabled={busy} onClick={() => void correction()}>Save correction</button>
      </div>}
    </section>}
    <CustomAssistants connection={connection} />
    <OutsideTools connection={connection} />
  </section>
}

function CustomAssistants({ connection }: { connection: Connection }) {
  const assistants = automation.useCustomAssistantsQuery(connection)
  const [save, saved] = automation.useSaveAssistantMutation()
  const [draft, setDraft] = useState<Profile>()

  async function submit() {
    if (!draft) return
    try {
      await save({ connection, profile: draft }).unwrap()
      setDraft(undefined)
      await assistants.refetch()
    } catch {
      // The mutation error is displayed beside the form.
    }
  }

  return <section className={styles.card}>
    <header className={styles.header}><h2>Custom assistants</h2><button disabled={saved.isLoading}
      onClick={() => setDraft({ id: crypto.randomUUID(), name: '', keyword: '', instructions: '', enabled: true })}>New assistant</button></header>
    <p>Custom profiles use General Chat with the current M8 rules and model budget. They have no separate file or external tool access.</p>
    {assistants.data?.map((profile) => <button key={profile.id} disabled={saved.isLoading} onClick={() => setDraft(profile)}>
      {profile.name}{!profile.enabled && ' (off)'}
    </button>)}
    {assistants.error && <p role="alert">{errorMessage(assistants.error)}</p>}
    {draft && <form className={styles.stack} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label>Assistant name<input required maxLength={80} value={draft.name} disabled={saved.isLoading}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>Routing keyword<input required minLength={2} maxLength={80} value={draft.keyword} disabled={saved.isLoading}
        onChange={(event) => setDraft({ ...draft, keyword: event.target.value })} /></label>
      <label>Assistant instructions<textarea required maxLength={1500} value={draft.instructions} disabled={saved.isLoading}
        onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} /></label>
      <label><input type="checkbox" checked={draft.enabled} disabled={saved.isLoading}
        onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} /> Enable assistant</label>
      {saved.error && <p role="alert">{errorMessage(saved.error)}</p>}
      <div className={styles.actions}><button className={styles.primary} disabled={saved.isLoading}>Save assistant</button>
        <button type="button" disabled={saved.isLoading} onClick={() => setDraft(undefined)}>Cancel</button></div>
    </form>}
  </section>
}

