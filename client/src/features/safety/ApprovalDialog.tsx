import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { safetyApi, type Approval } from './safetyApi'
import styles from './Safety.module.scss'

export function ApprovalDialog({ item, connection, onClose, onResolved }: {
  item: Approval; connection: Connection; onClose: () => void; onResolved?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [now, setNow] = useState(Date.now)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const [decide, deciding] = safetyApi.useDecideApprovalMutation()
  const health = api.useHealthQuery(connection)
  const seconds = Math.max(0, Math.ceil((Date.parse(item.expires_at) - now) / 1000))
  const blocked = !['pending', 'approved'].includes(item.status) || (item.status === 'pending' && !seconds)
  const actionLabel = item.action.replaceAll('_', ' ')
  const consequence = item.action === 'remember_preference' ? 'Changes what Lumi remembers in this workspace.'
    : item.action.endsWith('event') ? 'Changes a local Calendar record.'
      : 'Changes a local Tasks record.'

  useEffect(() => {
    dialog.current?.showModal()
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  async function resolve(decision: 'approve' | 'deny') {
    setError('')
    try {
      const response = await decide({ connection, id: item.id, decision }).unwrap()
      if (response.result?.status === 'preview') {
        setPreview(String(response.result.label))
        return
      }
      onResolved?.()
      onClose()
    } catch (problem) { setError(message(problem, 'Could not record this decision.')) }
  }

  return <dialog ref={dialog} aria-labelledby="approval-title" className={styles.dialog}
    onCancel={(event) => { event.preventDefault(); onClose() }}>
    <h2 id="approval-title">Review proposed change</h2>
    <div className={styles.header}><strong>{actionLabel}</strong><span className={styles.badge} data-decision={item.status}>{item.status}</span></div>
    <p>{item.assistant} assistant</p>
    <dl className={styles.preview}>
      {Object.entries(item.preview).filter(([key, value]) => key !== 'type' && value !== null && value !== '')
        .map(([key, value]) => <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd>{String(value)}</dd></div>)}
    </dl>
    <div className={styles.reviewInfo}>
      <p><strong>Why approval is needed</strong> {item.reason}</p>
      <p><strong>Effect</strong> {consequence}</p>
    </div>
    {item.status === 'pending' && <p>{seconds ? `Approval expires in ${Math.floor(seconds / 60)}m ${seconds % 60}s.` : 'Approval expired.'}</p>}
    {preview && <div className={styles.dryPreview} role="status"><strong>Would {actionLabel}</strong><p>{preview}</p></div>}
    {error && <p role="alert">{error}</p>}
    <div className={styles.actions}>
      <button type="button" className={styles.primary} disabled={blocked || deciding.isLoading || !health.isSuccess}
        onClick={() => void resolve('approve')}>{health.data?.dry_run ? 'Preview only' : 'Approve'}</button>
      <button type="button" disabled={blocked || deciding.isLoading} onClick={() => void resolve('deny')}>Deny</button>
      <button type="button" onClick={onClose}>Close</button>
    </div>
  </dialog>
}
