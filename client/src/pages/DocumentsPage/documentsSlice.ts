import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import type { KnowledgeMode, KnowledgeReply } from './knowledgeApi'

export const documentTabs = ['Indexing & repair', 'Ask documents', 'Contradictions & quality'] as const

type DocumentsState = {
  tab: typeof documentTabs[number]
  selected: string
  mode: KnowledgeMode
  question: string
  useModel: boolean
  pending: string | null
  response: { folder: string; reply: KnowledgeReply } | null
  error: string
}

const initialState: DocumentsState = {
  tab: 'Indexing & repair', selected: '', mode: 'documents', question: '', useModel: true,
  pending: null, response: null, error: '',
}

export const documentsSlice = createSlice({
  name: 'documents',
  initialState,
  reducers: {
    update(state, { payload }: PayloadAction<Partial<Pick<DocumentsState, 'tab' | 'mode' | 'question' | 'useModel'>>>) {
      Object.assign(state, payload)
    },
    selectFolder(state, { payload }: PayloadAction<string>) {
      state.selected = payload
      state.response = null
      state.pending = null
      state.error = ''
    },
    start(state, { payload }: PayloadAction<string>) {
      state.pending = payload
      state.response = null
      state.error = ''
    },
    finish(state, { payload }: PayloadAction<{ id: string; response: DocumentsState['response']; error?: string }>) {
      if (state.pending !== payload.id) return
      state.pending = null
      state.response = payload.response
      state.error = payload.error ?? ''
    },
    reset: () => initialState,
  },
})
