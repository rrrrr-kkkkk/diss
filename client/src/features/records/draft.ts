import { z } from 'zod'
import { fieldsSchema, recordSchema, type LocalRecord, type RecordFields } from './recordsApi'

export const emptyDraft: RecordFields = {
  title: '', body: '', project: '', priority: 'medium', status: 'open', due: null, pinned: false, details: {},
}

const draftSchema = fieldsSchema.extend({ title: z.string(), body: z.string(), project: z.string() })
const storedSchema = z.object({
  fields: draftSchema,
  base: recordSchema.nullable(),
  pending: z.object({
    operation_id: z.string().uuid(),
    fields: fieldsSchema,
    version: z.number().optional(),
  }).optional(),
})

export type Draft = z.infer<typeof storedSchema>

export function editable(record: LocalRecord | null): RecordFields {
  return record ? fieldsSchema.parse(record) : { ...emptyDraft }
}

export function readDraft(key: string, initial: LocalRecord | null): Draft {
  try {
    const saved = storedSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'))
    if (saved.success && (saved.data.base?.id ?? null) === (initial?.id ?? null)) return saved.data
  } catch {
    // A missing or invalid draft falls back to the last saved record.
  }
  return { base: initial, fields: editable(initial) }
}

export function writeDraft(key: string, draft: Draft | null) {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft))
    else localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

function changedLines(base: string[], edited: string[]) {
  let start = 0
  while (start < base.length && start < edited.length && base[start] === edited[start]) start += 1
  let baseEnd = base.length
  let editedEnd = edited.length
  while (baseEnd > start && editedEnd > start && base[baseEnd - 1] === edited[editedEnd - 1]) {
    baseEnd -= 1
    editedEnd -= 1
  }
  return { start, end: baseEnd, replacement: edited.slice(start, editedEnd) }
}

function combineBody(base: string, mine: string, theirs: string) {
  const lines = base.split('\n')
  const edits = [changedLines(lines, mine.split('\n')), changedLines(lines, theirs.split('\n'))]
    .sort((a, b) => a.start - b.start)
  const [first, second] = edits
  if (first.end > second.start || first.start === second.start) return `${mine}\n\n${theirs}`
  for (const edit of edits.reverse()) lines.splice(edit.start, edit.end - edit.start, ...edit.replacement)
  return lines.join('\n')
}

export function combineFields(base: RecordFields, mine: RecordFields, theirs: RecordFields): RecordFields {
  const combined = { ...mine }
  function merge<K extends keyof RecordFields>(key: K) {
    const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
    if (equal(mine[key], base[key])) combined[key] = theirs[key]
  }
  for (const key of Object.keys(base) as (keyof RecordFields)[]) merge(key)
  if (mine.body !== base.body && theirs.body !== base.body && mine.body !== theirs.body) {
    combined.body = combineBody(base.body, mine.body, theirs.body)
  }
  return combined
}
