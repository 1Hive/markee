'use client'

import { useMessageModeration } from '@/hooks/useMessageModeration'
import { authorName } from '@/lib/moderation/author-name'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Link from 'next/link'
import { Eye } from 'lucide-react'
import { formatEther, zeroAddress, type Address, type Hex } from 'viem'
import { useAccount, useReadContract } from 'wagmi'
import { useSponsoredWriteContract } from '@/hooks/useSponsoredWriteContract'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { Header } from '@/components/layout/Header'
import { Footer } from '@/components/layout/Footer'
import { HeroBackground } from '@/components/backgrounds/HeroBackground'
import { StreamSignModal } from '@/components/modals/StreamSignModal'
import { ClaimModal } from '@/components/modals/ClaimModal'
import { StreamActivateModal } from '@/components/modals/StreamActivateModal'
import { EmbedModal } from '@/components/modals/EmbedModal'
import { useStreamingMarkees, type StreamingMarkee, type StreamingBoardMeta } from '@/lib/contracts/useStreamingMarkees'
import { StreamingLeaderboardABI, MarkeeABI } from '@/lib/contracts/abis'
import { CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { ModeratedContent, FlagButton, ModeratedAuthor } from '@/components/moderation'
import { STREAMING_BASE, CFA_FORWARDER_ABI, ratePerSecToMonthly } from '@/lib/superfluid/streaming'
import { formatTransactionError, formatReceiptError, logTransactionError } from '@/lib/transactionErrors'
import { useStreamingBoardTotal } from '@/hooks/useStreamingBoardTotal'
import useFlowingAmount from '@/hooks/useFlowingAmount'
import { useLiveBalance, formatLiveEth } from '@/hooks/useLiveBalance'
import { usePendingMarkee } from '@/hooks/usePendingMarkee'
import { useTopSince } from '@/hooks/useTopSince'
import { estimateStreamingSettlementMarkeeTokens } from '@/lib/tokenPhases'
import { DEFAULT_MAX_MESSAGE_BYTES, truncateUtf8, utf8Length } from '@/lib/leaderboard/textBytes'
import { useEthPrice } from '@/hooks/useEthPrice'
import { formatUsd, VIEWS_ADDRESS_LIMIT } from '@/lib/utils'
import { NETWORK_PAUSED } from '@/lib/paused'
import { ViewsSpinner } from '@/components/ui/ViewsSpinner'
import { Pencil } from 'lucide-react'
import { boardLabel } from '@/lib/leaderboards/label'
import {
  MONO, PINK, BLUE, GREEN, BG, BG2, TEXT, TEXT2, MUTED, BORDER, HERO_GRAD,
  formatViews, fmtAddr, formatRate, formatDuration, decimalsForRate, decimalsForWeiRate, formatLiveUsd, useServedOn, MetricsBar, MetricValue, FeaturedCard, BoardDetailSkeleton,
  TxHistoryToggle, TxHistoryPanel, useTxHistory,
} from '@/components/board-detail/shared'
import { LiveDot } from '@/components/ui/LiveDot'

const GOLD = '#FFD700'
// Streaming's leaderboard needs one more column ("Total Streamed") than the shared BOARD_LB_COLS
// (For Sale) layout, so it defines its own grid instead of reusing that constant.
const STREAM_LB_COLS = '42px 150px 110px 120px minmax(220px,1fr) 70px 170px'

const ETHX = STREAMING_BASE.ethx as Address
const CFA_FORWARDER = STREAMING_BASE.cfaForwarder as Address

// ── Page ───────────────────────────────────────────────────────────────────────

export function StreamingBoardDetail({ board }: { board: Address }) {
  const { meta, markees, isLoading, refetch } = useStreamingMarkees(board)
  const { address } = useAccount()
  const ethPrice = useEthPrice()
  const { entry: ecoEntry, loading: ecoEntryLoading } = useServedOn(board)
  const boardTitle = boardLabel({ ...ecoEntry, name: meta?.name })
  const topSince = useTopSince(board)

  // Live cumulative total: API snapshot ticking forward at the board's aggregate inflow rate.
  const boardTotal = useStreamingBoardTotal(board)
  const liveStreamedWei = useFlowingAmount(
    boardTotal?.totalRaw ?? 0n,
    boardTotal?.streamedAt ?? 0,
    boardTotal?.rateRaw ?? 0n,
  )
  const streamedEth = parseFloat(formatEther(liveStreamedWei))

  const canStream = !NETWORK_PAUSED && meta.version !== undefined

  // meta.markeeCount is every Markee ever created on this board, including ones that were created
  // but never actually backed with a bid -- markees.length (useStreamingMarkees' own filtered list,
  // the same set the leaderboard rows below render from) only counts ones that were ever funded.
  const messageCount = markees.length

  const isBeneficiary = !!address && meta.beneficiary?.toLowerCase() === address.toLowerCase()

  // ── Modal state ─────────────────────────────────────────────────────────────
  const [signOpen, setSignOpen] = useState(false)
  const [signTargetAddress, setSignTargetAddress] = useState<string | null>(null)
  const [signInitialView, setSignInitialView] = useState<'fund' | 'manage' | undefined>(undefined)
  const [activateOpen, setActivateOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [claimOpen, setClaimOpen] = useState(false)
  const [embedOpen, setEmbedOpen] = useState(false)
  const [messageEditTarget, setMessageEditTarget] = useState<StreamingMarkee | null>(null)
  // /account links here with ?buy=1 to open the buy modal, which loads the wallet's approved message.
  useEffect(() => { if (new URLSearchParams(window.location.search).get('buy') === '1') setSignOpen(true) }, [])

  // Routes to the Fund sub-view for a message you don't yet back, or Manage for the one you do.
  const openSign = (m: StreamingMarkee, view: 'fund' | 'manage') => {
    setSignTargetAddress(m.address); setSignInitialView(view); setSignOpen(true)
  }
  // Hero card opens the general "Change the Markee Sign" screen (matches the For Sale page's hero
  // click), not straight into Add Funds for the top message -- explicitly clears any target/view
  // left over from a previous row-level Fund/Manage click, so the modal actually lands on 'list'.
  const openSignList = () => { setSignTargetAddress(null); setSignInitialView(undefined); setSignOpen(true) }

  // ── Your position on this board ─────────────────────────────────────────────
  const { data: backedMarkee, refetch: refetchBacked } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'backerMarkee', args: address ? [address] : undefined, chainId: CANONICAL_CHAIN_ID,
    query: { enabled: !!address },
  })
  const { data: myRate, refetch: refetchMyRate } = useReadContract({
    address: CFA_FORWARDER, abi: CFA_FORWARDER_ABI, functionName: 'getFlowrate', args: address ? [ETHX, address, board] : undefined, chainId: CANONICAL_CHAIN_ID,
    query: { enabled: !!address },
  })
  const { data: myDeposit, refetch: refetchDeposit } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'backerDeposit', args: address ? [address] : undefined, chainId: CANONICAL_CHAIN_ID,
    query: { enabled: !!address },
  })
  const { data: mySettlement, refetch: refetchSettlement } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'pendingSettlement', args: address ? [address] : undefined, chainId: CANONICAL_CHAIN_ID,
    query: { enabled: !!address },
  })
  const hasPosition = (!!backedMarkee && backedMarkee !== zeroAddress) || (myDeposit ?? 0n) > 0n || (mySettlement ?? 0n) > 0n

  const pending = usePendingMarkee(hasPosition ? board : undefined, address)
  // Decimal count is derived from the actual accrual rate (not a fixed guess) so the last digit
  // visibly ticks about once a second regardless of how slow or fast the stream is.
  const ethDecimals = decimalsForWeiRate(pending.ratePerSec)
  const pendingEthWei = useLiveBalance(pending.pendingWei, pending.ratePerSec, ethDecimals)
  const earnedMarkee = estimateStreamingSettlementMarkeeTokens(Number(formatEther(pendingEthWei)), pending.feeBps)
  const markeeRatePerSec = pending.mintsMarkee
    ? estimateStreamingSettlementMarkeeTokens(Number(formatEther(pending.ratePerSec)), pending.feeBps)
    : 0
  const markeeDecimals = decimalsForRate(markeeRatePerSec, 2, 12)

  const backedEntry = backedMarkee && backedMarkee !== zeroAddress
    ? markees.find(m => m.address.toLowerCase() === backedMarkee.toLowerCase()) ?? null
    : null

  const { refetch: refetchPending } = pending
  const refetchAll = useCallback(() => {
    refetch(); refetchBacked(); refetchMyRate(); refetchDeposit(); refetchSettlement(); refetchPending()
  }, [refetch, refetchBacked, refetchMyRate, refetchDeposit, refetchSettlement, refetchPending])

  // ── Views ───────────────────────────────────────────────────────────────────
  const [viewsMap, setViewsMap] = useState<Map<string, number>>(new Map())
  const [viewsFetching, setViewsFetching] = useState(true)
  const viewsLoading = isLoading || viewsFetching
  const markeeAddrKey = useMemo(() => markees.slice(0, VIEWS_ADDRESS_LIMIT).map(m => m.address.toLowerCase()).join(','), [markees])
  useEffect(() => {
    if (!markeeAddrKey) { setViewsFetching(false); return }
    // Re-arm the loading flag for this run -- the very first run (before markees has loaded) hits
    // the branch above and clears it, so without this the spinner never shows once the real fetch
    // below actually starts.
    setViewsFetching(true)
    fetch(`/api/views?addresses=${markeeAddrKey}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return
        const map = new Map<string, number>()
        for (const [k, v] of Object.entries(data as Record<string, { totalViews: number }>)) {
          map.set(k.toLowerCase(), v.totalViews)
        }
        setViewsMap(map)
      })
      .catch(() => {})
      .finally(() => setViewsFetching(false))
  }, [markeeAddrKey])

  // The board's ENFORCED top (topMarkee()/topRate(), via useTopSince) can differ from markees[0] --
  // markees is ordered by getTopMarkees, a LIVE ranking by current rate, while the contract only
  // actually promotes a new #1 (and starts streaming to them) once claimTop() runs, which the
  // streaming-keeper cron does periodically, not instantly. Using markees[0] here meant the hero
  // card (and the row highlighted as "featured" below) could show a message that looked like it was
  // winning by current rate but wasn't actually the one being paid. Falls back to markees[0] only
  // while topSince is still loading, so the hero isn't blank on first paint.
  const enforcedTopMarkee = topSince
    ? markees.find(m => m.address.toLowerCase() === topSince.address.toLowerCase()) ?? markees[0]
    : markees[0]

  // Track + increment a view for the top message, mirroring the fixed reader. The POST both
  // increments (rate-limited per IP server-side) and returns the current total for display.
  const topAddress = enforcedTopMarkee?.address
  const topMessage = enforcedTopMarkee?.message
  useEffect(() => {
    if (!topAddress || !topMessage) return
    fetch('/api/views', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: topAddress, message: topMessage }),
    })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (typeof data?.totalViews === 'number') {
          setViewsMap(m => new Map(m).set(topAddress.toLowerCase(), data.totalViews))
        }
      })
      .catch(() => {})
  }, [topAddress, topMessage])

  // A GitHub refresh in Served on credits repo traffic to the top message.
  const handleGitHubRefreshed = useCallback((views?: number) => {
    if (views !== undefined && topAddress) setViewsMap(m => new Map(m).set(topAddress.toLowerCase(), views))
  }, [topAddress])

  const topMarkee = enforcedTopMarkee ?? null
  const topViews = topMarkee ? (viewsMap.get(topMarkee.address.toLowerCase()) ?? 0) : 0
  // "Total views" in the metrics bar is every message on this board, not just the current top one.
  const totalViewsSum = Array.from(viewsMap.values()).reduce((sum, v) => sum + v, 0)
  const topMonthlyWei = enforcedTopMarkee?.rate ? ratePerSecToMonthly(enforcedTopMarkee.rate) : undefined

  const streamedEthLabel = `${streamedEth.toFixed(6)} ETH`
  // Same "digit visibly ticks ~1x/sec" derivation as the claim card, applied to the USD display --
  // formatUsd alone rounds to whole cents, which looks frozen at typical stream rates.
  const usdRatePerSec = ethPrice ? (Number(boardTotal?.rateRaw ?? 0n) / 1e18) * ethPrice : 0
  const usdStreamedDecimals = decimalsForRate(usdRatePerSec, 2, 10)
  const totalStreamedNode = boardTotal === null ? (
    <ViewsSpinner size={16} color={GREEN} />
  ) : (
    <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
      <LiveDot color={GREEN} />
      <MetricValue
        text={ethPrice ? formatLiveUsd(streamedEth * ethPrice, usdStreamedDecimals) : streamedEthLabel}
        color={GREEN}
        title={ethPrice ? streamedEthLabel : undefined}
      />
    </span>
  )

  return (
    <div style={{ minHeight: '100vh', background: BG }}>
      <Header activePage="marketplace" />

      {isLoading ? (
        <BoardDetailSkeleton />
      ) : !topMarkee ? (
        // Board exists but nothing is backed yet
        <section style={{ maxWidth: 700, margin: '0 auto', padding: '120px 40px', textAlign: 'center' }}>
          {boardTitle && (
            <div style={{ fontFamily: MONO, fontSize: 12, color: MUTED, letterSpacing: 2, textTransform: 'uppercase', marginBottom: 16 }}>{boardTitle}</div>
          )}
          <h1 style={{ fontSize: 34, fontWeight: 800, color: TEXT, margin: 0 }}>Activate your Markee</h1>
          <p style={{ color: TEXT2, fontSize: 16, margin: '14px 0 30px' }}>Buy the first message to activate your Markee.</p>
          {canStream && (
            <button
              onClick={() => setActivateOpen(true)}
              style={{ background: PINK, color: BG, border: 'none', borderRadius: 10, padding: '13px 26px', fontWeight: 700, fontSize: 15, fontFamily: MONO, cursor: 'pointer', boxShadow: '0 4px 18px rgba(248,151,254,0.3)' }}
            >
              Activate Markee →
            </button>
          )}
          <div style={{ marginTop: 20 }}>
            <Link href="/account" style={{ color: MUTED, fontSize: 14, textDecoration: 'none', fontFamily: MONO }}>← Back to Your Dashboard</Link>
          </div>
        </section>
      ) : (
        <>
          {/* ── Hero ── */}
          <section style={{ position: 'relative', zIndex: 2, borderBottom: `1px solid ${BORDER}`, background: HERO_GRAD, padding: '44px 40px 20px', overflow: 'hidden' }}>
            <HeroBackground />
            {/* scanlines */}
            <div aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'repeating-linear-gradient(0deg, rgba(255,255,255,0.02) 0px, rgba(255,255,255,0.02) 1px, transparent 1px, transparent 3px)', mixBlendMode: 'overlay' }} />

            <FeaturedCard
              markeeAddress={topMarkee.address}
              message={topMarkee.message || 'No message set'}
              displayName={authorName(topMarkee.name, topMarkee.owner) || undefined}
              ownerAddress={topMarkee.owner}
              views={topViews}
              viewsLoading={viewsLoading}
              pillLabel={canStream ? `${formatRate(topMarkee.rate)} to rent` : undefined}
              onClick={() => canStream && openSignList()}
              strategy="streaming"
            />
            <div style={{ height: 28 }} />
            <MetricsBar
              address={board}
              entry={ecoEntry}
              entryLoading={ecoEntryLoading}
              totalViews={totalViewsSum}
              viewsLoading={viewsLoading}
              markeeCount={messageCount}
              messagesLoading={isLoading}
              totalLabel="Total streamed"
              totalNode={totalStreamedNode}
              messagesLabel="Messages"
              onAddToSite={() => setEmbedOpen(true)}
              onGitHubRefreshed={handleGitHubRefreshed}
            />
          </section>

          {/* ── Leaderboard table ── */}
          <section style={{ padding: '8px 40px 20px' }}>
            <div style={{ maxWidth: 1100, margin: '40px auto 0' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 20, flexWrap: 'wrap' as const, marginBottom: 20 }}>
                <div>
                  <h2 style={{ margin: '0 0 4px', fontSize: 'clamp(22px,3vw,30px)', fontWeight: 800, letterSpacing: -0.6, color: TEXT }}>Leaderboard</h2>
                  <p style={{ margin: 0, color: TEXT2, fontSize: 15 }}>Top message wins, and only payments to the top message are streamed</p>
                  {isBeneficiary && (
                    <Link href="/account?section=creator" style={{ display: 'inline-block', marginTop: 10, color: GREEN, fontFamily: MONO, fontSize: 13, fontWeight: 700, textDecoration: 'none' }}>
                      This Markee pays your wallet. View and convert your earnings →
                    </Link>
                  )}
                </div>
                {(pendingEthWei > 0n || pending.accruing) && (
                  <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 20,
                    borderRadius: 12, padding: '16px 20px', minWidth: 260,
                    background: 'linear-gradient(135deg, rgba(123,106,244,0.22), rgba(248,151,254,0.14))',
                    border: '1px solid rgba(248,151,254,0.3)',
                  }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: MONO, fontSize: 11, color: TEXT2, letterSpacing: 0.5 }}>
                        {pending.accruing && (
                          <LiveDot color={GREEN} size={6} />
                        )}
                        {pending.mintsMarkee ? 'MARKEE accrued' : 'ETH accrued'}
                      </div>
                      <div style={{ fontFamily: MONO, fontSize: 24, fontWeight: 800, color: PINK, marginTop: 2 }}>
                        {pending.mintsMarkee
                          ? earnedMarkee.toLocaleString(undefined, { minimumFractionDigits: markeeDecimals, maximumFractionDigits: markeeDecimals })
                          : `${formatLiveEth(pendingEthWei, ethDecimals)} ETH`}
                      </div>
                    </div>
                    <button onClick={() => setClaimOpen(true)} style={{ background: PINK, color: BG, border: 'none', borderRadius: 8, padding: '10px 18px', fontFamily: MONO, fontWeight: 700, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                      Claim
                    </button>
                  </div>
                )}
              </div>
              <div style={{ overflowX: 'auto', borderRadius: 10, border: `1px solid ${BORDER}` }}>
                <div style={{ minWidth: 900, background: BG2 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: STREAM_LB_COLS, gap: 16, padding: '11px 16px', borderBottom: `1px solid ${BORDER}`, background: BG, alignItems: 'center', borderLeft: '3px solid transparent' }}>
                    {['', 'Bought by', 'Total streamed', 'Total Bid Rate', 'Current message', 'Views', ''].map((h, i) => (
                      <span key={i} style={{ fontFamily: MONO, fontSize: 10, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase' as const, color: MUTED }}>{h}</span>
                    ))}
                  </div>
                  {markees.map((m, i) => (
                    <StreamingRow
                      key={m.address}
                      markee={m}
                      rank={i + 1}
                      // Highlight the ENFORCED top (topSince.address, from topMarkee()), not just
                      // whichever row currently ranks first by live rate -- see enforcedTopMarkee
                      // above for why those can differ. Falls back to position 0 only while topSince
                      // is still loading, so some row is highlighted on first paint.
                      featured={topSince ? topSince.address.toLowerCase() === m.address.toLowerCase() : i === 0}
                      board={board}
                      boardAdmin={meta?.admin}
                      topSince={topSince}
                      ethPrice={ethPrice}
                      viewCount={viewsMap.get(m.address.toLowerCase()) ?? 0}
                      viewsLoading={viewsLoading}
                      isBackedByYou={!!backedMarkee && backedMarkee.toLowerCase() === m.address.toLowerCase()}
                      hasAnyPosition={!!backedMarkee && backedMarkee !== zeroAddress}
                      isOwner={!!address && m.owner.toLowerCase() === address.toLowerCase()}
                      onEditMessage={() => setMessageEditTarget(m)}
                      onStream={canStream ? () => openSign(m, backedMarkee && backedMarkee.toLowerCase() === m.address.toLowerCase() ? 'manage' : 'fund') : undefined}
                    />
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* ── Bottom CTAs ── */}
          <section style={{ maxWidth: 1100, margin: '0 auto', padding: '20px 40px 96px', display: 'flex', gap: 14, flexWrap: 'wrap', justifyContent: 'center' }}>
            {canStream && (
              <button
                onClick={() => setCreateOpen(true)}
                style={{ background: PINK, color: BG, border: 'none', borderRadius: 10, padding: '13px 24px', fontWeight: 700, fontSize: 15, fontFamily: MONO, cursor: 'pointer', letterSpacing: 0.3, transition: 'transform 120ms, box-shadow 120ms', boxShadow: '0 4px 18px rgba(248,151,254,0.3)' }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = 'translateY(-1px)'; (e.currentTarget as HTMLElement).style.boxShadow = '0 8px 28px rgba(248,151,254,0.45)' }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = 'none'; (e.currentTarget as HTMLElement).style.boxShadow = '0 4px 18px rgba(248,151,254,0.3)' }}
              >
                Buy a New Message
              </button>
            )}
            <Link
              href="/create-a-markee"
              style={{ display: 'inline-flex', alignItems: 'center', background: 'transparent', color: TEXT2, border: `1px solid ${BORDER}`, borderRadius: 10, padding: '13px 24px', fontWeight: 600, fontSize: 15, fontFamily: MONO, textDecoration: 'none', letterSpacing: 0.3, transition: 'border-color 120ms, color 120ms' }}
              onMouseEnter={e => { (e.currentTarget as HTMLElement).style.borderColor = 'rgba(248,151,254,0.35)'; (e.currentTarget as HTMLElement).style.color = TEXT }}
              onMouseLeave={e => { (e.currentTarget as HTMLElement).style.borderColor = BORDER; (e.currentTarget as HTMLElement).style.color = TEXT2 }}
            >
              Create Your Own Markee
            </Link>
          </section>
        </>
      )}

      <Footer />

      <StreamSignModal
        isOpen={signOpen}
        board={board}
        initialView={signInitialView}
        initialTargetAddress={signTargetAddress ?? undefined}
        topMonthlyWeiHint={topMonthlyWei}
        minMonthlyWeiHint={meta.minimumMonthlyRate}
        onClose={() => setSignOpen(false)}
        onSuccess={refetchAll}
      />

      <ClaimModal
        isOpen={claimOpen}
        board={board}
        onClose={() => setClaimOpen(false)}
        onSuccess={refetchAll}
      />

      <StreamActivateModal
        isOpen={activateOpen}
        board={board}
        topMonthlyWei={topMonthlyWei}
        onClose={() => setActivateOpen(false)}
        onSuccess={() => { setActivateOpen(false); refetchAll() }}
        messageLabel="SET FIRST MESSAGE"
        messagePlaceholder="Your message here..."
      />

      <StreamSignModal
        isOpen={createOpen}
        board={board}
        topMonthlyWeiHint={topMonthlyWei}
        minMonthlyWeiHint={meta.minimumMonthlyRate}
        onClose={() => setCreateOpen(false)}
        onSuccess={() => { setCreateOpen(false); refetchAll() }}
      />

      <EmbedModal
        isOpen={embedOpen}
        onClose={() => setEmbedOpen(false)}
        leaderboard={{ address: board, name: meta?.name, strategy: 'streaming' }}
      />

      <StreamMessageEditModal
        board={board}
        isOpen={!!messageEditTarget}
        onClose={() => setMessageEditTarget(null)}
        markeeAddress={messageEditTarget?.address as Address | undefined}
        currentMessage={messageEditTarget?.message ?? ''}
        currentName={messageEditTarget?.name ?? ''}
        onSuccess={() => { setMessageEditTarget(null); refetchAll() }}
      />
    </div>
  )
}

// ── Message edit (streaming markees have no on-chain message-edit path through the leaderboard
// contract -- MarkeeABI.setMessage is called directly on the markee's own address, gated to its
// owner by the contract itself) ──────────────────────────────────────────────────────────────────
function StreamMessageEditModal({ board, isOpen, onClose, markeeAddress, currentMessage, currentName = '', onSuccess }: {
  board: Address
  isOpen: boolean
  onClose: () => void
  markeeAddress?: Address
  currentMessage: string
  /** The display name the Markee keeps; the draft check judges the new message with it. */
  currentName?: string
  onSuccess?: () => void
}) {
  const [message, setMessage] = useState('')
  const messageModeration = useMessageModeration(message, isOpen, { checkWhileTyping: false, name: currentName, approval: { board, markee: markeeAddress, exactName: true, onUse: m => setMessage(m) } })
  const [error, setError] = useState<string | null>(null)
  const { writeContractAsync, isPending, reset } = useSponsoredWriteContract()
  const [txHash, setTxHash] = useState<Hex | undefined>(undefined)
  const { isLoading: isConfirming, isSuccess, isError: txReverted, error: receiptError } = useTrackedReceipt({ marksListings: true, hash: txHash, chainId: CANONICAL_CHAIN_ID })
  const MAX_LEN = DEFAULT_MAX_MESSAGE_BYTES

  useEffect(() => {
    if (!isOpen) { setMessage(''); setError(null); setTxHash(undefined); reset() }
  }, [isOpen, reset])

  // The parent re-renders ~10x/sec (useFlowingAmount tick) with a fresh inline onSuccess each time;
  // depending on it would clear this timer every tick and the callback would never fire.
  const onSuccessRef = useRef(onSuccess)
  onSuccessRef.current = onSuccess
  useEffect(() => {
    if (isSuccess && isOpen) {
      const t = setTimeout(() => onSuccessRef.current?.(), 1500)
      return () => clearTimeout(t)
    }
  }, [isSuccess, isOpen])

  // A reverted tx otherwise just drops back to the form with no error.
  useEffect(() => {
    if (txReverted && txHash && isOpen) setError(formatReceiptError(receiptError, 'StreamMessageEditModal.receipt'))
  }, [txReverted, txHash, isOpen, receiptError])

  if (!isOpen || !markeeAddress) return null

  const busy = messageModeration.checking || isPending || isConfirming
  const canSubmit = message.trim().length > 0 && !busy && !isSuccess

  async function handleSubmit() {
    if (!await messageModeration.guard(message)) return
    if (!canSubmit || !markeeAddress) return
    setError(null)
    try {
      const hash = await writeContractAsync({
        address: board, abi: StreamingLeaderboardABI, functionName: 'updateMessage', args: [markeeAddress, message], chainId: CANONICAL_CHAIN_ID,
      })
      setTxHash(hash)
    } catch (e: unknown) {
      logTransactionError(e, 'StreamMessageEditModal.updateMessage')
      setError(formatTransactionError(e))
    }
  }

  return (
    <div onClick={() => { if (!busy) onClose() }} style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(6,10,42,0.8)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, animation: 'fadeIn 180ms ease forwards' }}>
      <div onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 500, background: BG2, borderRadius: 16, border: `1px solid ${BORDER}`, boxShadow: '0 24px 80px rgba(0,0,0,0.5)', color: TEXT, fontFamily: 'Manrope, system-ui, sans-serif', animation: 'scaleIn 220ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards' }}>
        <div style={{ padding: '18px 22px', borderBottom: `1px solid ${BORDER}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: MONO, fontSize: 12, color: MUTED, letterSpacing: 1.5, textTransform: 'uppercase' }}>
            <LiveDot />
            EDIT MESSAGE
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: MUTED, fontSize: 22, cursor: 'pointer', lineHeight: 1, padding: 4 }}>×</button>
        </div>

        {busy || isSuccess ? (
          <div style={{ padding: '48px 22px', textAlign: 'center' }}>
            <p style={{ color: isSuccess ? GREEN : TEXT2, fontSize: 15 }}>
              {isSuccess ? '✓ Message updated!' : isPending ? 'Waiting for wallet…' : 'Confirming on Base…'}
            </p>
          </div>
        ) : (
          <>
            <div style={{ padding: '22px 22px 0' }}>
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontFamily: MONO, fontSize: 10, color: MUTED, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 8 }}>Current Message</div>
                <div style={{ borderRadius: 10, border: `1px solid ${BORDER}`, background: 'rgba(15,27,107,0.35)', padding: '14px 16px', fontFamily: MONO, fontSize: 14, color: TEXT, lineHeight: 1.45, wordBreak: 'break-word' }}>
                  {currentMessage || <span style={{ color: MUTED, fontStyle: 'italic' }}>No message set</span>}
                </div>
              </div>
              <div style={{ marginBottom: 22 }}>
                <div style={{ fontFamily: MONO, fontSize: 10, color: MUTED, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 8 }}>Your Message</div>
                <textarea
                  value={message}
                  onChange={e => setMessage(truncateUtf8(e.target.value, MAX_LEN))}
                  placeholder="Enter your new message..."
                  rows={3}
                  style={{ width: '100%', boxSizing: 'border-box', background: BG, color: TEXT, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '10px 12px', fontFamily: MONO, fontSize: 13, outline: 'none', resize: 'vertical' }}
                  disabled={busy}
                />{messageModeration.ui}
                <div style={{ fontSize: 11, color: MUTED, textAlign: 'right', marginTop: 4, fontFamily: MONO }}>{utf8Length(message)}/{MAX_LEN} bytes</div>
              </div>
              {error && <p style={{ fontSize: 12, color: '#FF8E8E', margin: '0 0 14px' }}>{error}</p>}
            </div>
            <div style={{ padding: '14px 22px', borderTop: `1px solid ${BORDER}`, background: 'rgba(6,10,42,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
              <span style={{ fontSize: 11, color: MUTED, lineHeight: 1.5 }}>As the message owner, only you can change this.</span>
              <button
                onClick={handleSubmit}
                disabled={!canSubmit}
                style={{ background: PINK, color: BG, border: 'none', borderRadius: 8, padding: '12px 22px', fontFamily: 'inherit', fontWeight: 700, fontSize: 14, cursor: canSubmit ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap', flexShrink: 0, opacity: canSubmit ? 1 : 0.4, transition: 'opacity 140ms' }}
              >
                Update Message
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Leaderboard row ────────────────────────────────────────────────────────────

function StreamingRow({ markee, rank, featured, board, boardAdmin, topSince, ethPrice, viewCount, viewsLoading, isBackedByYou, hasAnyPosition, isOwner, onStream, onEditMessage }: {
  markee: StreamingMarkee
  rank: number
  featured: boolean
  board: Address
  /** Board's on-chain admin -- lets that board's own admin flag messages on it, per lib/moderation. */
  boardAdmin?: string | null
  topSince: { address: string; since: number } | null
  ethPrice: number | null
  viewCount: number
  viewsLoading?: boolean
  isBackedByYou: boolean
  // Whether the connected wallet streams to ANY message on this board (not necessarily this one) --
  // "instead" only makes sense if there's an existing stream to move away from.
  hasAnyPosition: boolean
  isOwner: boolean
  onStream?: () => void
  onEditMessage: () => void
}) {
  const [historyOpen, setHistoryOpen] = useState(false)
  const displayName = authorName(markee.name, markee.owner) || fmtAddr(markee.owner)

  // Only the current #1 has a live, self-verified "since when" timestamp (see useTopSince) -- other
  // rows show "—" rather than a fabricated historical total, since Superfluid streams flow into the
  // board as one pooled inflow with no per-message cumulative-streamed record on-chain. topSince
  // itself is null only while that first fetch is in flight (a spinner shows then, not "—", so a
  // brand-new page load doesn't look like every row lacks a total).
  const topSinceLoading = topSince === null
  const isCurrentTop = topSince?.address.toLowerCase() === markee.address.toLowerCase()
  const liveStreamedWei = useFlowingAmount(0n, isCurrentTop ? topSince!.since : 0, isCurrentTop ? markee.rate : 0n)
  const streamedEth = parseFloat(formatEther(liveStreamedWei))
  // $ to match the green $ total at the top of the page, rather than ETH.
  const usdRatePerSec = ethPrice ? (Number(isCurrentTop ? markee.rate : 0n) / 1e18) * ethPrice : 0
  const liveStreamedDecimals = decimalsForRate(usdRatePerSec, 2, 10)
  // No active stream/bid on this message -- still shown (not dropped from the board) but dimmed, so
  // it stays easy to find and re-activate by moving a stream here.
  const isInactive = markee.rate === 0n

  return (
    <div style={{ borderBottom: `1px solid ${BORDER}`, background: featured ? `${PINK}0A` : 'transparent' }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: STREAM_LB_COLS,
          gap: 16,
          padding: '13px 16px',
          alignItems: 'center',
          borderLeft: featured ? `3px solid ${PINK}` : '3px solid transparent',
          opacity: isInactive ? 0.5 : 1,
        }}
      >
        <TxHistoryToggle expanded={historyOpen} onClick={() => setHistoryOpen(v => !v)} rank={rank} />

        <span style={{ fontFamily: MONO, fontSize: 12, color: TEXT2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <ModeratedAuthor chainId={CANONICAL_CHAIN_ID} name={markee.name ?? ''} message={markee.message ?? ''} markeeId={markee.address} boardAdmin={boardAdmin}>{displayName}</ModeratedAuthor>
          {isOwner && <span style={{ color: PINK }}> · yours</span>}
        </span>

        <span style={{ fontSize: 12.5, color: GREEN, fontFamily: MONO, fontVariantNumeric: 'tabular-nums', fontWeight: 600, whiteSpace: 'nowrap' }}>
          {isCurrentTop
            ? (ethPrice ? formatLiveUsd(streamedEth * ethPrice, liveStreamedDecimals) : `${formatLiveEth(liveStreamedWei, decimalsForWeiRate(markee.rate))} ETH`)
            : topSinceLoading ? <ViewsSpinner size={10} color={GREEN} /> : '—'}
        </span>

        <span style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <span style={{ fontSize: 12.5, color: BLUE, fontFamily: MONO, fontVariantNumeric: 'tabular-nums', fontWeight: 600, whiteSpace: 'nowrap' }}>
            {formatRate(markee.rate)}
          </span>
          {markee.legacyFloor > markee.streamRate && (
            <span
              title="This Markee was funded with a lump sum before the board streamed. That sum counts as a rate that decays to zero, so the rate to overtake it keeps falling."
              style={{ fontSize: 9.5, color: MUTED, fontFamily: MONO, whiteSpace: 'nowrap', cursor: 'help', borderBottom: `1px dotted ${MUTED}`, alignSelf: 'flex-start' }}
            >
              decaying
            </span>
          )}
        </span>

        <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          {isOwner && (
            <button
              type="button"
              onClick={onEditMessage}
              title="Edit message"
              style={{ flexShrink: 0, background: 'transparent', border: `1px solid ${BORDER}`, borderRadius: 5, padding: '3px 6px', cursor: 'pointer', color: MUTED, lineHeight: 0, transition: 'color 120ms, border-color 120ms' }}
              onMouseEnter={e => { const el = e.currentTarget as HTMLElement; el.style.color = PINK; el.style.borderColor = `${PINK}66` }}
              onMouseLeave={e => { const el = e.currentTarget as HTMLElement; el.style.color = MUTED; el.style.borderColor = BORDER }}
            >
              <Pencil size={11} />
            </button>
          )}
          <ModeratedContent placeholderLines={1} chainId={CANONICAL_CHAIN_ID} message={markee.message ?? ''} markeeId={markee.address} boardAdmin={boardAdmin} className="min-w-0 flex-1">
            <p style={{ margin: 0, fontFamily: MONO, fontSize: 13, color: TEXT, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {markee.message || <span style={{ opacity: 0.4, fontStyle: 'italic' }}>No message</span>}
            </p>
          </ModeratedContent>
          <FlagButton chainId={CANONICAL_CHAIN_ID} markeeId={markee.address} boardAdmin={boardAdmin} compact />
        </div>

        <span style={{ fontSize: 11, color: MUTED, display: 'flex', alignItems: 'center', gap: 4 }}>
          <Eye size={10} style={{ opacity: 0.7 }} />
          {viewsLoading ? <ViewsSpinner size={9} /> : viewCount > 0 ? formatViews(viewCount) : '-'}
        </span>

        <div style={{ display: 'flex', gap: 7, justifyContent: 'flex-end' }}>
          {onStream && (
            <button
              type="button"
              onClick={onStream}
              style={{
                background: isBackedByYou ? PINK : 'transparent',
                color: isBackedByYou ? BG : TEXT2,
                border: isBackedByYou ? 'none' : `1px solid ${BORDER}`,
                borderRadius: 7,
                padding: '8px 14px',
                fontFamily: MONO,
                fontWeight: 700,
                fontSize: 12.5,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {isBackedByYou ? 'Manage Your Stream' : isInactive ? 'Reactivate' : hasAnyPosition ? 'Fund this instead' : 'Fund this Message'}
            </button>
          )}
        </div>
      </div>

      <TxHistoryPanel leaderboardAddress={board} markeeAddress={markee.address} expanded={historyOpen} featured={featured} strategy="streaming" boardAdmin={boardAdmin} />
    </div>
  )
}

// Board settings (min rate / beneficiary / admin transfer) removed from this page -- these will be
// set up in /account instead. The admin-only reads/writes above were purely for that panel.
