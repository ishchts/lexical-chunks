import websocket from '@fastify/websocket'
import rateLimit from '@fastify/rate-limit'
import { and, eq, or } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { englishLevels, nicknamePattern, parseCallsCommand, type IceConfiguration, type PartnerProfile } from '../shared/calls.js'
import { CallError, CallHub, type CallTransport } from './call-hub.js'
import type { Database } from './database.js'
import { userBlocks, users } from './schema.js'
import { createSessions } from './sessions.js'

export type CallsOptions = { enabled?: boolean; ice?: () => Promise<IceConfiguration>; close?: () => void; start?: () => void }
type RequireAccount = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>
const uuid = { type: 'string', format: 'uuid' }

export function registerCalls(app: FastifyInstance, db: Database, secureCookies: boolean, clock: () => number, requireAccount: RequireAccount, options: CallsOptions = {}) {
  const hub = new CallHub(clock)
  const { readAccount, sessionHash } = createSessions(db, secureCookies, clock)
  let tail: Promise<unknown> = Promise.resolve()
  const callAttempts = new Map<string, number[]>()
  const serial = <T,>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work)
    tail = next.catch(() => {})
    return next
  }
  async function profile(userId: string): Promise<PartnerProfile> {
    const [row] = await db.select({ nickname: users.nickname, englishLevel: users.englishLevel }).from(users).where(eq(users.id, userId))
    return row ?? { nickname: null, englishLevel: null }
  }
  async function blocked(userId: string) {
    const rows = await db.select().from(userBlocks).where(or(eq(userBlocks.blockerId, userId), eq(userBlocks.blockedId, userId)))
    return new Set(rows.map(row => row.blockerId === userId ? row.blockedId : row.blockerId))
  }
  let ticker: ReturnType<typeof setInterval> | undefined
  app.addHook('onReady', async () => {
    if (!options.enabled) return
    options.start?.()
    ticker = setInterval(() => {
      hub.tick()
      for (const [userId, attempts] of callAttempts) if (attempts.every(time => time <= clock() - 60_000)) callAttempts.delete(userId)
    }, 1000)
    ticker.unref()
  })
  app.addHook('preClose', async () => { clearInterval(ticker); hub.shutdown(); options.close?.(); await tail })
  app.register(websocket, { options: { maxPayload: 40_000 } })
  app.register(async api => {
    api.addHook('onRequest', requireAccount)
    api.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store') })
    await api.register(rateLimit, { max: 60, timeWindow: '1 minute', hook: 'preHandler', keyGenerator: req => req.account!.id })
    api.get('/api/calls/status', () => ({ enabled: options.enabled === true }))
    api.get('/api/partners/profile', request => profile(request.account!.id))
    api.post<{ Body: { nickname: string; englishLevel: PartnerProfile['englishLevel'] } }>('/api/partners/profile', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['nickname', 'englishLevel'], properties: {
        nickname: { type: 'string', maxLength: 100 }, englishLevel: { type: 'string', enum: [...englishLevels] },
      } } },
    }, (request, reply) => serial(async () => {
      const userId = request.account!.id
      if (!hub.canEdit(userId)) return reply.code(409).send({ message: 'Выключите готовность перед изменением профиля.' })
      const nickname = request.body.nickname.trim()
      if (!nicknamePattern.test(nickname)) return reply.code(400).send({ message: 'Никнейм: 3–24 символа, латинские буквы, цифры и _.' })
      try {
        const [saved] = await db.update(users).set({ nickname, englishLevel: request.body.englishLevel }).where(eq(users.id, userId))
          .returning({ nickname: users.nickname, englishLevel: users.englishLevel })
        hub.updateProfile(userId, saved)
        return saved
      } catch (error) {
        const cause = (error as { cause?: { code?: string }; code?: string })
        if ((cause.cause?.code ?? cause.code) === '23505') return reply.code(409).send({ message: 'Этот никнейм уже занят.' })
        throw error
      }
    }))
    api.get('/api/partners/blocks', async request => db.select({ id: users.id, nickname: users.nickname, englishLevel: users.englishLevel })
      .from(userBlocks).innerJoin(users, eq(users.id, userBlocks.blockedId)).where(eq(userBlocks.blockerId, request.account!.id)))
    api.post<{ Body: { action: 'block' | 'unblock'; partnerId: string } }>('/api/partners/blocks', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['action', 'partnerId'], properties: { action: { type: 'string', enum: ['block', 'unblock'] }, partnerId: uuid } } },
    }, (request, reply) => serial(async () => {
      const userId = request.account!.id
      const { partnerId, action } = request.body
      if (partnerId === userId) return reply.code(400).send({ message: 'Нельзя заблокировать себя.' })
      const [partner] = await db.select({ id: users.id }).from(users).where(eq(users.id, partnerId))
      if (!partner) return reply.code(404).send({ message: 'Участник не найден.' })
      if (action === 'block') await db.insert(userBlocks).values({ blockerId: userId, blockedId: partnerId }).onConflictDoNothing()
      else await db.delete(userBlocks).where(and(eq(userBlocks.blockerId, userId), eq(userBlocks.blockedId, partnerId)))
      hub.updateBlocks(userId, await blocked(userId))
      hub.updateBlocks(partnerId, await blocked(partnerId))
      return reply.code(204).send()
    }))
    api.get<{ Querystring: { callId: string } }>('/api/calls/ice-servers', {
      schema: { querystring: { type: 'object', required: ['callId'], properties: { callId: uuid } } },
    }, async (request, reply) => {
      if (!options.enabled || !hub.hasCall(request.account!.id, request.query.callId)) return reply.code(403).send({ message: 'Звонок недоступен.' })
      const config = await options.ice?.()
      if (!hub.hasCall(request.account!.id, request.query.callId)) return reply.code(403).send({ message: 'Звонок завершён.' })
      return config ?? { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }], expiresAt: clock() + 60_000, relayAvailable: false }
    })
    api.get<{ Querystring: { instanceId: string } }>('/api/calls/socket', {
      websocket: true,
      schema: { querystring: { type: 'object', required: ['instanceId'], properties: { instanceId: uuid } } },
      preValidation: async (request, reply) => {
        if (!options.enabled) return reply.code(503).send({ message: 'Звонки пока недоступны.' })
        if (request.headers.origin !== `${request.protocol}://${request.headers.host}`) return reply.code(403).send({ message: 'Cross-origin request denied' })
      },
    }, (socket, request) => {
      const userId = request.account!.id
      const transport: CallTransport = {
        send: event => { if (socket.readyState === 1) socket.send(JSON.stringify(event)) },
        close: () => socket.close(1008),
      }
      const peerPromise = serial(async () => {
        if (socket.readyState !== 1) return null
        return hub.connect(userId, request.query.instanceId, sessionHash(request)!, await profile(userId), await blocked(userId), transport)
      })
      let windowStart = clock(), frames = 0
      socket.on('message', (data, binary) => {
        if (binary) { transport.close(); return }
        if (clock() - windowStart >= 10_000) { frames = 0; windowStart = clock() }
        if (++frames > 150) { transport.close(); return }
        let command
        try { command = parseCallsCommand(JSON.parse(data.toString())) } catch { command = null }
        if (!command) { transport.send({ type: 'error', message: 'Некорректная команда.' }); return }
        const frame = command
        void serial(async () => {
          const peer = await peerPromise
          if (!peer || socket.readyState !== 1) return
          if (!await readAccount(request)) { hub.revoke(sessionHash(request)!); return }
          if (frame.type === 'start') {
            const starts = (callAttempts.get(userId) ?? []).filter(time => time > clock() - 60_000)
            if (starts.length >= 5) throw new CallError('Слишком много вызовов. Подождите минуту.')
            starts.push(clock())
            callAttempts.set(userId, starts)
          }
          hub.command(peer, frame)
        }).catch(error => transport.send({ type: 'error', message: error instanceof CallError ? error.message : 'Не удалось выполнить действие.' }))
      })
      socket.on('close', () => { void peerPromise.then(peer => { if (peer) hub.disconnect(peer, transport) }).catch(() => {}) })
      socket.on('error', () => { void peerPromise.then(peer => { if (peer) hub.disconnect(peer, transport) }).catch(() => {}) })
      void peerPromise.catch(() => { transport.send({ type: 'error', message: 'Не удалось подключить общение.' }); transport.close() })
    })
  })
  return { revoke: (request: FastifyRequest) => { const hash = sessionHash(request); if (hash) hub.revoke(hash) } }
}
