'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { formatEther } from 'viem'
import { Eye, Zap, Tag } from 'lucide-react'
import { Header } from '@/components/layout/Header'
import { Footer } from '@/components/layout/Footer'
import { HeroBackground } from '@/components/backgrounds/HeroBackground'
import { MarkeeSignModal } from '@/components/modals/MarkeeSignModal'
import { useEthPrice } from '@/hooks/useEthPrice'
import useFlowingAmount from '@/hooks/useFlowingAmount'
import { formatUsd } from '@/lib/utils'
import { StreamSignModal } from '@/components/modals/StreamSignModal'
import { StrategyBadge } from '@/components/StrategyBadge'
import { SECONDS_IN_MONTH, STRATEGIES, type Strategy } from '@/lib/strategy'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { ViewsSpinner } from '@/components/ui/ViewsSpinner'
import { ModeratedContent, ModeratedAuthor } from '@/components/moderation'
import { CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { MarkeeWatermark } from '@/components/board-detail/shared'
import { MONO, PINK, BLUE, GREEN, BG2, BG, TEXT2, TEXT, MUTED, BORDER } from '@/lib/design-tokens'
import { useBoardIntegrations } from '@/lib/integrations/useBoardIntegrations'
import { logoDevUrl } from '@/lib/utils'
import { LiveDot } from '@/components/ui/LiveDot'
import { RevenueBreakdown, readRevenueSplit, type RevenueSplit } from '@/components/ui/RevenueBreakdown'

// ── Design tokens ─────────────────────────────────────────────────────────────
const PURP  = '#7B6AF4'
const GOLD  = '#FFD700'

const PAGE_SIZE = 25

// ── Types ─────────────────────────────────────────────────────────────────────
interface Leaderboard {
  address: string
  platform: 'website' | 'github' | 'superfluid'
  strategy?: Strategy
  effectiveRateRaw?: string
  totalFundsRaw: string
  streamedRateRaw?: string
  streamedAt?: number
  topFundsAddedRaw: string
  markeeCount: number
  // Both come through in /api/ecosystem/leaderboards. admin gates moderation (FlagButton and
  // ModeratedContent boardAdmin); neither is displayed.
  admin?: string
  creator?: string | null
  topMessage: string | null
  topMessageOwner: string | null
  topMarkeeOwner: string | null
  topMarkeeAddress: string | null
  verifiedUrl?: string
  verifiedUrls?: string[]
  leaderboardName?: string
  logoUrl?: string
  status?: string
  isLegacy?: boolean
  disqualified?: boolean
  // Populated for boards with no inherent platform tag (the shared "For Sale" factory) so Served On
  // can be derived from actual verification instead of a creation-time tag.
  linkedFiles?: { verified: boolean; repoOwner?: string; repoFullName?: string }[]
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function formatViews(n: number) {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

function extractDomain(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
}

// GitHub-served boards show the repo org (matching ServedOnCell on /markee/[address]), not a flat
// "GitHub" label -- falls back to that only if the verified linked file's repoOwner isn't available.
function verifiedGithubOwner(lb: Leaderboard): string | null {
  return (lb.linkedFiles ?? []).find(f => f.verified)?.repoOwner ?? null
}

// featured: the board's featured integration key (lib/integrations/featured.ts), which leads when known.
function servedOnLabel(lb: Leaderboard, featured?: string | null): string {
  if (lb.platform === 'superfluid') return 'Superfluid'
  const live = (lb.verifiedUrls?.length ?? (lb.verifiedUrl ? 1 : 0)) + (lb.linkedFiles ?? []).filter(f => f.verified).length
  const more = live > 1 ? ` +${live - 1}` : ''
  if (featured?.startsWith('u:')) return `${extractDomain(featured.slice(2))}${more}`
  const featuredFile = featured?.startsWith('f:') ? (lb.linkedFiles ?? []).find(f => f.verified && !!f.repoFullName && featured!.startsWith(`f:${f.repoFullName}/`)) : undefined
  if (featuredFile) return `${featuredFile.repoOwner || 'GitHub'}${more}`
  if (lb.verifiedUrl) {
    const domain = extractDomain(lb.verifiedUrl)
    const extra = (lb.verifiedUrls?.length ?? 1) - 1
    return extra > 0 ? `${domain} +${extra}` : domain
  }
  const githubOwner = verifiedGithubOwner(lb)
  if (githubOwner) return githubOwner
  if (lb.platform === 'github' || (lb.linkedFiles ?? []).some(f => f.verified)) return 'GitHub'
  return lb.leaderboardName || lb.address.slice(0, 8) + '...'
}

function priceToOvertake(lb: Leaderboard): bigint {
  return BigInt(lb.topFundsAddedRaw || '0') + BigInt('1000000000000000')
}

function effRateOf(lb: Leaderboard): bigint {
  return BigInt(lb.effectiveRateRaw || '0')
}

// Streaming boards are valued by flow rate, not cumulative funds — render effectiveRate (wei/sec) as $/mo.
function monthlyRateLabel(lb: Leaderboard, ethPrice: number | null): string {
  const monthlyEth = parseFloat(formatEther(effRateOf(lb) * SECONDS_IN_MONTH))
  return ethPrice ? `${formatUsd(monthlyEth * ethPrice)}/mo` : `${monthlyEth.toFixed(3)} ETH/mo`
}

// One board-detail route for every board; /markee/[address] renders fixed or streaming by strategy.
function detailHref(lb: Leaderboard): string {
  return `/markee/${lb.address}`
}

// ── Count-up ──────────────────────────────────────────────────────────────────
function useCountUp(target: number, started: boolean, duration = 1600) {
  const [val, setVal] = useState(0)
  useEffect(() => {
    if (!started) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setVal(target); return }
    const t0 = performance.now()
    let raf: number
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / duration)
      setVal(Math.round(target * (1 - Math.pow(1 - p, 3))))
      if (p < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [started, target, duration])
  return val
}

const TABLE_COLS = '190px 110px 1fr 74px 64px 120px 100px'
const TABLE_MIN_WIDTH = 940

function useNarrow() {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)')
    setNarrow(mq.matches)
    const on = () => setNarrow(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return narrow
}

// ── Stat cell ─────────────────────────────────────────────────────────────────
function StatCell({ n, label, color, dot, breakdown }: { n: string; label: string; color: string; dot: string; breakdown?: RevenueSplit | null }) {
  const num = <span className="metric-num" style={{ fontSize: 34, fontWeight: 800, color, letterSpacing: -1, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{n}</span>
  return (
    <div className="metric-cell">
      <span className="metric-head" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="metric-dot" style={{ width: 9, height: 9, borderRadius: 99, background: dot, boxShadow: `0 0 12px ${dot}`, flexShrink: 0 }} />
        {breakdown ? <RevenueBreakdown split={breakdown}>{num}</RevenueBreakdown> : num}
      </span>
      <span className="metric-label" style={{ fontSize: 13, color: MUTED, marginLeft: 17 }}>{label}</span>
    </div>
  )
}

function SkeletonStatCell() {
  return (
    <div className="metric-cell">
      <span className="metric-head" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="skeleton" style={{ width: 9, height: 9, borderRadius: 99, background: 'rgba(138,143,191,0.15)', flexShrink: 0 }} />
        <div className="skeleton" style={{ width: 72, height: 28, background: 'rgba(138,143,191,0.08)', borderRadius: 6 }} />
      </span>
      <div className="skeleton" style={{ width: 110, maxWidth: 'calc(100% - 17px)', height: 12, background: 'rgba(138,143,191,0.08)', borderRadius: 4, marginLeft: 17 }} />
    </div>
  )
}


// Revenue split with USD filled from the browser's ETH price when the server had none.
function priceSplit(split: RevenueSplit | null, ethPrice: number | null): RevenueSplit | null {
  if (!split) return null
  const usd = (eth: number, server: number | null) => server ?? (ethPrice ? Math.round(eth * ethPrice) : null)
  return {
    ...split,
    revnetUsd: usd(split.revnetEth, split.revnetUsd),
    beneficiariesUsd: usd(split.beneficiariesEth, split.beneficiariesUsd),
    totalUsd: usd(split.revnetEth + split.beneficiariesEth, split.totalUsd),
  }
}

function MetricsStrip({ stats, loaded }: { stats: { markees: number; messages: number; usd: number | null; views: number; revenue: RevenueSplit | null }; loaded: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [started, setStarted] = useState(false)
  useEffect(() => {
    const el = ref.current; if (!el) return
    let done = false
    const go = () => { if (!done) { done = true; setStarted(true) } }
    const io = new IntersectionObserver(entries => { entries.forEach(e => { if (e.isIntersecting) { go(); io.disconnect() } }) }, { threshold: 0.4 })
    io.observe(el)
    const t = setTimeout(go, 600)
    return () => { io.disconnect(); clearTimeout(t) }
  }, [])

  const markees  = useCountUp(stats.markees,  started)
  const messages = useCountUp(stats.messages, started)
  const usd      = useCountUp(stats.usd ?? 0, started)
  const views    = useCountUp(stats.views,    started)
  const narrow   = useNarrow()
  const fmt = (v: number) => narrow ? new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v) : v.toLocaleString()

  return (
    <section className="metrics-section" style={{ background: BG2, padding: '40px', borderBottom: `1px solid ${BORDER}` }}>
      <div ref={ref} className="metrics-row" style={{ maxWidth: 1240, margin: '0 auto' }}>
        {loaded ? (
          <>
            <StatCell n={fmt(markees)}   label="active Markees"     color={PINK}  dot={PINK}  />
            <StatCell n={fmt(messages)}  label="messages bought"    color={TEXT}  dot={TEXT}  />
            <StatCell n={stats.usd === null ? '—' : `$${fmt(usd)}`} label="total funds raised" color={GREEN} dot={GREEN} breakdown={stats.revenue} />
            <StatCell n={fmt(views)}     label="views"              color={PURP}  dot={PURP}  />
          </>
        ) : (
          [1, 2, 3, 4].map(i => <SkeletonStatCell key={i} />)
        )}
      </div>
    </section>
  )
}

// ── Platform glyph for SERVED ON ──────────────────────────────────────────────
function ServedLogo({ lb, featured }: { lb: Leaderboard; featured?: string | null }) {
  const [failed, setFailed] = useState(false)
  const box: React.CSSProperties = { width: 22, height: 22, borderRadius: 6, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', border: `1px solid ${BORDER}`, overflow: 'hidden' }
  // GitHub-platform boards always render this way; other-platform boards (e.g. a "For Sale" factory
  // board, which carries no inherent platform tag) render it too once they have a verified linked
  // file -- Served On is derived from actual verification, not a rigid creation-time tag.
  const hasVerifiedGithubFile = (lb.linkedFiles ?? []).some(f => f.verified)
  if (!featured?.startsWith('u:') && (featured?.startsWith('f:') || lb.platform === 'github' || (lb.platform !== 'superfluid' && hasVerifiedGithubFile))) {
    return <span style={{ ...box, background: 'rgba(237,238,255,0.08)' }}>
      <svg width="13" height="13" viewBox="0 0 24 24" fill={TEXT2}><path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z"/></svg>
    </span>
  }
  if (lb.platform === 'superfluid') {
    return <span style={{ ...box, background: 'rgba(29,178,39,0.14)' }}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={GREEN} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
    </span>
  }
  const primaryUrl = featured?.startsWith('u:') ? featured.slice(2) : lb.verifiedUrl || lb.verifiedUrls?.[0] || null
  let hostname: string | null = null
  if (primaryUrl) { try { hostname = new URL(primaryUrl).hostname } catch { /* ignore */ } }
  if (hostname && !failed) {
    return (
      <span style={box}>
        <Image
          src={logoDevUrl(hostname)}
          alt={`${hostname} logo`}
          width={22}
          height={22}
          style={{ objectFit: 'contain' }}
          onError={() => setFailed(true)}
        />
      </span>
    )
  }
  const raw = lb.verifiedUrl ? extractDomain(lb.verifiedUrl) : (lb.leaderboardName || '?')
  const ch = (raw[0] || '?').toUpperCase()
  const tints = [PINK, BLUE, PURP]
  const tint = tints[raw.length % tints.length]
  return <span style={{ ...box, background: `${tint}22`, color: tint, fontFamily: MONO, fontWeight: 700, fontSize: 11 }}>{ch}</span>
}

// ── Sortable column header ─────────────────────────────────────────────────────
function SortHead({ label, col, sortKey, sortDir, onSort, align = 'left', title }: { label: string; col: string; sortKey: string; sortDir: string; onSort: (col: string) => void; align?: 'left' | 'right'; title?: string }) {
  const active = sortKey === col
  return (
    <button
      onClick={() => onSort(col)}
      title={title}
      style={{
        background: 'transparent', border: 'none', cursor: 'pointer', padding: 0,
        display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
        justifySelf: align === 'right' ? 'end' : 'start',
        fontFamily: MONO, fontSize: 10, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase',
        color: active ? PINK : MUTED, transition: 'color 120ms',
      }}
    >
      <span style={{ whiteSpace: 'nowrap' }}>{label}</span>
      <span style={{ fontSize: 8, opacity: active ? 1 : 0.4, lineHeight: 1, flexShrink: 0 }}>
        {active ? (sortDir === 'asc' ? '▲' : '▼') : '▾'}
      </span>
    </button>
  )
}

// ── Strategy filter tag (click to filter marketplace by For Sale / For Rent) ──
function StrategyFilterTag({ strategy, active, onClick }: { strategy: Strategy; active: boolean; onClick: () => void }) {
  const meta = STRATEGIES[strategy]
  const Icon = strategy === 'streaming' ? Zap : Tag
  return (
    <button
      onClick={onClick}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5,
        fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase',
        color: active ? BG : meta.accent,
        background: active ? meta.accent : `${meta.accent}1A`,
        border: `1px solid ${meta.accent}`,
        borderRadius: 99, padding: '7px 12px', cursor: 'pointer', whiteSpace: 'nowrap',
        transition: 'background 120ms, color 120ms',
      }}
    >
      <Icon size={12} />
      {meta.label}
    </button>
  )
}

// ── Superfluid logo badge on the For Rent filter tag — every message bought on a For Rent sign
// also earns Superfluid SUP points. A sibling overlay (not nested in the filter button) so its own
// click doesn't also toggle the strategy filter. Click opens a small popover instead of navigating
// straight away, since the badge itself is icon-only with no room for explanatory text.
function ForRentSuperfluidBadge() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onDocClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  return (
    <div ref={ref} style={{ position: 'absolute', bottom: -6, right: -6, zIndex: 1 }}>
      <button
        onClick={e => { e.stopPropagation(); setOpen(o => !o) }}
        title="For Rent signs earn Superfluid rewards"
        aria-expanded={open}
        aria-haspopup="dialog"
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 20, height: 20, padding: 0,
          background: GREEN, border: `1.5px solid ${BG}`, borderRadius: '50%',
          cursor: 'pointer', boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
        }}
      >
        <Image src="/partners/superfluid.png" alt="Superfluid" width={13} height={13} style={{ objectFit: 'contain', borderRadius: '50%', display: 'block' }} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Superfluid rewards"
          style={{
            position: 'absolute', top: '100%', right: 0, marginTop: 8, zIndex: 20,
            width: 220, background: BG2, border: `1px solid ${GREEN}40`,
            borderRadius: 8, padding: '10px 12px',
            fontFamily: MONO, fontSize: 11, lineHeight: 1.5, color: TEXT2,
            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          }}
        >
          For Rent messages are boosted by Superfluid. Earn rewards and see the leaderboard at{' '}
          <Link
            href="/campaigns/superfluid"
            onClick={e => e.stopPropagation()}
            style={{ color: GREEN, textDecoration: 'underline' }}
          >
            markee.xyz/campaigns/superfluid
          </Link>
        </div>
      )}
    </div>
  )
}

// ── Pagination button ─────────────────────────────────────────────────────────
function PagerBtn({ children, active, disabled, onClick }: { children: React.ReactNode; active?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick} disabled={disabled}
      style={{
        minWidth: 34, height: 34, padding: '0 9px', borderRadius: 7,
        cursor: disabled ? 'not-allowed' : 'pointer',
        background: active ? PINK : 'transparent',
        color: active ? BG : (disabled ? MUTED : TEXT2),
        border: `1px solid ${active ? PINK : BORDER}`,
        fontFamily: MONO, fontSize: 13, fontWeight: active ? 700 : 500,
        opacity: disabled ? 0.4 : 1,
        transition: 'background 120ms, color 120ms, border-color 120ms',
      }}
    >
      {children}
    </button>
  )
}

// ── Featured hero card ────────────────────────────────────────────────────────
function FeaturedHero({ lb, views, viewsLoading, ethPrice }: { lb: Leaderboard; views: number; viewsLoading: boolean; ethPrice: number | null }) {
  const [hover, setHover] = useState(false)
  const [signModalOpen, setSignModalOpen] = useState(false)
  const priceEth = parseFloat(formatEther(priceToOvertake(lb)))
  const priceLabel = ethPrice ? formatUsd(priceEth * ethPrice) : `${priceEth.toFixed(3)} ETH`
  const isStreaming = lb.strategy === 'streaming'

  return (
    <section
      className="relative overflow-hidden"
      style={{ padding: '40px 40px 52px', borderBottom: `1px solid ${BORDER}`, background: ['radial-gradient(ellipse at 30% 20%, rgba(248,151,254,0.18), transparent 50%)', 'radial-gradient(ellipse at 80% 80%, rgba(124,156,255,0.2), transparent 55%)', 'linear-gradient(180deg, #060A2A 0%, #0A0F3D 100%)'].join(', ') }}
    >
      <HeroBackground />
      <div style={{ maxWidth: 920, margin: '0 auto', position: 'relative', zIndex: 1 }}>
        <Link
          href={detailHref(lb)}
          onClick={e => {
            if (isStreaming) return
            e.preventDefault()
            setSignModalOpen(true)
          }}
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          style={{
            position: 'relative', zIndex: 0, display: 'block', textDecoration: 'none',
            background: 'rgba(255,255,255,0.04)',
            border: `1px solid ${hover ? 'rgba(248,151,254,0.5)' : 'rgba(255,255,255,0.18)'}`,
            borderRadius: 16, padding: '18px 26px 22px',
            backdropFilter: 'blur(4px)',
            transition: 'border-color 180ms, transform 180ms, box-shadow 180ms',
            transform: hover ? 'translateY(-2px)' : 'none',
            boxShadow: hover ? '0 16px 44px rgba(6,10,42,0.55)' : 'none',
          }}
        >
          <MarkeeWatermark show={hover} />

          {/* top row: views */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', marginBottom: 13, fontFamily: MONO, fontSize: 10.5, letterSpacing: 1.5, textTransform: 'uppercase' as const }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: BLUE }}>
              <Eye size={10} style={{ opacity: 0.7 }} /> {viewsLoading ? <ViewsSpinner size={10} /> : formatViews(views)}
            </span>
          </div>

          {/* message text */}
          <ModeratedContent chainId={CANONICAL_CHAIN_ID} message={lb.topMessage ?? ''} markeeId={lb.topMarkeeAddress ?? lb.address}>
            <div style={{
              fontFamily: MONO, fontWeight: 700,
              fontSize: 'clamp(19px, 2.6vw, 30px)', lineHeight: 1.12, letterSpacing: '-0.02em',
              textWrap: 'balance' as any,
              background: `linear-gradient(120deg, ${TEXT} 0%, ${PINK} 100%)`,
              WebkitBackgroundClip: 'text', backgroundClip: 'text', WebkitTextFillColor: 'transparent',
            }}>
              {lb.topMessage || lb.leaderboardName || '—'}
            </div>
          </ModeratedContent>

          {/* bottom-right: author */}
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 9, fontSize: 13, color: TEXT2, flexWrap: 'wrap' }}>
            <span style={{ color: MUTED }}>-</span>
            <ModeratedAuthor chainId={CANONICAL_CHAIN_ID} name={lb.topMessageOwner ?? undefined} message={lb.topMessage ?? ''} markeeId={lb.topMarkeeAddress ?? lb.address} boardAdmin={lb.admin}>
              {lb.topMessageOwner && <span style={{ color: TEXT }}>{lb.topMessageOwner}</span>}
              {lb.topMarkeeOwner && (
                <span style={{ color: MUTED, fontFamily: MONO, fontSize: 11 }}>
                  {lb.topMarkeeOwner.slice(0, 6)}...{lb.topMarkeeOwner.slice(-4)}
                </span>
              )}
            </ModeratedAuthor>
          </div>

          {/* hover pill -- brand watermark now lives as the large MarkeeWatermark behind the whole
              card (see above), not a small logo inside the pill; same hover trigger, same fade, on
              every Markee card with a hover price badge (see also FeaturedCard on /markee/[address]
              and the home page hero cards). */}
          <span style={{
            position: 'absolute', bottom: -15, left: '50%',
            transform: `translateX(-50%) ${hover ? 'translateY(0)' : 'translateY(4px)'}`,
            display: 'inline-flex', alignItems: 'center', gap: 8,
            background: PINK, color: BG, fontFamily: MONO, fontWeight: 700, fontSize: 13,
            padding: '3px 18px', borderRadius: 8, whiteSpace: 'nowrap' as const,
            boxShadow: '0 8px 28px rgba(248,151,254,0.42)',
            opacity: hover ? 1 : 0, transition: 'opacity 180ms, transform 180ms',
            pointerEvents: 'none', zIndex: 3,
          }}>
            {lb.strategy === 'streaming' ? `${monthlyRateLabel(lb, ethPrice)} to back` : `${priceLabel} to change`}
          </span>
        </Link>
      </div>
      {!isStreaming && (
        <MarkeeSignModal
          isOpen={signModalOpen}
          onClose={() => setSignModalOpen(false)}
          leaderboardAddress={lb.address}
        />
      )}
    </section>
  )
}

type RowOpenOpts = { initialView?: 'addFunds' | 'manage'; initialTargetAddress?: string }

// ── Rank badge (Your Rank column) ───────────────────────────────────────────────
const SILVER = '#C7CCD6'
const BRONZE = '#CD7F32'

function rankTierColor(rank: number): string {
  if (rank === 1) return GOLD
  if (rank === 2) return SILVER
  if (rank === 3) return BRONZE
  return MUTED
}

function RankBadge({ rank }: { rank: number }) {
  const color = rankTierColor(rank)
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      width: 26, height: 26, borderRadius: 6, flexShrink: 0,
      border: `1.5px solid ${color}`, color,
      fontFamily: MONO, fontSize: 12, fontWeight: 800,
    }}>
      {rank}
    </span>
  )
}

// ── Dense table row ───────────────────────────────────────────────────────────
interface RowPosition { rank: number; address: string; fundedRaw: bigint | null }

function TableRow({ lb, featured, views, viewsLoading, ethPrice, position, onBuy, onStream }: {
  lb: Leaderboard; featured?: string | null; views: number; viewsLoading: boolean; ethPrice: number | null
  position: RowPosition | null
  onBuy: (opts?: RowOpenOpts) => void; onStream: (opts?: RowOpenOpts) => void
}) {
  const [hover, setHover] = useState(false)
  const isStreaming = lb.strategy === 'streaming'
  const isTop = position?.rank === 1

  // Streaming totals tick up live from the API snapshot; fixed boards pass rate 0 → static base.
  const liveTotalWei = useFlowingAmount(
    BigInt(lb.totalFundsRaw || '0'),
    lb.streamedAt ?? 0,
    isStreaming ? BigInt(lb.streamedRateRaw || '0') : 0n,
  )
  const totalEth  = parseFloat(formatEther(liveTotalWei))
  const priceEth  = parseFloat(formatEther(priceToOvertake(lb)))
  const totalLabel = ethPrice
    ? formatUsd(totalEth * ethPrice)
    : `${totalEth.toFixed(isStreaming ? 6 : 3)} ETH`
  const priceLabel = ethPrice ? formatUsd(priceEth * ethPrice) : `${priceEth.toFixed(3)} ETH`

  // Price-to-change button: "Add Funds" if the wallet already holds #1 (jumps straight into the
  // addFunds sub-view on that message); the incremental amount still needed to retake #1 if it owns
  // a lower-ranked message, but clicking still opens the normal Buy a Message flow (its own "add
  // funds to an existing message" list already offers the top-up path -- landing there directly
  // skipped the choice of writing a new message instead); otherwise the normal buy/back price.
  let actionLabel: string
  let actionOpts: RowOpenOpts | undefined
  if (isTop) {
    actionLabel = isStreaming ? 'Change' : 'Add Funds'
    actionOpts = { initialView: isStreaming ? 'manage' : 'addFunds', initialTargetAddress: position!.address }
  } else if (position && !isStreaming) {
    const needed = priceToOvertake(lb) - (position.fundedRaw ?? 0n)
    const neededWei = needed > 0n ? needed : 0n
    const neededEth = parseFloat(formatEther(neededWei))
    actionLabel = ethPrice ? formatUsd(neededEth * ethPrice) : `${neededEth.toFixed(3)} ETH`
    actionOpts = undefined
  } else if (position && isStreaming) {
    actionLabel = monthlyRateLabel(lb, ethPrice)
    actionOpts = { initialView: 'manage', initialTargetAddress: position.address }
  } else {
    actionLabel = isStreaming ? monthlyRateLabel(lb, ethPrice) : priceLabel
    actionOpts = undefined
  }

  return (
    <Link
      href={detailHref(lb)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        display: 'grid', gridTemplateColumns: TABLE_COLS, minWidth: TABLE_MIN_WIDTH,
        gap: 16, padding: '11px 14px', textDecoration: 'none', alignItems: 'center',
        borderBottom: `1px solid ${BORDER}`,
        background: isTop
          ? (hover ? 'rgba(255,215,0,0.10)' : 'rgba(255,215,0,0.06)')
          : position
          ? (hover ? 'rgba(124,156,255,0.09)' : 'rgba(124,156,255,0.05)')
          : (hover ? 'rgba(248,151,254,0.04)' : 'transparent'),
        transition: 'background 120ms', cursor: 'pointer',
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 9, fontSize: 12, color: TEXT2, minWidth: 0 }}>
        <ServedLogo lb={lb} featured={featured} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: lb.platform === 'website' ? MONO : 'inherit' }}>
          {servedOnLabel(lb, featured)}
        </span>
      </span>

      {/* TOTAL RAISED — fixed: lump-sum funds; streaming: cumulative ETHx streamed in (getLogs) */}
      <span style={{ fontSize: 12.5, color: BLUE, fontFamily: MONO, fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
        {totalLabel}
      </span>

      {/* CURRENT MESSAGE -- ModeratedContent only, no FlagButton: this whole row is a Link and
          FlagButton's handler only stopPropagation()s, not preventDefault()s, so nesting it here
          would still navigate on click. The target page already has a working FlagButton. */}
      <div style={{ minWidth: 0, display: 'flex', alignItems: 'center' }}>
        <ModeratedContent placeholderLines={1} chainId={CANONICAL_CHAIN_ID} message={lb.topMessage ?? ''} markeeId={lb.topMarkeeAddress ?? lb.address} className="min-w-0">
          <div style={{ fontFamily: MONO, fontSize: 13, color: TEXT, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
            {lb.topMessage || <span style={{ color: MUTED, fontStyle: 'italic' }}>No message yet</span>}
          </div>
        </ModeratedContent>
      </div>

      <span style={{ fontSize: 11, color: MUTED, display: 'flex', alignItems: 'center', gap: 4 }}>
        <Eye size={10} style={{ opacity: 0.7 }} />
        {viewsLoading ? <ViewsSpinner size={9} /> : views > 0 ? formatViews(views) : '—'}
      </span>

      {/* YOUR RANK */}
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        {position && <RankBadge rank={position.rank} />}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <RowActionButton
          label={actionLabel}
          onClick={() => (isStreaming ? onStream(actionOpts) : onBuy(actionOpts))}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
        <StrategyBadge strategy={lb.strategy ?? 'fixed'} size="xs" />
      </div>
    </Link>
  )
}

// The row is a link, so the action stops the click from navigating to the board detail page.
function RowActionButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      onClick={e => { e.preventDefault(); e.stopPropagation(); onClick() }}
      style={{
        width: '100%', textAlign: 'center',
        background: PINK, color: BG, border: 'none', borderRadius: 7,
        padding: '8px 10px', fontFamily: MONO, fontWeight: 700, fontSize: 12.5,
        cursor: 'pointer', whiteSpace: 'nowrap',
        boxShadow: '0 2px 10px rgba(248,151,254,0.28)',
        transition: 'transform 120ms, box-shadow 120ms',
      }}
      onMouseEnter={e => { e.stopPropagation(); (e.currentTarget as HTMLElement).style.transform = 'translateY(-1px)'; (e.currentTarget as HTMLElement).style.boxShadow = '0 6px 18px rgba(248,151,254,0.45)' }}
      onMouseLeave={e => { e.stopPropagation(); (e.currentTarget as HTMLElement).style.transform = 'none'; (e.currentTarget as HTMLElement).style.boxShadow = '0 2px 10px rgba(248,151,254,0.28)' }}
    >
      {label}
    </button>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function MarketplacePage() {
  const clientEthPrice = useEthPrice()
  // The listing API prices totals server-side; prefer its price so USD labels and the
  // metrics strip render with the listing instead of waiting on a second price request.
  const [listingEthPrice, setListingEthPrice] = useState<number | null>(null)
  const ethPrice = listingEthPrice ?? clientEthPrice

  const [leaderboards, setLeaderboards] = useState<Leaderboard[]>([])
  const [loading, setLoading]           = useState(true)
  const [viewsMap, setViewsMap]         = useState<Map<string, number>>(new Map())
  const [viewsLoading, setViewsLoading] = useState(true)
  const [ecoTotals, setEcoTotals]       = useState({ markees: 0, messages: 0, totalEth: 0, serverUsd: null as number | null, revenue: null as RevenueSplit | null })

  // Wallet's rank on every board, fetched in bulk (not per-row) so sorting by rank can happen before
  // pagination -- see app/api/marketplace/positions.
  const { activeAddress } = useActiveWallet()
  const [positionsMap, setPositionsMap] = useState<Record<string, { rank: number; markeeAddress: string; fundedRaw?: string }>>({})
  const loadPositions = useCallback(() => {
    if (!activeAddress) { setPositionsMap({}); return }
    fetch(`/api/marketplace/positions?wallet=${activeAddress.toLowerCase()}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.positions) setPositionsMap(data.positions) })
      .catch(() => {})
  }, [activeAddress])
  useEffect(() => { loadPositions() }, [loadPositions])
  const positionFor = useCallback((lb: Leaderboard): RowPosition | null => {
    const p = positionsMap[lb.address.toLowerCase()]
    if (!p) return null
    return { rank: p.rank, address: p.markeeAddress, fundedRaw: p.fundedRaw !== undefined ? BigInt(p.fundedRaw) : null }
  }, [positionsMap])

  const [buyModal, setBuyModal] = useState<({ lb: Leaderboard } & RowOpenOpts) | null>(null)
  const [streamCreate, setStreamCreate] = useState<({ lb: Leaderboard } & RowOpenOpts) | null>(null)

  const [search,  setSearch]   = useState('')
  const [strategyFilter, setStrategyFilter] = useState<'all' | Strategy>('all')
  const [sortKey, setSortKey]  = useState('raised')
  const [sortDir, setSortDir]  = useState<'asc' | 'desc'>('desc')
  const [page,    setPage]     = useState(0)

  // Fetch leaderboard list
  const loadListings = useCallback((bust = false) =>
    fetch(`/api/ecosystem/leaderboards?${bust ? 'bust=1' : `t=${Date.now()}`}`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return
        const lbs: Leaderboard[] = data.leaderboards ?? []
        setLeaderboards(lbs)
        if (typeof data.ethPriceUsd === 'number' && data.ethPriceUsd > 0) setListingEthPrice(data.ethPriceUsd)

        const active   = lbs.filter(lb => BigInt(lb.topFundsAddedRaw ?? '0') > 0n)
        const messages = active.reduce((sum, lb) => sum + (lb.isLegacy ? lb.markeeCount : Math.max(0, lb.markeeCount - 1)), 0)
        setEcoTotals({
          markees: active.length,
          messages,
          totalEth: parseFloat(data.totalPlatformFunds ?? '0'),
          serverUsd: typeof data.totalPlatformFundsUsd === 'number' ? data.totalPlatformFundsUsd : null,
          revenue: readRevenueSplit(data.revenue),
        })
      })
      .catch(() => {})
      .finally(() => setLoading(false)),
  [])
  useEffect(() => { loadListings() }, [loadListings])
  const refreshAfterTx = useCallback(() => { loadListings(true).then(loadPositions) }, [loadListings, loadPositions])
  // Revenue (Revnet inflow + beneficiary payouts) when the API has it, else the older sign-payment total.
  const revenue = priceSplit(ecoTotals.revenue, ethPrice)
  const ecoStats = {
    markees: ecoTotals.markees,
    messages: ecoTotals.messages,
    revenue,
    usd: revenue ? revenue.totalUsd : ecoTotals.serverUsd ?? (ethPrice ? Math.round(ecoTotals.totalEth * ethPrice) : null),
  }

  // Batch-fetch views for all top markees
  useEffect(() => {
    const addrs = leaderboards.map(lb => lb.topMarkeeAddress).filter(Boolean) as string[]
    if (addrs.length === 0) { setViewsLoading(false); return }
    const params = addrs.map(a => a.toLowerCase()).join(',')
    fetch(`/api/views?addresses=${params}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return
        const m = new Map<string, number>()
        for (const [addr, v] of Object.entries(data as Record<string, { totalViews: number }>)) {
          m.set(addr.toLowerCase(), v.totalViews)
        }
        setViewsMap(m)
      })
      .catch(() => {})
      .finally(() => setViewsLoading(false))
  }, [leaderboards])

  // Filter
  const filtered = useMemo(() => {
    let arr = leaderboards.filter(lb =>
      BigInt(lb.topFundsAddedRaw || '0') > 0n && lb.topMessage
    )
    if (strategyFilter !== 'all') arr = arr.filter(lb => (lb.strategy ?? 'fixed') === strategyFilter)
    if (search.trim()) {
      const s = search.toLowerCase()
      arr = arr.filter(lb =>
        (lb.topMessage || '').toLowerCase().includes(s) ||
        (lb.topMessageOwner || '').toLowerCase().includes(s) ||
        (lb.leaderboardName || '').toLowerCase().includes(s) ||
        (lb.verifiedUrl || '').toLowerCase().includes(s) ||
        lb.address.toLowerCase().includes(s)
      )
    }
    return arr
  }, [leaderboards, strategyFilter, search])

  // Sort
  const sorted = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1
    return [...filtered].sort((a, b) => {
      if (sortKey === 'views') {
        const av = viewsMap.get((a.topMarkeeAddress || '').toLowerCase()) ?? 0
        const bv = viewsMap.get((b.topMarkeeAddress || '').toLowerCase()) ?? 0
        return (av - bv) * dir
      }
      if (sortKey === 'rank') {
        // Unranked rows always sort last, in either direction. Among ranked rows, the default click
        // (dir starts 'desc') shows the wallet's best rank first -- the inverse of the raw numeric
        // order 'desc' means for every other column -- so it's inverted here.
        const ar = positionsMap[a.address.toLowerCase()]?.rank
        const br = positionsMap[b.address.toLowerCase()]?.rank
        if (ar == null && br == null) return 0
        if (ar == null) return 1
        if (br == null) return -1
        return (ar - br) * -dir
      }
      if (sortKey === 'price') {
        // Sort each row by the number its price button actually shows: streaming rows a monthly
        // cost (rate * month), fixed rows a lump sum. Cross-strategy order compares those
        // displayed magnitudes, ETH-per-month against ETH, which is as honest as this column gets.
        const ap = a.strategy === 'streaming' ? effRateOf(a) * SECONDS_IN_MONTH : priceToOvertake(a)
        const bp = b.strategy === 'streaming' ? effRateOf(b) * SECONDS_IN_MONTH : priceToOvertake(b)
        return (ap > bp ? 1 : ap < bp ? -1 : 0) * dir
      }
      // default (raised) — rank by cumulative funds: fixed boards' lump-sum total, streaming boards'
      // total streamed-in. One cumulative-$ axis so the "Total raised" column and its sort are honest.
      if (!!a.disqualified !== !!b.disqualified) return a.disqualified ? 1 : -1
      const at = BigInt(a.totalFundsRaw || '0')
      const bt = BigInt(b.totalFundsRaw || '0')
      return (at > bt ? 1 : at < bt ? -1 : 0) * dir
    })
  }, [filtered, sortKey, sortDir, viewsMap, positionsMap])

  // Reset page on filter/sort changes
  useEffect(() => { setPage(0) }, [search, strategyFilter, sortKey, sortDir])

  const onSort = useCallback((col: string) => {
    setSortKey(prev => {
      setSortDir(dir => prev === col ? (dir === 'asc' ? 'desc' : 'asc') : 'desc')
      return col
    })
  }, [])

  const pageRows   = useMemo(() => sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE), [sorted, page])
  const { data: integrationData } = useBoardIntegrations(pageRows.map(lb => lb.address))
  const pageCount  = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE))

  // Top leaderboard for featured hero (by totalFunds, must have a message)
  const featured = useMemo(() => leaderboards.filter(lb => lb.topMessage && !lb.disqualified).sort((a, b) => {
    const at = BigInt(a.totalFundsRaw || '0'), bt = BigInt(b.totalFundsRaw || '0')
    return bt > at ? 1 : bt < at ? -1 : 0
  })[0] ?? null, [leaderboards])

  const featuredViews = featured?.topMarkeeAddress
    ? (viewsMap.get(featured.topMarkeeAddress.toLowerCase()) ?? 0)
    : 0

  const [networkViews, setNetworkViews] = useState(0)
  const [networkViewsLoaded, setNetworkViewsLoaded] = useState(false)
  useEffect(() => {
    fetch('/api/views?network=1')
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data) setNetworkViews(data.total ?? 0) })
      .catch(() => {})
      .finally(() => setNetworkViewsLoaded(true))
  }, [])
  const totalViews = networkViews

  return (
    <div className="min-h-screen bg-[#060A2A]">
      <Header activePage="marketplace" />

      {/* ── Featured hero ── */}
      {featured && <FeaturedHero lb={featured} views={featuredViews} viewsLoading={viewsLoading} ethPrice={ethPrice} />}

      {/* ── Metrics strip ── */}
      <MetricsStrip stats={{ ...ecoStats, views: totalViews }} loaded={!loading && networkViewsLoaded} />

      {/* ── Leaderboard table ── */}
      <section style={{ padding: '34px 40px 90px', maxWidth: 1240, margin: '0 auto' }}>
        {/* heading */}
        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16, marginBottom: 22, flexWrap: 'wrap' }}>
          <div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontFamily: MONO, fontSize: 11, letterSpacing: 2, textTransform: 'uppercase', color: PINK, marginBottom: 14 }}>
              <LiveDot />
              Marketplace
            </div>
            <h2 style={{ margin: 0, fontSize: 'clamp(26px,3.4vw,38px)', fontWeight: 800, color: TEXT, letterSpacing: -0.6 }}>
              Search the Markee network
            </h2>
            <p style={{ margin: '8px 0 0', color: TEXT2, fontSize: 16, maxWidth: '56ch' }}>
              Find and buy messages from any Markee on the internet.
            </p>
          </div>
          <Link
            href="/raise-funding"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap',
              background: 'transparent', color: TEXT2, border: `1px solid ${BORDER}`,
              borderRadius: 10, padding: '13px 24px', fontSize: 15, fontWeight: 600,
              textDecoration: 'none', cursor: 'pointer', transition: 'border-color 160ms, color 160ms',
            }}
            onMouseEnter={e => { (e.currentTarget as HTMLElement).style.color = TEXT; (e.currentTarget as HTMLElement).style.borderColor = 'rgba(248,151,254,0.35)' }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.color = TEXT2; (e.currentTarget as HTMLElement).style.borderColor = BORDER }}
          >
            Create Your Own Markee →
          </Link>
        </div>

        {/* filters */}
        <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
          {/* search */}
          <div style={{ flex: 1, minWidth: 220, position: 'relative', display: 'flex', alignItems: 'center', background: BG2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '0 12px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ color: MUTED, flexShrink: 0 }}>
              <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
              <path d="M21 21l-4.5-4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="search messages, owners, 0x…"
              style={{ flex: 1, background: 'transparent', border: 'none', color: TEXT, padding: '11px 10px', fontSize: 13, outline: 'none', fontFamily: 'inherit' }}
            />
            {search && (
              <button onClick={() => setSearch('')} style={{ background: 'transparent', border: 'none', color: MUTED, cursor: 'pointer', fontSize: 16, padding: 0 }}>×</button>
            )}
          </div>

          {/* strategy filter */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              onClick={() => setStrategyFilter('all')}
              style={{
                fontFamily: MONO, fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase',
                color: strategyFilter === 'all' ? BG : TEXT2,
                background: strategyFilter === 'all' ? PINK : 'transparent',
                border: `1px solid ${strategyFilter === 'all' ? PINK : BORDER}`,
                borderRadius: 99, padding: '7px 14px', cursor: 'pointer', whiteSpace: 'nowrap',
                transition: 'background 120ms, color 120ms, border-color 120ms',
              }}
            >
              All
            </button>
            <StrategyFilterTag strategy="fixed" active={strategyFilter === 'fixed'} onClick={() => setStrategyFilter('fixed')} />
            <span style={{ position: 'relative', display: 'inline-flex' }}>
              <StrategyFilterTag strategy="streaming" active={strategyFilter === 'streaming'} onClick={() => setStrategyFilter('streaming')} />
              <ForRentSuperfluidBadge />
            </span>
          </div>
        </div>

        {/* table */}
        <div style={{ background: BG2, borderRadius: 10, border: `1px solid ${BORDER}`, overflowX: 'auto' }}>
          {/* column headers */}
          <div style={{ display: 'grid', gridTemplateColumns: TABLE_COLS, minWidth: TABLE_MIN_WIDTH, gap: 16, padding: '11px 14px', borderBottom: `1px solid ${BORDER}`, background: BG, alignItems: 'center' }}>
            <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase', color: MUTED }}>Served on</span>
            <SortHead label="Total raised"    col="raised" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
            <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase', color: MUTED }}>Current Message</span>
            <SortHead label="Views"           col="views"  sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <SortHead label="Your Rank" col="rank" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
            </div>
            <SortHead label="Price to change" col="price"  sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" title="Fixed boards: one-time price. Streaming boards: monthly rate to hold the top." />
            <span />
          </div>

          {/* rows */}
          {loading ? (
            Array.from({ length: 8 }).map((_, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: TABLE_COLS, minWidth: TABLE_MIN_WIDTH, gap: 16, padding: '11px 14px', borderBottom: `1px solid ${BORDER}` }}>
                {[1, 2, 3, 4, 5, 6].map(j => (
                  <div className="skeleton" key={j} style={{ height: 16, background: 'rgba(138,143,191,0.08)', borderRadius: 4 }} />
                ))}
                <div />
              </div>
            ))
          ) : pageRows.length === 0 ? (
            <div style={{ padding: '40px 14px', textAlign: 'center', color: MUTED, fontSize: 14 }}>
              No messages match that search.
            </div>
          ) : (
            pageRows.map(lb => (
              <TableRow
                key={lb.address}
                lb={lb}
                featured={integrationData?.[lb.address.toLowerCase()]?.featured}
                views={viewsMap.get((lb.topMarkeeAddress || '').toLowerCase()) ?? 0}
                viewsLoading={viewsLoading}
                ethPrice={ethPrice}
                position={positionFor(lb)}
                onBuy={(opts) => setBuyModal({ lb, ...opts })}
                onStream={(opts) => setStreamCreate({ lb, ...opts })}
              />
            ))
          )}
        </div>

        {/* pagination */}
        {pageCount > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 24, fontFamily: MONO, fontSize: 13 }}>
            <PagerBtn disabled={page === 0} onClick={() => setPage(p => p - 1)}>←</PagerBtn>
            {Array.from({ length: pageCount }).map((_, i) => (
              <PagerBtn key={i} active={i === page} onClick={() => setPage(i)}>{i + 1}</PagerBtn>
            ))}
            <PagerBtn disabled={page >= pageCount - 1} onClick={() => setPage(p => p + 1)}>→</PagerBtn>
          </div>
        )}
      </section>

      <Footer />

      {buyModal && (
        <MarkeeSignModal
          isOpen={true}
          leaderboardAddress={buyModal.lb.address}
          initialView={buyModal.initialView as 'addFunds' | undefined}
          initialTargetAddress={buyModal.initialTargetAddress}
          onClose={() => setBuyModal(null)}
          onSuccess={() => { setBuyModal(null); refreshAfterTx() }}
        />
      )}

      {streamCreate && (
        <StreamSignModal
          isOpen={true}
          board={streamCreate.lb.address}
          initialView={streamCreate.initialView as 'manage' | undefined}
          initialTargetAddress={streamCreate.initialTargetAddress}
          onClose={() => setStreamCreate(null)}
          onSuccess={() => { setStreamCreate(null); refreshAfterTx() }}
        />
      )}
    </div>
  )
}
