import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { api, message, type SettingValue } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { globalSlice, type Theme } from '../../app/globalSlice'
import { useAppDispatch, useAppSelector } from '../../app/store'
import { Button } from '../../components/atoms/Button/Button'
import { Icon } from '../../components/atoms/Icon/Icon'
import { Banner } from '../../components/molecules/Banner/Banner'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { asset } from '../../utils/assets'
import { settingDefinition } from './validation'
import styles from './SettingsPage.module.scss'

const themes: Theme[] = ['light', 'dark', 'system']

export function SettingsPage({ connection, connectedAt, onForget }: { connection: Connection; connectedAt: number; onForget: () => void }) {
  const notify = useToast()
  const settings = api.useSettingsQuery(connection)
  const [update, updateState] = api.useUpdateSettingsMutation()
  const [chooseFolder, folderPicker] = api.useChooseFolderMutation()
  const [test, testState] = api.useTestConnectionMutation()
  const [lastConnected, setLastConnected] = useState(connectedAt)
  const [edits, setEdits] = useState<Record<string, string | boolean | null>>({})
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string }>()
  const { hash, key: locationKey } = useLocation()
  const hasSettings = Boolean(settings.data)
  useEffect(() => {
    if (!hash || !hasSettings) return
    const target = document.getElementById(hash.slice(1))
    const focusTarget = target?.matches(':disabled') ? target.closest('tr') : target
    focusTarget?.focus()
    focusTarget?.scrollIntoView({ block: 'nearest' })
  }, [hash, hasSettings, locationKey])
  const theme = useAppSelector((state) => state.global.theme)
  const dispatch = useAppDispatch()
  const errors: Record<string, string> = {}
  const values: Record<string, SettingValue | null> = {}
  for (const [key, value] of Object.entries(edits)) {
    const definition = settingDefinition(key)
    if (!definition) continue
    if (value === null) {
      values[key] = null
      continue
    }
    const parsed = definition.schema.safeParse(value)
    if (parsed.success) values[key] = parsed.data
    else errors[key] = 'error' in definition ? definition.error : parsed.error.issues[0].message
  }

  function change(key: string, value: string | boolean | null) {
    setEdits((current) => ({ ...current, [key]: value }))
    setFeedback(undefined)
  }

  async function save() {
    try {
      const fields = await update({ connection, values }).unwrap()
      setEdits({})
      setFeedback(undefined)
      notify({ text: fields.some((field) => field.pending) ? 'Settings saved. Pending changes apply after restart.' : 'Settings saved.' })
    } catch (error) {
      setFeedback({ tone: 'error', text: message(error, 'Could not save settings.') })
    }
  }

  async function browseFolder() {
    setFeedback(undefined)
    try {
      const { path } = await chooseFolder(connection).unwrap()
      if (path !== null) change('data_folder', path)
    } catch (error) {
      setFeedback({ tone: 'error', text: message(error, 'Could not open the folder chooser.') })
    }
  }

  async function testConnection() {
    try {
      await test(connection).unwrap()
      setLastConnected(Date.now())
      setFeedback({ tone: 'success', text: 'Connected to Lumi.' })
    } catch (error) {
      setFeedback({ tone: 'error', text: message(error, 'Connection test failed.') })
    }
  }

  const visibleFields = settings.data?.filter((field) => settingDefinition(field.key))
  const dirty = Object.keys(edits).length > 0

  return <section className={styles.page} aria-labelledby="settings-title">
    <div className={styles.grid}>
      <div className={styles.primaryColumn}>
    <div className={styles.heading}>
      <div><h1 id="settings-title">Settings</h1><p>Change what is safe while Lumi is running. Settings that need a restart say so.</p></div>
      <div className={styles.actions}>
        <Button disabled={!dirty || updateState.isLoading || folderPicker.isLoading} onClick={() => { setEdits({}); setFeedback(undefined) }}>Discard</Button>
        <Button primary disabled={!settings.data || !dirty || Object.keys(errors).length > 0 || updateState.isLoading || folderPicker.isLoading} onClick={() => void save()}><Icon name="check" />{updateState.isLoading ? 'Saving…' : 'Save changes'}</Button>
      </div>
    </div>
    {feedback && <Banner tone={feedback.tone}>{feedback.text}</Banner>}
      <div className={`${styles.card} ${styles.tableCard}`}>
        {settings.isLoading && <p className={styles.notice} role="status">Loading settings…</p>}
        {settings.isError && <p className={styles.notice} role="alert">{message(settings.error, 'Could not load settings.')} <Button onClick={() => void settings.refetch()}>Retry</Button></p>}
        {visibleFields && <table>
          <thead><tr><th>Setting</th><th>Value</th><th>Comes from</th><th>When it applies</th></tr></thead>
          <tbody>{visibleFields.map(({ key, value, source, pending, restart, active_value, default_value }) => {
            const definition = settingDefinition(key)
            const label = definition?.label ?? key
            const disabled = !definition || source === 'env' || source === 'cli' || updateState.isLoading || (key === 'data_folder' && folderPicker.isLoading)
            const selected = edits[key] === null ? default_value : edits[key] ?? value
            const current = typeof selected === 'boolean' ? selected : String(selected)
            const resetLabel = `Reset ${label} to default`
            const common = { id: key, disabled, 'aria-invalid': !!errors[key], 'aria-describedby': errors[key] ? `${key}-error` : undefined }
            return <tr key={key} tabIndex={-1}>
              <th scope="row"><label htmlFor={key}>{label}</label></th>
              <td>
                <div className={key === "data_folder" ? styles.folderField : undefined}>
                {typeof current === 'boolean' ? <input {...common} type="checkbox" checked={current} onChange={(event) => change(key, event.target.checked)} />
                  : definition && 'options' in definition ? <select {...common} value={current} onChange={(event) => change(key, event.target.value)}>{definition.options.map((option) => <option key={option} value={option}>{option.toUpperCase()}</option>)}</select>
                    : <input {...common} value={current} onChange={(event) => change(key, event.target.value)} />}
                {key === 'data_folder' && <Button className={styles.browse} disabled={disabled} onClick={() => void browseFolder()}>
                  <Icon name="folder-open" />{folderPicker.isLoading ? 'Choosing…' : 'Browse'}
                </Button>}
                </div>
                {key === 'trash_retention_days' && <small>Days before an item qualifies for permanent cleanup.</small>}
                {errors[key] && <small className={styles.error} id={`${key}-error`}>{errors[key]}</small>}
                {pending && <small>Active: {String(active_value)}</small>}
              </td>
              <td><span className={styles.source}>{source}</span></td>
              <td>
                <div className={styles.apply}>
                  <span className={restart ? styles.restart : styles.now}>{restart ? 'Needs restart' : 'Applies now'}</span>
                  <button type="button" className={styles.reset} aria-label={resetLabel} title={resetLabel}
                    disabled={disabled || (source === 'default' && !Object.hasOwn(edits, key)) || edits[key] === null}
                    onClick={() => change(key, null)}>
                    {asset('icons', 'rotate-ccw.svg') ? <Icon name="rotate-ccw" /> : 'Reset'}
                  </button>
                </div>
                {pending && <small>Restart pending</small>}
              </td>
            </tr>
          })}
          {!visibleFields.some(({ key }) => key === 'trash_retention_days') && <tr id="trash_retention_days" tabIndex={-1}>
            <th scope="row">Trash retention (days)</th>
            <td colSpan={3}>Restart the updated Lumi backend and reconnect to load this setting.</td>
          </tr>}
          </tbody>
        </table>}
      </div>
      </div>
      <aside className={styles.cards} aria-label="Connection and appearance">
        <div className={styles.card}>
          <h2>Connection</h2>
          <p>{new URL(connection.origin).host} · Connected at {new Date(lastConnected).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })}</p>
          <Button id="test-connection" className={styles.testConnection} disabled={testState.isLoading} onClick={() => void testConnection()}><Icon name="plug" />{testState.isLoading ? 'Testing…' : 'Test connection'}</Button>
          <button className={styles.forget} onClick={onForget}>Forget this token</button>
        </div>
        <div className={styles.card}>
          <h2 id="appearance" tabIndex={-1}>Appearance</h2>
          <div className={styles.themes} role="group" aria-label="Theme">
            {themes.map((option) => <button type="button" key={option} aria-pressed={theme === option} onClick={() => dispatch(globalSlice.actions.setTheme(option))}>{option[0].toUpperCase() + option.slice(1)}</button>)}
          </div>
        </div>
        <div className={styles.card}><h2 id="settings-precedence" tabIndex={-1}>Which value wins</h2><ol><li>Command line</li><li>Environment</li><li>Settings file</li><li>Built-in default</li></ol><p className={styles.precedenceNote}>As defined by your backend.</p></div>
      </aside>
    </div>
  </section>
}


