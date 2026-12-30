import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Banner } from '../../components/molecules/Banner/Banner'
import { serviceApi } from '../../features/m3/serviceApi'
import { ApprovalDialog } from '../../features/safety/ApprovalDialog'
import { actionNames, assistantNames, safetyApi, type RuleAction, type RuleAssistant, type RuleDecision, type SafetyPolicy } from '../../features/safety/safetyApi'
import styles from '../../features/safety/Safety.module.scss'

const label = (value: string) => value.replaceAll('_', ' ')
const writeActions = new Set<RuleAction>(['create_task', 'complete_task', 'create_event', 'move_event', 'remember_preference', 'send_email'])
const formatTime = (value: string) => new Date(value).toLocaleString()

export function DryRunSwitch({ connection }: { connection: Connection }) {
  const fields = api.useSettingsQuery(connection)
  const [save, saving] = api.useUpdateSettingsMutation()
  const field = fields.data?.find(({ key }) => key === 'dry_run_default')
  const locked = field?.source === 'env' || field?.source === 'cli'
  return <div className={styles.toggle}>
    <label><input type="checkbox" checked={field?.active_value === true} disabled={!field || locked || saving.isLoading}
      onChange={(event) => { void save({ connection, values: { dry_run_default: event.target.checked } }) }} /> Dry run</label>
    {locked && <small>Set by backend configuration</small>}
    {saving.error && <p role="alert">{message(saving.error, 'Could not change dry run.')}</p>}
  </div>
}

export function ApprovalsPage({ connection }: { connection: Connection }) {
  const queue = safetyApi.useApprovalsQuery(connection, { pollingInterval: 3000, refetchOnMountOrArgChange: true })
  const [selected, setSelected] = useState<string>()
  const [showHistory, setShowHistory] = useState(false)
  const active = queue.data?.find((item) => item.id === selected)
  const pending = queue.data?.filter((item) => ['pending', 'approved'].includes(item.status)) ?? []
  const visible = showHistory ? queue.data : pending
  return <section className={styles.page}>
    <header className={styles.header}><h1>Approvals</h1><DryRunSwitch connection={connection} /></header>
    {queue.error && <Banner tone="error">{message(queue.error, 'Could not load approvals.')}</Banner>}
    <div className={styles.card}>
      <header className={styles.header}><h2>Assistant requests</h2>
        <label><input type="checkbox" checked={showHistory} onChange={(event) => setShowHistory(event.target.checked)} /> Include history</label>
      </header>
      {visible?.length ? visible.map((item) => <article key={item.id} className={styles.row}>
        <div><strong>{label(item.action)}</strong><small>{item.assistant} · requested {formatTime(item.created_at)}</small>
          {item.status === 'pending' && <small>Expires {formatTime(item.expires_at)}</small>}
        </div>
        <span className={styles.badge} data-decision={item.status}>{item.status}</span>
        <button type="button" onClick={() => setSelected(item.id)}>Review request</button>
      </article>) : <p>{queue.isLoading ? 'Loading approvals…' : 'No approvals to review.'}</p>}
    </div>
    {active && <ApprovalDialog key={active.id} item={active} connection={connection} onClose={() => setSelected(undefined)} />}
  </section>
}

function RuleEditor({ initial, connection }: { initial: SafetyPolicy; connection: Connection }) {
  const [draft, setDraft] = useState(initial)
  const [assistant, setAssistant] = useState<RuleAssistant>('all')
  const [action, setAction] = useState<RuleAction>('read_documents')
  const [folderId, setFolderId] = useState('')
  const [ruleError, setRuleError] = useState('')
  const [settingsError, setSettingsError] = useState('')
  const [sampleError, setSampleError] = useState('')
  const [rulesSaved, setRulesSaved] = useState(false)
  const [settingsSaved, setSettingsSaved] = useState(false)
  const [test, tested] = safetyApi.useTestSafetyRuleMutation()
  const [savePermissions, savingPermissions] = safetyApi.useSavePermissionsMutation()
  const [saveSettings, savingSettings] = safetyApi.useSaveWorkspaceSafetyMutation()
  const saving = savingPermissions.isLoading || savingSettings.isLoading
  const folders = serviceApi.useFoldersQuery(connection, { refetchOnMountOrArgChange: true })
  const active = draft.rules.find((rule) => rule.assistant === assistant) ?? { assistant, actions: {}, folders: null, daily_budget_usd: null }
  function change(values: Partial<typeof active>) {
    setRulesSaved(false)
    tested.reset()
    setDraft((current) => ({ ...current, rules: [...current.rules.filter((rule) => rule.assistant !== assistant), { ...active, ...values }] }))
  }
  function changeDecision(name: RuleAction, value: string) {
    const actions = { ...active.actions }
    if (value) actions[name] = value as RuleDecision
    else delete actions[name]
    change({ actions })
  }
  async function submitRules() {
    setRuleError('')
    try {
      const result = await savePermissions({ connection, body: { rules: draft.rules, version: draft.version } }).unwrap()
      setDraft((current) => ({ ...current, rules: current.rules === draft.rules ? result.rules : current.rules, version: result.version }))
      setRulesSaved(true)
    } catch (problem) { setRuleError(message(problem, 'Could not save rules.')) }
  }
  function changeSettings(changes: Partial<Omit<SafetyPolicy, 'rules' | 'version'>>) {
    setSettingsSaved(false)
    setDraft((current) => ({ ...current, ...changes }))
  }
  async function submitSettings() {
    setSettingsError('')
    try {
      const body = { version: draft.version, approval_minutes: draft.approval_minutes, spend_alert_usd: draft.spend_alert_usd,
        file_alert_count: draft.file_alert_count, private_terms: draft.private_terms }
      const result = await saveSettings({ connection, body }).unwrap()
      setDraft((current) => ({
        ...current,
        version: result.version,
        approval_minutes: Object.is(current.approval_minutes, body.approval_minutes) ? result.approval_minutes : current.approval_minutes,
        spend_alert_usd: Object.is(current.spend_alert_usd, body.spend_alert_usd) ? result.spend_alert_usd : current.spend_alert_usd,
        file_alert_count: Object.is(current.file_alert_count, body.file_alert_count) ? result.file_alert_count : current.file_alert_count,
        private_terms: current.private_terms === body.private_terms ? result.private_terms : current.private_terms,
      }))
      setSettingsSaved(true)
    } catch (problem) { setSettingsError(message(problem, 'Could not save safety settings.')) }
  }
  async function sample() {
    setSampleError('')
    const folder = action === 'read_documents' || action === 'index_folder' ? folderId || null : null
    try { await test({ connection, body: { assistant, action, folder_id: folder, policy: { rules: draft.rules } } }).unwrap() }
    catch (problem) { setSampleError(message(problem, 'Could not test the rule.')) }
  }
  return <div className={styles.columns}>
    <form className={styles.card} onSubmit={(event) => { event.preventDefault(); void submitRules() }}>
      <h2>Assistant permissions</h2>
      {ruleError && <Banner tone="error">{ruleError}</Banner>}
      {rulesSaved && <p role="status">Rules saved.</p>}
      <label>Assistant<select value={assistant} onChange={(event) => {
        setAssistant(event.target.value as RuleAssistant)
        tested.reset()
      }}>{assistantNames.map((name) => <option key={name} value={name}>{name === 'all' ? 'All assistants' : name}</option>)}</select></label>
      <dl className={styles.overview}>
        <div><dt>Daily spend limit</dt><dd>{active.daily_budget_usd === null ? 'Inherit rule' : `USD ${active.daily_budget_usd}`}</dd></div>
        <div><dt>Folder scope</dt><dd>{active.folders === null ? 'Inherit rule' : `${active.folders.length} selected`}</dd></div>
        <div><dt>Saved version</dt><dd>{draft.version}</dd></div>
      </dl>
      <div className={styles.actionsGrid}>
        {actionNames.map((name) => <label key={name}>{label(name)}
          <select value={active.actions[name] ?? ''} onChange={(event) => changeDecision(name, event.target.value)}>
            <option value="">Use default rule</option><option value="allow">Allow</option>
            {writeActions.has(name) && <option value="approval">Require approval</option>}
            <option value="deny">Block</option>
          </select>
        </label>)}
      </div>
      <label>Daily model spend limit in USD<input type="number" min={0} max={10000} step="0.01" placeholder="No limit"
        value={active.daily_budget_usd ?? ''} onChange={(event) => change({
          daily_budget_usd: event.target.value === '' ? null : event.target.valueAsNumber,
        })} /></label>
      <fieldset>
        <legend>Allowed folder scope</legend>
        <label><input type="checkbox" checked={active.folders !== null}
          onChange={(event) => change({ folders: event.target.checked ? [] : null })} /> Limit this rule to selected folders</label>
        {active.folders !== null && folders.data?.map((folder) => <label key={folder.id}>
          <input type="checkbox" checked={active.folders?.includes(folder.id)}
            onChange={(event) => change({ folders: event.target.checked
              ? [...(active.folders ?? []), folder.id] : active.folders?.filter((id) => id !== folder.id) ?? [] })} />
          {' '}{folder.label}
        </label>)}
        {active.folders?.filter((id) => folders.isSuccess && !folders.data?.some((folder) => folder.id === id)).map((id) =>
          <button type="button" key={id} onClick={() => change({ folders: active.folders?.filter((value) => value !== id) ?? [] })}>Remove unavailable folder</button>)}
      </fieldset>
      <button className={styles.primary} disabled={saving}>{savingPermissions.isLoading ? 'Saving rules…' : 'Save rules'}</button>
    </form>
    <div className={styles.stack}>
      <section className={styles.card}>
        <h2>Test a rule</h2>
        <p>Evaluation uses the current draft. It does not run the action.</p>
        <label>Sample action<select value={action} onChange={(event) => { setAction(event.target.value as RuleAction); tested.reset() }}>
          {actionNames.map((name) => <option key={name} value={name}>{label(name)}</option>)}
        </select></label>
        {(action === 'read_documents' || action === 'index_folder') && <label>Sample folder
          <select value={folderId} onChange={(event) => { setFolderId(event.target.value); tested.reset() }}>
            <option value="">Select a folder</option>
            {folders.data?.map((folder) => <option key={folder.id} value={folder.id}>{folder.label}</option>)}
          </select>
        </label>}
        <button type="button" disabled={tested.isLoading} onClick={() => void sample()}>Test rule</button>
        {sampleError && <Banner tone="error">{sampleError}</Banner>}
        {tested.data && <p role="status"><strong>{tested.data.decision}</strong> · {tested.data.reason}</p>}
      </section>
      <form className={styles.card} onSubmit={(event) => { event.preventDefault(); void submitSettings() }}>
        <h2>Workspace safety settings</h2>
        {settingsError && <Banner tone="error">{settingsError}</Banner>}
        {settingsSaved && <p role="status">Safety settings saved.</p>}
        <label>Approval expires after (minutes)<input required type="number" min={1} max={1440} value={draft.approval_minutes || ''}
          onChange={(event) => changeSettings({ approval_minutes: event.target.valueAsNumber })} /></label>
        <label>Daily spend alert in USD<input required type="number" min={0.01} max={10000} step="0.01" value={draft.spend_alert_usd || ''}
          onChange={(event) => changeSettings({ spend_alert_usd: event.target.valueAsNumber })} /></label>
        <label>File activity alert (files per day)<input required type="number" min={1} max={100000} value={draft.file_alert_count || ''}
          onChange={(event) => changeSettings({ file_alert_count: event.target.valueAsNumber })} /></label>
        <label>Personal terms to hide, one per line<textarea value={draft.private_terms.join('\n')} rows={4}
          onChange={(event) => changeSettings({ private_terms: event.target.value.split('\n') })} /></label>
        <button className={styles.primary} disabled={saving}>{savingSettings.isLoading ? 'Saving settings…' : 'Save safety settings'}</button>
      </form>
    </div>
  </div>
}

export function RulesPage({ connection }: { connection: Connection }) {
  const rules = safetyApi.useSafetyRulesQuery(connection, { refetchOnMountOrArgChange: true })
  return <section className={styles.page}>
    <header className={styles.header}><h1>Rules</h1><DryRunSwitch connection={connection} /></header>
    {rules.error && <Banner tone="error">{message(rules.error, 'Could not load rules.')}</Banner>}
    {rules.data && <RuleEditor initial={rules.data} connection={connection} />}
  </section>
}

export function AuditPage({ connection }: { connection: Connection }) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState<{ offset: number; through?: number }>({ offset: 0 })
  const [limit, setLimit] = useState(25)
  const [verify, checking] = safetyApi.useVerifySafetyAuditMutation()
  const audit = safetyApi.useSafetyAuditQuery({ connection, q: query, limit, ...page }, { refetchOnMountOrArgChange: true })
  const result = audit.currentData
  const totalPages = Math.ceil((result?.total ?? 0) / limit)
  const currentPage = Math.floor((result?.offset ?? page.offset) / limit) + 1
  const paging = !result || audit.isFetching

  function goTo(pageNumber: number) {
    if (result) setPage({ offset: (pageNumber - 1) * limit, through: result.through })
  }

  function refresh() {
    if (page.offset === 0 && page.through === undefined) void audit.refetch()
    else setPage({ offset: 0 })
  }
  return <section className={styles.page}>
    <header className={styles.header}><h1>Audit</h1>
      <button type="button" disabled={checking.isLoading} onClick={() => void verify(connection)}>Verify audit log</button>
    </header>
    {(audit.error || checking.error) && <Banner tone="error">{message(audit.error ?? checking.error, 'Could not read the audit log.')}</Banner>}
    {checking.data && <Banner tone={checking.data.valid ? 'success' : 'error'}>
      {checking.data.valid ? `Verified ${checking.data.checked} entries.` : `Verification failed at entry ${checking.data.invalid_sequence}.`}
    </Banner>}
    <div className={styles.card}>
      <div className={styles.actions}>
        <label>Search audit<input type="search" value={query} maxLength={100} onChange={(event) => { setQuery(event.target.value); setPage({ offset: 0 }) }} /></label>
        <label>Rows per page<select value={limit} onChange={(event) => { setLimit(Number(event.target.value)); setPage({ offset: 0 }) }}>
          {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
        </select></label>
        <button type="button" disabled={audit.isFetching} onClick={refresh}>Refresh audit</button>
      </div>
      <div className={styles.scroll}><table><thead><tr><th>Time</th><th>Assistant</th><th>Action</th><th>Decision</th><th>Reason</th></tr></thead>
        <tbody>{audit.currentData?.items.map((item) => <tr key={item.sequence}>
          <td>{formatTime(item.created_at)}</td><td>{item.assistant}</td><td>{label(item.action)}</td>
          <td><span className={styles.badge} data-decision={item.decision}>{item.decision}</span></td><td>{item.reason}</td>
        </tr>)}</tbody>
      </table></div>
      <p role="status">{audit.isFetching ? 'Loading audit…' : result?.total
        ? `Page ${currentPage} of ${totalPages} · Rows ${result.offset + 1}–${result.offset + result.items.length} of ${result.total}`
        : result && 'No matching events.'}</p>
      <nav className={styles.actions} aria-label="Audit pagination">
        <button type="button" disabled={paging || currentPage <= 1} onClick={() => goTo(1)}>First</button>
        <button type="button" disabled={paging || currentPage <= 1} onClick={() => goTo(currentPage - 1)}>Previous</button>
        <button type="button" disabled={paging || currentPage >= totalPages} onClick={() => goTo(currentPage + 1)}>Next</button>
        <button type="button" disabled={paging || currentPage >= totalPages} onClick={() => goTo(totalPages)}>Last</button>
      </nav>
    </div>
  </section>
}

export function PrivacyPage({ connection, onErased }: { connection: Connection; onErased: () => void }) {
  const [load, mapping] = safetyApi.usePrivacyMappingsMutation()
  const [download, exporting] = safetyApi.useExportWorkspaceMutation()
  const [erase, erasing] = safetyApi.useEraseWorkspaceMutation()
  const alerts = safetyApi.useSafetyAlertsQuery(connection, { pollingInterval: 15000 })
  const [offset, setOffset] = useState(0)
  const [reveal, setReveal] = useState(false)
  const [error, setError] = useState('')
  const [showErase, setShowErase] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { void load({ connection, offset, reveal }) }, [connection, load, offset, reveal])
  useEffect(() => { if (showErase) dialog.current?.showModal() }, [showErase])

  async function exportData() {
    setError('')
    try {
      const result = await download(connection).unwrap()
      const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'lumi-workspace.json'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      exporting.reset()
    } catch (problem) { setError(message(problem, 'Could not export the workspace.')) }
  }

  async function eraseData() {
    setError('')
    try {
      const result = await erase({ connection, confirmation }).unwrap()
      if (!result.verified) {
        setError('Erasure could not be verified. Reconnect and check the local workspace.')
        return
      }
      onErased()
    } catch (problem) { setError(message(problem, 'Could not complete erasure.')) }
  }

  return <section className={styles.page}>
    <header className={styles.header}><h1>Privacy &amp; data</h1></header>
    {!showErase && error && <Banner tone="error">{error}</Banner>}
    <div className={styles.columns}>
      <section className={styles.card}>
        <h2>Provider substitutions</h2>
        <p>Recognized personal details are replaced before model calls. The originals are available in this local view.</p>
        <button type="button" onClick={() => setReveal(!reveal)}>{reveal ? 'Hide original values' : 'Reveal local original values'}</button>
        {mapping.error && <Banner tone="error">{message(mapping.error, 'Could not load privacy mappings.')}</Banner>}
        {!!mapping.data?.items.length && <div className={styles.scroll}><table className={styles.privateTable}>
          <thead><tr><th>Type</th><th>Local original</th><th>Provider placeholder</th></tr></thead>
          <tbody>{mapping.data.items.map((item) => <tr key={`${item.scope}/${item.placeholder}`}>
            <td>{item.category}</td><td>{reveal ? item.original : 'Hidden'}</td><td><code>{item.placeholder}</code></td>
          </tr>)}</tbody>
        </table></div>}
        {!mapping.data?.items.length && <p>No substitutions recorded.</p>}
        <div className={styles.actions}>
          <button type="button" disabled={!offset || mapping.isLoading} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</button>
          <button type="button" disabled={!mapping.data?.has_more || mapping.isLoading} onClick={() => setOffset(offset + 50)}>Next</button>
        </div>
      </section>
      <section className={styles.card}>
        <h2>Alerts</h2>
        {alerts.error && <Banner tone="error">{message(alerts.error, 'Could not load alerts.')}</Banner>}
        {alerts.data?.items.length ? alerts.data.items.map((item) => <Banner key={item.kind} tone="warning">{item.message}</Banner>) : <p>No current alerts.</p>}
      </section>
    </div>
    <div className={styles.columns}>
      <section className={styles.card}><h2>Export my data</h2>
        <p>The JSON export includes private originals and local history. Keep the file somewhere you control.</p>
        <button type="button" className={styles.primary} disabled={exporting.isLoading} onClick={() => void exportData()}>Export my data</button>
      </section>
      <section className={styles.card}><h2>Erase my data</h2>
        <p>Permanently clears the active Lumi database and its rotated logs. Source files, saved exports and provider copies stay where they were stored.</p>
        <button type="button" className={styles.danger} onClick={() => { setShowErase(true); setConfirmation(''); setError('') }}>Erase my data…</button>
      </section>
    </div>
    {showErase && <dialog ref={dialog} className={styles.dialog} aria-labelledby="erase-title"
      onCancel={(event) => { event.preventDefault(); if (!erasing.isLoading) setShowErase(false) }}>
      <h2 id="erase-title">Erase your workspace data?</h2>
      <p>Tasks, notes, chats, runs, memory, documents indexes, history and logs will be cleared from this workspace.</p>
      {error && <Banner tone="error">{error}</Banner>}
      <form className={styles.stack} onSubmit={(event) => { event.preventDefault(); void eraseData() }}>
        <label>Type ERASE EVERYTHING<input autoComplete="off" value={confirmation} disabled={erasing.isLoading}
          onChange={(event) => setConfirmation(event.target.value)} /></label>
        <div className={styles.actions}>
          <button type="submit" className={styles.danger} disabled={confirmation !== 'ERASE EVERYTHING' || erasing.isLoading}>
            {erasing.isLoading ? 'Erasing…' : 'Erase everything'}
          </button>
          <button type="button" disabled={erasing.isLoading} onClick={() => setShowErase(false)}>Cancel</button>
        </div>
      </form>
    </dialog>}
  </section>
}

