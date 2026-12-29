import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, message } from '../../app/apiSlice'
import type { Connection } from '../../app/connection'
import { useToast } from '../../components/organisms/ToastHost/ToastHost'
import { addDays, dateLabel, navigateDate, visibleDays, zonedDay, type CalendarView, type WeekStart } from '../../features/m3/calendarDates'
import { serviceApi, type EventInput, type Occurrence } from '../../features/m3/serviceApi'
import { EventEditor, TimeZone } from './EventEditor'
import styles from '../ServicePages.module.scss'

const views: CalendarView[] = ['Day', 'Week', 'Month']
const fullDate = { weekday: 'long', month: 'long', day: 'numeric' } as const
const clock = (value: string) => value.slice(11, 16)
const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0") + ":00")
function minute(value: string) {
  return Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16))
}
function dayEvents(events: Occurrence[], day: string, timed: boolean) {
  const visible = events.filter((event) => intersectsDay(event, day))
  if (!timed) return visible.map((event) => ({ event, position: undefined }))
  const rows = visible.map((event) => {
    const start = event.local_start.slice(0, 10) < day ? 0 : minute(event.local_start)
    const end = event.local_end.slice(0, 10) > day ? 1440 : minute(event.local_end)
    return { event, start, end: Math.max(start + 50, end) }
  }).sort((a, b) => a.start - b.start || a.end - b.end)
  let columns: number[] = []
  let groupEnd = -1
  const groups: { columns: number[]; rows: { event: Occurrence; start: number; end: number; column: number }[] }[] = []
  for (const row of rows) {
    if (row.start >= groupEnd) {
      columns = []
      groups.push({ columns, rows: [] })
      groupEnd = -1
    }
    const available = columns.findIndex((end) => end <= row.start)
    const column = available < 0 ? columns.length : available
    columns[column] = row.end
    groupEnd = Math.max(groupEnd, row.end)
    groups[groups.length - 1].rows.push({ ...row, column })
  }
  return groups.flatMap(({ columns, rows }) => rows.map(({ event, start, end, column }) => ({
    event, position: {
      top: Math.min(start / 14.4, 98) + '%',
      height: Math.min(end - start, 1440 - start) / 14.4 + '%',
      left: 'calc(' + (column / columns.length * 100) + '% + 2px)',
      width: 'calc(' + (100 / columns.length) + '% - 4px)',
    } satisfies CSSProperties,
  })))
}
function moveDay(event: KeyboardEvent<HTMLButtonElement>, date: string) {
  const distances: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
  if (!distances[event.key]) return
  const next = event.currentTarget.closest("section[aria-label=\"Calendar schedule\"]")
    ?.querySelector<HTMLButtonElement>("[data-date=\"" + addDays(date, distances[event.key]) + "\"]")
  if (next) { event.preventDefault(); next.focus() }
}
const intersectsDay = (event: Occurrence, date: string) => event.local_start.slice(0, 10) <= date && event.local_end.slice(0, 16) > date + 'T00:00'
const emptyEvent = (date: string, zone: string): EventInput => ({
  title: '', start_local: date + 'T09:00', end_local: date + 'T10:00', timezone: zone, repeat: 'none', ends_on: null,
})

export function CalendarPage({ connection }: { connection: Connection }) {
  const settings = api.useSettingsQuery(connection)
  const configuredZone = settings.data?.find(({ key }) => key === 'default_timezone')?.active_value
  const [zoneChoice, setZone] = useState('')
  const zone = zoneChoice || (typeof configuredZone === 'string' ? configuredZone : 'Asia/Kolkata')
  const today = zonedDay(new Date(), zone)
  const [calendarSearch] = useSearchParams()
  const [dateChoice, setDate] = useState(() => {
    const value = calendarSearch.get('date') ?? ''
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number(value.slice(0, 4)) > 1 && Number(value.slice(0, 4)) < 9999
      && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value) ? value : ''
  })
  const date = dateChoice || today
  const schedule = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<CalendarView>('Week')
  const [firstDay, setFirstDay] = useState<WeekStart>(1)
  const [inspected, setInspected] = useState<{ id: string; occurrence: string }>()
  const [selected, setSelected] = useState<Occurrence>()
  const [draft, setDraft] = useState<EventInput>()
  const days = visibleDays(date, view, firstDay)
  const query = serviceApi.useCalendarQuery({ connection, start: days[0], end: addDays(days[days.length - 1], 1), timezone: zone },
    { refetchOnMountOrArgChange: true })
  const events = query.currentData ?? []
  const detail = events.find((event) => event.id === inspected?.id && event.occurrence === inspected.occurrence) ?? events.find((event) => event.local_start.startsWith(date)) ?? events[0]
  const now = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).split(':').map(Number)
  const nowTop = (now[0] * 60 + now[1]) / 14.4 + '%'
  const exceptions = events.filter((event) => event.exception)
  const notify = useToast()
  const [editException, updating] = serviceApi.useEditExceptionMutation()

  const hasSchedule = !query.isError && !query.isLoading
  useEffect(() => {
    if (view !== "Month" && schedule.current) schedule.current.scrollTop = 7 * 34
  }, [view, hasSchedule])

  function open(event: Occurrence) {
    setSelected(event)
    setDraft(undefined)
  }

  function create(day = date) {
    setSelected(undefined)
    setDraft(emptyEvent(day, zone))
  }

  async function exception(event: Occurrence, action: 'skip' | 'undo') {
    try {
      await editException({ connection, id: event.id, version: event.version, occurrence: event.occurrence, action, operation_id: crypto.randomUUID() }).unwrap()
      setSelected(undefined)
      notify({ text: action === 'skip' ? 'Occurrence skipped.' : 'Occurrence restored.' })
    } catch (error) {
      notify({ tone: 'error', text: message(error, 'Could not update the occurrence.') })
      void query.refetch()
    }
  }

  const heading = view === 'Day' ? dateLabel(date, fullDate) : view === 'Month'
    ? dateLabel(date, { month: 'long', year: 'numeric' })
    : dateLabel(days[0], { month: 'short', day: 'numeric' }) + ' – ' + dateLabel(days[6], { month: 'short', day: 'numeric', year: 'numeric' })

  return <section className={styles.page} aria-labelledby="calendar-title">
    <header className={styles.calendarHeader}>
      <div><h1 id="calendar-title">Calendar</h1><p>{view === 'Week' ? 'Week of ' : ''}{heading}</p></div>
      <div className={styles.calendarControls}>
        <TimeZone label="Display time zone" value={zone} onChange={setZone} compact />
        <div className={styles.segment} aria-label="Calendar view">
          {views.map((option) => <button key={option} aria-pressed={option === view} onClick={() => setView(option)}>{option}</button>)}
        </div>
        {view !== 'Day' && <select aria-label="Week starts on" value={firstDay} onChange={(event) => setFirstDay(event.target.value === '0' ? 0 : 1)}>
          <option value={1}>Mon start</option><option value={0}>Sun start</option>
        </select>}
        <div className={styles.dateNavigation}>
          <button className={styles.iconButton} aria-label={'Previous ' + view.toLowerCase()} onClick={() => setDate(navigateDate(date, view, -1))}><span aria-hidden="true">‹</span></button>
          <button onClick={() => setDate('')}>Today</button>
          <button className={styles.iconButton} aria-label={'Next ' + view.toLowerCase()} onClick={() => setDate(navigateDate(date, view, 1))}><span aria-hidden="true">›</span></button>
        </div>
        <button className={styles.primary} onClick={() => create()}><span aria-hidden="true">+</span> New event</button>
      </div>
    </header>
    <div className={styles.calendarLayout} data-view={view} data-exceptions={!!exceptions.length}>
      <section className={styles.surface} aria-label="Calendar schedule">
        {query.isError ? <div className={styles.errorPanel} role="alert">{message(query.error, 'Could not load the calendar.')} <button onClick={() => void query.refetch()}>Retry</button></div>
          : query.isLoading ? <div className={styles.loadingSchedule} role="status">Loading calendar…</div>
          : <div ref={schedule} className={styles.scroll + (view === "Month" ? "" : " " + styles.scheduleScroll)} tabIndex={0} aria-label={view + ' calendar'} aria-busy={query.isFetching}>
            {view === 'Month' && <div className={styles.weekdays}>{days.slice(0, 7).map((day) => <span key={day}>{dateLabel(day, { weekday: 'short' })}</span>)}</div>}
            <div className={view === 'Day' ? styles.dayGrid : view === 'Month' ? styles.monthGrid : styles.weekGrid}>
              {view !== "Month" && <div className={styles.hours} aria-hidden="true"><span>Time</span><div>{hours.map((hour) => <span key={hour}>{hour}</span>)}</div></div>}
              {days.map((day) => <section className={styles.day} key={day} data-adjacent={view === 'Month' && day.slice(0, 7) !== date.slice(0, 7)}>
                <button className={styles.dateCell} data-date={day} onKeyDown={(event) => moveDay(event, day)}
                  aria-description={'New event on ' + dateLabel(day, fullDate)}
                  aria-current={day === today ? 'date' : undefined} onClick={() => create(day)}>
                  {view !== 'Month' && <span>{dateLabel(day, { weekday: 'short' })}</span>}<strong>{Number(day.slice(-2))}</strong>
                </button>
                <div className={styles.dayEvents} data-timed={view !== "Month"}>
                  {view !== 'Month' && day === today && <span className={styles.nowLine} style={{ top: nowTop }} aria-hidden="true" />}
                  {dayEvents(events, day, view !== 'Month').map(({ event, position }) => <button
                    className={styles.event} type="button" key={event.id + event.occurrence}
                    style={position} data-clash={event.clash} data-skipped={event.exception === 'skipped'} data-repeat={event.series.repeat !== 'none'} data-dst={event.dst_change} title={event.event.title} onClick={() => {
                      setInspected({ id: event.id, occurrence: event.occurrence })
                      if (view !== 'Month') open(event)
                    }}>
                    <strong>{event.event.title}{event.series.repeat !== 'none' && <span aria-label='Repeats'> ↻</span>}</strong>
                    <span>{event.local_start.slice(0, 10) < day ? 'Continues' : clock(event.local_start)}{event.event.timezone !== zone ? ' · ' + clock(event.source_start) + ' ' + event.event.timezone.split('/').at(-1) : ''}{event.clash ? ' · Clash' : ''}{event.dst_change ? ' · Clock change' : ''}</span>
                    {view !== 'Month' && event.exception && <small>{event.exception === 'skipped' ? 'Skipped' : 'Changed occurrence'}</small>}
                  </button>)}
                </div>
              </section>)}
            </div>
          </div>}
      </section>
      {(view === 'Month' || !!exceptions.length) && <aside className={styles.side} aria-label="Calendar details">
        {view === 'Month' && <>
          <section className={styles.card}>
            <h2>{detail?.event.title ?? 'Event details'}</h2>
            {detail ? <>
              <p>{dateLabel(detail.local_start.slice(0, 10), fullDate)}{detail.series.repeat !== 'none' ? ' · Repeats ' + detail.series.repeat : ''}</p>
              <dl className={styles.timeDetails}>
                <div><dt>Your time · {zone}</dt><dd>{clock(detail.local_start)}–{clock(detail.local_end)}</dd></div>
                <div><dt>Event time · {detail.event.timezone}</dt><dd>{clock(detail.source_start)}–{clock(detail.source_end)}</dd></div>
              </dl>
              {detail.dst_change && <p className={styles.clockNote}>Clock change in {detail.event.timezone}. This occurrence is shown at {clock(detail.local_start)} in your time zone.</p>}
              {detail.clash && <p className={styles.errorPanel}>Clashes with another event.</p>}
              <button onClick={() => open(detail)}>Edit event</button>
            </> : <p>Select an event to see its time zones.</p>}
          </section>
          <section className={styles.card}><h2>Legend</h2><ul className={styles.legend}>
            <li>Event</li><li>Repeat</li><li>Clash</li><li>Clock change</li>
          </ul></section>
        </>}
        {!!exceptions.length && <section className={styles.card}><h2>Series exceptions</h2>
          {exceptions.map((event) => <div className={styles.exceptionRow} key={event.id + event.occurrence}>
            <button className={styles.link} onClick={() => open(event)}>{event.event.title} · {event.exception}</button>
            <button disabled={updating.isLoading} onClick={() => void exception(event, 'undo')}>Undo</button>
          </div>)}
        </section>}
      </aside>}
    </div>
    {(draft || selected) && <EventEditor key={selected?.id + ':' + selected?.occurrence || 'new'} connection={connection}
      initial={draft ?? selected!.event} occurrence={selected} displayZone={zone}
      onClose={() => { setDraft(undefined); setSelected(undefined) }} onRefresh={() => void query.refetch()}
      onException={selected ? (action) => void exception(selected, action) : undefined} busy={updating.isLoading} />}
  </section>
}
