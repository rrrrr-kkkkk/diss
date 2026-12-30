import { useState } from 'react'
import type { Connection } from '../../app/connection'
import styles from '../../features/safety/Safety.module.scss'
import { automation, errorMessage } from './automationApi'

export function OutsideTools({ connection }: { connection: Connection }) {
  const servers = automation.useMcpServersQuery(connection)
  const [discover, discovery] = automation.useDiscoverMcpMutation()
  const [call, invocation] = automation.useCallMcpMutation()
  const [server, setServer] = useState('')
  const [tool, setTool] = useState('')
  const [input, setInput] = useState('{}')
  const [error, setError] = useState('')
  const selected = discovery.data?.find((item) => item.name === tool)
  const busy = discovery.isLoading || invocation.isLoading

  async function invoke() {
    setError('')
    let args: unknown
    try {
      args = JSON.parse(input)
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error()
    } catch {
      setError('Enter a JSON object for the tool arguments.')
      return
    }
    await call({ connection, id: server, name: tool, arguments: args as Record<string, unknown> })
  }

  return <section className={styles.card}>
    <h2>Outside tools (MCP)</h2>
    {servers.error && <p role="alert">{errorMessage(servers.error)}</p>}
    {servers.data?.length === 0 && <p>No MCP servers configured. Set LUMI_MCP_SERVERS on the backend to add an approved local server.</p>}
    {!!servers.data?.length && <>
      <label>MCP server<select value={server} disabled={busy} onChange={(event) => {
        setServer(event.target.value)
        setTool('')
        discovery.reset()
        invocation.reset()
      }}><option value="">Select a server</option>{servers.data.map((item) =>
        <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <button disabled={busy || !server} onClick={() => void discover({ connection, id: server })}>Discover allowed tools</button>
      {discovery.data && <label>Tool<select value={tool} disabled={busy} onChange={(event) => { setTool(event.target.value); invocation.reset() }}>
        <option value="">Select a tool</option>{discovery.data.map((item) =>
          <option key={item.name} value={item.name}>{item.name}</option>)}
      </select></label>}
      {selected && <form className={styles.stack} onSubmit={(event) => { event.preventDefault(); void invoke() }}>
        <p>{selected.description}</p>
        <p>Permission: manual approval. General assistant rules apply.</p>
        <details><summary>Argument schema</summary><pre style={{ overflow: 'auto' }}>{JSON.stringify(selected.input_schema, null, 2)}</pre></details>
        <label>Tool arguments<textarea maxLength={8000} rows={4} value={input} disabled={busy} onChange={(event) => setInput(event.target.value)} /></label>
        <button disabled={busy} className={styles.primary}>Approve and call tool</button>
      </form>}
      {(error || discovery.error || invocation.error) && <p role="alert">{error || errorMessage(discovery.error ?? invocation.error)}</p>}
      {invocation.data && <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(invocation.data.result, null, 2)}</pre>}
    </>}
  </section>
}
