import type { BlockedPartner, CallsCommand, CallsEvent, CallSignal, CallView, EnglishLevel, IceConfiguration, PartnerProfile } from '../shared/calls.js'

type StateEvent = Extract<CallsEvent, { type: 'state' }>
export type CallsSnapshot = {
  loading: boolean; enabled: boolean; connected: boolean; profile: PartnerProfile
  blocks: BlockedPartner[]; state: StateEvent | null; error: string; notice: string
  microphoneBusy: boolean; muted: boolean; soundBlocked: boolean
}
const endMessages = {
  declined: 'Участник отклонил вызов.', cancelled: 'Вызов отменён.', timeout: 'На вызов не ответили.',
  ended: 'Разговор завершён.', blocked: 'Общение с участником заблокировано.',
  disconnected: 'Связь прервалась. Можно позвонить снова.', microphone: 'Микрофон недоступен.', 'signed-out': 'Сеанс общения завершён.',
}

// One controller per mounted training page. Reconnect keeps this instance ID;
// navigation creates another ID and never takes over an existing conversation.
export class CallClient {
  private snapshot: CallsSnapshot = { loading: true, enabled: false, connected: false, profile: { nickname: null, englishLevel: null }, blocks: [], state: null, error: '', notice: '', microphoneBusy: false, muted: false, soundBlocked: false }
  private listeners = new Set<() => void>()
  private instanceId = ''
  private socket: WebSocket | null = null
  private peer: RTCPeerConnection | null = null
  private peerCallId: string | null = null
  private stream: MediaStream | null = null
  private audio: HTMLAudioElement | null = null
  private candidates: RTCIceCandidateInit[] = []
  private signalQueue: Promise<unknown> = Promise.resolve()
  private heartbeat: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private recovery: ReturnType<typeof setTimeout> | undefined
  private refreshIce: ReturnType<typeof setTimeout> | undefined
  private lastServerSeen = Date.now()
  private stopped = false
  private abort = new AbortController()
  private mediaGeneration = 0
  private runGeneration = 0
  private makingOffer = false
  private recoveryKey = ''
  private renegotiateOnResume = false
  private ended = new Set<string>()
  private query = ''
  private level = ''
  constructor(private sessionExpired: () => void) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getSnapshot = () => this.snapshot
  private patch(change: Partial<CallsSnapshot>) {
    if (this.stopped) return
    this.snapshot = { ...this.snapshot, ...change }
    for (const listener of this.listeners) listener()
  }
  private async json<T>(url: string, body?: unknown): Promise<T> {
    const response = await fetch(url, { signal: this.abort.signal, ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
    if (response.status === 401) { this.sessionExpired(); throw new Error('Войдите снова.') }
    if (!response.ok) {
      const data = await response.json().catch(() => null) as { message?: unknown } | null
      throw new Error(typeof data?.message === 'string' && !data.message.includes('body/') ? data.message : 'Не удалось выполнить действие.')
    }
    return response.status === 204 ? undefined as T : response.json() as Promise<T>
  }
  async start() {
    const generation = ++this.runGeneration
    this.stopped = false
    if (this.abort.signal.aborted) this.abort = new AbortController()
    try {
      const [status, profile, blocks] = await Promise.all([
        this.json<{ enabled: boolean }>('/api/calls/status'), this.json<PartnerProfile>('/api/partners/profile'), this.json<BlockedPartner[]>('/api/partners/blocks'),
      ])
      if (this.stopped || generation !== this.runGeneration) return
      this.patch({ loading: false, enabled: status.enabled, profile, blocks })
      if (status.enabled) {
        if (!window.RTCPeerConnection || !navigator.mediaDevices?.getUserMedia) {
          this.patch({ enabled: false, error: 'Браузер не поддерживает звонки. Откройте сайт по HTTPS в современном браузере.' }); return
        }
        this.instanceId ||= crypto.randomUUID()
        this.audio = new Audio()
        this.audio.autoplay = true
        this.openSocket()
        this.heartbeat = setInterval(() => {
          if (this.socket?.readyState === WebSocket.OPEN && Date.now() - this.lastServerSeen >= 10_000) this.socket.close()
          else this.send({ type: 'heartbeat' })
        }, 3000)
        window.addEventListener('pagehide', this.pagehide)
      }
    } catch (error) { if (generation === this.runGeneration && !this.stopped) { this.fail(error); this.patch({ loading: false }) } }
  }
  stop() {
    this.pagehide()
    this.stopped = true
    ++this.runGeneration
    this.abort.abort()
    clearInterval(this.heartbeat)
    clearTimeout(this.retry)
    window.removeEventListener('pagehide', this.pagehide)
    this.socket?.close()
    this.socket = null
  }
  private pagehide = () => {
    const call = this.snapshot.state?.call
    if (call) this.send({ type: 'end', callId: call.id })
    else this.send({ type: 'ready', ready: false })
    this.clearMedia()
  }
  private openSocket() {
    if (this.stopped) return
    const url = new URL('/api/calls/socket', location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('instanceId', this.instanceId)
    const socket = new WebSocket(url)
    this.socket = socket
    socket.onopen = () => {
      if (this.stopped || this.socket !== socket) return
      this.lastServerSeen = Date.now()
      this.renegotiateOnResume = !!this.peer
      this.patch({ connected: true, error: '', notice: this.peer ? 'Восстанавливаем связь…' : '' })
      this.search(this.query, this.level)
    }
    socket.onmessage = event => {
      if (this.stopped || this.socket !== socket) return
      this.lastServerSeen = Date.now()
      let message: CallsEvent
      try { message = JSON.parse(event.data) as CallsEvent } catch { return }
      this.signalQueue = this.signalQueue.then(() => this.receive(message)).catch(error => {
        if (this.stopped) return
        this.end()
        this.fail(error)
      })
    }
    socket.onclose = event => {
      if (this.stopped || this.socket !== socket) return
      this.patch({ connected: false, notice: 'Восстанавливаем соединение…' })
      if (this.snapshot.state?.call) this.startRecovery()
      // A revoked session is reported by HTTP, since browsers hide the failed
      // upgrade response. Do not leave a signed-out tab reconnecting forever.
      if (event?.code === 1008) void this.json('/api/calls/status').catch(() => {})
      this.retry = setTimeout(() => this.openSocket(), 1000)
    }
    socket.onerror = () => socket.close()
  }
  private send(command: CallsCommand) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(command))
    return true
  }
  private async receive(event: CallsEvent) {
    if (this.stopped) return
    if (event.type === 'heartbeat') return
    if (event.type === 'error') {
      this.patch({ error: event.message })
      if (!this.snapshot.state?.call) this.clearMedia()
      this.search(this.query, this.level)
      return
    }
    if (event.type === 'ended') {
      this.ended.add(event.callId)
      if (this.ended.size > 64) this.ended.delete(this.ended.values().next().value!)
      if (this.snapshot.state?.call?.id === event.callId || this.peerCallId === event.callId) {
        this.clearMedia()
        this.patch({ state: this.snapshot.state ? { ...this.snapshot.state, call: null, ready: false } : null, notice: endMessages[event.reason] })
      }
      return
    }
    if (event.type === 'signal') {
      if (event.callId !== this.peerCallId || !this.peer || this.ended.has(event.callId)) return
      await this.signal(event.signal)
      return
    }
    if (event.call && this.ended.has(event.call.id)) return
    const previousCall = this.snapshot.state?.call
    this.patch({ state: event, ...(event.call ? { notice: '' } : {}) })
    if (!event.call) {
      if (previousCall || this.peerCallId) {
        this.clearMedia()
        this.patch({ notice: 'Звонок завершён. Включите готовность для нового разговора.' })
      }
      return
    }
    const call = event.call
    if (call.phase === 'ringing') return
    await this.ensurePeer(call)
    if (call.phase === 'active') { clearTimeout(this.recovery); this.recovery = undefined; this.patch({ notice: '' }) }
    if (call.phase === 'recovering' || this.renegotiateOnResume) {
      const key = `${call.id}:${call.deadline}:${this.renegotiateOnResume}`
      if (this.recoveryKey !== key) {
        this.recoveryKey = key
        if (this.peer?.connectionState === 'connected') this.send({ type: 'media', callId: call.id, connected: true })
        else if (call.caller) await this.offer(true)
      }
      this.renegotiateOnResume = false
    }
  }
  async saveProfile(profile: PartnerProfile) {
    try { this.patch({ profile: await this.json<PartnerProfile>('/api/partners/profile', profile), error: '', notice: 'Профиль сохранён.' }); return true }
    catch (error) { this.fail(error); return false }
  }
  ready(value: boolean) {
    this.patch({ error: '', notice: '' })
    if (this.send({ type: 'ready', ready: value }) && this.snapshot.state) {
      this.patch({ state: { ...this.snapshot.state, ready: value } })
    }
  }
  search(query: string, level: string) {
    this.query = query
    this.level = level
    this.send({ type: 'search', query, level: level as EnglishLevel | '' })
  }
  async block(partnerId: string, blocked: boolean) {
    try {
      await this.json('/api/partners/blocks', { action: blocked ? 'block' : 'unblock', partnerId })
      this.patch({ blocks: await this.json<BlockedPartner[]>('/api/partners/blocks'), error: '', notice: blocked ? 'Участник заблокирован.' : 'Блокировка снята.' })
    } catch (error) { this.fail(error) }
  }
  private async microphone(expectedCallId: string | null) {
    const generation = ++this.mediaGeneration
    this.patch({ microphoneBusy: true, error: '' })
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
      const callId = this.snapshot.state?.call?.id ?? null
      if (this.stopped || generation !== this.mediaGeneration || callId !== expectedCallId || expectedCallId && this.snapshot.state?.call?.phase !== 'ringing') {
        stream.getTracks().forEach(track => track.stop()); return false
      }
      this.stream?.getTracks().forEach(track => track.stop())
      this.stream = stream
      this.patch({ muted: false })
      return true
    } catch {
      if (generation !== this.mediaGeneration || this.stopped) return false
      if (expectedCallId) this.send({ type: 'decline', callId: expectedCallId })
      else this.ready(false)
      this.patch({ error: 'Не удалось включить микрофон. Разрешите доступ в настройках браузера и попробуйте снова.' })
      return false
    } finally { if (generation === this.mediaGeneration) this.patch({ microphoneBusy: false }) }
  }
  async call(partnerId: string) {
    if (!this.snapshot.state?.ready || this.snapshot.state.call || this.snapshot.microphoneBusy) return
    if (await this.microphone(null)) {
      if (!this.snapshot.state?.ready || !this.send({ type: 'start', partnerId })) this.clearMedia()
    }
  }
  async accept() {
    const call = this.snapshot.state?.call
    if (!call || call.caller || call.phase !== 'ringing' || this.snapshot.microphoneBusy) return
    if (await this.microphone(call.id)) if (!this.send({ type: 'accept', callId: call.id })) this.clearMedia()
  }
  decline() {
    const call = this.snapshot.state?.call
    if (call) this.send({ type: call.caller ? 'cancel' : 'decline', callId: call.id })
    this.clearMedia()
  }
  end() {
    const call = this.snapshot.state?.call
    if (call) { this.ended.add(call.id); this.send({ type: 'end', callId: call.id }) }
    else this.ready(false)
    this.clearMedia()
    this.patch({ state: this.snapshot.state ? { ...this.snapshot.state, call: null, ready: false } : null, notice: 'Разговор завершён.' })
  }
  mute() {
    const muted = !this.snapshot.muted
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted })
    this.patch({ muted })
  }
  play = async () => {
    try { await this.audio?.play(); this.patch({ soundBlocked: false }) }
    catch { this.patch({ soundBlocked: true }) }
  }
  private async ensurePeer(call: CallView) {
    if (this.peer && this.peerCallId === call.id) return
    if (!this.stream) throw new Error('Микрофон недоступен. Позвоните снова.')
    const config = await this.json<IceConfiguration>(`/api/calls/ice-servers?callId=${call.id}`)
    if (this.stopped || this.ended.has(call.id)) return
    const peer = new RTCPeerConnection({ iceServers: config.iceServers })
    this.peer = peer
    this.peerCallId = call.id
    this.candidates = []
    for (const track of this.stream.getTracks()) peer.addTrack(track, this.stream)
    peer.onicecandidate = event => { if (event.candidate) this.send({ type: 'signal', callId: call.id, signal: { candidate: event.candidate.toJSON() as Extract<CallSignal, { candidate: unknown }>['candidate'] } }) }
    peer.ontrack = event => {
      if (!this.audio || this.peer !== peer) return
      const remote = this.audio.srcObject instanceof MediaStream ? this.audio.srcObject : new MediaStream()
      if (!remote.getTracks().some(track => track.id === event.track.id)) remote.addTrack(event.track)
      this.audio.srcObject = remote
      void this.play()
    }
    peer.onconnectionstatechange = () => {
      if (this.peer !== peer) return
      if (peer.connectionState === 'connected') {
        clearTimeout(this.recovery); this.recovery = undefined
        this.send({ type: 'media', callId: call.id, connected: true })
      } else if (peer.connectionState === 'disconnected' || peer.connectionState === 'failed') {
        this.send({ type: 'media', callId: call.id, connected: false })
        this.startRecovery()
      }
    }
    // Only the caller offers, including ICE restarts: there is no offer glare.
    peer.onnegotiationneeded = () => { if (call.caller) void this.offer().catch(error => { this.end(); this.fail(error) }) }
    this.scheduleIceRefresh(config)
    if (call.caller) await this.offer()
  }
  private async offer(restart = false) {
    const peer = this.peer, call = this.snapshot.state?.call
    if (!peer || !call?.caller || this.makingOffer || peer.connectionState === 'closed') return
    this.makingOffer = true
    try {
      if (restart && peer.signalingState === 'have-local-offer') await peer.setLocalDescription({ type: 'rollback' })
      if (peer.signalingState !== 'stable') return
      await peer.setLocalDescription(await peer.createOffer({ iceRestart: restart }))
      if (this.peer === peer && peer.localDescription?.sdp) this.send({ type: 'signal', callId: call.id, signal: { description: { type: 'offer', sdp: peer.localDescription.sdp } } })
    } finally { this.makingOffer = false }
  }
  private async signal(signal: CallSignal) {
    const peer = this.peer, call = this.snapshot.state?.call
    if (!peer || !call) return
    if ('description' in signal) {
      if (signal.description.type === 'answer' && peer.signalingState !== 'have-local-offer') return
      await peer.setRemoteDescription(signal.description)
      for (const candidate of this.candidates.splice(0)) await peer.addIceCandidate(candidate)
      if (signal.description.type === 'offer') {
        await peer.setLocalDescription(await peer.createAnswer())
        if (peer.localDescription?.sdp) this.send({ type: 'signal', callId: call.id, signal: { description: { type: 'answer', sdp: peer.localDescription.sdp } } })
      }
    } else if (peer.remoteDescription) await peer.addIceCandidate(signal.candidate)
    else if (this.candidates.length < 128) this.candidates.push(signal.candidate)
  }
  private scheduleIceRefresh(config: IceConfiguration) {
    clearTimeout(this.refreshIce)
    this.refreshIce = setTimeout(() => {
      const peer = this.peer, call = this.snapshot.state?.call
      if (!peer || !call) return
      void this.json<IceConfiguration>(`/api/calls/ice-servers?callId=${call.id}`).then(async fresh => {
        if (this.peer !== peer) return
        peer.setConfiguration({ iceServers: fresh.iceServers })
        this.scheduleIceRefresh(fresh)
        if (call.caller) await this.offer(true)
      }).catch(() => { if (this.peer === peer) this.scheduleIceRefresh({ ...config, expiresAt: Date.now() + 60_000 }) })
    }, Math.max(30_000, config.expiresAt - Date.now() - 30_000))
  }
  private startRecovery() {
    if (this.recovery) return
    this.patch({ notice: 'Восстанавливаем связь…' })
    this.recovery = setTimeout(() => { this.end(); this.patch({ notice: 'Не удалось восстановить связь. Позвоните снова.' }) }, 10_000)
  }
  private clearMedia() {
    ++this.mediaGeneration
    clearTimeout(this.recovery); this.recovery = undefined
    clearTimeout(this.refreshIce)
    const peer = this.peer
    this.peer = null; this.peerCallId = null; this.candidates = []; this.recoveryKey = ''; this.makingOffer = false
    peer?.close()
    this.stream?.getTracks().forEach(track => track.stop())
    this.stream = null
    if (this.audio) { this.audio.pause(); this.audio.srcObject = null }
    this.patch({ microphoneBusy: false, muted: false, soundBlocked: false })
  }
  private fail(error: unknown) { if (!this.stopped) this.patch({ error: error instanceof Error ? error.message : 'Не удалось выполнить действие.' }) }
}
