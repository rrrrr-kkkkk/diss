import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Icon } from '../../components/atoms/Icon/Icon'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { useWorkFeed } from '../../features/work/WorkFeed'
import { FeedNotice, isActive, JobBadge, localDate } from '../../features/work/WorkStatus'
import { workApi, type Job, type JobAction } from '../../features/work/workApi'
import styles from '../../features/work/Workspace.module.scss'

export function HomePage({ connection }: { connection: Connection }) {
  const { workspace, status } = useWorkFeed()
  const { data } = api.useHealthQuery(connection)
  const [thread, setThread] = useState<string>()
  const [pending, setPending] = useState<Job>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState<{ message: string; thread_id: string; operation_id: string }>()
  const [send, sending] = workApi.useSendChatMutation()
  const [control, controlling] = workApi.useControlJobMutation()
  const notify = useToast()
  const conversation = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const composerPanel = useRef<HTMLFormElement>(null)
  const follow = useRef(true)

  const feedChats = (workspace?.jobs ?? []).filter((job) => job.kind === 'chat' && job.payload.thread_id && !job.deleted_at)
  const chats = [...feedChats, ...(pending && !workspace?.jobs.some((job) => job.id === pending.id) ? [pending] : [])]
    .sort((left, right) => left.created_at.localeCompare(right.created_at))
  const threads = new Map<string, Job[]>()
  for (const chat of chats) {
    const key = chat.payload.thread_id!
    const items = threads.get(key) ?? []
    threads.set(key, [...items, chat])
  }
  const listed = [...threads].reverse()
  const selected = thread ?? listed[0]?.[0]
  const turns = selected ? threads.get(selected) ?? [] : []
  const current = turns.at(-1)
  const active = current && isActive(current) ? current : undefined

  useEffect(() => {
    if (follow.current && conversation.current) conversation.current.scrollTop = conversation.current.scrollHeight
  }, [current?.id, current?.output, current?.state])

  useEffect(() => {
    const panel = composerPanel.current
    if (!panel) return
    const update = () => document.documentElement.style.setProperty('--lumi-composer-clearance', (panel.offsetHeight + 22) + 'px')
    const observer = new ResizeObserver(update)
    observer.observe(panel)
    update()
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty('--lumi-composer-clearance')
    }
  }, [])

  function startThread() {
    follow.current = true
    setThread(crypto.randomUUID())
    setDraft('')
    setRetry(undefined)
    setError('')
    composer.current?.focus()
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault()
    const text = draft.trim()
    if (!text || sending.isLoading || active || status !== 'live') return
    const thread_id = selected ?? crypto.randomUUID()
    const request = retry?.message === text && retry.thread_id === thread_id
      ? retry : { message: text, thread_id, operation_id: crypto.randomUUID() }
    setRetry(request)
    setThread(thread_id)
    setError('')
    follow.current = true
    try {
      setPending(await send({ connection, ...request }).unwrap())
      setDraft('')
      setRetry(undefined)
    } catch (error) {
      setError(message(error, 'Could not send the message.'))
    }
  }

  async function action(job: Job, action: JobAction) {
    try {
      setPending(await control({ connection, id: job.id, version: job.run, action }).unwrap())
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not update the reply.') })
    }
  }

  function handleKeys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  return <section className={styles.chat} aria-label="Chat">
    <aside className={styles.chatHistory} aria-label="Chat history">
      <button type="button" className={styles.primary} onClick={startThread}><span aria-hidden="true">+</span> New chat</button>
      <div className={styles.threads}>
        {listed.map(([id, messages]) => <button key={id} className={styles.thread} aria-current={selected === id ? 'true' : undefined} onClick={() => {
          follow.current = true
          setThread(id)
          setError('')
        }}>
          <strong>{messages[0].title}</strong><small>{localDate(messages.at(-1)!.updated_at)}</small>
        </button>)}
      </div>
    </aside>
    <div className={styles.conversation}>
      <FeedNotice />
      <div className={styles.messages} ref={conversation} onScroll={(event) => {
        const element = event.currentTarget
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
      }} tabIndex={0} aria-label="Conversation">
        {!turns.length && <div className={styles.chatEmpty}><h1>{data ? 'Chat with Lumi' : 'Chat'}</h1>
          <p>Ask how to use your tasks, calendar, reminders or file imports.</p></div>}
        {turns.map((turn) => <div key={turn.id} className={styles.turn}>
          <p className={styles.userMessage}>{turn.payload.message}</p>
          <article className={styles.reply} aria-label="Lumi reply">
            {turn.output ? <p className={styles.replyText}>{turn.output}</p> : <p className={styles.muted}>{isActive(turn) ? 'Waiting for the reply…' : 'No reply text was saved.'}</p>}
            <div className={styles.replyMeta}><span className={styles.assistant}><Icon name="sparkles" /> Local assistant</span>
              <JobBadge job={turn} />
            </div>
            {(status === 'disconnected' && isActive(turn) || ['stopped', 'cancelled', 'failed'].includes(turn.state)) &&
              <div className={styles.incomplete}>
                <p>{status === 'disconnected' && isActive(turn) ? 'Connection lost. This reply may be incomplete.' : turn.error ?? 'This reply is incomplete.'}</p>
                {!isActive(turn) && <div className={styles.actions}>
                  <button disabled={controlling.isLoading || !!active} onClick={() => void action(turn, 'retry')}>Retry reply</button>
                  {!!turn.output && <button className={styles.primary} disabled={controlling.isLoading || !!active} onClick={() => void action(turn, 'continue')}>Continue reply</button>}
                </div>}
              </div>}
          </article>
        </div>)}
      </div>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <form ref={composerPanel} className={styles.composer} onSubmit={(event) => void submit(event)}>
        <textarea ref={composer} aria-label="Message Lumi" rows={2} maxLength={4000} value={draft}
          placeholder={active ? 'Draft your next message…' : 'Message Lumi…'} onChange={(event) => setDraft(event.target.value)} onKeyDown={handleKeys} />
        <div className={styles.composerActions}>
          <span>Enter to send · Shift+Enter for a new line</span>
          {active ? <button type="button" className={styles.danger} disabled={controlling.isLoading || status !== 'live'} onClick={() => void action(active, 'stop')}>Stop</button>
            : <button className={styles.primary} disabled={!draft.trim() || sending.isLoading || status !== 'live'}>Send</button>}
        </div>
      </form>
    </div>
  </section>
}
