import { api } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { asset } from '../../utils/assets'
import styles from './HomePage.module.scss'

export function HomePage({ connection }: { connection: Connection }) {
  const { data } = api.useHealthQuery(connection)
  const settings = api.useSettingsQuery(connection)
  const configuredZone = settings.data?.find((field) => field.key === 'default_timezone')?.active_value
  const timeZone = typeof configuredZone === 'string' ? configuredZone : 'Asia/Kolkata'
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(new Date()))
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const illustration = asset('illustrations', 'ill-success.svg')

  return <section className={styles.home}>
    <div className={styles.welcome}>
      {illustration && <img src={illustration} alt="" />}
      <h1>{data ? `${greeting}, ${data.profile.display_name}` : 'Lumi'}</h1>
      <p>Open Settings to manage your connection and runtime preferences.</p>
    </div>
    <div className={styles.composer}>
      <input aria-label="Message Lumi" placeholder="Message Lumi…" disabled />
      <button disabled>Send</button>
    </div>
  </section>
}
