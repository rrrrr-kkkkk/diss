import { useDeferredValue, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Icon } from '../../components/atoms/Icon/Icon'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { useWorkFeed } from '../../features/work/WorkFeed'
import { FeedNotice, isActive, JobBadge, localDate } from '../../features/work/WorkStatus'
import { workApi, type Job, type JobAction } from '../../features/work/workApi'
import { assistantLabel, assistants, llmApi, type Assistant } from '../../features/llm/llmApi'
import { ReplyDetails, SafeReply } from '../../features/llm/ReplyDetails'
import styles from '../../features/work/Workspace.module.scss'

export function HomePage({ connection }: { connection: Connection }) {
  const [assistant, setAssistant] = useState<Assistant>('general')
  const [drafts, setDrafts] = useState<Partial<Record<Assistant, string>>>({})
  return <AssistantChat key={assistant} connection={connection} assistant={assistant} chooseAssistant={setAssistant}
    draft={drafts[assistant] ?? ''} setDraft={(draft) => setDrafts((previous) => ({ ...previous, [assistant]: draft }))} />
}

function AssistantChat({ connection, assistant, chooseAssistant, draft, setDraft }: {
  connection: Connection; assistant: Assistant; chooseAssistant: (assistant: Assistant) => void
  draft: string; setDraft: (draft: string) => void
}) {
  const { workspace, status } = useWorkFeed()
  const { data } = api.useHealthQuery(connection)
  const catalog = llmApi.useModelCatalogQuery(connection, { refetchOnMountOrArgChange: true })
  const [thread, setThread] = useState<string>()
  const [search, setSearch] = useState('')
  const [historyOffset, setHistoryOffset] = useState(0)
  const [turnOffset, setTurnOffset] = useState(0)
  const [threadSearch, setThreadSearch] = useState('')
  const searchTerm = useDeferredValue(search.trim())
  const history = workApi.useChatHistoryQuery({ connection, assistant, search: searchTerm, offset: historyOffset }, { refetchOnMountOrArgChange: true })
  const [pending, setPending] = useState<Job>()
  const [deletedThreads, setDeletedThreads] = useState<string[]>([])
  const [deleteError, setDeleteError] = useState('')
  const [error, setError] = useState('')
  const [modelId, setModelId] = useState('')
  const [retry, setRetry] = useState<{ message: string; thread_id: string; operation_id: string; assistant: Assistant; model_id?: string }>()
  const [send, sending] = workApi.useSendChatMutation()
  const [control, controlling] = workApi.useControlJobMutation()
  const [deleteChat, deleting] = workApi.useDeleteChatMutation()
  const notify = useToast()
  const conversation = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const composerPanel = useRef<HTMLFormElement>(null)
  const follow = useRef(true)
  const deleteDialog = useRef<HTMLDialogElement>(null)

  const feedChats = (workspace?.jobs ?? []).filter((job) => job.kind === 'chat' && job.payload.thread_id && !job.deleted_at
    && (job.payload.assistant ?? 'general') === assistant)
  const chats = [...feedChats, ...(pending && !workspace?.jobs.some((job) => job.id === pending.id) ? [pending] : [])]
    .sort((left, right) => left.created_at.localeCompare(right.created_at))
  const threads = new Map<string, Job[]>()
  for (const chat of chats) {
    const key = chat.payload.thread_id!
    const items = threads.get(key) ?? []
    threads.set(key, [...items, chat])
  }
  const archive = history.currentData?.items ?? []
  const summaries = new Map(archive.map((job) => [job.payload.thread_id!, job]))
  if (!searchTerm && !historyOffset) {
    for (const [id, messages] of threads) summaries.set(id, messages.at(-1)!)
  }
  for (const id of deletedThreads) summaries.delete(id)
  const listed = [...summaries].sort(([, left], [, right]) => right.created_at.localeCompare(left.created_at)).slice(0, 30)
  const selected = thread ?? listed[0]?.[0]
  const saved = workApi.useChatHistoryQuery({ connection, assistant, thread: selected, search: threadSearch, offset: turnOffset }, {
    skip: !selected, refetchOnMountOrArgChange: true,
  })
  const liveTurns = selected ? threads.get(selected) ?? [] : []
  const byId = new Map((saved.currentData?.items ?? []).map((job) => [job.id, job]))
  if (!turnOffset && !threadSearch) for (const job of liveTurns) byId.set(job.id, job)
  const turns = [...byId.values()].sort((left, right) => left.created_at.localeCompare(right.created_at)).slice(-30)
  const current = turns.at(-1)
  const latest = liveTurns.at(-1) ?? current
  const active = latest && isActive(latest) ? latest : undefined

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
    setTurnOffset(0)
    setThreadSearch('')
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
    const override = modelId || undefined
    const request = retry?.message === text && retry.thread_id === thread_id && retry.assistant === assistant && retry.model_id === override
      ? retry : { message: text, thread_id, operation_id: crypto.randomUUID(), assistant, model_id: override }
    setRetry(request)
    setThread(thread_id)
    setTurnOffset(0)
    setThreadSearch('')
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

  async function removeChat() {
    if (!selected || active || deleting.isLoading) return
    try {
      await deleteChat({ connection, thread: selected, assistant }).unwrap()
      setDeletedThreads((previous) => [...previous, selected])
      setPending(undefined)
      setThread(crypto.randomUUID())
      setTurnOffset(0)
      setThreadSearch('')
      setRetry(undefined)
      setError('')
      deleteDialog.current?.close()
      composer.current?.focus()
      notify({ text: 'Chat deleted.' })
    } catch (error) {
      setDeleteError(message(error, 'Could not delete this chat.'))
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
      <strong>{assistantLabel[assistant]} chats</strong>
      <button type="button" className={styles.primary} onClick={startThread}><span aria-hidden="true">+</span> New chat</button>
      <input type="search" aria-label="Search chat history" placeholder="Search chats" maxLength={200} value={search} onChange={(event) => {
        setSearch(event.target.value)
        setHistoryOffset(0)
      }} />
      <div className={styles.threads}>
        {listed.map(([id, summary]) => <button key={id} className={styles.thread} aria-current={selected === id ? 'true' : undefined} onClick={() => {
          follow.current = true
          setThread(id)
          setTurnOffset(0)
          setThreadSearch(searchTerm)
          setError('')
        }}>
          <strong>{summary.title}</strong><small>{localDate(summary.updated_at)}</small>
        </button>)}
        {searchTerm && !listed.length && history.currentData && <small>No chats found.</small>}
      </div>
      {history.isError && <button type="button" onClick={() => void history.refetch()}>Retry chat history</button>}
      {(historyOffset > 0 || history.currentData?.has_more) && <div className={styles.actions}>
        {historyOffset > 0 && <button type="button" onClick={() => setHistoryOffset(historyOffset - 30)}>Newer chats</button>}
        {history.currentData?.has_more && <button type="button" onClick={() => setHistoryOffset(historyOffset + 30)}>Older chats</button>}
      </div>}
    </aside>
    <div className={styles.conversation}>
      <div className={styles.chatControls}>
        <div className={styles.assistantOptions} role="group" aria-label="Choose assistant">
          {assistants.map((option) => <button key={option} type="button" aria-pressed={assistant === option}
            onClick={() => chooseAssistant(option)}>{assistantLabel[option]}</button>)}
        </div>
        <div className={styles.actions}>
          {selected && (turns.length > 0 || summaries.has(selected)) && <button type="button" className={styles.dangerQuiet}
            disabled={!!active || sending.isLoading || deleting.isLoading} onClick={() => {
              setDeleteError('')
              deleteDialog.current?.showModal()
            }}>Delete chat</button>}
          <select aria-label="Chat model" value={modelId} onChange={(event) => setModelId(event.target.value)}>
            <option value="">Default model</option>
            {(catalog.data?.models ?? []).filter((model) => model.enabled && model.configured).map((model) =>
              <option key={model.id} value={model.id}>{model.label}</option>)}
          </select>
          {catalog.data && !catalog.data.default_model_id && !modelId && <Link to="/models">Local guidance · Configure model</Link>}
        </div>
        <FeedNotice />
      </div>
      <div className={styles.messages} ref={conversation} onScroll={(event) => {
        const element = event.currentTarget
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
      }} tabIndex={0} aria-label="Conversation">
        {threadSearch && <button type="button" onClick={() => { setThreadSearch(''); setTurnOffset(0) }}>Show all messages</button>}
        {saved.isError && <button type="button" onClick={() => void saved.refetch()}>Retry messages</button>}
        {(turnOffset > 0 || saved.currentData?.has_more) && <div className={styles.actions}>
          {saved.currentData?.has_more && <button type="button" onClick={() => setTurnOffset(turnOffset + 30)}>Older messages</button>}
          {turnOffset > 0 && <button type="button" onClick={() => setTurnOffset(turnOffset - 30)}>Newer messages</button>}
        </div>}
        {!turns.length && <div className={styles.chatEmpty}><h1>{data ? 'Chat with Lumi' : 'Chat'}</h1>
          <p>Ask how to use your tasks, calendar, reminders or file imports.</p></div>}
        {turns.map((turn) => <div key={turn.id} className={styles.turn}>
          <p className={styles.userMessage}>{turn.payload.message}</p>
          <article className={styles.reply} aria-label="Lumi reply">
            {turn.output ? turn.payload.model_id ? <SafeReply text={turn.output} /> : <p className={styles.replyText}>{turn.output}</p>
              : <p className={styles.muted}>{isActive(turn) ? 'Waiting for the reply…' : 'No reply text was saved.'}</p>}
            <div className={styles.replyMeta}><span className={styles.assistant}><Icon name="sparkles" /> {turn.payload.model_id
              ? assistantLabel[turn.payload.assistant ?? 'general'] + ' assistant' : 'Local assistant'}</span>
              <JobBadge job={turn} />
            </div>
            {turn.payload.model_id && (turn.state === 'finished' || turn.state === 'failed' || turn.state === 'stopped') &&
              <ReplyDetails connection={connection} job={turn} />}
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
    <dialog ref={deleteDialog} className={styles.dialog} aria-labelledby="delete-chat-title"
      onCancel={(event) => { if (deleting.isLoading) event.preventDefault() }}>
      <div className={styles.form}>
        <h2 id="delete-chat-title">Delete this chat?</h2>
        <p>Remove this conversation from {assistantLabel[assistant]} chat history.</p>
        {deleteError && <p role="alert" className={styles.error}>{deleteError}</p>}
        <div className={styles.footer}>
          <button type="button" disabled={deleting.isLoading} onClick={() => deleteDialog.current?.close()}>Keep chat</button>
          <button type="button" className={styles.danger} disabled={deleting.isLoading} onClick={() => void removeChat()}>Delete chat</button>
        </div>
      </div>
    </dialog>
  </section>
}
