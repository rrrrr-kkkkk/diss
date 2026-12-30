import { createApi } from '@reduxjs/toolkit/query/react'
import type { BaseQueryFn } from '@reduxjs/toolkit/query'
import { z } from 'zod'
import { connectionSchema, jwtValue, type Connection } from './connection'

const healthSchema = z.object({
  service: z.literal('lumi'),
  status: z.literal('connected'),
  profile: z.object({ name: z.string(), display_name: z.string(), language: z.string() }),
  llm_key_configured: z.boolean(),
  today_cost_usd: z.number(),
  dry_run: z.boolean(),
})
const folderPickerSchema = z.object({ path: z.string().nullable() })
const sessionSchema = z.object({ token: jwtValue })
const valueSchema = z.union([z.string(), z.number(), z.boolean()])
const fieldsSchema = z.array(z.object({
  key: z.string(),
  value: valueSchema,
  active_value: valueSchema,
  default_value: valueSchema,
  source: z.enum(['env', 'cli', 'file', 'default']),
  restart: z.boolean(),
  pending: z.boolean(),
}))

export type SettingField = z.infer<typeof fieldsSchema>[number]
export type SettingValue = SettingField['value']
type SettingsPatch = Record<string, SettingValue | null>
export type ApiError = { kind: 'token' | 'offline' | 'timeout' | 'cancelled' | 'response'; message: string; status?: number; current?: unknown }

type Call = {
  path: '/api/session' | '/api/health' | '/api/settings' | '/api/settings/folder-picker' | '/api/settings/folder-picker?purpose=files' | `/api/records${string}` | `/api/v1/${string}`
  connection: Connection
  values?: SettingsPatch
  method?: 'GET' | 'POST' | 'PATCH'
  body?: unknown
  schema?: z.ZodTypeAny
}
const localQuery: BaseQueryFn<Call, unknown, ApiError> = async ({ path, connection, values, method, body, schema }, api) => {
  const valid = connectionSchema.safeParse(connection)
  if (!valid.success) return { error: { kind: 'response', message: 'Check your local connection details.' } }
  const { requestTimeout } = (api.getState() as { global: { requestTimeout: number } }).global
  const payload = values ? { values } : body
  const deadline = AbortSignal.timeout(
    path === '/api/v1/safety/erase' || path === '/api/v1/safety/export' ? 180_000
      : path === '/api/v1/monitoring/quality' && method === 'POST' ? 100_000
      : path.startsWith('/api/settings/folder-picker') ? 305_000 : path === '/api/health' || path === '/api/session' ? 8_000
      : (requestTimeout + (path === '/api/v1/knowledge/ask' ? 3 : 0)) * 1000,
  )
  try {
    const response = await fetch(valid.data.origin + path, {
      method: method ?? (path === '/api/session' || path === '/api/settings/folder-picker' ? 'POST' : values ? 'PATCH' : 'GET'),
      headers: { Authorization: `Bearer ${valid.data.token}`, ...(payload !== undefined && { 'Content-Type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.any([api.signal, deadline]),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    if (response.status === 401) return { error: { kind: 'token', message: path === '/api/session' ? 'Check for a space at the end, or copy the token again from your backend settings.' : 'Your session expired or was rejected. Connect again.' } }
    const json: unknown = await response.json()
    if (!response.ok) {
      const errorBody = z.object({ detail: z.union([z.string(), z.object({ message: z.string(), current: z.unknown() })]) }).safeParse(json)
      const detail = errorBody.success ? errorBody.data.detail : undefined
      const workflowError = path.startsWith('/api/v1/workflows') ? z.object({
        detail: z.array(z.object({ loc: z.array(z.union([z.string(), z.number()])), msg: z.string() })),
      }).safeParse(json) : undefined
      const issue = workflowError?.success ? workflowError.data.detail[0] : undefined
      const step = issue?.loc[1] === 'steps' && typeof issue.loc[2] === 'number' ? issue.loc[2] + 1 : undefined
      return { error: { kind: 'response', status: response.status,
        message: typeof detail === 'string' ? detail : detail?.message ?? (issue
          ? `${step ? `Step ${step}. ` : ''}${issue.loc.slice(step ? 3 : 1).join(' ')} ${issue.msg}`.trim()
          : 'The backend could not complete the request.'),
        current: typeof detail === 'object' ? detail.current : undefined,
      } }
    }
    const schemas: Record<string, z.ZodTypeAny> = {
      '/api/session': sessionSchema,
      '/api/health': healthSchema,
      '/api/settings': fieldsSchema,
      '/api/settings/folder-picker': folderPickerSchema,
    }
    const result = (schema ?? schemas[path]).safeParse(json)
    if (result.success) return { data: result.data }
    return { error: { kind: 'response', message: 'This address did not return a valid Lumi response. Check the backend port.' } }
  } catch (error) {
    if (api.signal.aborted) return { error: { kind: 'cancelled', message: 'Request cancelled.' } }
    if (deadline.aborted) return { error: { kind: 'timeout', message: 'The backend took too long. Check that it is running and retry.' } }
    if (error instanceof SyntaxError) return { error: { kind: 'response', message: 'Check that this port is running Lumi.' } }
    return { error: { kind: 'offline', message: 'Start the backend and check its port and CORS settings.' } }
  }
}

export const api = createApi({
  baseQuery: localQuery,
  serializeQueryArgs: ({ endpointName, queryArgs }) => `${endpointName}:${(queryArgs as Connection).origin}`,
  tagTypes: ['Settings', 'Health', 'Records', 'History', 'Calendar', 'Folders', 'Models', 'ModelReply', 'Usage', 'ChatHistory', 'Approvals', 'SafetyRules'],
  endpoints: (build) => ({
    health: build.query<z.infer<typeof healthSchema>, Connection>({
      query: (connection) => ({ path: '/api/health', connection }),
      providesTags: ['Health'],
    }),
    settings: build.query<SettingField[], Connection>({
      query: (connection) => ({ path: '/api/settings', connection }),
      providesTags: ['Settings'],
    }),
    updateSettings: build.mutation<SettingField[], { connection: Connection; values: SettingsPatch }>({
      query: ({ connection, values }) => ({ path: '/api/settings', connection, values }),
      invalidatesTags: (result) => result ? ['Settings', 'Health'] : [],
    }),
    connect: build.mutation<z.infer<typeof sessionSchema>, Connection>({
      queryFn: async (connection, _api, _extra, query) => {
        const session = await query({ path: '/api/session', connection })
        if (session.error) return { error: session.error }
        const data = session.data as z.infer<typeof sessionSchema>
        const health = await query({ path: '/api/health', connection: { ...connection, token: data.token } })
        return health.error ? { error: health.error } : { data }
      },
    }),
    chooseFolder: build.mutation<z.infer<typeof folderPickerSchema>, Connection>({
      query: (connection) => ({ path: '/api/settings/folder-picker', connection }),
    }),
    chooseWorkspaceFolder: build.mutation<z.infer<typeof folderPickerSchema>, Connection>({
      query: (connection) => ({
        path: '/api/settings/folder-picker?purpose=files', connection, method: 'POST', schema: folderPickerSchema,
      }),
    }),
    testConnection: build.mutation<z.infer<typeof healthSchema>, Connection>({
      query: (connection) => ({ path: '/api/health', connection }),
    }),
  }),
})

export function message(error: unknown, fallback: string) {
  return typeof error === 'object' && error && 'message' in error && typeof error.message === 'string'
    ? error.message : fallback
}

