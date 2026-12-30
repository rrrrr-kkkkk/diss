import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { api } from './app/apiSlice'
import { loadConnection, saveConnection, type Connection } from './app/connection'
import { globalSlice } from './app/globalSlice'
import { useAppDispatch, useAppSelector } from './app/store'
import { ConnectPage } from './pages/ConnectPage/ConnectPage'
import { documentsSlice } from './pages/DocumentsPage/documentsSlice'
import { AuthLayout } from './components/templates/AuthLayout/AuthLayout'
import { Button } from './components/atoms/Button/Button'
import { Banner } from './components/molecules/Banner/Banner'
import styles from './App.module.scss'
const ModelsPage = lazy(() => import('./pages/ModelsPage/ModelsPage').then(({ ModelsPage }) => ({ default: ModelsPage })))
const AssistantsPage = lazy(() => import('./pages/AgentPages/AgentPages').then(({ AssistantsPage }) => ({ default: AssistantsPage })))
const RunsPage = lazy(() => import('./pages/AgentPages/AgentPages').then(({ RunsPage }) => ({ default: RunsPage })))
const MemoryPage = lazy(() => import('./pages/AgentPages/AgentPages').then(({ MemoryPage }) => ({ default: MemoryPage })))
const ApprovalsPage = lazy(() => import('./pages/SafetyPages/SafetyPages').then(({ ApprovalsPage }) => ({ default: ApprovalsPage })))
const AskPage = lazy(() => import('./pages/Automation/AskPage').then(({ AskPage }) => ({ default: AskPage })))
const WorkflowsPage = lazy(() => import('./pages/Automation/WorkflowsPage'))
const RulesPage = lazy(() => import('./pages/SafetyPages/SafetyPages').then(({ RulesPage }) => ({ default: RulesPage })))
const AuditPage = lazy(() => import('./pages/SafetyPages/SafetyPages').then(({ AuditPage }) => ({ default: AuditPage })))
const PrivacyPage = lazy(() => import('./pages/SafetyPages/SafetyPages').then(({ PrivacyPage }) => ({ default: PrivacyPage })))
const DocumentsPage = lazy(() => import('./pages/DocumentsPage/DocumentsPage').then(({ DocumentsPage }) => ({ default: DocumentsPage })))
const UsagePage = lazy(() => import('./pages/UsagePage/UsagePage').then(({ UsagePage }) => ({ default: UsagePage })))
const MonitoringPage = lazy(() => import('./pages/MonitoringPage/MonitoringPage'))
const AppShell = lazy(() => import('./components/organisms/AppShell/AppShell').then(({ AppShell }) => ({ default: AppShell })))
const HomePage = lazy(() => import('./pages/HomePage/HomePage').then(({ HomePage }) => ({ default: HomePage })))
const RecordsPage = lazy(() => import('./pages/RecordsPage/RecordsPage').then(({ RecordsPage }) => ({ default: RecordsPage })))
const SettingsPage = lazy(() => import('./pages/SettingsPage/SettingsPage').then(({ SettingsPage }) => ({ default: SettingsPage })))
const CalendarPage = lazy(() => import('./pages/CalendarPage/CalendarPage').then(({ CalendarPage }) => ({ default: CalendarPage })))
const FilesPage = lazy(() => import('./pages/FilesPage/FilesPage').then(({ FilesPage }) => ({ default: FilesPage })))
const JobsPage = lazy(() => import('./pages/JobsPage/JobsPage').then(({ JobsPage }) => ({ default: JobsPage })))
const RemindersPage = lazy(() => import('./pages/RemindersPage/RemindersPage').then(({ RemindersPage }) => ({ default: RemindersPage })))
const TrashPage = lazy(() => import('./pages/TrashPage/TrashPage').then(({ TrashPage }) => ({ default: TrashPage })))

export function App() {
  const [connection, setConnection] = useState(loadConnection)
  const [verified, setVerified] = useState(false)
  const [reauth, setReauth] = useState(false)
  const [origin, setOrigin] = useState(() => connection?.origin ?? (import.meta.env.DEV ? '127.0.0.1:8000' : window.location.origin))
  const [connectedAt, setConnectedAt] = useState(() => Date.now())
  const theme = useAppSelector((state) => state.global.theme)
  const dispatch = useAppDispatch()
  const navigate = useNavigate()
  const session = api.useHealthQuery(connection ?? { origin: '', token: '' }, {
    skip: !connection || verified,
    pollingInterval: 5000,
  })

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme }
    apply()
    media.addEventListener('change', apply)
    try { localStorage.setItem('lumi.theme', theme) } catch { /* Appearance still applies for this tab. */ }
    return () => media.removeEventListener('change', apply)
  }, [theme])

  function connect(value: Connection) {
    dispatch(api.util.resetApiState())
    dispatch(documentsSlice.actions.reset())
    saveConnection(value)
    setConnection(value)
    setVerified(true)
    setReauth(false)
    setOrigin(value.origin)
    setConnectedAt(Date.now())
    navigate('/chat', { replace: true })
  }

  const forget = useCallback(() => {
    saveConnection(null)
    dispatch(api.util.resetApiState())
    dispatch(documentsSlice.actions.reset())
    dispatch(globalSlice.actions.setRequestTimeout(30))
    setConnection(null)
    setVerified(false)
    navigate('/connect', { replace: true })
  }, [dispatch, navigate])

  useEffect(() => {
    const listen = (event: StorageEvent) => {
      if (event.key === 'lumi.erased' && connection && event.newValue?.startsWith(connection.origin + '|')) forget()
    }
    window.addEventListener('storage', listen)
    return () => window.removeEventListener('storage', listen)
  }, [connection, forget])

  function erased() {
    if (!connection) return
    try {
      for (const name of Object.keys(localStorage)) {
        if (name.startsWith(`lumi.draft.${connection.origin}.`)) localStorage.removeItem(name)
      }
      localStorage.setItem('lumi.erased', `${connection.origin}|${Date.now()}`)
    } finally {
      forget()
    }
  }

  useEffect(() => {
    if (!connection) return
    if (session.isSuccess) setVerified(true)
    if (session.error && 'kind' in session.error && session.error.kind === 'token') {
      setReauth(true)
      forget()
    }
  }, [connection, forget, session.error, session.isSuccess])

  if (!connection) return <Routes>
    <Route path="/connect" element={<ConnectPage initialOrigin={origin} onConnect={connect} reauth={reauth} />} />
    <Route path="*" element={<Navigate to="/connect" replace />} />
  </Routes>

  if (!verified) return <AuthLayout>
    <section className={styles.session} aria-labelledby="session-heading">
      <h1 id="session-heading">Verifying session</h1>
      {session.error ? <>
        <Banner tone="error">{'message' in session.error ? session.error.message : 'Could not verify the connection.'}</Banner>
        <div className={styles.actions}>
          <Button disabled={session.isFetching} onClick={() => void session.refetch()}>Retry now</Button>
          <Button onClick={forget}>Forget this token</Button>
        </div>
      </> : <p role="status">Checking your saved connection with the local backend.</p>}
    </section>
  </AuthLayout>

  return <Suspense fallback={<main role="status">Loading workspace…</main>}><Routes>
    <Route element={<AppShell connection={connection} onForget={forget} />}>
      <Route path="/chat" element={<HomePage connection={connection} />} />
      <Route path="/ask" element={<AskPage connection={connection} />} />
      <Route path="/workflows" element={<WorkflowsPage connection={connection} />} />
      <Route path="/assistants" element={<AssistantsPage connection={connection} />} />
      <Route path="/runs" element={<RunsPage connection={connection} />} />
      <Route path="/memory" element={<MemoryPage connection={connection} />} />
      <Route path="/approvals" element={<ApprovalsPage connection={connection} />} />
      <Route path="/rules" element={<RulesPage connection={connection} />} />
      <Route path="/audit" element={<AuditPage connection={connection} />} />
      <Route path="/privacy" element={<PrivacyPage connection={connection} onErased={erased} />} />
      <Route path="/models" element={<ModelsPage connection={connection} />} />
      <Route path="/documents" element={<DocumentsPage connection={connection} />} />
      <Route path="/usage" element={<UsagePage connection={connection} />} />
      <Route path="/monitoring" element={<MonitoringPage connection={connection} />} />
      <Route path="/tasks" element={<RecordsPage key="task" kind="task" connection={connection} />} />
      <Route path="/notes" element={<RecordsPage key="note" kind="note" connection={connection} />} />
      <Route path="/calendar" element={<CalendarPage connection={connection} />} />
      <Route path="/jobs" element={<JobsPage connection={connection} />} />
      <Route path="/reminders" element={<RemindersPage connection={connection} />} />
      <Route path="/files" element={<FilesPage connection={connection} />} />
      <Route path="/trash" element={<TrashPage connection={connection} />} />
      <Route path="/settings" element={<SettingsPage connection={connection} connectedAt={connectedAt} onForget={forget} />} />
    </Route>
    <Route path="*" element={<Navigate to="/chat" replace />} />
  </Routes></Suspense>
}
