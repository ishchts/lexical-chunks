import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { buildApp } from '../src/server/app.js'
import { migrationsFolder } from '../src/server/database.js'
import { sessions, users } from '../src/server/schema.js'
import type { CallsCommand, CallsEvent } from '../src/shared/calls.js'

const postgres = new PGlite()
const db = drizzle(postgres)
let app: FastifyInstance, now: number
let credentials: { id: string; cookie: string; tokenHash: string }[]
const sockets: WebSocket[] = []
beforeAll(async () => { await migrate(db, { migrationsFolder }) }, 15_000)
afterAll(() => postgres.close())
beforeEach(async () => {
  await postgres.exec('TRUNCATE sessions, user_blocks, user_progress, users, progress, chunks')
  now = Date.UTC(2026, 11, 1)
  credentials = []
  for (const nickname of ['Alice', 'Bob', 'Chris']) {
    const [user] = await db.insert(users).values({ email: `${nickname}@example.test`, passwordHash: 'fixture', nickname, englishLevel: 'A2' }).returning()
    const token = randomBytes(32).toString('base64url'), tokenHash = createHash('sha256').update(token).digest('hex')
    await db.insert(sessions).values({ tokenHash, userId: user.id, expiresAt: now + 86_400_000 })
    credentials.push({ id: user.id, cookie: `lexical-session=${token}`, tokenHash })
  }
  app = buildApp(db, { clock: () => now, calls: { enabled: true, ice: async () => ({ iceServers: [{ urls: 'stun:example.test' }], expiresAt: now + 60_000, relayAvailable: false }) } })
  await app.ready()
})
afterEach(async () => { for (const socket of sockets.splice(0)) socket.terminate(); await app.close() })
function request(index: number, url: string, payload?: Record<string, unknown>) {
  return app.inject({ method: payload === undefined ? 'GET' : 'POST', url, headers: { cookie: credentials[index].cookie }, ...(payload === undefined ? {} : { payload }) })
}
async function connect(index: number) {
  const events: CallsEvent[] = []
  const socket = await app.injectWS(`/api/calls/socket?instanceId=${randomUUID()}`, { socket: new Socket(), headers: { host: 'localhost', origin: 'http://localhost', cookie: credentials[index].cookie } }, {
    onInit: ws => { ws.on('message', data => events.push(JSON.parse(data.toString()) as CallsEvent)) },
  })
  sockets.push(socket)
  await vi.waitFor(() => expect(events.some(e => e.type === 'state')).toBe(true))
  return {
    socket, events,
    state: () => events.filter(e => e.type === 'state').at(-1)! as Extract<CallsEvent, { type: 'state' }>,
    send: async (command: CallsCommand) => {
      const count = events.filter(e => e.type === 'heartbeat').length
      socket.send(JSON.stringify(command)); socket.send(JSON.stringify({ type: 'heartbeat' }))
      await vi.waitFor(() => expect(events.filter(e => e.type === 'heartbeat').length).toBeGreaterThan(count))
    },
  }
}

describe('communication API', () => {
  it('requires a session everywhere and a matching Origin for upgrade', async () => {
    for (const url of ['/api/calls/status', '/api/partners/profile', '/api/partners/blocks', `/api/calls/ice-servers?callId=${randomUUID()}`]) expect((await app.inject(url)).statusCode).toBe(401)
    await expect(app.injectWS(`/api/calls/socket?instanceId=${randomUUID()}`, { headers: { host: 'localhost', origin: 'https://elsewhere.test', cookie: credentials[0].cookie } })).rejects.toThrow('403')
    await expect(app.injectWS(`/api/calls/socket?instanceId=${randomUUID()}`, { headers: { host: 'localhost', cookie: credentials[0].cookie } })).rejects.toThrow('403')
    await expect(app.injectWS(`/api/calls/socket?instanceId=${randomUUID()}`, { headers: { host: 'localhost', origin: 'http://localhost' } })).rejects.toThrow('401')
  })
  it('saves only the owner profile, validates fields, and enforces case-insensitive uniqueness', async () => {
    expect((await request(0, '/api/partners/profile', { nickname: '  New_name ', englishLevel: 'B1' })).json()).toEqual({ nickname: 'New_name', englishLevel: 'B1' })
    expect((await request(1, '/api/partners/profile', { nickname: 'NEW_NAME', englishLevel: 'A2' })).statusCode).toBe(409)
    expect((await request(0, '/api/partners/profile', { nickname: 'ыыы', englishLevel: 'A2' })).statusCode).toBe(400)
    expect((await request(0, '/api/partners/profile', { nickname: 'Valid', englishLevel: 'Z1' })).statusCode).toBe(400)
    expect((await request(1, '/api/partners/profile')).json()).toEqual({ nickname: 'Bob', englishLevel: 'A2' })
    expect(JSON.stringify((await request(0, '/api/partners/profile')).json())).not.toContain('email')
  })
  it('coordinates two sockets, prevents profile edits while ready, and isolates signaling/ICE', async () => {
    const a = await connect(0), b = await connect(1), outsider = await connect(2)
    await a.send({ type: 'ready', ready: true }); await b.send({ type: 'ready', ready: true })
    expect(a.state().partners).toEqual([{ id: credentials[1].id, nickname: 'Bob', englishLevel: 'A2' }])
    expect((await request(0, '/api/partners/profile', { nickname: 'Changed', englishLevel: 'A1' })).statusCode).toBe(409)
    await a.send({ type: 'start', partnerId: credentials[1].id })
    const id = a.state().call!.id
    expect((await request(0, `/api/calls/ice-servers?callId=${id}`)).statusCode).toBe(403)
    await b.send({ type: 'accept', callId: id })
    expect((await request(0, `/api/calls/ice-servers?callId=${id}`)).json().relayAvailable).toBe(false)
    expect((await request(2, `/api/calls/ice-servers?callId=${id}`)).statusCode).toBe(403)
    const signal = { description: { type: 'offer' as const, sdp: 'private-sdp' } }
    await outsider.send({ type: 'signal', callId: id, signal })
    expect(b.events.some(e => e.type === 'signal')).toBe(false)
    await a.send({ type: 'signal', callId: id, signal })
    expect(b.events).toContainEqual({ type: 'signal', callId: id, signal })
    expect(outsider.events.some(e => e.type === 'signal')).toBe(false)
    expect(JSON.stringify(a.events)).not.toContain('@example.test')
  })
  it('blocks mutually, ends active attempts, and does not remove a reverse block', async () => {
    const a = await connect(0), b = await connect(1)
    await a.send({ type: 'ready', ready: true }); await b.send({ type: 'ready', ready: true })
    await a.send({ type: 'start', partnerId: credentials[1].id })
    expect((await request(0, '/api/partners/blocks', { action: 'block', partnerId: credentials[1].id })).statusCode).toBe(204)
    await vi.waitFor(() => expect(b.state().call).toBeNull())
    expect((await request(0, '/api/partners/blocks')).json()).toEqual([{ id: credentials[1].id, nickname: 'Bob', englishLevel: 'A2' }])
    await request(1, '/api/partners/blocks', { action: 'block', partnerId: credentials[0].id })
    await request(0, '/api/partners/blocks', { action: 'unblock', partnerId: credentials[1].id })
    await a.send({ type: 'ready', ready: true }); await b.send({ type: 'ready', ready: true })
    expect(a.state().partners).toEqual([])
    expect(b.state().partners).toEqual([])
    expect((await request(0, '/api/partners/blocks', { action: 'block', partnerId: credentials[0].id })).statusCode).toBe(400)
  })
  it('closes revoked and expired sessions, including active calls on logout', async () => {
    const a = await connect(0), b = await connect(1)
    await a.send({ type: 'ready', ready: true }); await b.send({ type: 'ready', ready: true })
    await a.send({ type: 'start', partnerId: credentials[1].id })
    expect((await request(0, '/api/auth/logout', {})).statusCode).toBe(204)
    await vi.waitFor(() => expect(b.state().call).toBeNull())
    await db.update(sessions).set({ expiresAt: now }).where(eq(sessions.tokenHash, credentials[1].tokenHash))
    b.socket.send(JSON.stringify({ type: 'heartbeat' }))
    await vi.waitFor(() => expect(b.socket.readyState).toBe(3))
  })
  it('keeps calls disabled by default without changing training or profiles', async () => {
    const disabled = buildApp(db, { clock: () => now })
    try {
      expect((await disabled.inject({ url: '/api/calls/status', headers: { cookie: credentials[0].cookie } })).json()).toEqual({ enabled: false })
      await disabled.ready()
      await expect(disabled.injectWS(`/api/calls/socket?instanceId=${randomUUID()}`, { headers: { host: 'localhost', origin: 'http://localhost', cookie: credentials[0].cookie } })).rejects.toThrow('503')
    } finally { await disabled.close() }
  })
})

it('upgrades an existing database and preserves account, session, and review progress', async () => {
  const legacy = new PGlite()
  try {
    for (const name of ['0000_initial', '0001_user_accounts', '0002_activate_a1_a2', '0003_add_a1_a2_general']) {
      await legacy.exec(readFileSync(new URL(`../drizzle/postgres/${name}.sql`, import.meta.url), 'utf8'))
    }
    const id = randomUUID()
    await legacy.query('INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)', [id, 'legacy@example.test', 'preserved'])
    await legacy.query("INSERT INTO chunks (id, ru, en, examples) VALUES ('retained', 'До', 'before', '[]')")
    await legacy.query("INSERT INTO user_progress (user_id, chunk_id, interval_ms, next_review_at) VALUES ($1, 'retained', 60000, 123456)", [id])
    await legacy.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('preserved-session', $1, 999999)", [id])
    await legacy.exec(readFileSync(new URL('../drizzle/postgres/0004_audio_calls.sql', import.meta.url), 'utf8'))
    expect((await legacy.query('SELECT nickname, english_level, password_hash FROM users')).rows).toEqual([{ nickname: null, english_level: null, password_hash: 'preserved' }])
    expect((await legacy.query('SELECT chunk_id, interval_ms FROM user_progress')).rows).toEqual([{ chunk_id: 'retained', interval_ms: 60000 }])
    expect((await legacy.query('SELECT token_hash FROM sessions')).rows).toEqual([{ token_hash: 'preserved-session' }])
    await expect(legacy.query("UPDATE users SET english_level='INVALID'")).rejects.toThrow()
    await expect(legacy.query('INSERT INTO user_blocks VALUES ($1,$1)', [id])).rejects.toThrow()
  } finally { await legacy.close() }
}, 15_000)
