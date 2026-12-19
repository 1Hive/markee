import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

export const metadata: Metadata = {
  title: 'Admin | Markee',
  robots: { index: false, follow: false },
}

export default function AdminPage() {
  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 py-10 sm:px-8">
      <h1 className="text-3xl font-semibold">Admin</h1>
      <nav aria-label="Admin pages" className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Link
          href="/ops/integrations"
          className="rounded-xl border border-white/15 bg-white/5 p-5 transition-colors hover:border-[var(--soft-pink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--soft-pink)]"
        >
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-lg font-semibold">Integration audit</h2>
            <ArrowRight aria-hidden="true" size={18} className="text-[var(--soft-pink)]" />
          </div>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            Check verified integrations, reported SDK versions, and views for each board.
          </p>
        </Link>
      </nav>
    </main>
  )
}
