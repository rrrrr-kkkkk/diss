import styles from './Pagination.module.scss'

export function Pagination({ label, total, offset, limit, busy, onPage }: {
  label: string; total: number; offset: number; limit: number; busy: boolean; onPage: (offset: number) => void
}) {
  if (!total) return null
  const current = Math.floor(offset / limit) + 1
  const pages = Math.ceil(total / limit)
  const atStart = busy || current === 1
  const atEnd = busy || current >= pages
  return <nav className={styles.pages} aria-label={label} aria-busy={busy}>
    <span role="status">Page {current} of {pages} · {offset + 1}–{Math.min(total, offset + limit)} of {total}</span>
    {pages > 1 && <div className={styles.buttons}>
      <button type="button" aria-disabled={atStart} onClick={() => { if (!atStart) onPage(0) }}>First</button>
      <button type="button" aria-disabled={atStart} onClick={() => { if (!atStart) onPage(Math.max(0, offset - limit)) }}>Previous</button>
      <button type="button" aria-disabled={atEnd} onClick={() => { if (!atEnd) onPage(offset + limit) }}>Next</button>
      <button type="button" aria-disabled={atEnd} onClick={() => { if (!atEnd) onPage((pages - 1) * limit) }}>Last</button>
    </div>}
  </nav>
}
