import type { Auth, Bindings } from '../env'
import { b64url, fromB64url } from './crypto'

export const canManageDrive = (env: Bindings, auth: Auth, origin: string) =>
  env.DRIVE_OPERATOR === auth.userId + ':' + auth.tenantId &&
  origin.startsWith('https://') && origin === env.DRIVE_ORIGIN

export async function driveEnabledForTenant(env: Bindings, tenant: string) {
  if (env.DRIVE_HYBRID_ENABLED !== '1') return false
  if (env.DRIVE_PILOT_TENANT === tenant) return true
  if (env.DRIVE_NEW_TENANTS_SINCE === undefined) return !env.DRIVE_PILOT_TENANT
  const since = Date.parse(env.DRIVE_NEW_TENANTS_SINCE)
  if (!Number.isFinite(since)) return false
  return Boolean(await env.DB.prepare('SELECT 1 FROM tenants WHERE id=? AND created_at>=?').bind(tenant, since).first())
}

const encoder = new TextEncoder()
export async function driveKey(secret: string) {
  const raw = fromB64url(secret)
  if (raw.length !== 32) throw new Error('Invalid storage key')
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function seal(key: CryptoKey, context: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, key, encoder.encode(value),
  )
  return b64url(iv) + '.' + b64url(data)
}

export async function unseal(key: CryptoKey, context: string, value: string) {
  const [iv, data] = value.split('.')
  const raw = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64url(iv), additionalData: encoder.encode(context) }, key, fromB64url(data),
  )
  return new TextDecoder().decode(raw)
}

export class Reconnect extends Error {}
export const scope = 'https://www.googleapis.com/auth/drive.file'

export async function exchange(env: Bindings, grant: Record<string, string>) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    body: new URLSearchParams({ client_id: env.DRIVE_CLIENT_ID!, client_secret: env.DRIVE_CLIENT_SECRET!, ...grant }),
  })
  const data = await response.json<{ error?: string; access_token?: string; refresh_token?: string }>()
  if (response.status === 400 && data.error === 'invalid_grant') throw new Reconnect()
  if (!response.ok || !data.access_token) throw new Error('Token exchange failed')
  return { access: data.access_token, refresh: data.refresh_token }
}

function bytes(value?: string) {
  if (value === undefined) return null
  const n = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n)) throw new Error('Invalid quota')
  return n
}

export async function about(access: string) {
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress),storageQuota(limit,usage)', {
    headers: { Authorization: 'Bearer ' + access }, redirect: 'error', signal: AbortSignal.timeout(12000),
  })
  if (res.status === 401) throw new Reconnect()
  if (!res.ok) throw new Error('Quota request failed')
  const data = await res.json<{ user?: { permissionId?: string; emailAddress?: string }; storageQuota?: { limit?: string; usage?: string } }>()
  const subject = data.user?.permissionId
  if (!subject || !data.storageQuota) throw new Error('Missing Drive data')
  return { subject, label: data.user?.emailAddress || 'Drive ' + subject.slice(-6),
    limit: bytes(data.storageQuota.limit), used: bytes(data.storageQuota.usage) }
}
