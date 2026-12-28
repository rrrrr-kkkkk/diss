import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'

const event = z.object({
  title: z.string(), start_local: z.string(), end_local: z.string(), timezone: z.string(),
  repeat: z.enum(['none', 'daily', 'weekly']), ends_on: z.string().nullable(),
})
const occurrence = z.object({
  id: z.string(), version: z.number(), occurrence: z.string(), event, series: event,
  start: z.string(), end: z.string(), local_start: z.string(), local_end: z.string(),
  source_start: z.string(), source_end: z.string(), exception: z.enum(['changed', 'skipped']).nullable(),
  dst_change: z.boolean(), clash: z.boolean(),
})
const interpreted = z.object({ local: z.string(), timezone: z.string(), instant: z.string(), repeat: z.literal('weekly').optional() })
const folder = z.object({ id: z.string(), path: z.string(), label: z.string(), mode: z.enum(['read', 'read_write']), created_at: z.string() })
const listing = z.object({ path: z.string(), total: z.number(), entries: z.array(z.object({
  name: z.string(), kind: z.enum(['folder', 'file']), size: z.number().nullable(), modified_at: z.string(),
})) })
const saved = z.object({ id: z.string(), version: z.number() })

export type EventInput = z.infer<typeof event>
export type Occurrence = z.infer<typeof occurrence>
export type Folder = z.infer<typeof folder>
export type Scope = 'this' | 'following' | 'all'

const calendar = '/api/v1/calendar'
const folders = '/api/v1/files/folders'
type CalendarQuery = { connection: Connection; start: string; end: string; timezone: string }
type FolderQuery = { connection: Connection; id: string; path: string; offset: number }
type SaveEvent = { connection: Connection; event: EventInput; operation_id: string; edit?: { id: string; version: number; occurrence: string; scope: Scope } }
type ExceptionEdit = { connection: Connection; id: string; operation_id: string; version: number; occurrence: string; action: 'skip' | 'undo' }

export const serviceApi = api.injectEndpoints({
  endpoints: (build) => ({
    calendar: build.query<Occurrence[], CalendarQuery>({
      serializeQueryArgs: ({ queryArgs: { connection, ...range } }) => ({ origin: connection.origin, ...range }),
      query: ({ connection, ...range }) => ({ connection, path: `${calendar}?${new URLSearchParams(range)}`, schema: z.array(occurrence) }),
      providesTags: ['Calendar'],
    }),
    interpret: build.mutation<z.infer<typeof interpreted>, { connection: Connection; phrase: string; timezone: string }>({
      query: ({ connection, ...body }) => ({ connection, path: `${calendar}/interpret`, method: 'POST', body, schema: interpreted }),
    }),
    previewEvent: build.mutation<{ clashes: string[] }, { connection: Connection; event: EventInput; id?: string; occurrence?: string }>({
      query: ({ connection, ...body }) => ({
        connection, path: `${calendar}/preview`, method: 'POST', body, schema: z.object({ clashes: z.array(z.string()) }),
      }),
    }),
    saveEvent: build.mutation<z.infer<typeof saved>, SaveEvent>({
      query: ({ connection, edit, ...body }) => ({
        connection, path: edit ? `${calendar}/events/${edit.id}` : `${calendar}/events`, method: edit ? 'PATCH' : 'POST',
        body: { ...body, ...(edit && { version: edit.version, occurrence: edit.occurrence, scope: edit.scope }) }, schema: saved,
      }),
      invalidatesTags: (result) => result ? ['Calendar', 'Records', 'History'] : [],
    }),
    editException: build.mutation<z.infer<typeof saved>, ExceptionEdit>({
      query: ({ connection, id, ...body }) => ({
        connection, path: `${calendar}/events/${id}/exceptions`, method: 'POST', body, schema: saved,
      }),
      invalidatesTags: (result) => result ? ['Calendar', 'Records', 'History'] : [],
    }),
    folders: build.query<Folder[], Connection>({
      query: (connection) => ({ connection, path: folders, schema: z.array(folder) }),
      providesTags: ['Folders'],
    }),
    allowFolder: build.mutation<Folder, { connection: Connection; path: string; mode: Folder['mode']; operation_id: string }>({
      query: ({ connection, ...body }) => ({ connection, path: folders, method: 'POST', body, schema: folder }),
      invalidatesTags: (result) => result ? ['Folders'] : [],
    }),
    revokeFolder: build.mutation<{ revoked: boolean }, { connection: Connection; id: string }>({
      query: ({ connection, id }) => ({ connection, path: `${folders}/${id}/revoke`, method: 'POST', schema: z.object({ revoked: z.boolean() }) }),
      invalidatesTags: (result) => result ? ['Folders'] : [],
    }),
    folderEntries: build.query<z.infer<typeof listing>, FolderQuery>({
      serializeQueryArgs: ({ queryArgs: { connection, ...location } }) => ({ origin: connection.origin, ...location }),
      query: ({ connection, id, path, offset }) => ({
        connection, path: `${folders}/${id}/entries?${new URLSearchParams({ path, offset: String(offset) })}`, schema: listing,
      }),
      providesTags: ['Folders'],
    }),
  }),
})
