import type { IceConfiguration, IceServer } from '../shared/calls.js'

export const directIceServers: IceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }]
type Credential = { apiKey: string; readyAt: number; expiresAt: number; iceServers?: IceServer[] }
type MeteredOptions = { domain: string; secretKey: string; fetch?: typeof fetch; clock?: () => number }

// Metered credentials need up to two minutes to propagate. Rotate ahead of time,
// keeping the previous credential alive; creating one per call breaks relay setup.
export class MeteredIce {
  private credentials: Credential[] = []
  private creating: Promise<void> | null = null
  private controller = new AbortController()
  private timer: ReturnType<typeof setInterval> | undefined
  private fetcher: typeof fetch
  private clock: () => number
  constructor(private options: MeteredOptions) {
    if (!/^[a-z0-9-]+\.metered\.(live|ca)$/i.test(options.domain)) throw new Error('Некорректный METERED_DOMAIN')
    this.fetcher = options.fetch ?? fetch
    this.clock = options.clock ?? Date.now
  }
  start() {
    const warming = this.rotate()
    this.timer = setInterval(() => void this.rotate(), 60_000)
    this.timer.unref()
    return warming
  }
  close() { clearInterval(this.timer); this.controller.abort() }
  private async request(path: string, key: string, value: string, body?: object): Promise<unknown> {
    const url = new URL(`https://${this.options.domain}${path}`)
    url.searchParams.set(key, value)
    const response = await this.fetcher(url, {
      method: body ? 'POST' : 'GET',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(2500)]),
      redirect: 'error',
    })
    if (!response.ok) throw new Error('TURN временно недоступен')
    return response.json()
  }
  private rotate() {
    if (this.controller.signal.aborted) return Promise.resolve()
    if (this.creating) return this.creating
    const now = this.clock()
    this.credentials = this.credentials.filter(c => c.expiresAt > now)
    if (this.credentials.some(c => c.expiresAt - now > 86_400_000)) return Promise.resolve()
    this.creating = (async () => {
      try {
        const data = await this.request('/api/v1/turn/credential', 'secretKey', this.options.secretKey, { expiryInSeconds: 172800, label: 'lexical-chunks' }) as { apiKey?: unknown }
        if (typeof data.apiKey !== 'string' || !data.apiKey) return
        if (!this.controller.signal.aborted) this.credentials.push({ apiKey: data.apiKey, readyAt: this.clock() + 120_000, expiresAt: now + 172_800_000 })
      } catch { /* Keep training and direct calls available; do not log secret URLs. */ }
    })().finally(() => { this.creating = null })
    return this.creating
  }
  async configuration(): Promise<IceConfiguration> {
    const now = this.clock()
    const credential = [...this.credentials].reverse().find(c => c.readyAt <= now && c.expiresAt > now + 60_000)
    if (credential) {
      try {
        if (!credential.iceServers) {
          const data = await this.request('/api/v1/turn/credentials', 'apiKey', credential.apiKey)
          if (!Array.isArray(data) || data.length > 32) throw new Error('Некорректный ответ TURN')
          const servers: IceServer[] = []
          for (const item of data) {
            if (!item || typeof item !== 'object') continue
            const urls: unknown[] = Array.isArray(item.urls) ? item.urls : [item.urls]
            if (!urls.length || !urls.every(url => typeof url === 'string' && /^(stun|turn|turns):[^\s]{1,500}$/.test(url))) continue
            if (urls.some(url => /^turns?:/.test(String(url))) && (typeof item.username !== 'string' || typeof item.credential !== 'string')) continue
            servers.push({ urls: urls as string[], ...(typeof item.username === 'string' ? { username: item.username, credential: item.credential } : {}) })
          }
          if (!servers.some(s => (Array.isArray(s.urls) ? s.urls : [s.urls]).some(url => /^turns?:/.test(url)))) throw new Error('TURN недоступен')
          credential.iceServers = servers
        }
        return { iceServers: credential.iceServers, expiresAt: Math.min(credential.expiresAt - 60_000, now + 3_600_000), relayAvailable: true }
      } catch { /* Direct connection is the agreed fallback. */ }
    }
    return { iceServers: directIceServers, expiresAt: now + 60_000, relayAvailable: false }
  }
}
