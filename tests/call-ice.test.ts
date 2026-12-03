import { describe, expect, it, vi } from 'vitest'
import { MeteredIce } from '../src/server/call-ice.js'

describe('Metered ICE provider', () => {
  it('warms expiring credentials before use, keeps secrets server-side, and supplies the full transport list', async () => {
    let now = Date.now()
    const calls: URL[] = []
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input)); calls.push(url)
      if (url.pathname === '/api/v1/turn/credential') return Response.json({ apiKey: 'scoped-test-key' })
      return Response.json([{ urls: 'stun:relay.test:80' }, { urls: 'turn:relay.test:80', username: 'temporary', credential: 'password' }, { urls: 'turns:relay.test:443?transport=tcp', username: 'temporary', credential: 'password' }])
    })
    const provider = new MeteredIce({ domain: 'test.metered.live', secretKey: 'server-secret', fetch: fetcher as typeof fetch, clock: () => now })
    await provider.start()
    try {
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
      expect((await provider.configuration()).relayAvailable).toBe(false)
      now += 120_001
      const config = await provider.configuration()
      expect(config.relayAvailable).toBe(true)
      expect(config.iceServers).toHaveLength(3)
      expect(JSON.stringify(config)).not.toContain('server-secret')
      expect(JSON.stringify(config)).not.toContain('scoped-test-key')
      expect(calls[0].searchParams.get('secretKey')).toBe('server-secret')
      expect(calls[1].searchParams.get('apiKey')).toBe('scoped-test-key')
    } finally { provider.close() }
  })
  it('falls back to direct STUN on outages and rejects arbitrary provider hosts', async () => {
    expect(() => new MeteredIce({ domain: 'attacker.test', secretKey: 'unused' })).toThrow()
    const provider = new MeteredIce({ domain: 'test.metered.live', secretKey: 'unused', fetch: vi.fn(async () => { throw new Error('network') }) as typeof fetch })
    provider.start()
    try {
      expect(await provider.configuration()).toMatchObject({ relayAvailable: false, iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] })
    } finally { provider.close() }
  })
})
