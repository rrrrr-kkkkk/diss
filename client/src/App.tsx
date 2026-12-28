import { useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { api } from './app/apiSlice'
import { loadConnection, saveConnection, type Connection } from './app/connection'
import { globalSlice } from './app/globalSlice'
import { useAppDispatch, useAppSelector } from './app/store'
import { AppShell } from './components/organisms/AppShell/AppShell'
import { ConnectPage } from './pages/ConnectPage/ConnectPage'
import { AuthLayout } from './components/templates/AuthLayout/AuthLayout'
import { Button } from './components/atoms/Button/Button'
import { Banner } from './components/molecules/Banner/Banner'
import styles from './App.module.scss'
import { HomePage } from './pages/HomePage/HomePage'
import { SettingsPage } from './pages/SettingsPage/SettingsPage'

export function App() {
  const [connection, setConnection] = useState(loadConnection)
  const [verified, setVerified] = useState(false)
  const [reauth, setReauth] = useState(false)
  const [origin, setOrigin] = useState(() => connection?.origin ?? '127.0.0.1:8000')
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
    dispatch(globalSlice.actions.setRequestTimeout(30))
    setConnection(null)
    setVerified(false)
    navigate('/connect', { replace: true })
  }, [dispatch, navigate])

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

  return <Routes>
    <Route element={<AppShell connection={connection} onForget={forget} />}>
      <Route path="/chat" element={<HomePage connection={connection} />} />
      <Route path="/settings" element={<SettingsPage connection={connection} connectedAt={connectedAt} onForget={forget} />} />
    </Route>
    <Route path="*" element={<Navigate to="/chat" replace />} />
  </Routes>
}
