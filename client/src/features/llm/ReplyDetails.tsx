import { Link } from 'react-router-dom'
import { useState } from 'react'
import Markdown from 'react-markdown'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import type { Job } from '../work/workApi'
import { llmApi, type Attempt } from './llmApi'
import styles from './Models.module.scss'

export function SafeReply({ text }: { text: string }) {
  return <div className={styles.markdown}><Markdown skipHtml
    components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>{text}</Markdown></div>
}

export function AttemptsTable({ items }: { items: Attempt[] }) {
  return <div className={styles.scroll} tabIndex={0} aria-label="Model attempts"><table>
    <thead><tr><th>Model</th><th>Result</th><th>Input / output tokens</th><th>USD</th></tr></thead>
    <tbody>{items.map((attempt) => <tr key={attempt.id}>
      <td><strong>{attempt.model}</strong><small>{attempt.provider}</small></td>
      <td data-status={attempt.status}>{attempt.status.replaceAll('_', ' ')}</td>
      <td>{attempt.input_tokens ?? '—'} / {attempt.output_tokens ?? '—'}</td><td>{attempt.cost ?? 'Unknown'}</td>
    </tr>)}</tbody>
  </table></div>
}

export function ReplyDetails({ connection, job }: { connection: Connection; job: Job }) {
  const query = llmApi.useReplyQuery({ connection, id: job.id, run: job.run }, { refetchOnMountOrArgChange: true })
  const [confirm, applying] = llmApi.useConfirmModelActionMutation()
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const output = query.currentData
  if (!output) return null
  const action = output.action
  const actionResult = output.action_result
  const actionLabels = { create_task: 'Create task', complete_task: 'Complete task', create_event: 'Create event',
    move_event: 'Move event', remember_preference: 'Save preference' }
  const info = action?.type === 'create_task' ? action.title + (action.due ? ' · Due ' + action.due : '')
    : action?.type === 'create_event' ? action.title + ' · ' + action.start_local + ' to ' + action.end_local + ' · ' + action.timezone
    : action?.type === 'move_event' ? (output.target_title ?? 'Event ' + action.record_id) + ' · ' + action.occurrence + ' → ' + action.start_local + ' to ' + action.end_local + ' · ' + action.scope
    : action?.type === 'remember_preference' ? action.preference
    : action?.type === 'complete_task' ? output.target_title ?? 'Task ID ' + action.record_id : ''
  async function apply() {
    setError('')
    try {
      const response = await confirm({ connection, id: job.id }).unwrap()
      if (response.status === 'preview') setPreview(response.label)
    } catch (error) { setError(message(error, 'Could not apply the proposed change.')) }
  }

  return <>
    {actionResult?.status === 'applied' ? <section className={styles.actionCard} aria-label="Applied change">
      <strong>{actionResult.label}</strong>{actionResult.href && <Link to={actionResult.href}>Open record</Link>}
    </section> : action && <section className={styles.actionCard} aria-label="Proposed change">
      <div><strong>{actionLabels[action.type]}</strong><p>{info}</p></div>
      {preview && <p role="status">{preview}</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <button disabled={applying.isLoading || job.state !== 'finished'} onClick={() => void apply()}>Confirm change</button>
    </section>}
    <details className={styles.attempts}><summary>Model usage · ${output.total_usd}{output.unknown_cost_attempts ? ' + unknown usage' : ''} · {output.attempts.length} attempts</summary>
      {output.attempts.length > 0 && <AttemptsTable items={[...output.attempts].reverse()} />}
    </details>
  </>
}
