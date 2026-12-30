import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'

const summary = z.object({ score: z.number(), low: z.number(), high: z.number(), samples: z.number() })
export const versions = ['baseline', 'grounded'] as const
const promptVersion = z.enum(versions)
const quality = z.object({ id: z.string(), baseline_version: promptVersion, candidate_version: promptVersion, baseline: summary, candidate: summary,
  p_value: z.number(), verdict: z.enum(['candidate_better', 'candidate_worse', 'inconclusive']),
  categories: z.array(z.object({ key: z.string(), label: z.string(), score: summary })) })
const report = z.object({ type: z.string(), operation: z.string(), status: z.number(), app_version: z.string(), system: z.string() })
const crash = z.object({ enabled: z.boolean(), report: report.nullable() })
const overview = z.object({
  cost: z.object({ days: z.array(z.object({ date: z.string(), cost: z.number(), unknown: z.number() })), month_to_date: z.number(),
    training_days: z.number(), unknown: z.number(), month: z.array(z.number()), quarter: z.array(z.number()), quarter_start: z.string().optional() }),
  health: z.object({ status: z.string(), started_at: z.string(), recovered_jobs: z.number(), recovery_ms: z.number() }),
})
const attempt = z.object({ provider: z.string(), state: z.string(), timestamp: z.string(), cost: z.string().nullable(),
  input_tokens: z.number().nullable(), output_tokens: z.number().nullable() })
const attemptPage = z.object({ items: z.array(attempt), total: z.number(), offset: z.number() })
const trace = z.object({ id: z.string(), assistant: z.string().nullable(), status: z.string().nullable(), started_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  attempt_summary: z.object({ total: z.number(), unknown: z.number(), cost: z.number(), through: z.number() }),
  trace: z.array(z.object({ operation: z.string(), timestamp: z.string().optional(), state: z.string().optional(), status: z.number().optional(),
    duration_ms: z.number().optional(), attempts: z.number().optional() })),
})
const cases = z.object({ cases: z.array(z.object({ category: z.string(), request: z.string(), rubric: z.string() })) })

type Comparison = { baseline: z.infer<typeof promptVersion>; candidate: z.infer<typeof promptVersion>; per_category: number }

export const monitoring = api.injectEndpoints({
  endpoints: (build) => ({
    monitoringOverview: build.query<z.infer<typeof overview>, Connection>({
      query: (connection) => ({ connection, path: '/api/v1/monitoring/overview', schema: overview }),
    }),
    findRun: build.mutation<z.infer<typeof trace>, { connection: Connection; id: string }>({
      query: ({ connection, id }) => ({ connection, path: `/api/v1/monitoring/run?id=${encodeURIComponent(id)}&include_attempts=false`, schema: trace }),
    }),
    runAttempts: build.query<z.infer<typeof attemptPage>, { connection: Connection; id: string; through: number; offset: number }>({
      serializeQueryArgs: ({ queryArgs: { connection, ...page } }) => ({ origin: connection.origin, ...page }),
      query: ({ connection, id, through, offset }) => ({ connection, schema: attemptPage,
        path: `/api/v1/monitoring/run/attempts?id=${encodeURIComponent(id)}&through=${through}&offset=${offset}` }),
    }),
    qualityHistory: build.query<{ report: z.infer<typeof quality> | null }, Connection>({
      query: (connection) => ({ connection, path: '/api/v1/monitoring/quality', schema: z.object({ report: quality.nullable() }) }),
    }),
    compareQuality: build.mutation<z.infer<typeof quality>, { connection: Connection; body: Comparison }>({
      query: ({ connection, body }) => ({ connection, path: '/api/v1/monitoring/quality', method: 'POST', body, schema: quality }),
    }),
    syntheticCases: build.mutation<z.infer<typeof cases>, { connection: Connection; count: number }>({
      query: ({ connection, count }) => ({ connection, path: `/api/v1/monitoring/quality/cases?per_category=${count}`, schema: cases }),
    }),
    crashReport: build.query<z.infer<typeof crash>, Connection>({
      query: (connection) => ({ connection, path: '/api/v1/monitoring/crash', schema: crash }),
    }),
    setCrashConsent: build.mutation<z.infer<typeof crash>, { connection: Connection; enabled: boolean }>({
      query: ({ connection, enabled }) => ({ connection, path: '/api/v1/monitoring/crash', method: 'PATCH', body: { enabled }, schema: crash }),
    }),
  }),
})
