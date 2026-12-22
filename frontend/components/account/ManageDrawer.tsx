'use client'

// Right-side Manage drawer for one of the wallet's Markees: Embedded Sites, per-board Moderators,
// Markee Settings (contract setters) and Transfer Admin.

import { useEffect, useState } from 'react'
import { useAccount, useReadContract } from 'wagmi'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import type { Abi } from 'viem'
import { ArrowUpRight, ExternalLink, Eye, EyeOff, Info, Link2, RefreshCw } from 'lucide-react'
import { StrategyBadge } from '@/components/StrategyBadge'
import { AdminSettingRow } from '@/components/leaderboard/AdminSettingRow'
import { TwoStepAdminTransfer } from '@/components/leaderboard/TwoStepAdmin'
import { beneficiaryError, isZeroAddress } from '@/lib/beneficiary'
import { BoardApprovalMode, BoardModerators } from '@/components/moderation'
import { LeaderboardV11ABI, LeaderboardV14AdminABI, StreamingLeaderboardABI, TopDawgPartnerStrategyABI } from '@/lib/contracts/abis'
import { CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { hasTwoStepAdmin } from '@/lib/strategy'
import { metaUpdateMessage } from '@/lib/openinternet/meta'
import { unlinkFileMessage } from '@/lib/github/unlink'
import { VIEWS_UNAVAILABLE_TIP, featuredIntegrationMessage, fileSyncTip, orderIntegrations, viewReporting, viewReportingTip, viewsUnavailable } from '@/lib/integrations/featured'
import type { FileSyncStatus } from '@/lib/github/syncSchedule'
import { useBoardIntegrations } from '@/lib/integrations/useBoardIntegrations'
import { useSiteVerify } from '@/hooks/useSiteVerify'
import { alreadyVerifiedNote, verifiedOnSameDomain } from '@/lib/integrations/verifiedSites'
import { MONO, PINK, GREEN, BG, BG2, TEXT, TEXT2, MUTED, BORDER, SANS, DANGER, AMBER } from '@/lib/design-tokens'
import type { AnyLeaderboard, BaseLeaderboard, WebsiteLeaderboard } from '@/components/account/types'
import { SECONDS_PER_MONTH, WalletPending, fmtAddr, fmtCount, isUserRejection } from '@/components/account/primitives'
import { integrationsOf, type Integration } from '@/components/account/sites'
import { useToast } from '@/components/account/Toast'
import { boardLabel } from '@/lib/leaderboards/label'
import { markListingsStale } from '@/lib/client/listingsStale'

const ghostBtn: React.CSSProperties = { background: 'transparent', color: TEXT2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '0 14px', height: 38, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: SANS, whiteSpace: 'nowrap' }
const pinkOutline: React.CSSProperties = { ...ghostBtn, color: PINK, border: `1px solid ${PINK}`, fontWeight: 700 }
const inputStyle: React.CSSProperties = { width: '100%', boxSizing: 'border-box', background: BG, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 10px', color: TEXT, fontSize: 13.5, outline: 'none', fontFamily: MONO }

function DrawerSection({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section style={{ padding: '22px 28px 24px', borderTop: `1px solid ${BORDER}` }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: TEXT }}>{title}</div>
      {sub && <p style={{ margin: '4px 0 0', fontSize: 13, color: MUTED, lineHeight: 1.5, maxWidth: '52ch' }}>{sub}</p>}
      <div style={{ marginTop: 12 }}>{children}</div>
    </section>
  )
}

function FeaturedTag() {
  const [open, setOpen] = useState(false)
  const tip = "This integration is displayed in the Marketplace and on the Markee's public page."
  return (
    <span
      tabIndex={0}
      aria-label={`Featured: ${tip}`}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: MONO, fontSize: 10, color: PINK, letterSpacing: 0.8, textTransform: 'uppercase', border: '1px solid rgba(248,151,254,0.45)', borderRadius: 99, padding: '2px 8px', cursor: 'default', outline: 'none' }}
    >
      Featured <Info size={10} />
      {open && (
        <span role="tooltip" style={{ position: 'absolute', bottom: 'calc(100% + 8px)', right: 0, zIndex: 20, width: 230, background: BG2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 10px', fontFamily: SANS, fontSize: 12, fontWeight: 500, letterSpacing: 0, textTransform: 'none', color: TEXT2, lineHeight: 1.45, boxShadow: '0 10px 30px rgba(0,0,0,0.5)' }}>
          {tip}
        </span>
      )}
    </span>
  )
}

// A GitHub embed's last billboard sync: "Synced" or "Sync failed", with the time on hover.
function SyncTag({ status }: { status: FileSyncStatus }) {
  const when = new Date(status.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const color = status.ok ? GREEN : DANGER
  return (
    <span
      title={status.ok ? `Last synced ${when}` : `Sync failed ${when}${status.error ? `: ${status.error}` : ''}`}
      style={{ flexShrink: 0, fontFamily: MONO, fontSize: 10, letterSpacing: 0.8, textTransform: 'uppercase', color, border: `1px solid ${color}55`, borderRadius: 99, padding: '1px 7px', whiteSpace: 'nowrap' }}
    >
      {status.ok ? 'Synced' : 'Sync failed'}
    </span>
  )
}

function IntegrationRow({ board, it, featured, chosen, views, reportingTip, sync, canEdit, onChanged, onFeaturedChanged }: { board: string; it: Integration; featured: boolean; chosen: boolean; views: number | 'unavailable' | null; reportingTip: string | null; sync?: FileSyncStatus; canEdit: boolean; onChanged: () => void; onFeaturedChanged: () => void }) {
  const [state, setState] = useState<'idle' | 'confirm' | 'removing' | 'verifying' | 'featuring' | 'refreshing'>('idle')
  const [error, setError] = useState<string | null>(null)
  const walletFetch = useWalletAuthFetch()
  const { address = '' } = useAccount()
  const toast = useToast()
  const unverifiedFile = !!it.file && !it.file.verified

  const remove = async () => {
    setState('removing')
    setError(null)
    try {
      const res = it.file
        ? await (async (file) => {
            const timestamp = Math.floor(Date.now() / 1000)
            return walletFetch(`/api/github/unlink-markee-file?${new URLSearchParams({ address: board, repo: file.repoFullName, file: file.filePath })}`, {
              method: 'DELETE',
              address,
              body: { owner: address, timestamp },
              message: () => unlinkFileMessage(CANONICAL_CHAIN_ID, board, file.repoFullName, file.filePath, timestamp),
            })
          })(it.file)
        : await (async () => {
            const timestamp = Math.floor(Date.now() / 1000)
            return walletFetch('/api/openinternet/meta', {
              method: 'POST',
              address,
              body: { leaderboardAddress: board, removeVerifiedUrl: it.url, signatureVersion: 2, owner: address, timestamp },
              message: () => metaUpdateMessage(CANONICAL_CHAIN_ID, board, { removeVerifiedUrl: it.url }, timestamp),
            })
          })()
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`)
      toast('Site removed')
      onChanged()
    } catch (e) {
      if (!isUserRejection(e)) setError(e instanceof Error && e.message ? e.message : 'Could not remove this integration.')
      setState('idle')
    }
  }

  const verify = async () => {
    if (!it.file) return
    setState('verifying')
    setError(null)
    try {
      const res = await fetch('/api/github/verify-markee-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leaderboardAddress: board, repoFullName: it.file.repoFullName, filePath: it.file.filePath }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`)
      if (body?.verified) { markListingsStale(); toast('Site verified'); onChanged() }
      else setError('The Markee markers are not in this file yet. Add them, then verify again.')
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not verify this file.')
    } finally {
      setState('idle')
    }
  }

  // Rewrites the billboard in a verified GitHub file now instead of waiting for the cron. The route
  // syncs every verified file on the board; this row reports its own file's result.
  const refresh = async () => {
    if (!it.file) return
    const file = it.file
    setState('refreshing')
    setError(null)
    try {
      const res = await fetch('/api/github/update-markee-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leaderboardAddress: board }),
      })
      const body = await res.json().catch(() => null) as { error?: string; results?: Array<{ repoFullName: string; filePath: string; success: boolean; unchanged?: boolean; error?: string }> } | null
      const mine = body?.results?.find(r => r.repoFullName === file.repoFullName && r.filePath === file.filePath)
      if (!res.ok || !mine) throw new Error(body?.error ?? `HTTP ${res.status}`)
      if (!mine.success) throw new Error(mine.error ?? 'Sync failed')
      toast(mine.unchanged ? 'Already up to date' : 'GitHub file refreshed')
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'Could not refresh this file.')
    } finally {
      setState('idle')
      onFeaturedChanged()
    }
  }

  // key: this integration, or null to go back to the most viewed one.
  const setFeatured = async (key: string | null) => {
    setState('featuring')
    setError(null)
    try {
      const timestamp = Math.floor(Date.now() / 1000)
      const res = await walletFetch('/api/boards/integrations', {
        method: 'PUT',
        address,
        body: { board, key, owner: address, timestamp },
        message: () => featuredIntegrationMessage(CANONICAL_CHAIN_ID, board, key, timestamp),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`)
      toast(key ? 'Featured site updated' : 'Featuring the most viewed site')
      onFeaturedChanged()
    } catch (e) {
      if (!isUserRejection(e)) setError(e instanceof Error && e.message ? e.message : 'Could not change the featured site.')
    } finally {
      setState('idle')
    }
  }

  const textBtn = (color: string): React.CSSProperties => ({ background: 'transparent', border: 'none', color, cursor: 'pointer', fontSize: 12.5, fontFamily: SANS, padding: '2px 0 2px 4px' })

  return (
    <div style={{ borderTop: `1px solid ${BORDER}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '11px 10px', margin: '0 -10px', borderRadius: featured ? 8 : 0, background: featured ? 'rgba(248,151,254,0.06)' : 'transparent' }}>
        <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          <span title={it.label} style={{ minWidth: 0, fontFamily: MONO, fontSize: 12.5, color: unverifiedFile ? MUTED : TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</span>
          <a href={it.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${it.label}`} title="Open embed location" style={{ flexShrink: 0, display: 'inline-flex', color: MUTED }}>
            <Link2 size={13} />
          </a>
        </span>
        {featured && !unverifiedFile && <FeaturedTag />}
        {it.file && !unverifiedFile && sync && <SyncTag status={sync} />}
        {unverifiedFile && <span style={{ fontFamily: MONO, fontSize: 10, letterSpacing: 0.8, textTransform: 'uppercase', color: MUTED, border: '1px solid rgba(138,143,191,0.35)', borderRadius: 99, padding: '1px 7px' }}>Not verified</span>}
        {views === 'unavailable' && (
          <span title={VIEWS_UNAVAILABLE_TIP} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: MONO, fontSize: 12, color: MUTED, whiteSpace: 'nowrap' }}>
            <Eye size={13} aria-label={VIEWS_UNAVAILABLE_TIP} />–
          </span>
        )}
        {typeof views === 'number' && (
          <span title={reportingTip ?? 'Views'} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: MONO, fontSize: 12, color: reportingTip ? AMBER : TEXT2, whiteSpace: 'nowrap' }}>
            {reportingTip ? <EyeOff size={13} aria-label={reportingTip} /> : <Eye size={13} style={{ color: MUTED }} aria-label="views" />}{fmtCount(views)}
          </span>
        )}
        {canEdit && (
          state === 'removing' ? <WalletPending label="Removing…" />
          : state === 'featuring' ? <WalletPending label="Saving…" />
          : state === 'verifying' ? <WalletPending label="Checking…" />
          : state === 'refreshing' ? <WalletPending label="Refreshing…" />
          : state === 'confirm' ? (
            <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
              <button onClick={() => setState('idle')} style={textBtn(TEXT2)}>Cancel</button>
              <button onClick={remove} style={{ background: 'transparent', border: `1px solid ${DANGER}`, borderRadius: 7, color: DANGER, cursor: 'pointer', fontSize: 12, fontWeight: 700, fontFamily: SANS, padding: '0 10px', height: 28 }}>Remove</button>
            </span>
          ) : (
            <>
              {unverifiedFile && <button onClick={verify} style={textBtn(PINK)}>Verify</button>}
              {it.file && !unverifiedFile && (
                <button onClick={refresh} title="Write the current message to this GitHub file now" aria-label={`Refresh ${it.label}`} style={{ ...textBtn(TEXT2), display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <RefreshCw size={12} /> Refresh
                </button>
              )}
              {!featured && !unverifiedFile && <button onClick={() => setFeatured(it.key)} style={textBtn(PINK)}>Feature</button>}
              {featured && chosen && <button onClick={() => setFeatured(null)} title="Feature whichever site gets the most views" style={textBtn(TEXT2)}>Use most viewed</button>}
              <button onClick={() => setState('confirm')} style={textBtn(DANGER)}>
                Remove
              </button>
            </>
          )
        )}
      </div>
      {reportingTip && canEdit && (
        <div style={{ fontSize: 12, color: AMBER, padding: '0 0 10px', lineHeight: 1.45 }}>
          {reportingTip}. Check the site sends the view call from the embed prompt&apos;s View tracking step.
        </div>
      )}
      {canEdit && it.file && !unverifiedFile && fileSyncTip(sync) && (
        <div style={{ fontSize: 12, color: sync?.permanent ? DANGER : AMBER, padding: '0 0 10px', lineHeight: 1.45 }}>{fileSyncTip(sync)}</div>
      )}
      {error && <div style={{ fontSize: 12, color: DANGER, padding: '0 0 10px' }}>{error}</div>}
    </div>
  )
}

// Website integrations verify by fetching the page and finding the embed's data-markee-address.
function VerifyUrl({ board, verifiedUrls, onVerified, onCancel }: { board: string; verifiedUrls: string[]; onVerified: () => void; onCancel: () => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()
  const verifySite = useSiteVerify()
  const normalized = url.trim() && !/^https?:\/\//i.test(url.trim()) ? `https://${url.trim()}` : url.trim()
  // Another page on an already-verified domain would add nothing: sites are one per domain.
  const alreadyVerified = verifiedOnSameDomain(url, verifiedUrls) !== null
  const canVerify = !!normalized && !alreadyVerified

  const verify = async () => {
    if (!canVerify) return
    setBusy(true)
    setError(null)
    try {
      const result = await verifySite(board, normalized)
      if (!result.verified) throw new Error(result.error ?? 'Could not verify this site.')
      toast('Site verified and added')
      onVerified()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not verify this site.')
      setBusy(false)
    }
  }

  return (
    <div style={{ paddingTop: 12, borderTop: `1px solid ${BORDER}` }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input
          autoFocus
          disabled={busy}
          value={url}
          onChange={e => { setUrl(e.target.value); setError(null) }}
          onKeyDown={e => { if (e.key === 'Escape') onCancel(); if (e.key === 'Enter' && canVerify) verify() }}
          placeholder="site.com/page"
          style={inputStyle}
        />
        {busy ? <WalletPending label="Checking…" /> : (
          <>
            <button onClick={onCancel} style={{ ...ghostBtn, border: 'none', padding: '0 6px', height: 32 }}>Cancel</button>
            <button disabled={!canVerify} onClick={verify} style={{ ...ghostBtn, height: 32, padding: '0 12px', opacity: canVerify ? 1 : 0.4, cursor: canVerify ? 'pointer' : 'not-allowed' }}>Verify</button>
          </>
        )}
      </div>
      {alreadyVerified && <div role="status" style={{ fontSize: 12, color: TEXT2, marginTop: 8, lineHeight: 1.45 }}>{alreadyVerifiedNote(url)}</div>}
      {error && <div style={{ fontSize: 12, color: DANGER, marginTop: 8, lineHeight: 1.45 }}>{error}</div>}
    </div>
  )
}

export function ManageDrawer({ lb, ethPrice, activeAddress, onClose, onAddToSite, onSuccess, onAdminTransferred }: {
  lb: AnyLeaderboard
  views: number
  ethPrice: number | null
  activeAddress: string | undefined
  onClose: () => void
  onAddToSite: () => void
  onSuccess: () => void
  onAdminTransferred?: (newAdmin: string) => void
}) {
  const toast = useToast()
  const me = activeAddress?.toLowerCase()
  const isStreaming = lb.strategy === 'streaming'
  // Legacy is a website-only historical concept (pre-migration TopDawg boards) -- github/superfluid/
  // streaming-platform listing routes never set it, so every board on those platforms already uses
  // the modern ABI with the setters below. Only a website-platform board can genuinely be legacy.
  const isLegacyFixed = !isStreaming && lb.platform === 'website' && (lb as WebsiteLeaderboard).isLegacy === true
  const contractAddress = lb.address as `0x${string}`
  const { data: liveAdmin, refetch: refetchAdmin } = useReadContract({
    address: contractAddress, abi: LeaderboardV11ABI, functionName: 'admin', chainId: CANONICAL_CHAIN_ID,
    query: { enabled: !isLegacyFixed },
  })
  const admin = (liveAdmin as string | undefined) ?? lb.admin
  const isAdmin = !!me && !!admin && admin.toLowerCase() === me
  const { data: boardVersion, isPending: versionLoading } = useReadContract({
    address: contractAddress, abi: LeaderboardV14AdminABI, functionName: 'VERSION', chainId: CANONICAL_CHAIN_ID,
    query: { enabled: !isStreaming && !isLegacyFixed },
  })
  const twoStepAdmin = !isStreaming && hasTwoStepAdmin(boardVersion)
  const adminModeKnown = isStreaming || !versionLoading
  const { data: integrationData, reload: reloadIntegrations } = useBoardIntegrations([lb.address])
  const info = integrationData?.[lb.address.toLowerCase()]
  // Featured first, then by views, the same order as the board's public page.
  const integrations = orderIntegrations(integrationsOf(lb, info?.featured), i => i.key, info)
  const [verifying, setVerifying] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])


  const settings = isStreaming
    ? { abi: StreamingLeaderboardABI, minPrice: 'minimumMonthlyRate', setMinPrice: 'setMinimumMonthlyRate', unit: 'ethPerMonth' as const, setAdmin: 'setAdmin', limits: true }
    : (lb as BaseLeaderboard).verificationGated
      // For Sale boards are v1.3 Leaderboard clones: the partner-strategy ABI covers their setters except
      // the admin one, which is setAdmin there (setAdminAddress only exists on the old partner strategy).
      ? { abi: TopDawgPartnerStrategyABI, minPrice: 'minimumPrice', setMinPrice: 'setMinimumPrice', unit: 'eth' as const, setAdmin: 'setAdmin', adminAbi: LeaderboardV11ABI, limits: true }
      : { abi: LeaderboardV11ABI, minPrice: null, setMinPrice: null, unit: 'eth' as const, setAdmin: 'setAdmin', limits: false }
  const abi = settings.abi as unknown as Abi
  const adminAbi = ('adminAbi' in settings ? settings.adminAbi : settings.abi) as unknown as Abi
  const saved = (message: string) => () => { toast(message); refetchAdmin(); onSuccess() }

  // A Rent minimum far above what the current renter streams is almost always a units mistake.
  const currentMonthly = isStreaming && lb.topRateRaw ? BigInt(lb.topRateRaw) * SECONDS_PER_MONTH : 0n
  const minPriceWarning = (minimum: bigint) => {
    if (currentMonthly === 0n || minimum <= currentMonthly * 100n) return null
    const eth = (Number(currentMonthly) / 1e18).toFixed(4).replace(/\.?0+$/, '')
    return `Far above what the current renter streams (${eth} ETH/mo). Check the value.`
  }

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 95, background: 'rgba(6,10,42,0.6)', backdropFilter: 'blur(3px)', animation: 'fadeIn 160ms ease' }}>
      <aside
        role="dialog"
        aria-label={`Manage ${boardLabel(lb, 'Markee')}`}
        onClick={e => e.stopPropagation()}
        style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: 'min(580px, 100%)', background: BG2, borderLeft: `1px solid ${BORDER}`, boxShadow: '-24px 0 80px rgba(0,0,0,0.5)', display: 'flex', flexDirection: 'column', animation: 'drawerIn 220ms cubic-bezier(.2,.8,.2,1)', fontFamily: SANS }}
      >
        <div style={{ padding: '22px 28px 20px', display: 'flex', alignItems: 'flex-start', gap: 14 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontFamily: MONO, fontSize: 18, fontWeight: 700, color: TEXT, whiteSpace: 'nowrap' }}>Markee {fmtAddr(lb.address)}</h2>
              <a href={`https://basescan.org/address/${lb.address}`} target="_blank" rel="noopener noreferrer" aria-label="View contract on Basescan" title="View contract on Basescan" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, borderRadius: 7, border: `1px solid ${BORDER}`, color: TEXT2 }}>
                <ExternalLink size={13} />
              </a>
              <StrategyBadge strategy={lb.strategy ?? 'fixed'} size="xs" />
            </div>
            <a href={`/markee/${lb.address}`} style={{ ...pinkOutline, display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 10, height: 32, padding: '0 12px', fontSize: 12.5, textDecoration: 'none' }}>
              View Markee <ArrowUpRight size={11} />
            </a>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ background: 'transparent', border: `1px solid ${BORDER}`, borderRadius: 8, width: 34, height: 34, color: TEXT2, fontSize: 18, cursor: 'pointer', lineHeight: 1, flexShrink: 0 }}>×</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto' }}>
          <DrawerSection title="Embedded Sites">
            {integrations.length === 0 && <div style={{ fontSize: 13, color: MUTED, padding: '12px 0', borderTop: `1px solid ${BORDER}` }}>Not on any site yet.</div>}
            {integrations.map(it => (
              <IntegrationRow
                key={it.key}
                board={lb.address}
                it={it}
                featured={!!info && info.featured === it.key}
                chosen={!!info?.chosen}
                views={!info ? null : viewsUnavailable(info, it.key) ? 'unavailable' : info.views[it.key] ?? null}
                reportingTip={viewReportingTip(viewReporting(info, it.key), info?.lastView[it.key])}
                sync={info?.sync?.[it.key]}
                canEdit={isAdmin}
                onChanged={() => { reloadIntegrations(); onSuccess() }}
                onFeaturedChanged={reloadIntegrations}
              />
            ))}
            {verifying && <VerifyUrl board={lb.address} verifiedUrls={lb.verifiedUrls?.length ? lb.verifiedUrls : (lb as WebsiteLeaderboard).verifiedUrl ? [(lb as WebsiteLeaderboard).verifiedUrl!] : []} onCancel={() => setVerifying(false)} onVerified={() => { setVerifying(false); onSuccess() }} />}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
              <button onClick={onAddToSite} style={pinkOutline}>Add to Your Site</button>
              {isAdmin && !verifying && <button onClick={() => setVerifying(true)} style={ghostBtn}>Verify New Integration</button>}
            </div>
          </DrawerSection>

          {/* Per-board moderators, managed by the board admin, kept separate from
              lib/moderation/config.ts's global admins, whose flags only apply on markee.xyz. Legacy
              boards aren't scanned for the queue, so there is nothing for moderators to review there. */}
          {!isLegacyFixed && (
            <DrawerSection title="Moderators" sub="These addresses can hide messages on this Markee.">
              <BoardModerators board={lb.address} />
            </DrawerSection>
          )}

          {!isLegacyFixed && (
            <DrawerSection title="Message Approval">
              <BoardApprovalMode board={lb.address} canEdit={isAdmin} />
            </DrawerSection>
          )}

          <DrawerSection title="Markee Settings">
            {!isAdmin ? (
              <p style={{ margin: 0, color: MUTED, fontSize: 13 }}>Only this Markee&apos;s admin wallet can change these.</p>
            ) : isLegacyFixed ? (
              <p style={{ margin: 0, color: MUTED, fontSize: 13 }}>Admin settings aren&apos;t available for legacy boards from this dashboard.</p>
            ) : (
              <>
                {settings.minPrice && settings.setMinPrice && (
                  <AdminSettingRow
                    label="Minimum Price" contractAddress={contractAddress} abi={abi} getterName={settings.minPrice} setterName={settings.setMinPrice} inputType="uint256"
                    unit={settings.unit} ethPrice={ethPrice} warnIf={isStreaming ? minPriceWarning : undefined}
                    onSuccess={saved('Minimum price updated')}
                  />
                )}
                <AdminSettingRow label="Beneficiary" contractAddress={contractAddress} abi={abi} getterName="beneficiaryAddress" setterName="setBeneficiaryAddress" inputType="address" validate={beneficiaryError} onSuccess={saved('Beneficiary updated')} />
                {settings.limits && (
                  <>
                    <AdminSettingRow
                      label="Max Message Characters" contractAddress={contractAddress} abi={abi} getterName="maxMessageLength" setterName="setMaxMessageLength" inputType="uint256"
                      validate={v => /^\d+$/.test(v) && +v >= 1 && +v <= 1000 ? null : 'Whole number, 1–1000'}
                      onSuccess={saved('Message limit updated')}
                    />
                    <AdminSettingRow
                      label="Max Author Characters" contractAddress={contractAddress} abi={abi} getterName="maxNameLength" setterName="setMaxNameLength" inputType="uint256"
                      validate={v => /^\d+$/.test(v) && +v <= 100 ? null : 'Whole number, 0–100'}
                      onSuccess={saved('Author limit updated')}
                    />
                  </>
                )}
              </>
            )}
          </DrawerSection>

          {isAdmin && !isLegacyFixed && adminModeKnown && (
            <section style={{ padding: '18px 28px', borderTop: `1px solid ${BORDER}` }}>
              {twoStepAdmin ? (
                <TwoStepAdminTransfer board={contractAddress} onProposed={saved('Admin transfer proposed')} onCancelled={saved('Admin transfer cancelled')} />
              ) : (
                <AdminSettingRow
                  label="Transfer Admin" contractAddress={contractAddress} abi={adminAbi} getterName="admin" setterName={settings.setAdmin} inputType="address"
                  validate={v => isZeroAddress(v) ? 'The zero address cannot be an admin. Enter a wallet you control.' : null}
                  dangerous="confirm" warning="Hands full control of this Markee to another wallet. Only the new admin can undo it."
                  acknowledge="I understand I'll lose all admin access to this Markee"
                  onSuccess={newAdmin => { onAdminTransferred?.(newAdmin); saved('Admin transferred')() }}
                />
              )}
            </section>
          )}
          <div style={{ height: 24 }} />
        </div>
      </aside>
    </div>
  )
}
