import { Suspense, useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../../../app/apiSlice'
import type { Connection } from '../../../app/connection'
import { globalSlice } from '../../../app/globalSlice'
import { useAppDispatch } from '../../../app/store'
import { settingsCatalog } from '../../../pages/SettingsPage/validation'
import { asset } from '../../../utils/assets'
import { Icon } from '../../atoms/Icon/Icon'
import { Banner } from '../../molecules/Banner/Banner'
import { CommandPalette, type Command } from '../CommandPalette/CommandPalette'
import { ToastHost } from '../ToastHost/ToastHost'
import { WorkFeedProvider } from '../../../features/work/WorkFeed'
import { PendingReviewsButton } from '../../../features/work/ReminderNotifications'
import { safetyApi } from '../../../features/safety/safetyApi'
import styles from './AppShell.module.scss'

const groups = [
  [['Ask', 'message-square', '/ask'], ['Chat', 'message-square', '/chat']],
  [['Tasks', 'list-checks', '/tasks'], ['Notes', 'sticky-note', '/notes'], ['Trash', 'trash-2', '/trash'], ['Calendar', 'calendar', '/calendar'], ['Files', 'folder', '/files']],
  [['Documents', 'book-open', '/documents']],
  [['Jobs', 'clock', '/jobs'], ['Reminders', 'bell-ring', '/reminders'], ['Runs', 'route', '/runs'], ['Workflows', 'workflow', '/workflows'], ['Assistants', 'bot', '/assistants']],
  [['Approvals', 'shield-check', '/approvals'], ['Rules', 'sliders-horizontal', '/rules'], ['Audit', 'scroll-text', '/audit'],
    ['Privacy & data', 'lock', '/privacy'], ['Memory', 'brain', '/memory']],
  [['Usage & cost', 'coins', '/usage'], ['Monitoring', 'activity', '/monitoring'], ['Models', 'cpu', '/models'], ['Settings', 'settings', '/settings']],
]

const settingKeywords: Record<string, string> = {
  request_timeout_seconds: 'timeout request duration',
  log_level: 'logs logging debug info warning error',
  daily_briefing_time: 'daily briefing schedule time',
  max_parallel_jobs: 'concurrency background jobs',
  api_port: 'backend server port address',
  data_folder: 'browse path directory storage location',
  trash_retention_days: 'deleted records cleanup expiry retention',
}

const searchItems = [
  ...groups.flatMap((group) => group.map(([label, icon, target]) => ({
    label, icon, target, description: target ? 'Open page' : 'Coming later', keywords: '',
  }))),
  ...Object.entries(settingsCatalog).map(([key, { label }]) => ({
    label, target: `/settings#${key}`, icon: key === 'data_folder' ? 'folder-open' : 'settings',
    description: 'Go to this setting', keywords: settingKeywords[key],
  })),
  { label: 'Test connection', target: '/settings#test-connection', icon: 'plug', description: 'Check the local backend connection', keywords: 'server status' },
  { label: 'Appearance', target: '/settings#appearance', icon: 'sliders-horizontal', description: 'Open appearance settings', keywords: 'theme' },
  { label: 'Which value wins', target: '/settings#settings-precedence', icon: 'info', description: 'View settings precedence', keywords: 'source env file' },
]

export function AppShell({ connection, onForget }: { connection: Connection; onForget: () => void }) {
  const health = api.useHealthQuery(connection, { pollingInterval: 5000 })
  const approvals = safetyApi.useApprovalsQuery(connection, { pollingInterval: 12000 })
  const pendingApprovals = approvals.data?.filter(({ status }) => status === 'pending' || status === 'approved').length ?? 0
  const settings = api.useSettingsQuery(connection)
  const dispatch = useAppDispatch()
  const timeout = settings.data?.find(({ key }) => key === 'request_timeout_seconds')?.active_value
  useEffect(() => { if (typeof timeout === 'number') dispatch(globalSlice.actions.setRequestTimeout(timeout)) }, [dispatch, timeout])
  const location = useLocation()
  const navigate = useNavigate()
  const [searchOpen, setSearchOpen] = useState(false)
  const [showKeyHelp, setShowKeyHelp] = useState(false)
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  const commands: Command[] = [
    ...searchItems.map(({ target, ...item }) => ({
      ...item, run: target ? () => navigate(target) : undefined,
    })),
    ...(['light', 'dark', 'system'] as const).map((theme) => ({
      label: `${theme[0].toUpperCase()}${theme.slice(1)} theme`,
      icon: 'sliders-horizontal',
      description: 'Appearance',
      run: () => dispatch(globalSlice.actions.setTheme(theme)),
    })),
  ]

  const profile = health.data?.profile.name
  const host = new URL(connection.origin).host
  const logo = asset('brand', 'logo-mark.svg')
  const tokenRejected = health.error && 'kind' in health.error && health.error.kind === 'token'
  const missingKey = health.data && !health.data.llm_key_configured
  const page = groups.flat().find(([, , path]) => path === location.pathname)?.[0] ?? 'Chat'
  const cost = health.data ? new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 12,
  }).format(health.data.today_cost_usd) : null

  return <ToastHost><WorkFeedProvider connection={connection}><div className={styles.shell}>
    <a className={styles.skip} href="#main-content">Skip to content</a>
    <aside className={styles.sidebar}>
      <NavLink className={styles.brand} to="/chat">{logo && <img src={logo} alt="" />}Lumi</NavLink>
      <nav aria-label="Main navigation">
        {groups.map((group) => <ul key={group[0][0]}>{group.map(([label, icon, path]) => <li key={label}>
          {path ? <NavLink to={path} className={({ isActive }) => isActive ? styles.active : undefined}><Icon name={icon} />{label}</NavLink>
            : <span aria-disabled="true"><Icon name={icon} />{label}</span>}
        </li>)}</ul>)}
      </nav>
      {profile && <div className={styles.profile}>
        <span aria-hidden="true" className={styles.avatar}>{profile.split(/\s+/).slice(0, 2).map((word) => word[0]).join('')}</span>
        <div><strong>{profile}</strong><small>Local profile</small></div>
      </div>}
    </aside>
    <div className={styles.main}>
      <header className={styles.top}>
        <strong>{page}</strong>
        <button className={styles.search} onClick={() => setSearchOpen(true)}><Icon name="search" />Ask or search <kbd>Ctrl K</kbd></button>
        <div className={styles.statusGroup}>
          <PendingReviewsButton />
          {pendingApprovals > 0 && <NavLink className={styles.cost} to="/approvals">{pendingApprovals} approvals</NavLink>}
          <span className={`${styles.status} ${health.isError ? (tokenRejected ? styles.warning : styles.error) : health.data ? styles.success : ''}`}>
            {health.isError ? tokenRejected ? 'Token rejected' : 'Backend not reachable' : !health.data ? 'Connecting…' : `Connected · ${host}`}
          </span>
          {cost && <NavLink className={styles.cost} to="/usage" title="Open usage and cost details">{cost} today</NavLink>}
        </div>
      </header>
      <div className={styles.banners}>
        {health.isError ? tokenRejected
          ? <Banner tone="warning" action={<button onClick={onForget}>Connect again</button>}><strong>Session expired or rejected.</strong> Connect again.</Banner>
          : <Banner tone="error" action={<button onClick={() => void health.refetch()}>Retry now</button>}><strong>Backend not reachable.</strong> Retrying every 5 s.</Banner>
          : missingKey && <Banner tone="warning" action={<button aria-expanded={showKeyHelp} onClick={() => setShowKeyHelp(!showKeyHelp)}>How to fix</button>}>
            <strong>The LLM key is missing.</strong> Add your key to the backend environment file and restart Lumi.
            {showKeyHelp && <span className={styles.help}>Set OPENAI_API_KEY or ANTHROPIC_API_KEY in the project’s .env file.</span>}
          </Banner>}
        {health.data?.dry_run && <Banner tone="assist" action={<Link to="/approvals">Dry-run controls</Link>}><strong>Dry run is on.</strong> Assistant writes show a preview.</Banner>}
      </div>
      <main id="main-content" tabIndex={-1} className={styles.content}>
        <Suspense fallback={<p className={styles.loading} role="status">Loading page…</p>}><Outlet /></Suspense>
      </main>
    </div>
    {searchOpen && <CommandPalette commands={commands} onClose={() => setSearchOpen(false)} />}
  </div></WorkFeedProvider></ToastHost>
}
