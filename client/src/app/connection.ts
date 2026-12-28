import { z } from 'zod'

const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

export const address = z.string().trim().transform((input, context) => {
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : `http://${input}`)
    if (!loopback.has(url.hostname) || !['http:', 'https:'].includes(url.protocol)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error()
    return url.origin
  } catch {
    context.addIssue({ code: 'custom', message: 'Enter a local backend address such as 127.0.0.1:8000.' })
    return z.NEVER
  }
})

export const connectionSchema = z.object({
  origin: address,
  token: z.string().regex(/^[!-~]+$/, 'Paste the access token without spaces.'),
})
export type Connection = z.infer<typeof connectionSchema>

export const jwtValue = z.string().regex(/^[\w-]+\.[\w-]+\.[\w-]+$/)
const sessionSchema = connectionSchema.extend({ token: jwtValue })
const sessionKey = 'lumi.connection'

export function loadConnection(): Connection | null {
  try {
    const result = sessionSchema.safeParse(JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null'))
    if (!result.success) sessionStorage.removeItem(sessionKey)
    return result.success ? result.data : null
  } catch {
    return null
  }
}

export function saveConnection(connection: Connection | null) {
  try {
    if (connection) sessionStorage.setItem(sessionKey, JSON.stringify(connection))
    else sessionStorage.removeItem(sessionKey)
  } catch {
    // The current tab can still connect with its in-memory credentials.
  }
}
