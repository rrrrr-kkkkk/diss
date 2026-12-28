import { useRef } from 'react'
import { message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { recordsApi, type LocalRecord } from './recordsApi'

export function useRecovery(connection: Connection) {
  const [runRecovery, state] = recordsApi.useActOnRecordMutation()
  const ids = useRef(new Map<string, string>())
  const running = useRef(false)
  const notify = useToast()

  async function restore(item: LocalRecord) {
    if (running.current) return false
    const key = `${item.id}:${item.version}`
    const operation_id = ids.current.get(key) ?? crypto.randomUUID()
    ids.current.set(key, operation_id)
    running.current = true
    try {
      await runRecovery({ connection, id: item.id, version: item.version, action: 'recover', operation_id }).unwrap()
      ids.current.delete(key)
      notify({ text: 'Item restored.' })
      return true
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not restore the item. Refresh and try again.') })
      return false
    } finally {
      running.current = false
    }
  }

  return { restore, isRestoring: state.isLoading }
}
