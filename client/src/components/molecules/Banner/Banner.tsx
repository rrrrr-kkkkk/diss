import type { ReactNode } from 'react'
import styles from './Banner.module.scss'

export function Banner({ tone, children, action }: { tone: 'warning' | 'error' | 'assist' | 'success'; children: ReactNode; action?: ReactNode }) {
  return <div className={`${styles.banner} ${styles[tone]}`} role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}>
    <span>{children}</span>{action}
  </div>
}
