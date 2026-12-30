import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { jobSchema } from '../../features/work/workApi'
import { approvalSchema } from '../../features/safety/safetyApi'

const kind = z.enum(['meeting', 'presentation', 'email'])
const id = z.object({ id: z.string() })
const summary = id.extend({
  kind, title: z.string(), parent_id: z.string().nullable(), relation: z.string().nullable(), created_at: z.string(),
  state: jobSchema.shape.state, progress: z.number(),
})
const commitment = z.object({
  title: z.string(), owner: z.string().nullable(), due: z.string().nullable(), evidence: z.string(),
})
const result = z.union([
  z.object({ summary: z.string(), statements: z.array(z.string()), commitments: z.array(commitment) }),
  z.object({ title: z.string(), slides: z.array(z.object({
    title: z.string(), bullets: z.array(z.string()), chart: z.array(z.object({ label: z.string(), value: z.number() })).optional(),
  })) }),
  z.object({ subject: z.string(), body: z.string() }),
])
const run = summary.omit({ state: true, progress: true }).extend({
  input: z.string(), template: z.string(), job: jobSchema, parent_visible: z.boolean(),
  steps: z.array(z.object({
    name: z.string(), status: z.string(), error: z.string().nullable(), updated_at: z.string(), result: z.unknown(),
  })),
  result: result.nullable(),
  commitments: z.array(commitment.extend({ task_id: z.string().nullable(), task_state: z.string().nullable() })),
  metrics: z.object({ seconds: z.number(), cost: z.string(), unknown_cost: z.number(), models: z.array(z.string()) }),
})
const fact = z.object({
  id: z.string(), subject: z.string(), value: z.string(), source: z.string(), confidence: z.number(),
  expires_on: z.string().nullable(), updated_at: z.string(), expired: z.boolean(), conflict: z.boolean(),
  merged_count: z.number(),
})
const trends = z.object({
  meetings: z.number(),
  recurring: z.array(z.object({ title: z.string(), owner: z.string(), count: z.number() })),
})

export type AssistantKind = z.infer<typeof kind>
export type AssistantRun = z.infer<typeof run>
export type MemoryFact = z.infer<typeof fact>
export type FactInput = Pick<MemoryFact, 'subject' | 'value' | 'source' | 'confidence' | 'expires_on'>
type RunKey = { connection: Connection; id: string }
type Start = { connection: Connection; operation_id: string; kind: AssistantKind; title: string; input: string; template: string }

export const agentApi = api.injectEndpoints({
  endpoints: (build) => ({
    assistantRuns: build.query<z.infer<typeof summary>[], Connection>({
      query: (connection) => ({ connection, path: '/api/v1/assistants/runs', schema: z.array(summary) }),
    }),
    assistantRun: build.query<AssistantRun, RunKey>({
      serializeQueryArgs: ({ queryArgs }) => ({ origin: queryArgs.connection.origin, id: queryArgs.id }),
      query: ({ connection, id }) => ({ connection, path: `/api/v1/assistants/runs/${id}`, schema: run }),
    }),
    startAssistant: build.mutation<z.infer<typeof id>, Start>({
      query: ({ connection, ...body }) => ({ connection, path: '/api/v1/assistants/runs', body, method: 'POST', schema: id }),
    }),
    deriveAssistant: build.mutation<z.infer<typeof id>, RunKey & { operation_id: string; action: 'replay' | 'branch'; input?: string }>({
      query: ({ connection, id: runId, ...body }) => ({
        connection, path: `/api/v1/assistants/runs/${runId}/derive`, body, method: 'POST', schema: id,
      }),
    }),
    addCommitment: build.mutation<z.infer<typeof id>, RunKey & { index: number }>({
      query: ({ connection, id: runId, index }) => ({
        connection, path: `/api/v1/assistants/runs/${runId}/commitments/${index}`, method: 'POST', schema: id,
      }),
      invalidatesTags: (result) => result ? ['Records'] : [],
    }),
    previewCommitment: build.mutation<z.infer<typeof approvalSchema> | z.infer<typeof id>, RunKey & { index: number }>({
      query: ({ connection, id: runId, index }) => ({
        connection, path: `/api/v1/assistants/runs/${runId}/commitments/${index}/preview`, method: 'POST',
        schema: z.union([approvalSchema, id]),
      }),
      invalidatesTags: ['Approvals'],
    }),
    meetingTrends: build.query<z.infer<typeof trends>, Connection>({
      query: (connection) => ({ connection, path: '/api/v1/assistants/trends', schema: trends }),
    }),
    assistantMemory: build.query<MemoryFact[], Connection>({
      query: (connection) => ({ connection, path: '/api/v1/assistants/memory', schema: z.array(fact) }),
    }),
    saveMemory: build.mutation<MemoryFact, { connection: Connection; id?: string; body: FactInput }>({
      query: ({ connection, id, body }) => ({
        connection, path: id ? `/api/v1/assistants/memory/${id}` : '/api/v1/assistants/memory',
        method: id ? 'PATCH' : 'POST', body, schema: fact,
      }),
    }),
    deleteMemory: build.mutation<{ deleted: boolean }, RunKey>({
      query: ({ connection, id }) => ({
        connection, path: `/api/v1/assistants/memory/${id}/delete`, method: 'POST', schema: z.object({ deleted: z.boolean() }),
      }),
    }),
    resolveMemory: build.mutation<{ resolved: number }, RunKey>({
      query: ({ connection, id }) => ({
        connection, path: `/api/v1/assistants/memory/${id}/resolve`, method: 'POST',
        schema: z.object({ resolved: z.number() }),
      }),
    }),
  }),
})
