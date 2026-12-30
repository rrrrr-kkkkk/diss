import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { approvalSchema } from '../safety/safetyApi'

export const assistants = ['general', 'personal', 'calendar', 'task'] as const
export type Assistant = typeof assistants[number]
export const assistantLabel: Record<Assistant, string> = { general: 'General', personal: 'Personal', calendar: 'Calendar', task: 'Task' }

export const failures = ['timeout', 'network', 'rate_limit', 'auth', 'unavailable', 'provider_error', 'invalid_output'] as const
const provider = z.enum(['openai', 'anthropic', 'gemini', 'compatible'])
const policy = z.object({
  retries: z.number(), delay_ms: z.number(), retry_on: z.array(z.enum(failures)),
  fallback_on: z.array(z.enum(failures)), fallbacks: z.array(z.string()),
})
const model = z.object({
  id: z.string(), provider, model: z.string(), label: z.string(), input_price: z.string(),
  output_price: z.string(), strength: z.number(), enabled: z.boolean(), configured: z.boolean(), version: z.number(),
})
const catalog = z.object({
  providers: z.array(z.object({ id: provider, label: z.string(), configured: z.boolean() })),
  models: z.array(model), default_model_id: z.string().nullable(), policy,
})
const attempt = z.object({
  id: z.number(), job_id: z.string(), generation: z.number(), provider, model: z.string(), status: z.string(),
  input_tokens: z.number().nullable(), output_tokens: z.number().nullable(), cost: z.string().nullable(),
  created_at: z.string(), input: z.string().optional(), output: z.string().nullable().optional(),
})
const usage = z.object({
  attempts: z.array(attempt), total_usd: z.string(), today_usd: z.string(), unknown_cost_attempts: z.number(),
  failed_attempts: z.number(), daily_usd: z.array(z.object({ date: z.string(), cost: z.string() })),
})
const allowedHref = /^\/(?:tasks\?id=[\da-f-]{36}|calendar\?date=\d{4}-\d{2}-\d{2}|memory)$/i
const result = z.object({ status: z.enum(['applied', 'preview']), label: z.string(), href: z.string().regex(allowedHref).nullable() })
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create_task'), title: z.string(), due: z.string().nullable(), body: z.string() }),
  z.object({ type: z.literal('complete_task'), record_id: z.string(), version: z.number() }),
  z.object({ type: z.literal('create_event'), title: z.string(), timezone: z.string(), start_local: z.string(), end_local: z.string() }),
  z.object({ type: z.literal('move_event'), record_id: z.string(), occurrence: z.string(), scope: z.string(), start_local: z.string(), end_local: z.string() }),
  z.object({ type: z.literal('remember_preference'), preference: z.string() }),
])
const reply = usage.extend({
  action: action.nullable(), action_result: result.nullable(), target_title: z.string().nullable(),
  approval: approvalSchema.nullable().optional(),
})

export type Model = z.infer<typeof model>
export type ModelFields = Omit<Model, 'id' | 'configured' | 'version'>
export type Policy = z.infer<typeof policy>
export type Attempt = z.infer<typeof attempt>

const base = '/api/v1/llm'
export const llmApi = api.injectEndpoints({
  endpoints: (build) => ({
    modelCatalog: build.query<z.infer<typeof catalog>, Connection>({
      query: (connection) => ({ connection, path: `${base}/models`, schema: catalog }),
      providesTags: ['Models'],
    }),
    saveModel: build.mutation<Model, { connection: Connection; values: ModelFields; id?: string; version?: number; operation_id?: string; confirm?: boolean }>({
      query: ({ connection, values, id, version, operation_id, confirm }) => ({
        connection, path: id ? `${base}/models/${id}` : `${base}/models`, method: id ? 'PATCH' : 'POST', schema: model,
        body: { ...values, ...(id ? { version, confirm } : { operation_id }) },
      }),
      invalidatesTags: ['Models'],
    }),
    chooseModel: build.mutation<z.infer<typeof catalog>, { connection: Connection; model_id: string | null; confirm?: boolean }>({
      query: ({ connection, ...body }) => ({ connection, path: `${base}/default`, method: 'POST', body, schema: catalog }),
      invalidatesTags: ['Models'],
    }),
    deleteModel: build.mutation<{ deleted: boolean }, { connection: Connection; id: string; version: number }>({
      query: ({ connection, id, version }) => ({ connection, path: `${base}/models/${id}/delete`, method: 'POST',
        body: { version }, schema: z.object({ deleted: z.boolean() }) }),
      invalidatesTags: (_result, error) => error ? [] : ['Models'],
    }),
    savePolicy: build.mutation<z.infer<typeof catalog>, { connection: Connection; policy: Policy }>({
      query: ({ connection, policy }) => ({ connection, path: `${base}/policy`, method: 'PATCH', body: policy, schema: catalog }),
      invalidatesTags: ['Models'],
    }),
    usage: build.query<z.infer<typeof usage> & { total_attempts: number }, { connection: Connection; limit: number; offset: number }>({
      query: ({ connection, limit, offset }) => ({
        connection, path: `${base}/usage?limit=${limit}&offset=${offset}`, schema: usage.extend({ total_attempts: z.number() }),
      }),
      providesTags: ['Usage'],
    }),
    reply: build.query<z.infer<typeof reply>, { connection: Connection; id: string; run: number }>({
      serializeQueryArgs: ({ queryArgs }) => ({ origin: queryArgs.connection.origin, id: queryArgs.id, run: queryArgs.run }),
      query: ({ connection, id }) => ({ connection, path: `${base}/replies/${id}`, schema: reply }),
      providesTags: (_result, _error, { id }) => [{ type: 'ModelReply', id }],
    }),
    confirmModelAction: build.mutation<z.infer<typeof result>, { connection: Connection; id: string }>({
      query: ({ connection, id }) => ({ connection, path: `${base}/replies/${id}/confirm`, method: 'POST', schema: result }),
      invalidatesTags: (_result, _error, { id }) => [{ type: 'ModelReply', id }, 'Records', 'History', 'Calendar'],
    }),
  }),
})
