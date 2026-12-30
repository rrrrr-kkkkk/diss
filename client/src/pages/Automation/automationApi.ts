import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'

export const assistant = z.enum(['general', 'personal', 'task', 'calendar'])
export const kinds = ['set', 'condition', 'loop', 'subworkflow', 'assert', 'approval', 'create_task', 'weekly_summary', 'email_draft', 'plugin'] as const
const step = z.object({
  id: z.string(), kind: z.enum(kinds), variable: z.string(), value: z.string(),
  count: z.number(), loop_steps: z.number(), skip: z.number(), workflow_id: z.string().nullable(), workflow_version: z.number().nullable(),
  subject: z.string().default('Weekly recap'),
  approval_minutes: z.number().nullable().default(null),
  alternate_reviewer: z.string().nullable().default(null),
  recipient: z.string().nullable().default(null),
  program: z.string().default(''),
})
const definition = z.object({ name: z.string(), steps: z.array(step), schedule_at: z.string().nullable(),
  repeat: z.enum(['once', 'daily', 'weekly']).default('once'), timezone: z.string().default('UTC'),
  event: z.enum(['inbox', 'calendar', 'workflow_finished', 'file_changed']).nullable(), source_workflow: z.string().nullable(),
  folder_id: z.string().nullable(),
})
const version = z.object({ id: z.string(), version: z.number(), definition })
const run = z.object({
  id: z.string(), version: z.number(), mode: z.string(), created_at: z.string(),
  result: z.object({ status: z.string(), error: z.string().nullable(), variables: z.record(z.string(), z.string()),
    tasks: z.array(z.string()), expires_at: z.string().optional(),
    emails: z.array(z.object({ subject: z.string(), body: z.string(), recipient: z.string().nullable().optional() })).default([]),
    alternate_reviewer: z.string().nullable().optional(),
    deliveries: z.array(z.object({ id: z.string(), kind: z.string(), recipient: z.string(), status: z.string() })).default([]),
    steps: z.array(z.object({ step_id: z.string(), workflow_id: z.string(), kind: z.string(), status: z.string(), detail: z.string() })) }),
})
const runPage = z.object({ items: z.array(run), total: z.number(), offset: z.number() })
const routing = z.object({ matches: z.array(z.object({ assistant, reason: z.string(), profile_id: z.string().optional(), name: z.string().optional() })) })
const profile = z.object({ id: z.string(), name: z.string(), instructions: z.string(), keyword: z.string(), enabled: z.boolean().default(true) })
type Target = { connection: Connection; id: string }
export type Definition = z.infer<typeof definition>
export type Step = z.infer<typeof step>
export type Version = z.infer<typeof version>
export type Choice = z.infer<typeof assistant> | 'none'
export type Routing = z.infer<typeof routing>
export type Profile = z.infer<typeof profile>
export const workflowTemplate = definition.extend({
  schedule_at: z.null().default(null),
  repeat: z.literal('once').default('once'),
  timezone: z.string().default('UTC'),
  event: z.null().default(null),
  source_workflow: z.null().default(null),
  folder_id: z.null().default(null),
  steps: z.array(step.extend({
    id: z.string().uuid().optional(),
    variable: z.string().default('value'), value: z.string().default(''), count: z.number().default(1),
    loop_steps: z.number().default(0), skip: z.number().default(1), workflow_id: z.string().uuid().nullable().default(null),
    workflow_version: z.number().nullable().default(null),
  }).strict()).min(1).max(40),
}).strict()

export const automation = api.injectEndpoints({
  endpoints: (build) => ({
    mcpServers: build.query<Array<{ id: string; name: string; tools: string[] }>, Connection>({
      query: (connection) => ({ connection, path: '/api/v1/mcp',
        schema: z.array(z.object({ id: z.string(), name: z.string(), tools: z.array(z.string()) })) }),
    }),
    discoverMcp: build.mutation<Array<{ name: string; description: string; input_schema: unknown }>, Target>({
      query: ({ connection, id }) => ({ connection, path: `/api/v1/mcp/${encodeURIComponent(id)}/discover`, method: 'POST',
        schema: z.array(z.object({ name: z.string(), description: z.string(), input_schema: z.unknown() })) }),
    }),
    callMcp: build.mutation<{ result: unknown }, Target & { name: string; arguments: Record<string, unknown> }>({
      query: ({ connection, id, ...body }) => ({ connection, path: `/api/v1/mcp/${encodeURIComponent(id)}/call`, method: 'POST',
        body, schema: z.object({ result: z.unknown() }) }),
    }),
    routeAsk: build.mutation<Routing, { connection: Connection; message: string }>({
      query: ({ connection, message }) => ({ connection, path: '/api/v1/ask/route', method: 'POST', body: { message }, schema: routing }),
    }),
    correctAsk: build.mutation<{ saved: boolean }, { connection: Connection; message: string; assistant: Choice }>({
      query: ({ connection, ...body }) => ({ connection, path: '/api/v1/ask/feedback', method: 'POST', body, schema: z.object({ saved: z.boolean() }) }),
    }),
    dispatchAsk: build.mutation<{ id: string }, { connection: Connection; message: string; assistant: z.infer<typeof assistant>;
      operation_id: string; thread_id: string; profileId?: string }>({
      query: ({ connection, profileId, assistant: selected, ...body }) => ({ connection,
        path: profileId ? `/api/v1/ask/assistants/${profileId}/dispatch` : '/api/v1/ask/dispatch',
        method: 'POST', body: profileId ? body : { ...body, assistant: selected }, schema: z.object({ id: z.string() }) }),
    }),
    customAssistants: build.query<Profile[], Connection>({
      query: (connection) => ({ connection, path: '/api/v1/ask/assistants', schema: z.array(profile) }),
    }),
    saveAssistant: build.mutation<Profile, { connection: Connection; profile: Profile }>({
      query: ({ connection, profile: { id, ...body } }) => ({
        connection, path: `/api/v1/ask/assistants/${id}`, method: 'PATCH', body, schema: profile,
      }),
    }),
    workflows: build.query<Version[], Connection>({
      query: (connection) => ({ connection, path: '/api/v1/workflows', schema: z.array(version) }),
    }),
    workflowVersions: build.query<Version[], Target>({
      query: ({ connection, id }) => ({ connection, path: `/api/v1/workflows/${id}/versions`, schema: z.array(version) }),
    }),
    workflowRuns: build.query<z.infer<typeof runPage>, Target & { offset: number }>({
      serializeQueryArgs: ({ queryArgs: { connection, id, offset } }) => ({ origin: connection.origin, id, offset }),
      query: ({ connection, id, offset }) => ({ connection, path: `/api/v1/workflows/${id}/run-history?offset=${offset}`, schema: runPage }),
    }),
    validateWorkflow: build.mutation<{ valid: boolean }, Target & { body: Definition }>({
      query: ({ connection, id, body }) => ({ connection, path: `/api/v1/workflows/${id}/validate`, method: 'POST', body, schema: z.object({ valid: z.boolean() }) }),
    }),
    saveWorkflow: build.mutation<Version, Target & { body: Definition & { version: number } }>({
      query: ({ connection, id, body }) => ({ connection, path: `/api/v1/workflows/${id}`, method: 'PATCH', body, schema: version }),
    }),
    restoreWorkflow: build.mutation<Version, Target & { body: { version: number; source: number } }>({
      query: ({ connection, id, body }) => ({ connection, path: `/api/v1/workflows/${id}/restore`, method: 'POST', body, schema: version }),
    }),
    executeWorkflow: build.mutation<z.infer<typeof run>, Target & { body: { id: string; version: number; mode: 'simulate' | 'run' } }>({
      query: ({ connection, id, body }) => ({ connection, path: `/api/v1/workflows/${id}/runs`, method: 'POST', body, schema: run }),
    }),
    reviewWorkflow: build.mutation<z.infer<typeof run>, Target & { runId: string; decision: 'approve' | 'deny' }>({
      query: ({ connection, id, runId, decision }) => ({ connection, path: `/api/v1/workflows/${id}/runs/${runId}/review`,
        method: 'POST', body: { decision }, schema: run }),
      invalidatesTags: ['Records', 'History'],
    }),
  }),
})
export function errorMessage(error: unknown) {
  return error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message : 'The request could not be completed.'
}



