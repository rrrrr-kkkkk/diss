import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { message } from '../../../app/apiSlice'
import { Button } from '../../atoms/Button/Button'
import styles from './ToastHost.module.scss'

type Toast = {
  text: string
  tone?: 'success' | 'error'
  undo?: () => Promise<unknown>
}
type Notice = Toast & { id: string; expiresAt: number }
const ToastContext = createContext<(toast: Toast) => void>(() => {})

export function useToast() {
  return useContext(ToastContext)
}

function ToastItem({ notice, dismiss, notify }: {
  notice: Notice
  dismiss: (id: string) => void
  notify: (toast: Toast) => void
}) {
  useEffect(() => {
    const timeout = window.setTimeout(() => dismiss(notice.id), Math.max(0, notice.expiresAt - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [dismiss, notice.expiresAt, notice.id])

  async function undo() {
    if (!notice.undo || Date.now() >= notice.expiresAt) return
    dismiss(notice.id)
    try {
      await notice.undo()
      notify({ text: 'Item restored.' })
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not undo. Try restoring the item from Trash.') })
    }
  }

  return <div className={`${styles.toast} ${notice.tone === 'error' ? styles.error : styles.success}`}>
    <p role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p>
    {notice.undo && <Button onClick={() => void undo()}>Undo</Button>}
    <button type="button" className={styles.close} onClick={() => dismiss(notice.id)} aria-label="Dismiss notification">×</button>
  </div>
}

export function ToastHost({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([])
  const notify = useCallback((toast: Toast) => {
    const notice = { ...toast, id: crypto.randomUUID(), expiresAt: Date.now() + 5000 }
    setNotices((items) => [...items, notice])
  }, [])
  const dismiss = useCallback((id: string) => setNotices((items) => items.filter((item) => item.id !== id)), [])

  return <ToastContext.Provider value={notify}>
    {children}
    {notices.length > 0 && <section className={styles.stack} aria-label="Notifications">
      {notices.map((notice) => <ToastItem key={notice.id} notice={notice} dismiss={dismiss} notify={notify} />)}
    </section>}
  </ToastContext.Provider>
}
