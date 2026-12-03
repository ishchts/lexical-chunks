import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallsEvent } from '../src/shared/calls.js'
import { CallClient } from '../src/web/call-client.js'

class Socket {
  static OPEN = 1
  static all: Socket[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  sent: Record<string, unknown>[] = []
  constructor() { Socket.all.push(this); queueMicrotask(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.() } }) }
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.readyState = 3; this.onclose?.() }
  receive(event: CallsEvent) { this.onmessage?.({ data: JSON.stringify(event) }) }
}
const partner = { id: randomUUID(), nickname: 'Partner', englishLevel: 'A2' as const }
let client: CallClient
let microphone: ReturnType<typeof vi.fn>
beforeEach(() => {
  Socket.all = []
  microphone = vi.fn()
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { RTCPeerConnection: class {} }))
  vi.stubGlobal('location', { href: 'http://localhost/', protocol: 'http:' })
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: microphone } })
  vi.stubGlobal('Audio', class { autoplay = false; srcObject = null; pause() {}; play() { return Promise.resolve() } })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/status') ? { enabled: true } : url.endsWith('/profile') ? { nickname: 'Learner', englishLevel: 'A2' } : [])))
  client = new CallClient(() => {})
})
afterEach(() => { client.stop(); vi.unstubAllGlobals() })
async function ready() {
  await client.start()
  const socket = Socket.all.at(-1)!
  socket.receive({ type: 'state', ready: true, occupiedElsewhere: false, call: null, partners: [partner], serverTime: Date.now() })
  await vi.waitFor(() => expect(client.getSnapshot().state?.ready).toBe(true))
  return socket
}
function stream() {
  const stop = vi.fn()
  return { stop, value: { getTracks: () => [{ stop }], getAudioTracks: () => [] } as unknown as MediaStream }
}

describe('browser call lifecycle', () => {
  it('survives the StrictMode setup-cleanup-setup cycle', async () => {
    const initial = client.start()
    client.stop()
    await client.start()
    await initial
    expect(client.getSnapshot()).toMatchObject({ loading: false, enabled: true, connected: true, error: '' })
    expect(Socket.all).toHaveLength(1)
  })
  it('stops a microphone permission result arriving after cancellation', async () => {
    const socket = await ready()
    let resolve!: (value: MediaStream) => void
    microphone.mockReturnValue(new Promise<MediaStream>(r => { resolve = r }))
    const pending = client.call(partner.id)
    client.end()
    const media = stream(); resolve(media.value)
    await pending
    expect(media.stop).toHaveBeenCalledOnce()
    expect(socket.sent.some(frame => frame.type === 'start')).toBe(false)
    expect(client.getSnapshot().microphoneBusy).toBe(false)
  })
  it('updates readiness immediately and reconciles it with the server after rejection', async () => {
    const socket = await ready()
    client.ready(false)
    expect(client.getSnapshot().state?.ready).toBe(false)
    client.ready(true)
    expect(client.getSnapshot().state?.ready).toBe(true)
    socket.receive({ type: 'error', message: 'Общение открыто в другой вкладке.' })
    socket.receive({ type: 'state', ready: false, occupiedElsewhere: true, call: null, partners: [], serverTime: Date.now() })
    await vi.waitFor(() => expect(client.getSnapshot().state).toMatchObject({ ready: false, occupiedElsewhere: true }))
    expect(client.getSnapshot().error).toContain('другой вкладке')
  })
  it('explains a denied microphone and does not initiate a call', async () => {
    const socket = await ready()
    microphone.mockRejectedValue(new Error('denied'))
    await client.call(partner.id)
    expect(client.getSnapshot().error).toContain('Разрешите доступ')
    expect(socket.sent).toContainEqual({ type: 'ready', ready: false })
    expect(socket.sent.some(frame => frame.type === 'start')).toBe(false)
  })
  it('releases the microphone after an unanswered or declined call', async () => {
    const socket = await ready(), media = stream()
    microphone.mockResolvedValue(media.value)
    await client.call(partner.id)
    const id = randomUUID()
    socket.receive({ type: 'state', ready: false, occupiedElsewhere: false, call: { id, caller: true, partner, phase: 'ringing', deadline: Date.now() + 30_000 }, partners: [], serverTime: Date.now() })
    socket.receive({ type: 'ended', callId: id, reason: 'declined' })
    await vi.waitFor(() => expect(media.stop).toHaveBeenCalledOnce())
    expect(client.getSnapshot()).toMatchObject({ state: { call: null, ready: false }, notice: 'Участник отклонил вызов.' })
  })
  it('stops the microphone if the socket is lost while permission is pending', async () => {
    const socket = await ready()
    let resolve!: (value: MediaStream) => void
    microphone.mockReturnValue(new Promise<MediaStream>(r => { resolve = r }))
    const pending = client.call(partner.id)
    socket.close()
    const media = stream(); resolve(media.value)
    await pending
    expect(media.stop).toHaveBeenCalledOnce()
    expect(socket.sent.some(frame => frame.type === 'start')).toBe(false)
  })
})
