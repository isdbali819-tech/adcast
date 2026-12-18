import { useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, KeyRound } from 'lucide-react'
import { AuthLayout, CastoraLogo } from '../Brand'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router'
import { api, useAuthConfig } from '../lib/api'
import { Button, FormError, Input } from '../ui'

const OAUTH_ERRORS: Record<string, string> = {
  google_dibatalkan: 'Masuk dengan Google dibatalkan. Silakan coba lagi.',
  google_gagal: 'Google tidak bisa memverifikasi akun Anda. Pastikan email Google sudah terverifikasi.',
  pendaftaran_ditutup: 'Akun Google ini belum terdaftar di lingkungan uji. Gunakan akun pilot.',
  tanpa_usaha: 'Akun ini tidak terhubung ke usaha mana pun. Minta admin usaha Anda untuk menambahkan Anda kembali.',
}

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const config = useAuthConfig()

  const [step, setStep] = useState<'form' | '2fa'>(params.get('langkah') === '2fa' ? '2fa' : 'form')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(OAUTH_ERRORS[params.get('error') ?? ''] ?? null)

  const enter = async () => {
    await qc.invalidateQueries()
    navigate('/', { replace: true })
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
    setBusy(true)
    setError(null)
    try {
      if (step === '2fa') {
        await api('POST', '/api/auth/2fa/verify', { code: form.code })
        await enter()
      } else if (mode === 'register') {
        await api('POST', '/api/auth/register', form)
        await enter()
      } else {
        const res = await api<{ twofa: boolean }>('POST', '/api/auth/login', form)
        if (res.twofa) setStep('2fa')
        else await enter()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan')
    } finally {
      setBusy(false)
    }
  }

  const google = config.data?.google === true

  const signupAllowed = config.data?.signup === true
  if (mode === 'register' && config.data?.signup === false) return <Navigate to="/masuk" replace />

  return (
    <AuthLayout>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <CastoraLogo className="w-[190px]" />
        {step === 'form' && mode === 'login' && (
          <Link to="/admin/masuk" aria-label="Masuk sebagai Super Admin" title="Masuk sebagai Super Admin"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-sunken hover:text-ink focus-visible:ring-2 focus-visible:ring-brand">
            <KeyRound className="size-4" aria-hidden="true" />
          </Link>
        )}
      </div>
      <h1 className="mt-9 text-[2rem] leading-tight font-bold tracking-tight">
        {step === '2fa' ? 'Verifikasi dua langkah' : mode === 'login' ? 'Selamat datang kembali!' : 'Daftarkan usaha Anda'}
      </h1>
      <p className="mt-2 text-muted">
        {step === '2fa'
          ? 'Buka aplikasi autentikator di HP Anda, lalu masukkan 6 digit kodenya.'
          : mode === 'login'
            ? 'Masuk ke akun Castora Anda untuk mengelola layar.'
            : 'Satu akun untuk mengatur tayangan di semua TV kantor, toko, atau cabang.'}
      </p>

      <div className="mt-8 grid gap-4">
        <FormError message={error} />

          <form onSubmit={submit} className="grid gap-4">
            {step === '2fa' ? (
              <Input
                label="Kode 6 digit"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                required
                autoFocus
              />
            ) : (
              <>
                {mode === 'register' && (
                  <>
                    <Input label="Nama usaha" name="businessName" required minLength={2} maxLength={80} autoComplete="organization" />
                    <Input label="Nama Anda" name="name" required minLength={2} maxLength={80} autoComplete="name" />
                  </>
                )}
                <Input label="Email" name="email" type="email" required autoComplete="email" placeholder="nama@perusahaan.com" />
                <div className="relative">
                <Input
                  label="Kata sandi"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  className="pr-12"
                  placeholder="Masukkan kata sandi"
                  required
                  minLength={mode === 'register' ? 8 : undefined}
                  hint={mode === 'register' ? 'Minimal 8 karakter.' : undefined}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                />
                <button type="button" className="castora-password-toggle" aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                  aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>
                  {showPassword ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
                </button>
                </div>
              </>
            )}
            <Button type="submit" variant="primary" busy={busy}>
              {step === '2fa' ? 'Verifikasi' : mode === 'login' ? 'Masuk' : 'Buat akun usaha'}
            </Button>
          </form>
        {step === 'form' && google && (
          <>
            <div className="castora-auth-divider"><span>atau</span></div>
            <a href="/api/auth/google" className="castora-google-button">
              <GoogleMark />
              {mode === 'login' ? 'Masuk dengan Google' : 'Daftar dengan Google'}
            </a>
          </>
        )}
      </div>

      {step === 'form' && (mode === 'register' || signupAllowed) && (
        <p className="mt-8 text-muted">
          {mode === 'login' ? 'Belum punya akun? ' : 'Sudah punya akun? '}
          <Link to={mode === 'login' ? '/daftar' : '/masuk'} className="font-semibold text-ink underline">
            {mode === 'login' ? 'Daftarkan usaha Anda' : 'Masuk di sini'}
          </Link>
        </p>
      )}
    </AuthLayout>
  )
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.300-2.1 3.500-5.200 3.500-8.700Z" />
      <path fill="#34A853" d="M12 24c3.200 0 6-1.100 8-2.900l-3.900-3c-1.100.7-2.500 1.200-4.100 1.200-3.100 0-5.800-2.100-6.700-5H1.300v3.100A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.300 14.300a7.200 7.200 0 0 1 0-4.600V6.600H1.300a12 12 0 0 0 0 10.800l4-3.100Z" />
      <path fill="#EA4335" d="M12 4.800c1.800 0 3.300.6 4.600 1.800l3.400-3.400A12 12 0 0 0 1.300 6.600l4 3.100c.9-2.900 3.600-4.900 6.700-4.900Z" />
    </svg>
  )
}
