import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { CallHub, type CallPeer, type CallTransport } from '../src/server/call-hub.js'
import { parseCallsCommand, type CallsEvent } from '../src/shared/calls.js'

let now: number, hub: CallHub
beforeEach(() => { now = 1_000_000; hub = new CallHub(() => now) })
function peer(nickname: string, userId: string = randomUUID(), sessionKey: string = randomUUID(), instanceId: string = randomUUID()) {
  const events: CallsEvent[] = []
  const transport: CallTransport = { send: event => events.push(event), close: () => {} }
  const p = hub.connect(userId, instanceId, sessionKey, { nickname, englishLevel: 'A2' }, new Set(), transport)
  return { p, transport, events, state: () => events.filter(e => e.type === 'state').at(-1)! as Extract<CallsEvent, { type: 'state' }> }
}
function ready(...peers: CallPeer[]) { peers.forEach(p => hub.command(p, { type: 'ready', ready: true })) }
function start(a: ReturnType<typeof peer>, b: ReturnType<typeof peer>) {
  ready(a.p, b.p)
  hub.command(a.p, { type: 'start', partnerId: b.p.userId })
  return a.state().call!.id
}

describe('call coordinator', () => {
  it('lists ready partners, filters by nickname and level and excludes self', () => {
    const a = peer('Alice'), b = peer('Bob'), c = peer('Carla')
    ready(a.p, b.p)
    expect(a.state().partners.map(p => p.nickname)).toEqual(['Bob'])
    hub.command(a.p, { type: 'search', query: 'BO', level: 'A2' })
    expect(a.state().partners.map(p => p.nickname)).toEqual(['Bob'])
    hub.command(a.p, { type: 'search', query: '', level: 'C2' })
    expect(a.state().partners).toEqual([])
    expect(c.state().partners.map(p => p.nickname)).toEqual(['Alice', 'Bob'])
  })
  it('atomically reserves both participants and rejects competing and crossed calls', () => {
    const a = peer('Alice'), b = peer('Bob'), c = peer('Carla')
    const id = start(a, b)
    ready(c.p)
    expect(a.state().call?.id).toBe(id)
    expect(b.state().call?.caller).toBe(false)
    expect(c.state().partners).toEqual([])
    expect(() => hub.command(c.p, { type: 'start', partnerId: b.p.userId })).toThrow('недоступен')
    expect(() => hub.command(b.p, { type: 'start', partnerId: a.p.userId })).toThrow('Готов общаться')
  })
  it('requires a complete profile and explicit readiness from the caller', () => {
    const a = peer('Alice'), b = peer('Bob')
    ready(b.p)
    expect(() => hub.command(a.p, { type: 'start', partnerId: b.p.userId })).toThrow('Готов общаться')
    hub.updateProfile(a.p.userId, { nickname: null, englishLevel: null })
    expect(() => ready(a.p)).toThrow('профиль')
  })
  it('allows only the recipient to accept, and only the pair to relay SDP/ICE', () => {
    const a = peer('Alice'), b = peer('Bob'), c = peer('Carla')
    const id = start(a, b)
    hub.command(a.p, { type: 'accept', callId: id })
    expect(a.state().call?.phase).toBe('ringing')
    hub.command(b.p, { type: 'accept', callId: id })
    const signal = { description: { type: 'offer' as const, sdp: 'test-sdp' } }
    hub.command(c.p, { type: 'signal', callId: id, signal })
    expect(b.events.some(e => e.type === 'signal')).toBe(false)
    hub.command(a.p, { type: 'signal', callId: id, signal })
    expect(b.events.at(-1)).toEqual({ type: 'signal', callId: id, signal })
    expect(c.events.some(e => e.type === 'signal')).toBe(false)
    hub.command(a.p, { type: 'media', callId: id, connected: true })
    hub.command(b.p, { type: 'media', callId: id, connected: true })
    expect(a.state().call?.phase).toBe('active')
  })
  it.each(['decline', 'cancel', 'end'] as const)('ends %s and requires new readiness', action => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b)
    hub.command(action === 'decline' ? b.p : a.p, { type: action, callId: id })
    expect(a.state().call).toBeNull()
    expect(a.state().ready).toBe(false)
    expect(b.state().ready).toBe(false)
    expect(a.state().partners).toEqual([])
  })
  it('times out unanswered and accepted-but-unconnected calls', () => {
    const a = peer('Alice'), b = peer('Bob')
    start(a, b)
    now += 30_000
    hub.command(a.p, { type: 'heartbeat' }); hub.command(b.p, { type: 'heartbeat' }); hub.tick()
    expect(a.events).toContainEqual(expect.objectContaining({ type: 'ended', reason: 'timeout' }))
    // Refresh the connections after the heartbeat timeout.
    const c = peer('Chris'), d = peer('Daria')
    const id = start(c, d)
    hub.command(d.p, { type: 'accept', callId: id })
    now += 10_000
    hub.command(c.p, { type: 'heartbeat' }); hub.command(d.p, { type: 'heartbeat' })
    hub.tick()
    expect(c.state().call).toBeNull()
  })
  it('does not accept a late answer after the ringing deadline', () => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b)
    now += 30_001
    hub.command(b.p, { type: 'accept', callId: id })
    expect(a.state().call).toBeNull()
  })
  it('does not revive media after the recovery deadline even before the next tick', () => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b)
    hub.command(b.p, { type: 'accept', callId: id })
    hub.command(a.p, { type: 'media', callId: id, connected: true })
    hub.command(b.p, { type: 'media', callId: id, connected: true })
    hub.command(a.p, { type: 'media', callId: id, connected: false })
    now += 10_001
    hub.command(a.p, { type: 'media', callId: id, connected: true })
    expect(b.state().call).toBeNull()
  })
  it('allows a brief reconnect while ringing without restarting the thirty-second timer', () => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b), originalDeadline = a.state().call!.deadline
    hub.disconnect(b.p, b.transport)
    expect(a.state().call?.phase).toBe('ringing')
    now += 9000
    const transport = { send: () => {}, close: () => {} }
    hub.connect(b.p.userId, b.p.instanceId, b.p.sessionKey, b.p.profile, new Set(), transport)
    expect(a.state().call?.deadline).toBe(originalDeadline)
    hub.command(b.p, { type: 'accept', callId: id })
    expect(a.state().call?.phase).toBe('connecting')
    hub.disconnect(b.p, transport)
    now += 10_001
    hub.command(a.p, { type: 'heartbeat' }); hub.tick()
    expect(a.state().call).toBeNull()
  })
  it('does not resurrect a call on a socket reconnect after its recovery deadline', () => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b)
    hub.command(b.p, { type: 'accept', callId: id })
    hub.command(a.p, { type: 'media', callId: id, connected: true })
    hub.command(b.p, { type: 'media', callId: id, connected: true })
    hub.disconnect(b.p, b.transport)
    now += 10_001
    hub.connect(b.p.userId, b.p.instanceId, b.p.sessionKey, b.p.profile, new Set(), { send: () => {}, close: () => {} })
    expect(a.state().call).toBeNull()
    expect(a.state().ready).toBe(false)
  })
  it('recovers media within ten seconds and otherwise releases both accounts', () => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b)
    hub.command(b.p, { type: 'accept', callId: id })
    hub.command(a.p, { type: 'media', callId: id, connected: true })
    hub.command(b.p, { type: 'media', callId: id, connected: true })
    hub.command(a.p, { type: 'media', callId: id, connected: false })
    expect(b.state().call?.phase).toBe('recovering')
    now += 9000
    hub.command(a.p, { type: 'media', callId: id, connected: true })
    expect(b.state().call?.phase).toBe('active')
    hub.command(b.p, { type: 'media', callId: id, connected: false })
    now += 10_000
    hub.command(a.p, { type: 'heartbeat' }); hub.command(b.p, { type: 'heartbeat' }); hub.tick()
    expect(a.state().call).toBeNull()
    expect(b.state().ready).toBe(false)
  })
  it('keeps ownership on reconnect, but prevents takeover by another tab/device', () => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b)
    hub.command(b.p, { type: 'accept', callId: id })
    hub.command(a.p, { type: 'media', callId: id, connected: true }); hub.command(b.p, { type: 'media', callId: id, connected: true })
    const second = peer('Alice', a.p.userId)
    expect(second.state().occupiedElsewhere).toBe(true)
    expect(() => ready(second.p)).toThrow('другой вкладке')
    hub.disconnect(a.p, a.transport)
    const events: CallsEvent[] = []
    const resumed = hub.connect(a.p.userId, a.p.instanceId, a.p.sessionKey, a.p.profile, new Set(), { send: e => events.push(e), close: () => {} })
    expect(resumed).toBe(a.p)
    expect(b.state().call?.phase).toBe('active')
  })
  it('detects silent heartbeat loss and then applies the ten-second recovery window', () => {
    const a = peer('Alice'), b = peer('Bob')
    const id = start(a, b)
    hub.command(b.p, { type: 'accept', callId: id })
    hub.command(a.p, { type: 'media', callId: id, connected: true }); hub.command(b.p, { type: 'media', callId: id, connected: true })
    now += 10_000
    hub.command(b.p, { type: 'heartbeat' }); hub.tick()
    expect(b.state().call?.phase).toBe('recovering')
    now += 10_000
    hub.command(b.p, { type: 'heartbeat' }); hub.tick()
    expect(b.state().call).toBeNull()
  })
  it('blocks in both directions and terminates the current call immediately', () => {
    const a = peer('Alice'), b = peer('Bob')
    start(a, b)
    hub.updateBlocks(a.p.userId, new Set([b.p.userId]))
    expect(b.events).toContainEqual(expect.objectContaining({ type: 'ended', reason: 'blocked' }))
    ready(a.p, b.p)
    expect(a.state().partners).toEqual([])
    expect(b.state().partners).toEqual([])
    expect(() => hub.command(b.p, { type: 'start', partnerId: a.p.userId })).toThrow('недоступен')
  })
  it('revokes only the matching session and ignores stale call commands', () => {
    const a = peer('Alice'), b = peer('Bob'), spectator = peer('Alice', a.p.userId)
    const id = start(a, b)
    hub.revoke(spectator.p.sessionKey)
    expect(a.state().call?.id).toBe(id)
    hub.command(a.p, { type: 'end', callId: id })
    const newId = start(a, b)
    hub.command(b.p, { type: 'decline', callId: id })
    expect(a.state().call?.id).toBe(newId)
    hub.revoke(a.p.sessionKey)
    expect(b.state().call).toBeNull()
  })
})

it('rejects malformed frames and strips untrusted extra identity fields', () => {
  const callId = randomUUID()
  expect(parseCallsCommand({ type: 'ready', ready: 'true' })).toBeNull()
  expect(parseCallsCommand({ type: 'signal', callId, signal: { candidate: { candidate: 'x', sdpMid: {}, sdpMLineIndex: 0 } } })).toBeNull()
  expect(parseCallsCommand({ type: 'signal', callId, signal: { description: { type: 'offer', sdp: 'x'.repeat(40_000) } } })).toBeNull()
  expect(parseCallsCommand({ type: 'ready', ready: true, userId: randomUUID() })).toEqual({ type: 'ready', ready: true })
})
