import type { CSSProperties } from 'react'
import { asset } from '../../../utils/assets'
import styles from './Icon.module.scss'

export function Icon({ name }: { name: string }) {
  const url = asset('icons', `${name}.svg`)
  if (!url && (name === 'bell' || name === 'bell-ring')) return <svg aria-hidden="true"
    width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10 20a2 2 0 0 0 4 0M18 8a6 6 0 1 0-12 0v4c0 2-1 3-2 4h16c-1-1-2-2-2-4V8Z" />
    {name === 'bell-ring' && <path d="M4 4 2 7m18-3 2 3" />}
  </svg>
  return url ? <span aria-hidden="true" className={styles.icon} style={{ '--icon-url': `url("${url}")` } as CSSProperties} /> : null
}
