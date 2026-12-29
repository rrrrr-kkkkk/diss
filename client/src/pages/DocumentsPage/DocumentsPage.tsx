import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { useAppDispatch, useAppSelector } from '../../app/store'
import { Banner } from '../../components/molecules/Banner/Banner'
import { serviceApi } from '../../features/m3/serviceApi'
import { useWorkFeed } from '../../features/work/WorkFeed'
import { isActive, JobBadge, localDate } from '../../features/work/WorkStatus'
import workspaceStyles from '../../features/work/Workspace.module.scss'
import { knowledgeApi, type KnowledgeMode } from './knowledgeApi'
import { documentsSlice, documentTabs } from './documentsSlice'
import styles from './DocumentsPage.module.scss'

export function DocumentsPage({ connection }: { connection: Connection }) {
  const { workspace } = useWorkFeed()
  const folders = serviceApi.useFoldersQuery(connection, { refetchOnMountOrArgChange: true })
  const status = knowledgeApi.useKnowledgeStatusQuery(connection, { pollingInterval: 3000 })
  const [queue, queued] = knowledgeApi.useIndexKnowledgeMutation()
  const [ask] = knowledgeApi.useAskKnowledgeMutation()
  const [evaluate, evaluating] = knowledgeApi.useEvaluateKnowledgeMutation()
  const dispatch = useAppDispatch()
  const { tab, selected, mode, question, useModel, response, pending, error: askError } = useAppSelector((state) => state.documents)
  const { update, selectFolder, start, finish } = documentsSlice.actions
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const folder = folders.data?.find(({ id }) => id === selected) ?? folders.data?.[0]
  const reply = response?.folder === folder?.id ? response?.reply : undefined
  const files = status.data?.files.filter(({ folder_id }) => folder_id === folder?.id) ?? []
  const jobs = (workspace?.jobs ?? []).filter((job) => !job.deleted_at && job.kind === 'knowledge' && job.payload.folder_id === folder?.id)
  const latest = [...jobs].sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0]
  const busy = jobs.some(isActive)
  const refreshedAt = latest?.state === 'finished' ? latest.updated_at : undefined
  const { refetch } = status

  useEffect(() => { if (refreshedAt) void refetch() }, [refreshedAt, refetch])

  async function index(repair: boolean) {
    if (!folder) return
    setError('')
    setNotice('')
    try {
      await queue({ connection, folder_id: folder.id, repair }).unwrap()
      setNotice(repair ? 'Index repair queued.' : 'Folder indexing queued.')
    } catch (problem) { setError(message(problem, 'Could not queue indexing.')) }
  }

  async function submit() {
    if (!folder || !question.trim() || pending) return
    setError('')
    const id = crypto.randomUUID()
    dispatch(start(id))
    try {
      const reply = await ask({ connection, folder_id: folder.id, question: question.trim(), mode, use_model: useModel }).unwrap()
      dispatch(finish({ id, response: { folder: folder.id, reply } }))
    } catch (problem) {
      dispatch(finish({ id, response: null, error: message(problem, 'Could not search documents.') }))
    }
  }

  async function benchmark() {
    setError('')
    try {
      await evaluate(connection).unwrap()
      await refetch()
    } catch (problem) { setError(message(problem, 'Could not run the benchmark.')) }
  }

  return <section className={workspaceStyles.page} aria-labelledby="documents-heading">
    <header className={workspaceStyles.header}>
      <h1 id="documents-heading">Documents</h1>
      <Link className={workspaceStyles.linkButton} to="/files">Manage allowed folders</Link>
    </header>
    <nav className={`${workspaceStyles.surface} ${workspaceStyles.filters}`} aria-label="Documents views">
      {documentTabs.map((name) => <button key={name} aria-pressed={tab === name} onClick={() => dispatch(update({ tab: name }))}>{name}</button>)}
    </nav>
    <label className={styles.field}>Allowed folder
      <select value={folder?.id ?? ''} disabled={!folders.data?.length} onChange={(event) => {
        dispatch(selectFolder(event.target.value))
        setNotice('')
        setError('')
      }}>
        {!folders.data?.length && <option value="">No allowed folders</option>}
        {folders.data?.map(({ id, path }) => <option key={id} value={id}>{path}</option>)}
      </select>
    </label>
    {(error || askError || status.error || folders.error) && <Banner tone="error">{error || askError || message(status.error ?? folders.error, 'Could not load documents.')}</Banner>}
    {!folder && folders.isSuccess && <p>Allow a folder in Files to start indexing.</p>}
    {tab === 'Indexing & repair' && <div className={styles.columns}>
      <section className={workspaceStyles.card}>
        <h2>Indexed files</h2>
        <div className={styles.actions}>
          <button className={workspaceStyles.primary} disabled={!folder || busy || queued.isLoading} onClick={() => void index(false)}>Index folder</button>
          <button disabled={!folder || busy || queued.isLoading} onClick={() => void index(true)}>Repair index</button>
        </div>
        {files.length ? <ul className={styles.list}>{files.map((item) => <li key={item.path}>
          <strong>{item.path}</strong><span>{item.issue ?? 'Indexed'}</span>
        </li>)}</ul> : <p className={workspaceStyles.muted}>{status.isLoading ? 'Loading index…' : 'No files indexed for this folder.'}</p>}
      </section>
      <section className={workspaceStyles.card}>
        <h2>Last indexing run</h2>
        {latest ? <>
          <JobBadge job={latest} />
          <progress value={latest.progress} max={100} aria-label="Indexing progress" />
          <p>{latest.progress}%</p>
          {(latest.error || latest.output) && <p>{latest.error ?? latest.output}</p>}
        </> : <p className={workspaceStyles.muted}>{notice || 'No indexing run yet.'}</p>}
        <Link to="/jobs">Open Jobs</Link>
      </section>
    </div>}
    {tab === 'Ask documents' && <div className={styles.columns}>
      <section className={workspaceStyles.card}>
        <h2>Ask your documents</h2>
        <form className={workspaceStyles.stack} onSubmit={(event) => { event.preventDefault(); void submit() }}>
          <label className={styles.field}>Assistant
            <select value={mode} onChange={(event) => dispatch(update({ mode: event.target.value as KnowledgeMode }))}>
              <option value="documents">Document questions</option>
              <option value="research">Research across documents</option>
              <option value="table">Tabular data</option>
            </select>
          </label>
          <label className={styles.field}>Question
            <textarea rows={3} value={question} onChange={(event) => dispatch(update({ question: event.target.value }))} maxLength={1000} />
          </label>
          <label><input type="checkbox" checked={useModel} onChange={(event) => dispatch(update({ useModel: event.target.checked }))} /> Generate an answer with the default model</label>
          {useModel && <p className={workspaceStyles.muted}>Sends the question and matching passages to the configured model provider.</p>}
          <button className={workspaceStyles.primary} disabled={!folder || !question.trim() || !!pending}>
            {pending ? 'Searching…' : 'Ask'}
          </button>
        </form>
        {reply && <>
          {reply.model_notice && <p className={workspaceStyles.muted}>{reply.model_notice}</p>}
          {reply.model && <p className={workspaceStyles.muted}>Model used: {reply.model}</p>}
          <div className={styles.answer} role="status">{reply.answer}</div>
        </>}
      </section>
      <section className={workspaceStyles.card}>
        <h2>Sources</h2>
        {reply?.sources.length ? reply.sources.map((source, index) => <details key={index} className={styles.source}>
          <summary>[{index + 1}] {source.path} · {source.location}</summary>
          <blockquote>{source.text}</blockquote>
        </details>) : <p className={workspaceStyles.muted}>Source passages appear here after a search.</p>}
        {reply && <p className={workspaceStyles.muted}>{reply.method}</p>}
      </section>
    </div>}
    {tab === 'Contradictions & quality' && <div className={styles.columns}>
      <section className={workspaceStyles.card}>
        <h2>Conflicting passages</h2>
        {reply?.contradictions.length ? reply.contradictions.map((conflict) => <article key={`${conflict.subject}-${conflict.sources.join('-')}`}>
          <strong>{conflict.subject}</strong>
          {conflict.sources.map((number) => {
            const source = reply.sources[number - 1]
            return <blockquote key={number}>[{number}] {source.path} · {source.location}<br />{source.text}</blockquote>
          })}
        </article>) : <p className={workspaceStyles.muted}>{reply ? 'No conflicting claims detected in these results.' : 'Ask a question to compare its sources.'}</p>}
      </section>
      <section className={workspaceStyles.card}>
        <h2>Retrieval quality</h2>
        <button disabled={evaluating.isLoading} onClick={() => void benchmark()}>{evaluating.isLoading ? 'Running…' : 'Run benchmark'}</button>
        <p className={workspaceStyles.muted}>Measures top-result accuracy and correct abstention on a built-in question set.</p>
        {!!status.data?.evaluations.length && <ol className={styles.list}>
          {status.data.evaluations.map((run, index) => <li key={`${run.created_at}-${index}`}>
            <time dateTime={run.created_at}>{localDate(run.created_at)}</time><strong>{run.score} / {run.total} correct</strong>
          </li>)}
        </ol>}
      </section>
    </div>}
  </section>
}
