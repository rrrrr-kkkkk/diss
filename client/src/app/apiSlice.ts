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
export type ApiError = { kind: 'token' | 'offline' | 'timeout' | 'cancelled' | 'response'; message: string }

type Call = { path: '/api/session' | '/api/health' | '/api/settings' | '/api/settings/folder-picker'; connection: Connection; values?: SettingsPatch }
const localQuery: BaseQueryFn<Call, unknown, ApiError> = async ({ path, connection, values }, api) => {
  const valid = connectionSchema.safeParse(connection)
  if (!valid.success) return { error: { kind: 'response', message: 'Check your local connection details.' } }
  const { requestTimeout } = (api.getState() as { global: { requestTimeout: number } }).global
  const deadline = AbortSignal.timeout(
    path === '/api/settings/folder-picker' ? 305_000 : path === '/api/settings' ? requestTimeout * 1000 : 8_000,
  )
  try {
    const response = await fetch(valid.data.origin + path, {
      method: path === '/api/session' || path === '/api/settings/folder-picker' ? 'POST' : values ? 'PATCH' : 'GET',
      headers: { Authorization: `Bearer ${valid.data.token}`, ...(values && { 'Content-Type': 'application/json' }) },
      body: values ? JSON.stringify({ values }) : undefined,
      signal: AbortSignal.any([api.signal, deadline]),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    if (response.status === 401) return { error: { kind: 'token', message: path === '/api/session' ? 'Check for a space at the end, or copy the token again from your backend settings.' : 'Your session expired or was rejected. Connect again.' } }
    const json: unknown = await response.json()
    if (!response.ok) {
      const body = z.object({ detail: z.string() }).safeParse(json)
      return { error: { kind: 'response', message: body.success ? body.data.detail : 'The backend could not complete the request.' } }
    }
    const schemas = {
      '/api/session': sessionSchema,
      '/api/health': healthSchema,
      '/api/settings': fieldsSchema,
      '/api/settings/folder-picker': folderPickerSchema,
    }
    const result = schemas[path].safeParse(json)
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
  tagTypes: ['Settings', 'Health'],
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
    testConnection: build.mutation<z.infer<typeof healthSchema>, Connection>({
      query: (connection) => ({ path: '/api/health', connection }),
    }),
  }),
})

export function message(error: unknown, fallback: string) {
  return typeof error === 'object' && error && 'message' in error && typeof error.message === 'string'
    ? error.message : fallback
}

