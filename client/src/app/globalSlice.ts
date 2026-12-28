import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

export type Theme = 'light' | 'dark' | 'system'

function loadTheme(): Theme {
  try {
    const value = localStorage.getItem('lumi.theme')
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

export const globalSlice = createSlice({
  name: 'global',
  initialState: { theme: loadTheme(), requestTimeout: 30 },
  reducers: {
    setTheme(state, action: PayloadAction<Theme>) { state.theme = action.payload },
    setRequestTimeout(state, action: PayloadAction<number>) { state.requestTimeout = action.payload },
  },
})
