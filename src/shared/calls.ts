export const englishLevels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const
export type EnglishLevel = (typeof englishLevels)[number]
export type PartnerProfile = { nickname: string | null; englishLevel: EnglishLevel | null }
export type PublicPartner = { id: string; nickname: string; englishLevel: EnglishLevel }
export type BlockedPartner = { id: string } & PartnerProfile
export type IceServer = { urls: string | string[]; username?: string; credential?: string }
export type IceConfiguration = { iceServers: IceServer[]; expiresAt: number; relayAvailable: boolean }
export type CallPhase = 'ringing' | 'connecting' | 'active' | 'recovering'
export type CallView = { id: string; partner: PublicPartner; caller: boolean; phase: CallPhase; deadline: number | null }
export type CallEndReason = 'declined' | 'cancelled' | 'timeout' | 'ended' | 'blocked' | 'disconnected' | 'microphone' | 'signed-out'
export type CallSignal =
  | { description: { type: 'offer' | 'answer'; sdp: string } }
  | { candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null; usernameFragment?: string | null } }
export type CallsCommand =
  | { type: 'heartbeat' }
  | { type: 'ready'; ready: boolean }
  | { type: 'search'; query: string; level: EnglishLevel | '' }
  | { type: 'start'; partnerId: string }
  | { type: 'accept' | 'decline' | 'cancel' | 'end'; callId: string }
  | { type: 'media'; callId: string; connected: boolean }
  | { type: 'signal'; callId: string; signal: CallSignal }
export type CallsEvent =
  | { type: 'state'; ready: boolean; occupiedElsewhere: boolean; call: CallView | null; partners: PublicPartner[]; serverTime: number }
  | { type: 'ended'; callId: string; reason: CallEndReason }
  | { type: 'signal'; callId: string; signal: CallSignal }
  | { type: 'error'; message: string }
  | { type: 'heartbeat' }

export const nicknamePattern = /^[A-Za-z0-9_]{3,24}$/
export function completePartner(id: string, profile: PartnerProfile): PublicPartner | null {
  return profile.nickname && profile.englishLevel ? { id, nickname: profile.nickname, englishLevel: profile.englishLevel } : null
}

// Validate untrusted WebSocket frames on the server; never cast client JSON to a command.
export function parseCallsCommand(value: unknown): CallsCommand | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.type === 'heartbeat') return { type: 'heartbeat' }
  if (v.type === 'ready' && typeof v.ready === 'boolean') return { type: 'ready', ready: v.ready }
  if (v.type === 'search' && typeof v.query === 'string' && v.query.length <= 24
    && (v.level === '' || englishLevels.includes(v.level as EnglishLevel))) return { type: 'search', query: v.query, level: v.level as EnglishLevel | '' }
  if (v.type === 'start' && typeof v.partnerId === 'string' && /^[0-9a-f-]{36}$/i.test(v.partnerId)) return { type: 'start', partnerId: v.partnerId }
  if (typeof v.callId !== 'string' || !/^[0-9a-f-]{36}$/i.test(v.callId)) return null
  if (v.type === 'accept' || v.type === 'decline' || v.type === 'cancel' || v.type === 'end') return { type: v.type, callId: v.callId }
  if (v.type === 'media' && typeof v.connected === 'boolean') return { type: 'media', callId: v.callId, connected: v.connected }
  if (v.type !== 'signal' || !v.signal || typeof v.signal !== 'object') return null
  const signal = v.signal as Record<string, unknown>
  if (signal.description && typeof signal.description === 'object') {
    const d = signal.description as Record<string, unknown>
    if ((d.type === 'offer' || d.type === 'answer') && typeof d.sdp === 'string' && d.sdp.length <= 32_768) {
      return { type: 'signal', callId: v.callId, signal: { description: { type: d.type, sdp: d.sdp } } }
    }
  }
  if (signal.candidate && typeof signal.candidate === 'object') {
    const c = signal.candidate as Record<string, unknown>
    if (typeof c.candidate === 'string' && c.candidate.length <= 2048
      && (c.sdpMid === null || typeof c.sdpMid === 'string' && c.sdpMid.length <= 256)
      && (c.sdpMLineIndex === null || Number.isInteger(c.sdpMLineIndex) && Number(c.sdpMLineIndex) >= 0 && Number(c.sdpMLineIndex) < 100)
      && (c.usernameFragment === undefined || c.usernameFragment === null || typeof c.usernameFragment === 'string' && c.usernameFragment.length <= 256)) {
      return { type: 'signal', callId: v.callId, signal: { candidate: { candidate: c.candidate, sdpMid: c.sdpMid as string | null, sdpMLineIndex: c.sdpMLineIndex as number | null, usernameFragment: c.usernameFragment as string | null | undefined } } }
    }
  }
  return null
}
