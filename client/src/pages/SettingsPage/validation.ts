import { z } from 'zod'
import type { SettingValue } from '../../app/apiSlice'

const integer = (max: number) => z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(max))
export const settingsCatalog = {
  request_timeout_seconds: { label: 'Request time-out (seconds)', schema: integer(120), error: 'Enter a whole number between 1 and 120.' },
  log_level: { label: 'Log level', schema: z.enum(['debug', 'info', 'warning', 'error']), options: ['debug', 'info', 'warning', 'error'] },
  daily_briefing_time: { label: 'Daily briefing time', schema: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), error: 'Enter a 24-hour time in HH:MM format.' },
  max_parallel_jobs: { label: 'Max parallel background jobs', schema: integer(16), error: 'Enter a whole number between 1 and 16.' },
  api_port: { label: 'API port', schema: integer(65535), error: 'Enter a port between 1 and 65535.' },
  trash_retention_days: { label: 'Trash retention (days)', schema: integer(3650), error: 'Enter a whole number between 1 and 3,650.' },
  data_folder: { label: 'Data folder', schema: z.string().max(512).refine((value) => !!value.trim()), error: 'Enter a data folder.' },
} satisfies Record<string, { label: string; schema: z.ZodType<SettingValue, z.ZodTypeDef, unknown>; error?: string; options?: string[] }>

export function settingDefinition(key: string) {
  if (!Object.hasOwn(settingsCatalog, key)) return undefined
  return settingsCatalog[key as keyof typeof settingsCatalog]
}
