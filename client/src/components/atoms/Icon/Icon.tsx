import type { CSSProperties } from 'react'
import { asset } from '../../../utils/assets'
import styles from './Icon.module.scss'

export function Icon({ name }: { name: string }) {
  const url = asset('icons', `${name}.svg`)
  return url ? <span aria-hidden="true" className={styles.icon} style={{ '--icon-url': `url("${url}")` } as CSSProperties} /> : null
}
