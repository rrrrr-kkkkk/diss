import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'

export const assistantNames = ['all', 'general', 'personal', 'task', 'calendar', 'documents', 'research', 'table',
  'meeting', 'presentation', 'email'] as const
export const actionNames = ['model', 'read_documents', 'index_folder', 'create_task', 'complete_task', 'create_event', 'move_event', 'remember_preference', 'external_tool', 'send_email', 'run_plugin'] as const
const assistant = z.enum(assistantNames)
const action = z.enum(actionNames)
const ruleDecision = z.enum(['allow', 'approval', 'deny'])
const rule = z.object({
  assistant, actions: z.partialRecord(action, ruleDecision), folders: z.array(z.string()).nullable(),
  daily_budget_usd: z.number().nullable(),
})
const policy = z.object({
  rules: z.array(rule), approval_minutes: z.number(), spend_alert_usd: z.number(),
  file_alert_count: z.number(), private_terms: z.array(z.string()), version: z.number(),
})
export const approvalSchema = z.object({
  id: z.string(), assistant: z.string(), action: z.string(), status: z.string(), reason: z.string(),
  preview: z.record(z.string(), z.unknown()), created_at: z.string(), expires_at: z.string(), result: z.unknown(),
})
const decision = z.object({ approval: approvalSchema, result: z.record(z.string(), z.unknown()).nullable() })
const sampleResult = z.object({ decision: z.string(), reason: z.string() })
const auditPage = z.object({
  items: z.array(z.object({
    sequence: z.number(), created_at: z.string(), assistant: z.string(), action: z.string(), decision: z.string(),
    reason: z.string(), amount: z.number(),
  })), has_more: z.boolean(), total: z.number(), offset: z.number(), through: z.number(),
})
const verification = z.object({ valid: z.boolean(), checked: z.number(), invalid_sequence: z.number().nullable() })
const privacy = z.object({
  items: z.array(z.object({
    scope: z.string(), original: z.string().nullable(), placeholder: z.string(), category: z.string(), created_at: z.string(),
  })), has_more: z.boolean(),
})
const alerts = z.object({ items: z.array(z.object({ kind: z.string(), message: z.string() })) })
const exportPayload = z.object({
  format: z.string(), schema: z.string(), created_at: z.string(), includes_private_mappings: z.boolean(),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
})
const erase = z.object({ verified: z.boolean(), tables_checked: z.number() })

export type SafetyPolicy = z.infer<typeof policy>
export type SafetyRule = z.infer<typeof rule>
export type Approval = z.infer<typeof approvalSchema>
export type RuleAssistant = z.infer<typeof assistant>
export type RuleAction = z.infer<typeof action>
export type RuleDecision = z.infer<typeof ruleDecision>
type Sample = { assistant: RuleAssistant; action: RuleAction; folder_id: string | null; policy?: Partial<Omit<SafetyPolicy, 'version'>> }
const base = '/api/v1/safety'

export const safetyApi = api.injectEndpoints({
  endpoints: (build) => ({
    safetyRules: build.query<SafetyPolicy, Connection>({
      query: (connection) => ({ connection, path: `${base}/rules`, schema: policy }),
      providesTags: ['SafetyRules'],
    }),
    savePermissions: build.mutation<SafetyPolicy, { connection: Connection; body: Pick<SafetyPolicy, 'rules' | 'version'> }>({
      query: ({ connection, body }) => ({ connection, path: `${base}/rules/permissions`, method: 'PATCH', body, schema: policy }),
      invalidatesTags: (result) => result ? ['SafetyRules'] : [],
    }),
    saveWorkspaceSafety: build.mutation<SafetyPolicy, { connection: Connection; body: Omit<SafetyPolicy, 'rules'> }>({
      query: ({ connection, body }) => ({ connection, path: `${base}/rules/settings`, method: 'PATCH', body, schema: policy }),
      invalidatesTags: (result) => result ? ['SafetyRules'] : [],
    }),
    testSafetyRule: build.mutation<z.infer<typeof sampleResult>, { connection: Connection; body: Sample }>({
      query: ({ connection, body }) => ({ connection, path: `${base}/rules/test`, method: 'POST', body, schema: sampleResult }),
    }),
    approvals: build.query<Approval[], Connection>({
      query: (connection) => ({ connection, path: `${base}/approvals`, schema: z.array(approvalSchema) }),
      providesTags: ['Approvals'],
    }),
    decideApproval: build.mutation<z.infer<typeof decision>, { connection: Connection; id: string; decision: 'approve' | 'deny' }>({
      query: ({ connection, id, decision: choice }) => ({
        connection, path: `${base}/approvals/${id}`, method: 'POST', body: { decision: choice }, schema: decision,
      }),
      invalidatesTags: ['Approvals', 'Records', 'History', 'Calendar', 'ModelReply'],
    }),
    safetyAudit: build.query<z.infer<typeof auditPage>, { connection: Connection; q: string; offset: number; limit: number; through?: number }>({
      serializeQueryArgs: ({ queryArgs: { connection, ...page } }) => ({ origin: connection.origin, ...page }),
      query: ({ connection, q, offset, limit, through }) => {
        const params = new URLSearchParams({ q, offset: String(offset), limit: String(limit) })
        if (through !== undefined) params.set('through', String(through))
        return { connection, path: `${base}/audit?${params}`, schema: auditPage }
      },
    }),
    verifySafetyAudit: build.mutation<z.infer<typeof verification>, Connection>({
      query: (connection) => ({ connection, path: `${base}/audit/verify`, method: 'GET', schema: verification }),
    }),
    privacyMappings: build.mutation<z.infer<typeof privacy>, { connection: Connection; offset: number; reveal: boolean }>({
      query: ({ connection, offset, reveal }) => ({
        connection, path: `${base}/privacy?offset=${offset}&reveal=${reveal}`, method: 'GET', schema: privacy,
      }),
    }),
    safetyAlerts: build.query<z.infer<typeof alerts>, Connection>({
      query: (connection) => ({ connection, path: `${base}/alerts`, schema: alerts }),
    }),
    exportWorkspace: build.mutation<z.infer<typeof exportPayload>, Connection>({
      query: (connection) => ({ connection, path: `${base}/export`, method: 'GET', schema: exportPayload }),
    }),
    eraseWorkspace: build.mutation<z.infer<typeof erase>, { connection: Connection; confirmation: string }>({
      query: ({ connection, confirmation }) => ({
        connection, path: `${base}/erase`, method: 'POST', body: { confirmation }, schema: erase,
      }),
    }),
  }),
})
