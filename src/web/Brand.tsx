import { useEffect, type ReactNode } from 'react'

export function CastoraLogo({ className = '' }: { className?: string }) {
  return (
    <span className={`castora-logo ${className}`} role="img" aria-label="Castora — Digital Signage Platform">
      <img className="castora-logo-light" src="/brand/logo-light.svg" alt="" aria-hidden="true" />
      <img className="castora-logo-dark" src="/brand/logo-dark.svg" alt="" aria-hidden="true" />
    </span>
  )
}

export function AuthLayout({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  useEffect(() => {
    document.title = admin ? 'Super Admin · Castora' : 'Castora — Digital Signage Platform'
  }, [admin])

  return (
    <div className="castora-auth">
      <aside className="castora-auth-hero" aria-hidden="true">
        <img src="/brand/logo-dark.svg" className="castora-hero-logo" alt="" />
        <div className="castora-hero-image" />
        <div className="castora-hero-copy">
          <h2>Your screens.<br />Your story.</h2>
          <p>Kelola konten dan pantau semua layar digital dari satu platform.</p>
        </div>
      </aside>
      <main className="castora-auth-main">
        <div className="castora-auth-form">{children}</div>
      </main>
    </div>
  )
}
