import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../../../app/apiSlice'
import type { Connection } from '../../../app/connection'
import { globalSlice } from '../../../app/globalSlice'
import { useAppDispatch } from '../../../app/store'
import { asset } from '../../../utils/assets'
import { Icon } from '../../atoms/Icon/Icon'
import { Banner } from '../../molecules/Banner/Banner'
import styles from './AppShell.module.scss'

const groups = [
  [['Chat', 'message-square', '/chat']],
  [['Tasks', 'list-checks'], ['Notes', 'sticky-note'], ['Calendar', 'calendar'], ['Files', 'folder']],
  [['Documents', 'book-open']],
  [['Jobs', 'clock'], ['Runs', 'route'], ['Workflows', 'workflow'], ['Assistants', 'bot']],
  [['Approvals', 'shield-check'], ['Rules', 'sliders-horizontal'], ['Audit', 'scroll-text'], ['Memory', 'brain']],
  [['Usage & cost', 'coins'], ['Models', 'cpu'], ['Settings', 'settings', '/settings']],
]

export function AppShell({ connection, onForget }: { connection: Connection; onForget: () => void }) {
  const health = api.useHealthQuery(connection, { pollingInterval: 5000 })
  const settings = api.useSettingsQuery(connection)
  const dispatch = useAppDispatch()
  const timeout = settings.data?.find(({ key }) => key === 'request_timeout_seconds')?.active_value
  useEffect(() => { if (typeof timeout === 'number') dispatch(globalSlice.actions.setRequestTimeout(timeout)) }, [dispatch, timeout])
  const location = useLocation()
  const navigate = useNavigate()
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [showKeyHelp, setShowKeyHelp] = useState(false)
  const searchButton = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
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
  useEffect(() => { if (searchOpen) dialog.current?.showModal() }, [searchOpen])

  const profile = health.data?.profile.name
  const host = new URL(connection.origin).host
  const logo = asset('brand', 'logo-mark.svg')
  const tokenRejected = health.error && 'kind' in health.error && health.error.kind === 'token'
  const missingKey = health.data && !health.data.llm_key_configured
  const page = location.pathname === '/settings' ? 'Settings' : 'Chat'
  const cost = health.data ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(health.data.today_cost_usd) : null

  return <div className={styles.shell}>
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
        <button ref={searchButton} className={styles.search} onClick={() => setSearchOpen(true)}><Icon name="search" />Ask or search <kbd>Ctrl K</kbd></button>
        <div className={styles.statusGroup}>
          <span className={`${styles.status} ${health.isError ? (tokenRejected ? styles.warning : styles.error) : health.data ? styles.success : ''}`}>
            {health.isError ? tokenRejected ? 'Token rejected' : 'Backend not reachable' : !health.data ? 'Connecting…' : `Connected · ${host}`}
          </span>
          {cost && <span>{cost} today</span>}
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
        {health.data?.dry_run && <Banner tone="assist"><strong>Dry run is on.</strong> Actions are previewed before they change anything.</Banner>}
      </div>
      <main className={styles.content}><Outlet /></main>
    </div>
    <dialog ref={dialog} className={styles.dialog} onClose={() => { setSearchOpen(false); setSearch(''); searchButton.current?.focus() }} aria-label="Ask or search">
      <div className={styles.dialogHeader}><label htmlFor="navigation-search">Ask or search</label><button onClick={() => dialog.current?.close()}>Close</button></div>
      <input id="navigation-search" value={search} onChange={(event) => setSearch(event.target.value)} />
      {['Chat', 'Settings'].filter((item) => item.toLowerCase().includes(search.toLowerCase())).map((item) =>
        <button key={item} onClick={() => { navigate('/' + item.toLowerCase()); dialog.current?.close() }}>{item}</button>,
      )}
      {search && !['Chat', 'Settings'].some((item) => item.toLowerCase().includes(search.toLowerCase())) && <p>No matching pages</p>}
    </dialog>
  </div>
}
