export type CalendarView = 'Day' | 'Week' | 'Month'
const isoDay = (date: Date) => date.toISOString().slice(0, 10)
const atUtc = (date: string) => new Date(date + 'T00:00:00Z')

export function addDays(date: string, amount: number) {
  const value = atUtc(date)
  value.setUTCDate(value.getUTCDate() + amount)
  return isoDay(value)
}

export function zonedDay(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const value = (type: string) => parts.find((part) => part.type === type)?.value
  return [value('year'), value('month'), value('day')].join('-')
}

export type WeekStart = 0 | 1

export function weekStart(date: string, firstDay: WeekStart = 1) {
  return addDays(date, -((atUtc(date).getUTCDay() - firstDay + 7) % 7))
}

export function visibleDays(date: string, view: CalendarView, firstDay: WeekStart = 1) {
  const first = view === 'Day' ? date : weekStart(view === 'Month' ? date.slice(0, 7) + '-01' : date, firstDay)
  const nextMonth = view === 'Month' ? navigateDate(date, 'Month', 1) : date
  const monthSpan = (atUtc(nextMonth).valueOf() - atUtc(first).valueOf()) / 86_400_000
  const count = view === 'Day' ? 1 : view === 'Week' ? 7 : Math.ceil(monthSpan / 7) * 7
  return Array.from({ length: count }, (_, index) => addDays(first, index))
}

export function navigateDate(date: string, view: CalendarView, direction: number) {
  if (view === 'Month') {
    const first = atUtc(date.slice(0, 7) + '-01')
    first.setUTCMonth(first.getUTCMonth() + direction)
    return isoDay(first)
  }
  return addDays(date, direction * (view === 'Week' ? 7 : 1))
}

export function dateLabel(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(atUtc(date))
}

export function addMinutes(local: string, minutes: number) {
  const stamp = new Date(local + 'Z')
  return new Date(stamp.valueOf() + minutes * 60_000).toISOString().slice(0, 16)
}
