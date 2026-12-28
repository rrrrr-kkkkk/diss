import { expect, it } from 'vitest'
import { settingsCatalog } from './validation'

it('validates editable runtime values', () => {
  expect(settingsCatalog.max_parallel_jobs.schema.parse('16')).toBe(16)
  expect(settingsCatalog.max_parallel_jobs.schema.safeParse('17').success).toBe(false)
  expect(settingsCatalog.max_parallel_jobs.schema.safeParse('1.5').success).toBe(false)
  expect(settingsCatalog.daily_briefing_time.schema.safeParse('24:00').success).toBe(false)
  expect(settingsCatalog.api_port.schema.safeParse('65536').success).toBe(false)
})
