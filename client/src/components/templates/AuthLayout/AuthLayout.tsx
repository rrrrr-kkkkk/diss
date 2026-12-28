import type { ReactNode } from 'react'
import styles from './AuthLayout.module.scss'

export function AuthLayout({ children }: { children: ReactNode }) {
  return <main className={styles.layout}>{children}</main>
}
