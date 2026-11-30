import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const settings = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const keyLength = 64
const version = 'scrypt-v1'

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLength, settings, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const key = await derive(password, salt)
  return `${version}:${salt.toString('hex')}:${key.toString('hex')}`
}

export async function verifyPassword(password: string, stored?: string) {
  const [scheme, saltHex, keyHex] = stored?.split(':') ?? []
  const valid = scheme === version && /^[a-f0-9]{32}$/.test(saltHex ?? '')
    && /^[a-f0-9]{128}$/.test(keyHex ?? '')
  // Unknown accounts still take the same expensive derivation path.
  const salt = valid ? Buffer.from(saltHex, 'hex') : Buffer.alloc(16)
  const expected = valid ? Buffer.from(keyHex, 'hex') : Buffer.alloc(keyLength)
  const key = await derive(password, salt)
  return timingSafeEqual(key, expected) && valid
}
