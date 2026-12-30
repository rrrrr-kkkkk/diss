import { z } from 'zod'
import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { jobSchema } from '../../features/work/workApi'

const evaluation = z.object({ created_at: z.string(), score: z.number(), total: z.number() })
const file = z.object({ folder_id: z.string(), path: z.string(), issue: z.string().nullable() })
const filePage = z.object({ items: z.array(file), total: z.number(), offset: z.number() })
const evaluationPage = z.object({ items: z.array(evaluation.extend({ id: z.number() })), total: z.number(), offset: z.number() })
const reply = z.object({
  answer: z.string(), method: z.string(), model: z.string().nullable(), model_notice: z.string().nullable(),
  sources: z.array(z.object({ folder_id: z.string(), path: z.string(), location: z.string(), text: z.string() })),
  contradictions: z.array(z.object({ subject: z.string(), sources: z.array(z.number()) })),
})

export type KnowledgeReply = z.infer<typeof reply>
export type KnowledgeMode = 'documents' | 'research' | 'table'
type FolderRequest = { connection: Connection; folder_id: string }

export const knowledgeApi = api.injectEndpoints({
  endpoints: (build) => ({
    indexedFiles: build.query<z.infer<typeof filePage>, FolderRequest & { offset: number; limit: number; q: string }>({
      serializeQueryArgs: ({ queryArgs: { connection, ...page } }) => ({ origin: connection.origin, ...page }),
      query: ({ connection, folder_id, ...filters }) => ({ connection, schema: filePage,
        path: `/api/v1/knowledge/files/${folder_id}?${new URLSearchParams({ q: filters.q, offset: String(filters.offset), limit: String(filters.limit) })}` }),
    }),
    evaluationHistory: build.query<z.infer<typeof evaluationPage>, { connection: Connection; offset: number; limit: number }>({
      serializeQueryArgs: ({ queryArgs: { connection, ...page } }) => ({ origin: connection.origin, ...page }),
      query: ({ connection, offset, limit }) => ({ connection, schema: evaluationPage,
        path: `/api/v1/knowledge/evaluations?offset=${offset}&limit=${limit}` }),
    }),
    indexKnowledge: build.mutation<z.infer<typeof jobSchema>, FolderRequest & { repair: boolean }>({
      query: ({ connection, ...body }) => ({ connection, path: '/api/v1/knowledge/index', method: 'POST', body, schema: jobSchema }),
    }),
    askKnowledge: build.mutation<KnowledgeReply, FolderRequest & { question: string; mode: KnowledgeMode; use_model: boolean }>({
      query: ({ connection, ...body }) => ({ connection, path: '/api/v1/knowledge/ask', method: 'POST', body, schema: reply }),
    }),
    evaluateKnowledge: build.mutation<z.infer<typeof evaluation>, Connection>({
      query: (connection) => ({ connection, path: '/api/v1/knowledge/evaluate', method: 'POST', schema: evaluation }),
    }),
  }),
})
