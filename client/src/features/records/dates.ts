import type { LocalRecord, RecordFields } from './recordsApi'

export function isOverdue(fields: Pick<RecordFields, 'due' | 'status'>, today: string | undefined) {
  return Boolean(today && fields.due && fields.due < today && fields.status === 'open')
}

export function dueLabel(due: string, today: string | undefined) {
  if (due === today) return 'Today'
  const tomorrow = today ? new Date(`${today}T00:00:00Z`) : null
  if (tomorrow) {
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
    if (due === tomorrow.toISOString().slice(0, 10)) return 'Tomorrow'
  }
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${due}T00:00:00Z`))
}

export function recordDate(record: LocalRecord, timezone: string) {
  const stamp = record.deleted_at ?? record.archived_at ?? record.updated_at
  const label = record.deleted_at ? 'Deleted' : record.archived_at ? 'Archived' : 'Edited'
  return `${label} ${new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: timezone }).format(new Date(stamp))}`
}
