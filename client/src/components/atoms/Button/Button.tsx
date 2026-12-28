import type { ButtonHTMLAttributes } from 'react'
import styles from './Button.module.scss'

export function Button({ primary, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return <button type="button" className={`${styles.button} ${primary ? styles.primary : ''} ${className}`} {...props} />
}
