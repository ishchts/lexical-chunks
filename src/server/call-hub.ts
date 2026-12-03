import { randomUUID } from 'node:crypto'
import { completePartner, type CallsCommand, type CallsEvent, type CallEndReason, type CallPhase, type EnglishLevel, type PartnerProfile, type PublicPartner } from '../shared/calls.js'

export type CallTransport = { send: (event: CallsEvent) => void; close: () => void }
export class CallError extends Error {}
export type CallPeer = {
  userId: string; instanceId: string; sessionKey: string; profile: PartnerProfile
  transport: CallTransport | null; lastSeen: number; disconnectedAt: number | null
  ready: boolean; callId: string | null; blocked: Set<string>; query: string; level: EnglishLevel | ''
}
type LiveCall = { id: string; caller: CallPeer; callee: CallPeer; phase: CallPhase; deadline: number | null; socketRecoveryUntil: number | null; connected: Set<string> }

// A single-process coordinator. No media, SDP or call history is persisted.
export class CallHub {
  private peers = new Set<CallPeer>()
  private owners = new Map<string, CallPeer>()
  private calls = new Map<string, LiveCall>()
  constructor(private clock: () => number = Date.now) {}

  connect(userId: string, instanceId: string, sessionKey: string, profile: PartnerProfile, blocked: Set<string>, transport: CallTransport) {
    let peer = [...this.peers].find(p => p.userId === userId && p.instanceId === instanceId && p.sessionKey === sessionKey)
    if (peer?.transport) throw new CallError('Эта вкладка уже подключена.')
    if (!peer) {
      if (this.peers.size >= 512) throw new CallError('Сервис занят. Попробуйте позже.')
      peer = { userId, instanceId, sessionKey, profile, blocked, transport: null, lastSeen: this.clock(), disconnectedAt: null, ready: false, callId: null, query: '', level: '' }
      this.peers.add(peer)
    }
    peer.transport = transport
    peer.disconnectedAt = null
    peer.lastSeen = this.clock()
    peer.profile = profile
    peer.blocked = blocked
    const call = peer.callId ? this.calls.get(peer.callId) : undefined
    if (call) {
      const expired = this.expired(call)
      if (expired) this.finish(call, expired)
      else {
        if (call.caller.transport && call.callee.transport) call.socketRecoveryUntil = null
        this.maybeConnected(call)
      }
    }
    this.broadcast()
    return peer
  }

  disconnect(peer: CallPeer, transport: CallTransport) {
    if (peer.transport !== transport) return
    peer.transport = null
    peer.disconnectedAt = this.clock()
    const call = peer.callId ? this.calls.get(peer.callId) : undefined
    if (call?.phase === 'ringing') call.socketRecoveryUntil ??= this.clock() + 10_000
    else if (call) this.recover(call)
    this.broadcast()
  }

  hasCall(userId: string, callId: string) {
    const call = this.calls.get(callId)
    return !!call && (call.caller.userId === userId || call.callee.userId === userId) && call.phase !== 'ringing'
  }

  canEdit(userId: string) {
    const owner = this.owners.get(userId)
    return !owner || !owner.ready && !owner.callId
  }

  updateProfile(userId: string, profile: PartnerProfile) {
    for (const peer of this.peers) if (peer.userId === userId) peer.profile = profile
    this.broadcast()
  }

  updateBlocks(userId: string, blocked: Set<string>) {
    for (const peer of this.peers) {
      if (peer.userId !== userId) continue
      peer.blocked = blocked
      const call = peer.callId ? this.calls.get(peer.callId) : undefined
      if (call && blocked.has(this.other(call, peer).userId)) this.finish(call, 'blocked')
    }
    this.broadcast()
  }

  revoke(sessionKey: string) {
    for (const peer of [...this.peers]) {
      if (peer.sessionKey !== sessionKey) continue
      const call = peer.callId ? this.calls.get(peer.callId) : undefined
      if (call) this.finish(call, 'signed-out')
      if (this.owners.get(peer.userId) === peer) this.owners.delete(peer.userId)
      this.peers.delete(peer)
      peer.transport?.close()
      peer.transport = null
    }
    this.broadcast()
  }

  command(peer: CallPeer, command: CallsCommand) {
    if (!this.peers.has(peer) || !peer.transport) return
    peer.lastSeen = this.clock()
    if (command.type === 'heartbeat') { peer.transport.send({ type: 'heartbeat' }); return }
    if (command.type === 'search') {
      peer.query = command.query.trim().toLowerCase()
      peer.level = command.level
      this.sendState(peer)
      return
    }
    if (command.type === 'ready') {
      if (peer.callId) throw new CallError('Сначала завершите звонок.')
      if (command.ready) {
        if (!completePartner(peer.userId, peer.profile)) throw new CallError('Сначала заполните профиль.')
        const owner = this.owners.get(peer.userId)
        if (owner && owner !== peer) throw new CallError('Общение открыто в другой вкладке.')
        this.owners.set(peer.userId, peer)
      } else if (this.owners.get(peer.userId) === peer) this.owners.delete(peer.userId)
      peer.ready = command.ready
      this.broadcast()
      return
    }
    if (command.type === 'start') {
      const callee = this.owners.get(command.partnerId)
      if (!peer.ready || this.owners.get(peer.userId) !== peer || peer.callId) throw new CallError('Сначала включите «Готов общаться».')
      if (!callee?.ready || !callee.transport || callee.callId || callee === peer || callee.userId === peer.userId
        || peer.blocked.has(callee.userId) || callee.blocked.has(peer.userId)) throw new CallError('Участник сейчас недоступен.')
      const call: LiveCall = { id: randomUUID(), caller: peer, callee, phase: 'ringing', deadline: this.clock() + 30_000, socketRecoveryUntil: null, connected: new Set() }
      peer.ready = callee.ready = false
      peer.callId = callee.callId = call.id
      this.calls.set(call.id, call)
      this.broadcast()
      return
    }
    const call = peer.callId === command.callId ? this.calls.get(command.callId) : undefined
    if (!call) return // Stale frames must not affect a later call.
    const expired = this.expired(call)
    if (expired) {
      this.finish(call, expired)
      this.broadcast()
      return
    }
    if (command.type === 'accept') {
      if (call.callee !== peer || call.phase !== 'ringing') return
      call.phase = 'connecting'
      call.deadline = this.clock() + 10_000
    } else if (command.type === 'decline' || command.type === 'cancel') {
      if (call.phase !== 'ringing' || (command.type === 'decline' ? call.callee : call.caller) !== peer) return
      this.finish(call, command.type === 'decline' ? 'declined' : 'cancelled')
    } else if (command.type === 'end') this.finish(call, 'ended')
    else if (command.type === 'media') {
      if (call.phase === 'ringing') return
      if (command.connected) call.connected.add(peer.userId)
      else { call.connected.delete(peer.userId); if (call.phase === 'active') this.recover(call) }
      this.maybeConnected(call)
    } else if (command.type === 'signal') {
      if (call.phase === 'ringing') return
      if ('description' in command.signal && command.signal.description.type !== (call.caller === peer ? 'offer' : 'answer')) return
      this.other(call, peer).transport?.send({ type: 'signal', callId: call.id, signal: command.signal })
      return
    }
    this.broadcast()
  }

  tick() {
    const now = this.clock()
    let changed = false
    for (const peer of [...this.peers]) {
      if (peer.transport && now - peer.lastSeen >= 10_000) {
        const transport = peer.transport
        this.disconnect(peer, transport)
        transport.close()
        changed = true
      }
      if (!peer.transport && peer.disconnectedAt !== null && now - peer.disconnectedAt >= 10_000 && !peer.callId) {
        if (this.owners.get(peer.userId) === peer) this.owners.delete(peer.userId)
        this.peers.delete(peer)
        changed = true
      }
    }
    for (const call of [...this.calls.values()]) {
      const expired = this.expired(call)
      if (expired) { this.finish(call, expired); changed = true }
    }
    if (changed) this.broadcast()
  }

  shutdown() {
    for (const call of [...this.calls.values()]) this.finish(call, 'disconnected')
    for (const peer of this.peers) peer.transport?.close()
    this.peers.clear()
    this.owners.clear()
  }

  private other(call: LiveCall, peer: CallPeer) { return call.caller === peer ? call.callee : call.caller }
  private expired(call: LiveCall): CallEndReason | null {
    if (call.socketRecoveryUntil !== null && call.socketRecoveryUntil <= this.clock()) return 'disconnected'
    return call.deadline !== null && call.deadline <= this.clock() ? call.phase === 'ringing' ? 'timeout' : 'disconnected' : null
  }
  private recover(call: LiveCall) {
    if (call.phase === 'recovering') return
    call.phase = 'recovering'
    call.deadline = this.clock() + 10_000
  }
  private maybeConnected(call: LiveCall) {
    if (call.connected.size === 2 && call.caller.transport && call.callee.transport) { call.phase = 'active'; call.deadline = null }
  }
  private finish(call: LiveCall, reason: CallEndReason) {
    this.calls.delete(call.id)
    for (const peer of [call.caller, call.callee]) {
      peer.callId = null
      peer.ready = false
      if (this.owners.get(peer.userId) === peer) this.owners.delete(peer.userId)
      peer.transport?.send({ type: 'ended', callId: call.id, reason })
    }
  }
  private sendState(peer: CallPeer) {
    if (!peer.transport) return
    const call = peer.callId ? this.calls.get(peer.callId) : undefined
    const partner = call ? completePartner(this.other(call, peer).userId, this.other(call, peer).profile) : null
    const partners: PublicPartner[] = []
    for (const candidate of this.owners.values()) {
      if (!candidate.ready || !candidate.transport || candidate.userId === peer.userId || candidate.callId
        || peer.blocked.has(candidate.userId) || candidate.blocked.has(peer.userId)) continue
      const profile = completePartner(candidate.userId, candidate.profile)
      if (profile && profile.nickname.toLowerCase().includes(peer.query) && (!peer.level || profile.englishLevel === peer.level)) partners.push(profile)
    }
    partners.sort((a, b) => a.nickname.toLowerCase().localeCompare(b.nickname.toLowerCase(), 'en'))
    const owner = this.owners.get(peer.userId)
    peer.transport.send({ type: 'state', ready: peer.ready, occupiedElsewhere: !!owner && owner !== peer,
      call: call && partner ? { id: call.id, partner, caller: call.caller === peer, phase: call.phase, deadline: call.deadline } : null,
      partners, serverTime: this.clock() })
  }
  private broadcast() { for (const peer of this.peers) this.sendState(peer) }
}
