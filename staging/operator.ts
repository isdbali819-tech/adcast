import { getCookie, setCookie } from 'hono/cookie'
import type { Hono } from 'hono'
import type { AppEnv } from '../src/worker/env'
import { createSession } from '../src/worker/session'
import { isPlatformAdmin } from '../src/worker/routes/billing'
import { newToken, sha256 } from '../src/worker/lib/crypto'
import { driveKey, seal, unseal } from '../src/worker/lib/drive'

const callback = '/api/storage/callback'
export function registerOperator(app: Hono<AppEnv>) {
  for (const path of ['/operator', '/tenant-google'] as const)
    app.post(path, async (c) => {
      const v = newToken(),
        state = 'login.' + newToken(),
        env = c.env
      const cookie = await seal(await driveKey(env.DRIVE_KEY!), state, JSON.stringify([v, Date.now(), path]))
      setCookie(c, '__Host-adcast_login', cookie, {
        httpOnly: true,
        secure: true,
        path: '/',
        sameSite: 'Lax',
        maxAge: 600,
      })
      const params = new URLSearchParams({
        client_id: env.DRIVE_CLIENT_ID!,
        redirect_uri: env.DRIVE_ORIGIN + callback,
        response_type: 'code',
        scope: 'openid email',
        state,
        prompt: 'select_account',
        code_challenge: await sha256(v),
        code_challenge_method: 'S256',
      })
      return c.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + params, 303)
    })
  app.get(callback, async (c, next) => {
    const state = c.req.query('state') || ''
    if (!state.startsWith('login.')) return next()
    const env = c.env,
      cookie = getCookie(c, '__Host-adcast_login')
    setCookie(c, '__Host-adcast_login', '', {
      httpOnly: true,
      secure: true,
      path: '/',
      sameSite: 'Lax',
      maxAge: 0,
    })
    if (!c.req.query('code')) return c.redirect('/?login=cancelled')
    if (!cookie) return c.redirect('/?login=cookie')
    let stage = 'state'
    let loginPage = '/'
    try {
      const [v, start, mode] = JSON.parse(await unseal(await driveKey(env.DRIVE_KEY!), state, cookie))
      if (mode === '/tenant-google') loginPage = '/tenant-storage'
      if (Date.now() - start > 600000) return c.redirect('/?login=expired')
      stage = 'token'
      const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: env.DRIVE_CLIENT_ID!,
          client_secret: env.DRIVE_CLIENT_SECRET!,
          redirect_uri: env.DRIVE_ORIGIN + callback,
          code: c.req.query('code')!,
          grant_type: 'authorization_code',
          code_verifier: v,
        }).toString(),
        redirect: 'error',
      })
      if (!resp.ok) {
        const reason = (await resp.json<{ error: string }>()).error
        if (['invalid_client', 'invalid_grant', 'redirect_uri_mismatch'].includes(reason)) stage = reason
        throw Error()
      }
      const { access_token } = await resp.json<{ access_token: string }>()
      stage = 'profile'
      const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: 'Bearer ' + access_token },
        redirect: 'error',
      })
      if (!info.ok) throw Error()
      const profile = await info.json<{ email_verified: boolean; sub: string; email: string }>()
      const email = typeof profile.email === 'string' ? profile.email.toLowerCase() : ''
      if (profile.email_verified !== true || !profile.sub || !email)
        return c.redirect(loginPage + '?login=denied')
      stage = 'operator'
      let [uid, tid] = env.DRIVE_OPERATOR!.split(':')
      if (mode === '/tenant-google') {
        const owner = await env.DB.prepare(
          `SELECT u.id AS uid, g.tenant_id AS tid FROM stage_google_owners g JOIN users u ON u.id=g.user_id
           JOIN memberships m ON m.user_id=u.id AND m.tenant_id=g.tenant_id
           JOIN roles r ON r.id=m.role_id AND r.tenant_id=g.tenant_id
           WHERE u.email=? AND r.is_owner=1 AND u.totp_enabled=0`,
        )
          .bind(email)
          .first<{ uid: string; tid: string }>()
        if (!owner) return c.redirect(loginPage + '?login=denied')
        ;({ uid, tid } = owner)
      } else if (!isPlatformAdmin(env, email)) return c.redirect('/?login=denied')
      const user = await env.DB.prepare(
        'UPDATE users SET google_sub=? WHERE id=? AND email=? AND (google_sub IS NULL OR google_sub=?) AND totp_enabled=0 AND EXISTS (SELECT 1 FROM memberships WHERE user_id=? AND tenant_id=?) RETURNING id',
      )
        .bind(profile.sub, uid, email, profile.sub, uid, tid)
        .first()
      if (!user) return c.redirect(loginPage + '?login=denied')
      stage = 'session'
      await createSession(c, uid, tid, false)
      return c.redirect(mode === '/tenant-google' ? '/tenant-storage' : '/storage')
    } catch {
      return c.redirect(loginPage + '?login=' + stage)
    }
  })
}
