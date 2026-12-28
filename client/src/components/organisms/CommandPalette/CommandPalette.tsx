import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Icon } from '../../atoms/Icon/Icon'
import styles from './CommandPalette.module.scss'

export interface Command {
  label: string
  description: string
  icon: string
  keywords?: string
  run?: () => void
}

function normalize(value: string) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export function searchCommands(commands: Command[], query: string) {
  const search = normalize(query)
  if (!search) return commands.filter((command) => command.run)

  const words = search.split(' ')
  return commands.flatMap((command) => {
    const label = normalize(command.label)
    const text = normalize(`${command.label} ${command.description} ${command.keywords ?? ''}`)
    if (!words.every((word) => text.includes(word))) return []
    const rank = label === search ? 0 : label.startsWith(search) ? 1 : label.includes(search) ? 2 : 3
    return [{ command, rank }]
  }).sort((a, b) => a.rank - b.rank).map(({ command }) => command)
}

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const results = searchCommands(commands, query)
  const activeResults = results.filter((command) => command.run)
  const selected = Math.min(index, activeResults.length - 1)
  const active = activeResults[selected]
  const activeId = active ? `${id}-option-${results.indexOf(active)}` : undefined

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    input.current?.focus()
    return () => { if (element?.open) element.close() }
  }, [])

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, query])

  function close() {
    dialog.current?.close()
    onClose()
  }

  function execute(command: Command) {
    if (!command.run) return
    close()
    command.run()
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setIndex(Math.max(0, Math.min(selected + step, activeResults.length - 1)))
    } else if (event.key === 'Enter' && active) {
      event.preventDefault()
      execute(active)
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={`${id}-title`}
    onCancel={(event) => { event.preventDefault(); close() }}>
    <header className={styles.header}>
      <h2 id={`${id}-title`}>Ask or search</h2>
      <button type="button" onClick={close} aria-label="Close command palette"><Icon name="x" />Esc</button>
    </header>
    <div className={styles.search}>
      <Icon name="search" />
      <input ref={input} role="combobox" aria-label="Search commands" aria-autocomplete="list"
        aria-expanded="true" aria-controls={`${id}-results`} aria-activedescendant={activeId}
        placeholder="Search pages, settings and commands…" value={query}
        onChange={(event) => { setQuery(event.target.value); setIndex(0) }} onKeyDown={handleKey} />
    </div>
    <div className={styles.results} id={`${id}-results`} role="listbox" aria-label="Search results">
      {results.map((command, resultIndex) => <button type="button" role="option" key={command.label}
        id={`${id}-option-${resultIndex}`} tabIndex={-1} disabled={!command.run} aria-selected={command === active}
        onMouseEnter={() => { if (command.run) setIndex(activeResults.indexOf(command)) }}
        onClick={() => execute(command)}>
        <Icon name={command.icon} />
        <span><strong>{command.label}</strong><small>{command.description}</small></span>
      </button>)}
    </div>
    {results.length === 0 && <p className={styles.empty} role="status">No commands match your search.</p>}
    <footer className={styles.footer}><span>↑ ↓ Navigate</span><span>Enter Select</span><span>Esc Close</span></footer>
  </dialog>
}
