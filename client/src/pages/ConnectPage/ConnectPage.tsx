import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api, type ApiError } from '../../app/apiSlice'
import { connectionSchema, type Connection } from '../../app/connection'
import { AuthLayout } from '../../components/templates/AuthLayout/AuthLayout'
import { Button } from '../../components/atoms/Button/Button'
import { Icon } from '../../components/atoms/Icon/Icon'
import { Banner } from '../../components/molecules/Banner/Banner'
import { asset } from '../../utils/assets'
import styles from './ConnectPage.module.scss'

export function ConnectPage({ onConnect, initialOrigin, reauth }: { onConnect: (connection: Connection) => void; initialOrigin: string; reauth: boolean }) {
  const [origin, setOrigin] = useState(initialOrigin)
  const [token, setToken] = useState('')
  const [visible, setVisible] = useState(false)
  const [issues, setIssues] = useState<{ origin?: string; token?: string }>({})
  const [error, setError] = useState<ApiError>()
  const [connect, { isLoading }] = api.useConnectMutation()
  const active = useRef<ReturnType<typeof connect> | undefined>(undefined)
  useEffect(() => () => active.current?.abort(), [])
  const logo = asset('brand', 'logo-mark.svg')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(undefined)
    const parsed = connectionSchema.safeParse({ origin, token })
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors
      setIssues({ origin: fields.origin?.[0], token: fields.token?.[0] })
      return
    }
    setIssues({})
    const request = connect(parsed.data)
    active.current = request
    const result = await request
    if (active.current !== request) return
    active.current = undefined
    if (result.data) onConnect({ origin: parsed.data.origin, token: result.data.token })
    else if (result.error && 'kind' in result.error && result.error.kind !== 'cancelled') setError(result.error)
  }

  const tokenError = issues.token || (error?.kind === 'token' ? 'Token rejected by the backend' : undefined)
  const originError = issues.origin || (error?.kind === 'offline' || error?.kind === 'timeout' ? error.message : undefined)

  return <AuthLayout>
    <section className={styles.card} aria-labelledby="connect-title">
      <div className={styles.heading}>{logo && <img src={logo} alt="" />}<h1 id="connect-title">Connect to Lumi</h1></div>
      {reauth && !error && <Banner tone="warning">Your session expired or was rejected. Connect again.</Banner>}
      {!error && <p>Lumi runs on this computer. Enter where your backend is running and your local access token.</p>}
      {error && <Banner tone={error.kind === 'token' ? 'warning' : 'error'}>
        <strong>{error.kind === 'token' ? 'The token was rejected.' : error.kind === 'timeout' ? 'Connection timed out.' : error.kind === 'offline' ? `Nothing answered at ${origin}.` : 'Could not connect.'}</strong> {error.message}
      </Banner>}
      <form onSubmit={submit} noValidate>
        <fieldset disabled={isLoading}>
          <label htmlFor="backend">Backend address *</label>
          <input id="backend" required value={origin} onChange={(event) => { setOrigin(event.target.value); setIssues({ ...issues, origin: undefined }); setError(undefined) }} aria-invalid={!!originError} aria-describedby={issues.origin ? 'address-error' : undefined} />
          {issues.origin && <small id="address-error" className={styles.error}>{issues.origin}</small>}
          <label htmlFor="token">Access token *</label>
          <div className={styles.token}>
            <input id="token" required type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={token} aria-invalid={!!tokenError} aria-describedby="token-hint" onChange={(event) => { setToken(event.target.value); setIssues({ ...issues, token: undefined }); setError(undefined) }} />
            <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? 'Hide token' : 'Show token'}><Icon name="eye" />{visible ? 'Hide' : 'Show'}</button>
          </div>
          <small id="token-hint" className={tokenError ? styles.error : undefined}>{tokenError || 'Used to start a browser session. It is never put in the address bar or in logs.'}</small>
          <Button type="submit" primary className={styles.submit}>{isLoading ? <><span className={styles.spinner} aria-hidden="true" />Connecting…</> : <><Icon name="plug" />Connect</>}</Button>
        </fieldset>
      </form>
      {error?.kind === 'offline' && <div className={styles.steps}><strong>Try this</strong><ol><li>Start the backend from its folder</li><li>Check the port in its settings</li><li>Allow the frontend address in its CORS list</li></ol></div>}
    </section>
  </AuthLayout>
}
