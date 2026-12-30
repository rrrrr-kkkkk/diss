import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'

const kind = z.enum(['task', 'note', 'event', 'conversation', 'message', 'workflow', 'memory'])
export const fieldsSchema = z.object({
  title: z.string().trim().min(1, 'Enter a title.').max(240),
  body: z.string().max(50_000),
  project: z.string().trim().max(80),
  status: z.enum(['open', 'done']),
  priority: z.enum(['low', 'medium', 'high']),
  due: z.string().date().nullable(),
  pinned: z.boolean(),
  details: z.record(z.string(), z.unknown()),
})
export const recordSchema = fieldsSchema.extend({
  id: z.string().uuid(),
  kind,
  parent_id: z.string().uuid().nullable(),
  version: z.number().int().positive(),
  created_at: z.string(),
  updated_at: z.string(),
  archived_at: z.string().nullable(),
  deleted_at: z.string().nullable(),
})
const pageSchema = z.object({ today: z.string().date(), total: z.number(), items: z.array(recordSchema), projects: z.array(z.string()) })
const historySchema = z.array(z.object({ operation: z.string(), snapshot: recordSchema }))
const retentionSchema = z.object({ eligible: z.number(), removed: z.number(), days: z.number() })

export type RecordFields = z.infer<typeof fieldsSchema>
export type LocalRecord = z.infer<typeof recordSchema>
export type RecordKind = 'task' | 'note'
export type RecordView = 'active' | 'archived' | 'trash'
type Sort = 'updated' | 'title' | 'due' | 'priority'
type Action = 'archive' | 'unarchive' | 'trash' | 'recover' | 'restore'
type Filters = {
  kind?: LocalRecord["kind"]; view: RecordView; q: string; page: number; limit: number; sort: Sort
  status?: 'open' | 'done'; pinned?: boolean; due_today?: boolean; overdue?: boolean; project?: string
}

export const recordsApi = api.injectEndpoints({
  endpoints: (build) => ({
    records: build.query<z.infer<typeof pageSchema>, Filters & { connection: Connection }>({
      serializeQueryArgs: ({ queryArgs: { connection, ...filters } }) => ({ origin: connection.origin, ...filters }),
      query: ({ connection, ...filters }) => {
        const query = new URLSearchParams([...Object.entries(filters).map(([key, value]) => [key, String(value)]), ['summary', 'true']])
        return { connection, path: `/api/records?${query}`, schema: pageSchema }
      },
      providesTags: ['Records'],
    }),
    record: build.query<LocalRecord, { connection: Connection; id: string }>({
      serializeQueryArgs: ({ queryArgs }) => ({ origin: queryArgs.connection.origin, id: queryArgs.id }),
      query: ({ connection, id }) => ({ connection, path: `/api/records/${encodeURIComponent(id)}`, schema: recordSchema }),
      providesTags: ['Records'],
    }),
    history: build.query<z.infer<typeof historySchema>, { connection: Connection; id: string; page: number }>({
      serializeQueryArgs: ({ queryArgs: { connection, ...args } }) => ({ origin: connection.origin, ...args }),
      query: ({ connection, id, page }) => ({ connection, path: `/api/records/${encodeURIComponent(id)}/history?page=${page}`, schema: historySchema }),
      providesTags: ['History'],
    }),
    saveRecord: build.mutation<LocalRecord, { connection: Connection; kind: RecordKind; operation_id: string; fields: RecordFields; id?: string; version?: number }>({
      query: ({ connection, id, kind, version, operation_id, fields }) => ({
        connection,
        path: id ? `/api/records/${encodeURIComponent(id)}` : '/api/records',
        method: id ? 'PATCH' : 'POST',
        body: { operation_id, fields, ...(id ? { version } : { kind }) },
        schema: recordSchema,
      }),
      invalidatesTags: (result) => result ? ['Records', 'History'] : [],
    }),
    actOnRecord: build.mutation<LocalRecord, { connection: Connection; id: string; operation_id: string; version: number; action: Action; restore_version?: number }>({
      query: ({ connection, id, ...body }) => ({
        connection, path: `/api/records/${encodeURIComponent(id)}/actions`,
        method: 'POST', body, schema: recordSchema,
      }),
      invalidatesTags: (result) => result ? ['Records', 'History', ...(result.kind === 'event' ? ['Calendar' as const] : [])] : [],
    }),
    retention: build.mutation<z.infer<typeof retentionSchema>, { connection: Connection; confirm: boolean }>({
      query: ({ connection, confirm }) => ({
        connection, path: `/api/records/retention?confirm=${confirm}`, method: 'POST', schema: retentionSchema,
      }),
      invalidatesTags: (result) => result?.removed ? ['Records', 'History'] : [],
    }),
  }),
})
