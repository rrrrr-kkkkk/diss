import { describe, expect, it } from 'vitest'
import { addMinutes, navigateDate, visibleDays, weekStart, zonedDay } from './calendarDates'

describe('calendar wall dates', () => {
  it('starts weeks on Monday and renders only the weeks needed across month boundaries', () => {
    expect(weekStart('2026-03-29')).toBe('2026-03-23')
    expect(visibleDays('2026-03-29', 'Week', 0)[0]).toBe('2026-03-29')
    expect(visibleDays('2026-03-29', 'Month', 0)[0]).toBe('2026-03-01')
    const days = visibleDays('2026-03-29', 'Month')
    expect(days).toHaveLength(42)
    expect(days[0]).toBe('2026-02-23')
    expect(days[41]).toBe('2026-04-05')
    expect(visibleDays('2026-12-10', 'Month')).toHaveLength(35)
    expect(navigateDate('2026-01-31', 'Month', 1)).toBe('2026-02-01')
  })

  it('keeps date-only and midnight behavior independent of the browser zone', () => {
    const date = new Date('2026-03-29T20:30:00Z')
    expect(zonedDay(date, 'Asia/Kolkata')).toBe('2026-03-30')
    expect(zonedDay(date, 'Europe/Zurich')).toBe('2026-03-29')
    expect(addMinutes('2026-03-29T23:30', 60)).toBe('2026-03-30T00:30')
  })
})
