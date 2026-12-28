import { describe, expect, it } from 'vitest'
import { address, connectionSchema } from './connection'

describe('local connection', () => {
  it('normalizes loopback addresses', () => {
    expect(address.parse('127.0.0.1:8000')).toBe('http://127.0.0.1:8000')
    expect(address.parse('http://[::1]:8000')).toBe('http://[::1]:8000')
  })

  it.each(['http://example.com', 'http://127.0.0.1@evil.example', 'http://localhost/?token=secret', 'file:///lumi', 'localhost:8000/api'])('rejects %s', (input) => {
    expect(address.safeParse(input).success).toBe(false)
  })

  it('detects whitespace instead of silently changing tokens', () => {
    expect(connectionSchema.safeParse({ origin: 'localhost:8000', token: 'token ' }).success).toBe(false)
  })
})
