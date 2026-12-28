import { createContext, startTransition, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { message } from '../../app/apiSlice'
import { connectionSchema, type Connection } from '../../app/connection'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { ReminderNotifications } from './ReminderNotifications'
import { workApi, workspaceSchema, type Upload, type UploadAction, type Workspace } from './workApi'

type Feed = {
  workspace?: Workspace
  status: 'connecting' | 'live' | 'disconnected'
  reconnect: () => void
  selectFile: (file: File, existing?: Upload) => Promise<void>
  controlFile: (upload: Upload, action: UploadAction) => Promise<void>
  hasFile: (id: string) => boolean
}
const WorkContext = createContext<Feed | null>(null)
const chunkSize = 256 * 1024

async function readFeed(connection: Connection, signal: AbortSignal, onValue: (workspace: Workspace) => void) {
  const safe = connectionSchema.parse(connection)
  const stream = new AbortController()
  let deadline = window.setTimeout(() => stream.abort(), 12000)
  const refreshDeadline = () => {
    window.clearTimeout(deadline)
    deadline = window.setTimeout(() => stream.abort(), 12000)
  }
  try {
    const response = await fetch(safe.origin + '/api/v1/work/events', {
      headers: { Authorization: 'Bearer ' + safe.token, Accept: 'text/event-stream' },
      signal: AbortSignal.any([signal, stream.signal]), cache: 'no-store', redirect: 'error', credentials: 'omit',
    })
    if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      throw new Error('Could not connect to live updates.')
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read()
        if (done) throw new Error('The live connection ended.')
        refreshDeadline()
        buffer += value
        if (buffer.length > 4 * 1024 * 1024) throw new Error('A live update was too large.')
        let separator = buffer.indexOf('\n\n')
        while (separator >= 0) {
          const event = buffer.slice(0, separator)
          buffer = buffer.slice(separator + 2)
          if (event === 'event: reconnect') return
          const data = event.split('\n').find((line) => line.startsWith('data: '))
          if (data) onValue(workspaceSchema.parse(JSON.parse(data.slice(6))))
          separator = buffer.indexOf('\n\n')
        }
      }
    } finally {
      void reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  } finally {
    window.clearTimeout(deadline)
  }
}

function encodeChunk(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read the selected file.'))
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1])
    reader.readAsDataURL(blob)
  })
}

export function WorkFeedProvider({ connection, children }: { connection: Connection; children: ReactNode }) {
  const [workspace, setWorkspace] = useState<Workspace>()
  const [status, setStatus] = useState<Feed['status']>('connecting')
  const [generation, setGeneration] = useState(0)
  const files = useRef(new Map<string, { file: File; paused: boolean; running: boolean; resume?: Upload }>())
  const starts = useRef(new Map<string, string>())
  const alive = useRef(true)
  const notify = useToast()
  const [startUpload] = workApi.useStartUploadMutation()
  const [uploadChunk] = workApi.useUploadChunkMutation()
  const [changeUpload] = workApi.useControlUploadMutation()

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    let timer: number | undefined
    async function connect() {
      try {
        await readFeed(connection, abort.signal, (next) => {
          setStatus('live')
          startTransition(() => setWorkspace(next))
        })
        if (!abort.signal.aborted) timer = window.setTimeout(() => void connect(), 250)
      } catch {
        if (!abort.signal.aborted) {
          setStatus('disconnected')
          timer = window.setTimeout(() => void connect(), 1500)
        }
      }
    }
    void connect()
    return () => {
      abort.abort()
      window.clearTimeout(timer)
    }
  }, [connection, generation])

  async function pump(row: Upload) {
    const entry = files.current.get(row.id)
    if (!entry) return
    if (entry.running) {
      entry.resume = row
      return
    }
    entry.running = true
    let offset = row.offset
    try {
      while (alive.current && !entry.paused && offset < row.size) {
        const data = await encodeChunk(entry.file.slice(offset, offset + chunkSize))
        if (entry.paused || !alive.current) return
        const updated = await uploadChunk({ connection, id: row.id, offset, data }).unwrap()
        offset = updated.offset
      }
      if (!entry.paused && alive.current) {
        await changeUpload({ connection, id: row.id, action: 'import' }).unwrap()
        files.current.delete(row.id)
      }
    } catch (error) {
      if (!entry.paused && !entry.resume && alive.current) {
        entry.paused = true
        notify({ tone: 'error', text: message(error, 'Upload interrupted. Resume to send the remaining bytes.') })
      }
    } finally {
      entry.running = false
      const next = entry.resume
      entry.resume = undefined
      if (next && !entry.paused && alive.current) void pump(next)
    }
  }

  async function selectFile(file: File, existing?: Upload) {
    try {
      if (!file.size || file.size > 8 * 1024 * 1024) throw new Error('Choose a text file between 1 byte and 8 MB.')
      if (!/\.(txt|md|csv|json|log)$/i.test(file.name)) throw new Error('Choose a UTF-8 text file such as TXT, Markdown, CSV, JSON or LOG.')
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))]
        .map((byte) => byte.toString(16).padStart(2, '0')).join('')
      const resumable = existing ?? workspace?.uploads.find((item) => item.name === file.name && item.digest === digest
        && item.size === file.size && (item.state === 'uploading' || item.state === 'paused'))
      if (resumable && (resumable.name !== file.name || resumable.digest !== digest || resumable.size !== file.size)) {
        throw new Error('Choose the original file to resume this upload.')
      }
      const fingerprint = file.name + ':' + digest
      const operation_id = starts.current.get(fingerprint) ?? crypto.randomUUID()
      starts.current.set(fingerprint, operation_id)
      let row = resumable ?? await startUpload({ connection, operation_id, name: file.name, size: file.size, digest }).unwrap()
      starts.current.delete(fingerprint)
      if (files.current.get(row.id)?.running) return
      if (row.state === 'paused') row = await changeUpload({ connection, id: row.id, action: 'resume' }).unwrap()
      files.current.set(row.id, { file, paused: false, running: false })
      void pump(row)
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not prepare the upload.') })
    }
  }

  async function controlFile(upload: Upload, action: UploadAction) {
    const entry = files.current.get(upload.id)
    if (entry && (action === 'pause' || action === 'cancel')) entry.paused = true
    try {
      const row = await changeUpload({ connection, id: upload.id, action }).unwrap()
      if (action === 'cancel') files.current.delete(upload.id)
      if (entry && action === 'resume') {
        entry.paused = false
        void pump(row)
      }
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not change the upload.') })
    }
  }

  const reconnect = () => { setStatus('connecting'); setGeneration((previous) => previous + 1) }
  return <WorkContext.Provider value={{ workspace, status, reconnect, selectFile, controlFile, hasFile: (id) => files.current.has(id) }}>
    <ReminderNotifications key={connection.origin} connection={connection} workspace={workspace}>{children}</ReminderNotifications>
  </WorkContext.Provider>
}

export function useWorkFeed() {
  const feed = useContext(WorkContext)
  if (!feed) throw new Error('The work feed needs a connected workspace.')
  return feed
}
