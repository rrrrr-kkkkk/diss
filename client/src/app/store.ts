import { configureStore } from '@reduxjs/toolkit'
import { useDispatch, useSelector } from 'react-redux'
import { api } from './apiSlice'
import { globalSlice } from './globalSlice'
import { documentsSlice } from '../pages/DocumentsPage/documentsSlice'

export const store = configureStore({
  reducer: { global: globalSlice.reducer, documents: documentsSlice.reducer, [api.reducerPath]: api.reducer },
  middleware: (defaults) => defaults().concat(api.middleware),
  devTools: false,
})
export const useAppDispatch = useDispatch.withTypes<typeof store.dispatch>()
export const useAppSelector = useSelector.withTypes<ReturnType<typeof store.getState>>()
