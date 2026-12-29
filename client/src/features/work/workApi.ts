import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'

export const jobSchema = z.object({
  id: z.string(), title: z.string(), kind: z.enum(['chat', 'reminder', 'briefing', 'import', 'knowledge', 'assistant']),
  state: z.enum(['waiting', 'running', 'retrying', 'stopped', 'cancelled', 'finished', 'failed', 'missed']),
  priority: z.number(), attempts: z.number(), available_at: z.string(), created_at: z.string(), updated_at: z.string(),
  progress: z.number(), error: z.string().nullable(), output: z.string(), run: z.number(),
  deleted_at: z.string().nullable().optional(),
  payload: z.object({
    folder_id: z.string().optional(),
    thread_id: z.string().optional(), message: z.string().optional(), upload_id: z.string().optional(),
    schedule_id: z.string().optional(), scheduled_at: z.string().optional(), late: z.boolean().optional(),
    timezone: z.string().optional(),
    missed_count: z.number().optional(),
    review_status: z.enum(['pending', 'done', 'cancelled']).optional(), review_after: z.string().nullable().optional(),
    review_cycle: z.number().optional(),
    assistant: z.enum(['general', 'personal', 'calendar', 'task']).optional(),
    model_id: z.string().nullable().optional(),
  }),
})
export const scheduleSchema = z.object({
  id: z.string(), title: z.string(), kind: z.enum(['reminder', 'briefing']), timezone: z.string(),
  start_local: z.string(), repeat: z.enum(['none', 'daily', 'weekly']), enabled: z.number(), version: z.number(),
  next_local: z.string().nullable(), next_at: z.string().nullable(),
  deleted_at: z.string().nullable().optional(),
})
export const uploadSchema = z.object({
  id: z.string(), name: z.string(), size: z.number(), digest: z.string(), offset: z.number(),
  state: z.enum(['uploading', 'paused', 'importing', 'finished', 'failed', 'cancelled']),
  created_at: z.string(), job_id: z.string().nullable(),
})
export const workspaceSchema = z.object({
  sequence: z.number(), capacity: z.number(), jobs: z.array(jobSchema),
  schedules: z.array(scheduleSchema), uploads: z.array(uploadSchema),
  paused: z.boolean().optional(), max_attempts: z.number().optional(),
})
export type Job = z.infer<typeof jobSchema>
export type Schedule = z.infer<typeof scheduleSchema>
export type Upload = z.infer<typeof uploadSchema>
export type Workspace = z.infer<typeof workspaceSchema>
export type JobAction = 'stop' | 'continue' | 'retry' | 'cancel' | 'delete' | 'restore'
export type ScheduleAction = 'stop' | 'delete' | 'restore'
export type UploadAction = 'pause' | 'resume' | 'cancel' | 'import'
export type ScheduleInput = Pick<Schedule, 'kind' | 'title' | 'timezone' | 'start_local' | 'repeat'> & { enabled: boolean }

export const workApi = api.injectEndpoints({
  endpoints: (build) => ({
    chatHistory: build.query<{ items: Job[]; has_more: boolean }, { connection: Connection; assistant: NonNullable<Job['payload']['assistant']>; thread?: string; search?: string; offset?: number }>({
      query: ({ connection, assistant, thread, search, offset = 0 }) => {
        const params = new URLSearchParams({ assistant, offset: String(offset) })
        if (thread) params.set('thread_id', thread)
        if (search) params.set('search', search)
        return { connection, path: `/api/v1/work/chat/history?${params}`, schema: z.object({ items: z.array(jobSchema), has_more: z.boolean() }) }
      },
      providesTags: ['ChatHistory'],
    }),
    deleteChat: build.mutation<{ deleted: number }, { connection: Connection; thread: string; assistant: NonNullable<Job['payload']['assistant']> }>({
      query: ({ connection, thread, assistant }) => ({
        connection, path: `/api/v1/work/chat/history/${thread}/delete?assistant=${assistant}`,
        method: 'POST', schema: z.object({ deleted: z.number() }),
      }),
      invalidatesTags: (_result, error) => error ? [] : ['ChatHistory'],
    }),
    setQueuePaused: build.mutation<{ paused: boolean }, { connection: Connection; paused: boolean }>({
      query: ({ connection, paused }) => ({ connection, path: '/api/v1/work/queue', method: 'POST',
        body: { paused }, schema: z.object({ paused: z.boolean() }) }),
    }),
    sendChat: build.mutation<Job, { connection: Connection; thread_id: string; operation_id: string; message: string;
      assistant?: 'general' | 'personal' | 'calendar' | 'task'; model_id?: string }>({
      query: ({ connection, ...body }) => ({ connection, path: '/api/v1/work/chat', method: 'POST', body, schema: jobSchema }),
      invalidatesTags: (_result, error) => error ? [] : ['ChatHistory'],
    }),
    controlJob: build.mutation<Job, { connection: Connection; id: string; action: JobAction; version: number }>({
      query: ({ connection, id, ...body }) => ({ connection, path: `/api/v1/work/jobs/${id}/actions`, method: 'POST', body, schema: jobSchema }),
      invalidatesTags: (result) => result?.kind === 'chat' ? ['ChatHistory'] : [],
    }),
    reviewJob: build.mutation<Job, { connection: Connection; id: string; action: 'done' | 'snooze' | 'reopen' | 'cancel' }>({
      query: ({ connection, id, action }) => ({ connection, path: `/api/v1/work/jobs/${id}/review`, method: 'POST', body: { action }, schema: jobSchema }),
    }),
    saveSchedule: build.mutation<Schedule, { connection: Connection; values: ScheduleInput; id?: string; operation_id?: string; version?: number }>({
      query: ({ connection, id, values, operation_id, version }) => ({
        connection, path: id ? `/api/v1/work/schedules/${id}` : '/api/v1/work/schedules', method: id ? 'PATCH' : 'POST',
        body: { ...values, ...(id ? { version } : { operation_id }) }, schema: scheduleSchema,
      }),
    }),
    controlSchedule: build.mutation<Schedule, { connection: Connection; id: string; action: ScheduleAction; version: number }>({
      query: ({ connection, id, ...body }) => ({
        connection, path: `/api/v1/work/schedules/${id}/actions`, method: 'POST', body, schema: scheduleSchema,
      }),
    }),
    startUpload: build.mutation<Upload, { connection: Connection; operation_id: string; name: string; size: number; digest: string }>({
      query: ({ connection, ...body }) => ({ connection, path: '/api/v1/work/uploads', method: 'POST', body, schema: uploadSchema }),
    }),
    uploadChunk: build.mutation<Upload, { connection: Connection; id: string; offset: number; data: string }>({
      query: ({ connection, id, ...body }) => ({ connection, path: `/api/v1/work/uploads/${id}/chunks`, method: 'POST', body, schema: uploadSchema }),
    }),
    controlUpload: build.mutation<Upload, { connection: Connection; id: string; action: UploadAction }>({
      query: ({ connection, id, action }) => ({
        connection, path: `/api/v1/work/uploads/${id}/actions`, method: 'POST', body: { action }, schema: uploadSchema,
      }),
    }),
  }),
})
