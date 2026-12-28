import { useEffect, useRef, useState, type FormEvent } from 'react'
import { skipToken } from '@reduxjs/toolkit/query'
import { Link } from 'react-router-dom'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { Icon } from '../../components/atoms/Icon/Icon'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { serviceApi, type Folder } from '../../features/m3/serviceApi'
import styles from '../ServicePages.module.scss'

const pageSize = 100
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
const shortDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' })
function fileSize(bytes: number | null) {
  if (bytes === null) return '—'
  return bytes < 1024 ? bytes + ' B' : bytes < 1024 ** 2 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1024 ** 2).toFixed(1) + ' MB'
}

export function FilesPage({ connection }: { connection: Connection }) {
  const folders = serviceApi.useFoldersQuery(connection, { refetchOnMountOrArgChange: true })
  const [selection, setSelection] = useState<{ id: string; path: string; offset: number }>()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Folder>()
  const [revoke, revoking] = serviceApi.useRevokeFolderMutation()
  const notify = useToast()
  const list = folders.currentData ?? []
  const active = list.find((folder) => folder.id === selection?.id) ?? list[0]
  const location = selection?.id === active?.id ? selection : undefined
  const path = location?.path ?? ''
  const offset = location?.offset ?? 0
  const listing = serviceApi.useFolderEntriesQuery(active ? { connection, id: active.id, path, offset } : skipToken, { refetchOnMountOrArgChange: true })
  const entries = listing.currentData
  const blocked = listing.error && 'status' in listing.error && listing.error.status === 403
  const parts = path ? path.split('/') : []
  function navigate(id: string, nextPath = '', nextOffset = 0) {
    setSelection({ id, path: nextPath, offset: nextOffset })
  }
  async function remove(folder: Folder) {
    try {
      await revoke({ connection, id: folder.id }).unwrap()
      setRemoving(undefined)
      notify({ text: 'Folder access removed.' })
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not remove folder access.') })
    }
  }

  return <section className={styles.page} aria-labelledby="files-title">
    <header className={styles.header}>
      <div><h1 id="files-title">Files</h1><p>Choose a local folder to browse its files and subfolders.</p></div>
      <Link to="/reminders#uploads-title">Open uploads</Link>
    </header>
    <div className={styles.filesLayout}>
      <section className={styles.card} aria-labelledby="allowed-title">
        <div className={styles.cardHeading}><h2 id="allowed-title">Folders Lumi may use</h2>
          <button className={list.length ? styles.addFolder : styles.primary} onClick={() => setAdding(true)}><span aria-hidden="true">+</span> Add folder</button>
        </div>
        {folders.isError ? <div role="alert" className={styles.error}>{message(folders.error, 'Could not load allowed folders.')} <button onClick={() => void folders.refetch()}>Retry</button></div>
          : folders.isLoading ? <p role="status">Loading folders…</p>
          : !list.length && <p>No folders allowed yet. Add one to browse it here.</p>}
        <div className={styles.grants}>
          {list.map((folder) => <div key={folder.id} className={styles.grant} data-active={active?.id === folder.id}>
            <button className={styles.grantSelect} aria-pressed={active?.id === folder.id} onClick={() => navigate(folder.id)}>
              <Icon name="folder" /><span><strong>{folder.label}</strong><small title={folder.path}>{folder.path}</small></span>
            </button>
            <div className={styles.grantMeta}>
              <span>{folder.mode === 'read' ? 'Read only' : 'Read and write'} · added {shortDate.format(new Date(folder.created_at))}</span>
              <button className={styles.dangerQuiet} aria-label={'Remove ' + folder.label} onClick={() => setRemoving(folder)}>Remove</button>
            </div>
          </div>)}
        </div>
        {!!list.length && <p className={styles.folderBoundary}>Locations outside these folders are blocked.</p>}
      </section>
      <section className={styles.surface} aria-labelledby="browser-title">
        <div className={styles.browserHeader}>
          <h2 id="browser-title" className={active ? styles.srOnly : undefined}>Folder browser</h2>
          {active && <nav aria-label="Folder path" className={styles.breadcrumb}>
            <button onClick={() => navigate(active.id)} aria-current={!parts.length ? 'location' : undefined} title={active.path}><span className={styles.breadcrumbFull}>{active.path}</span><span className={styles.breadcrumbShort}>{active.label}</span></button>
            {parts.map((part, index) => <span key={index}>
              <span aria-hidden="true">›</span><button aria-current={index === parts.length - 1 ? 'location' : undefined} onClick={() => navigate(active.id, parts.slice(0, index + 1).join('/'))}>{part}</button>
            </span>)}
          </nav>}
          {active && !listing.isError && <span className={styles.allowed}>Allowed</span>}
        </div>
        {active ? <>
          {listing.isError ? <div className={blocked ? styles.blocked : styles.errorPanel} role="alert">
            <div><strong>{blocked ? 'Folder access blocked' : 'Could not browse this folder.'}</strong>
              <p>{message(listing.error, 'Check the local backend and retry.')}</p></div>
            <div className={styles.actions}>
              {blocked && <button onClick={() => setAdding(true)}>Choose another folder</button>}
              {blocked && path ? <button onClick={() => navigate(active.id)}>Back to allowed folder</button>
                : <button onClick={() => void (blocked ? folders.refetch() : listing.refetch())}>{blocked ? 'Refresh allowed folders' : 'Retry'}</button>}
            </div>
          </div>
            : !entries ? <div className={styles.notice} role="status">Loading files…</div>
            : !entries.total ? <div className={styles.notice}>This folder is empty.</div>
            : <div className={styles.scroll} tabIndex={0} aria-label="Folder contents" aria-busy={listing.isFetching}>
              <table className={styles.table}><thead><tr><th scope="col">Name</th><th scope="col">Size</th><th scope="col">Modified</th></tr></thead>
                <tbody>{entries.entries.map((entry) => <tr key={entry.name}><td>
                  {entry.kind === 'folder' ? <button className={styles.fileName} onClick={() => navigate(active.id, [...parts, entry.name].join('/'))}><Icon name="folder" /> {entry.name}</button>
                    : <span className={styles.fileName}><Icon name="file-text" /> {entry.name}</span>}
                </td><td>{fileSize(entry.size)}</td><td>{dateTime.format(new Date(entry.modified_at))}</td></tr>)}</tbody>
              </table>
            </div>}
          {entries && entries.total > pageSize && <div className={styles.toolbar}>
            <span>{offset + 1}–{Math.min(offset + pageSize, entries.total)} of {entries.total}</span>
            <div className={styles.actions}><button disabled={offset === 0} onClick={() => navigate(active.id, path, offset - pageSize)}>Previous</button>
              <button disabled={offset + pageSize >= entries.total} onClick={() => navigate(active.id, path, offset + pageSize)}>Next</button></div>
          </div>}
        </> : <div className={styles.empty}><Icon name="folder" /><h3>Select an allowed folder</h3><p>Use Add folder to choose where Lumi can browse.</p></div>}
      </section>
    </div>
    {adding && <FolderDialog connection={connection} onClose={() => setAdding(false)} onAdded={(folder) => { navigate(folder.id); setAdding(false) }} />}
    {removing && <ConfirmRemove folder={removing} busy={revoking.isLoading} onClose={() => setRemoving(undefined)} onRemove={() => void remove(removing)} />}
  </section>
}

function FolderDialog({ connection, onClose, onAdded }: { connection: Connection; onClose: () => void; onAdded: (folder: Folder) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [path, setPath] = useState('')
  const [manual, setManual] = useState(false)
  const [mode, setMode] = useState<Folder['mode']>('read')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState<{ key: string; id: string }>()
  const [choose, picker] = api.useChooseWorkspaceFolderMutation()
  const [allow, saving] = serviceApi.useAllowFolderMutation()
  const notify = useToast()
  useEffect(() => { dialog.current?.showModal() }, [])
  async function browse() {
    setError('')
    try {
      const result = await choose(connection).unwrap()
      if (result.path) setPath(result.path)
    } catch (error) {
      setManual(true)
      setError(message(error, 'Could not open the folder picker.'))
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    const key = JSON.stringify([path.trim(), mode])
    const id = retry?.key === key ? retry.id : crypto.randomUUID()
    setRetry({ key, id })
    try {
      const folder = await allow({ connection, path: path.trim(), mode, operation_id: id }).unwrap()
      notify({ text: 'Folder access added.' })
      onAdded(folder)
    } catch (error) {
      setError(message(error, 'Could not allow this folder.'))
    }
  }
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="folder-dialog-title" onCancel={(event) => { event.preventDefault(); onClose() }}>
    <form className={styles.form} onSubmit={(event) => void submit(event)}>
      <div className={styles.dialogHeader}><h2 id="folder-dialog-title">Add allowed folder</h2>
        <button type="button" className={styles.iconButton} aria-label="Close" onClick={onClose}><span aria-hidden="true">×</span></button>
      </div>
      <div className={styles.chooseFolder}>
        <p>Select the folder you want to browse. Files and subfolders stay in their original location.</p>
        <div className={styles.actions}>
          <button type="button" className={styles.primary} disabled={picker.isLoading || saving.isLoading} onClick={() => void browse()}>
            {picker.isLoading ? 'Choosing…' : 'Browse for folder'}
          </button>
          <button type="button" aria-expanded={manual} onClick={() => setManual((open) => !open)}>Enter path manually</button>
        </div>
        {manual ? <label>Local folder path<input aria-label="Local folder path" maxLength={1000} value={path} onChange={(event) => setPath(event.target.value)} /></label>
          : <output className={styles.selectedFolder} aria-live="polite">{path || 'No folder selected'}</output>}
      </div>
      <label>Access mode<select aria-label="Access mode" value={mode} onChange={(event) => setMode(event.target.value as Folder['mode'])}>
        <option value="read">Read only</option><option value="read_write">Read and write</option>
      </select>
        <small className={styles.accessHint}>{mode === 'read' ? 'Lumi can list files and open subfolders in the browser.' : 'This saves permission for future write features. The current browser lists files and folders.'}</small>
      </label>
      {error && <p role="alert" className={styles.errorPanel}>{error}</p>}
      <div className={styles.footer}><button type="button" onClick={onClose}>Cancel</button>
        <button className={styles.primary} disabled={saving.isLoading || picker.isLoading || !path.trim()}>Allow folder</button></div>
    </form>
  </dialog>
}

function ConfirmRemove({ folder, busy, onClose, onRemove }: { folder: Folder; busy: boolean; onClose: () => void; onRemove: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="remove-folder-title" onCancel={(event) => { event.preventDefault(); onClose() }}>
    <section className={styles.form}><h2 id="remove-folder-title">Remove folder access?</h2>
      <p>Lumi will lose access to <strong>{folder.label}</strong>. Your files stay on disk.</p>
      <div className={styles.footer}><button onClick={onClose}>Cancel</button><button className={styles.danger} disabled={busy} onClick={onRemove}>Remove access</button></div>
    </section>
  </dialog>
}
