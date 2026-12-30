'use client'

import { useState, useEffect, useMemo, useRef } from 'react'
import { useAccount, useBalance, useReadContract, useSwitchChain } from 'wagmi'
import { formatEther, erc20Abi, type Address } from 'viem'
import { usePrivy, useFundWallet } from '@privy-io/react-auth'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useAccountIsSafe } from '@/hooks/useAccountIsSafe'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { StreamingLeaderboardABI } from '@/lib/contracts/abis'
import { monthlyToRatePerSec, bufferFor, computeAutoDeposit, roundUpToNearestThousandth, STREAMING_BASE, DISPLAY_DUST_WEI, formatRunwayShort } from '@/lib/superfluid/streaming'
import {
  MONO, BG, BG2, BLUE, PINK, BORDER, MUTED, TEXT, TEXT2,
  messageBoxStyle, inputStyle, parseEthInput, retryUntilLoaded,
  InfoTip, ModalField, ModalShell, TxProgress, RatePriceCard,
  PaymentReviewCard, PaymentReviewFooter, FundingNeededNotice, formatFundingNeeded,
} from '@/components/modals/StreamUI'
import { RefundConnectionNotice } from '@/components/modals/RefundConnectionNotice'
import { RefundConnectActions, refundConnectStep, refundProgress } from '@/components/modals/RefundConnectStep'
import { estimateLeaderboardPurchaseMarkeeTokens } from '@/lib/tokenPhases'
import { DEFAULT_MAX_MESSAGE_BYTES, DEFAULT_MAX_NAME_BYTES, textLimitError, truncateUtf8, utf8Length } from '@/lib/leaderboard/textBytes'
import { formatUsd } from '@/lib/utils'
import { useEthPrice } from '@/hooks/useEthPrice'
import { useCreateStreamFlow } from '@/hooks/useCreateStreamFlow'
import { RABBY_MULTISEND_PREVIEW_NOTE } from '@/lib/tx/safeMultiSend'
import { useBoardTrust } from '@/lib/contracts/boardRegistry'
import { usePendingTxsFor } from '@/hooks/usePendingTxs'
import { PendingPaymentNotice, PENDING_PAYMENT_REASON } from '@/components/tx/PendingPaymentNotice'
import { ConnectButton } from '@/components/wallet/ConnectButton'
import { DepositManagerModal } from '@/components/modals/DepositManagerModal'

const ETHX = STREAMING_BASE.ethx as Address

const ADMIN_ABI = [
  { inputs: [], name: 'admin', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' },
] as const

interface StreamActivateModalProps {
  isOpen: boolean
  onClose: () => void
  board: Address
  topMonthlyWei?: bigint
  onSuccess?: () => void
  title?: string
  messageLabel?: string
  messagePlaceholder?: string
  ctaLabel?: string
}

type StreamSuccessSnap = { tookTop: boolean; additionalMonthlyWei: bigint | null; isFirstOnBoard: boolean }

function BtnTooltip({ reason, children }: { reason: string | null; children: React.ReactNode }) {
  const [visible, setVisible] = useState(false)
  return (
    <div
      style={{ position: 'relative', flexShrink: 0 }}
      onMouseEnter={() => reason && setVisible(true)}
      onMouseLeave={() => setVisible(false)}
    >
      {children}
      {visible && reason && (
        <div style={{
          position: 'absolute', bottom: 'calc(100% + 8px)', right: 0,
          background: BG2, border: `1px solid ${BORDER}`,
          borderRadius: 8, padding: '7px 12px',
          fontFamily: MONO, fontSize: 11, color: MUTED,
          whiteSpace: 'nowrap', pointerEvents: 'none',
          boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
          zIndex: 10,
        }}>
          {reason}
        </div>
      )}
    </div>
  )
}

export function StreamActivateModal({
  isOpen,
  onClose,
  board,
  topMonthlyWei,
  onSuccess,
  title = 'ACTIVATE MARKEE',
  messageLabel = 'SET FIRST MESSAGE',
  messagePlaceholder = 'Your message here...',
  ctaLabel = 'Activate Markee',
}: StreamActivateModalProps) {
  const { authenticated } = usePrivy()
  const { chain } = useAccount()
  // wagmi's own useAccount().address can lag or miss Privy-embedded wallets entirely -- this pulls
  // in Privy's own wallet list as a fallback (same pattern StreamSignModal/DepositManagerModal use),
  // which is what was causing the ETH balance read below to silently come back empty/stale and the
  // auto-deposit to compute a 0 wrap amount even for wallets that do hold ETH.
  const { activeAddress, hasWallet, hasActiveWalletConnection } = useActiveWallet()
  const accountIsSafe = useAccountIsSafe(activeAddress, isOpen)
  const { switchChain } = useSwitchChain()
  const ethPrice = useEthPrice()
  const isCorrectChain = chain?.id === CANONICAL_CHAIN.id

  const [message, setMessage] = useState('')
  const [name, setName] = useState('')
  const [monthly, setMonthly] = useState('')
  const [lastPreset, setLastPreset] = useState<'min' | 'win' | null>(null)
  const [successSnap, setSuccessSnap] = useState<StreamSuccessSnap | null>(null)
  const [depositManagerOpen, setDepositManagerOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [skipConfirm, setSkipConfirm] = useState(false)

  const { phase, mode, combined, permissionStep, error, setError, notice, isPending, multiSendPreview, isConfirming, isSuccess, purchaseConfirmed, refund, activate } = useCreateStreamFlow(board, isOpen)

  const { data: balanceData, refetch: refetchBalance } = useBalance({ address: activeAddress as Address | undefined, chainId: CANONICAL_CHAIN.id })
  const { fundWallet } = useFundWallet({ onUserExited: () => refetchBalance() })

  const { data: heldDeposit } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'backerDeposit', args: activeAddress ? [activeAddress as Address] : undefined, chainId: CANONICAL_CHAIN.id,
    query: { enabled: isOpen && !!activeAddress },
  })
  const { data: minMonthlyWei } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'minimumMonthlyRate', chainId: CANONICAL_CHAIN.id,
    query: { enabled: isOpen, refetchInterval: retryUntilLoaded },
  })
  const { data: boardAdmin } = useReadContract({
    address: board, abi: ADMIN_ABI, functionName: 'admin', chainId: CANONICAL_CHAIN.id,
    query: { enabled: isOpen },
  })
  const { data: maxMessageLength } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'maxMessageLength', chainId: CANONICAL_CHAIN.id,
    query: { enabled: isOpen },
  })
  const { data: maxNameLength } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'maxNameLength', chainId: CANONICAL_CHAIN.id,
    query: { enabled: isOpen },
  })
  const maxLen = Number(maxMessageLength || DEFAULT_MAX_MESSAGE_BYTES)
  const maxNameLen = Number(maxNameLength || DEFAULT_MAX_NAME_BYTES)
  const { data: ethxBalance, refetch: refetchEthxBalance } = useReadContract({
    address: ETHX, abi: erc20Abi, functionName: 'balanceOf', args: activeAddress ? [activeAddress] : undefined, chainId: CANONICAL_CHAIN.id,
    query: { enabled: isOpen && !!activeAddress, refetchInterval: retryUntilLoaded },
  })

  const minLoaded = minMonthlyWei !== undefined
  // Rounded up to the nearest 0.001 ETH for display/MIN-preset purposes -- the raw on-chain minimum
  // is sometimes deliberately a hair under a round number (see monthlyToRatePerSec), which would
  // otherwise show up as an ugly "0.000999999997884" placeholder.
  const minMonthlyEth = minMonthlyWei ? formatEther(roundUpToNearestThousandth(minMonthlyWei)) : '0'

  // ── Amount derivations ────────────────────────────────────────────────────
  // calc.value is what actually gets wrapped fresh this tx (0 when the wallet's existing ETHx
  // balance already covers the rate's buffer + a healthy runway) -- replaces the old flat
  // 1/2/3-month picker.
  const calc = useMemo(() => {
    const monthlyWei = parseEthInput(monthly)
    const ratePerSec = monthlyToRatePerSec(monthlyWei, minMonthlyWei)
    const buffer = bufferFor(ratePerSec)
    const auto = computeAutoDeposit(ethxBalance ?? 0n, ratePerSec, balanceData?.value ?? 0n, (heldDeposit as bigint | undefined) ?? 0n, !accountIsSafe)
    return { monthlyWei, ratePerSec, buffer, prefund: auto.prefund, value: auto.wrapValue, runwaySecs: auto.runwaySeconds, fundingNeeded: auto.fundingNeeded }
  }, [monthly, ethxBalance, balanceData?.value, minMonthlyWei, heldDeposit, accountIsSafe])

  const belowMin = calc.monthlyWei > 0n && !!minMonthlyWei && calc.monthlyWei < minMonthlyWei
  // Guards the race where clicking Activate before the wallet ETH / ETHx balance reads resolve
  // would compute the auto-deposit off a 0 fallback (looks identical to "not enough ETH").
  const balancesLoaded = balanceData !== undefined && ethxBalance !== undefined
  const needsFunds = balancesLoaded && !belowMin && calc.fundingNeeded > 0n
  const markeeEarned = estimateLeaderboardPurchaseMarkeeTokens(Number(formatEther(calc.monthlyWei)))

  // Review-step prediction -- same formula the post-success snap below uses (isFirstOnBoard ||
  // calc.monthlyWei > topMonthlyWei), just evaluated before submitting instead of after.
  const willWin = !topMonthlyWei || topMonthlyWei === 0n || calc.monthlyWei > topMonthlyWei
  const shortfallWei = !willWin && topMonthlyWei ? topMonthlyWei + 1n - calc.monthlyWei : 0n
  const minToWinLabel = shortfallWei > 0n ? `${parseFloat(formatEther(shortfallWei)).toFixed(4)} ETH/mo` : null

  // ── Reset on close (UI-only state; the hook resets its own tx state) ───────
  useEffect(() => {
    if (!isOpen) {
      setMessage(''); setName(''); setMonthly('')
      setLastPreset(null); setSuccessSnap(null); setReviewOpen(false); setSkipConfirm(false)
    }
  }, [isOpen])

  // ── Initialize to minimum rate when it loads ──────────────────────────────
  useEffect(() => {
    if (minMonthlyWei && !monthly) {
      setMonthly(minMonthlyEth)
      setLastPreset('min')
    }
  }, [minMonthlyWei]) // eslint-disable-line

  // ── Success → close ───────────────────────────────────────────────────────
  // Held in a ref: the board page re-renders ~10x/sec (useFlowingAmount tick) with fresh inline
  // callbacks, and depending on them would clear the close timer every tick so it never fires.
  const closeRef = useRef({ onClose, onSuccess })
  closeRef.current = { onClose, onSuccess }
  // A Safe proposal or an unreadable connection keeps the modal open so its notice stays readable.
  const holdOpen = refund.state === 'proposed' || refund.state === 'unknown'
  useEffect(() => {
    if (isSuccess && isOpen) {
      const isFirstOnBoard = !topMonthlyWei || topMonthlyWei === 0n
      const tookTop = isFirstOnBoard || calc.monthlyWei > topMonthlyWei
      const additionalMonthlyWei = !tookTop && topMonthlyWei ? topMonthlyWei + 1n - calc.monthlyWei : null
      setSuccessSnap({ tookTop, additionalMonthlyWei, isFirstOnBoard })
      if (holdOpen) return
      const t = setTimeout(() => { closeRef.current.onClose(); closeRef.current.onSuccess?.() }, 2200)
      return () => clearTimeout(t)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess, isOpen])

  const { trust: boardTrust } = useBoardTrust(isOpen ? board : undefined)
  const boardBlockedReason = boardTrust === 'trusted' ? null
    : boardTrust === 'untrusted' ? 'This address is not a Markee board. No payment can be sent to it.'
    : boardTrust === 'unavailable' ? 'Could not confirm this Markee board. Check your connection and try again.'
    : 'Checking this Markee board…'
  const pendingStreams = usePendingTxsFor(activeAddress, board)
  const handleActivate = () => boardBlockedReason ? setError(boardBlockedReason)
    : phase === 'idle' && pendingStreams.length ? undefined
    : activate(message, calc, { maxLen, maxNameLen, belowMin, minMonthlyEth }, name.trim())

  if (!isOpen) return null

  const txActive = phase !== 'idle'
  const done = phase === 'done' || isSuccess
  const purchased = done || purchaseConfirmed
  // A purchase that still needs its refund connection cannot be closed without a deliberate skip, and
  // closing after it confirms reports the success the close timer would have.
  const requestClose = () => {
    if (refund.outstanding) { setSkipConfirm(true); return }
    onClose()
    if (isSuccess) onSuccess?.()
  }
  const refundSteps = refundConnectStep(refund, purchased, done)
  const refundText = refundProgress(refund, isPending)

  // On a board that supports it, a batching wallet creates the message and starts the stream in one
  // transaction, so there is one step to show.
  const activationSteps = combined ? [
    ...(permissionStep ? [{ label: 'Authorize Stream & Buffer', done: phase !== 'authorizing', active: phase === 'authorizing' }] : []),
    ...(mode === 'sequential' ? [{ label: 'Approve Deposit', done: phase === 'streaming' || purchased, active: phase === 'approving' }] : []),
    { label: 'Create Message & Start Stream', done: purchased, active: phase === 'streaming' && !purchased },
    ...refundSteps,
  ] : [
    { label: 'Create Markee Message', done: phase !== 'creating' && phase !== 'idle', active: phase === 'creating' },
    // Its own step only on the two-transaction path; a covering allowance or an atomic batch
    // (Safe, smart wallets) is one wallet prompt.
    ...(mode === 'sequential' ? [{ label: 'Approve Deposit', done: phase === 'streaming' || purchased, active: phase === 'approving' }] : []),
    { label: calc.value > DISPLAY_DUST_WEI ? 'Deposit ETH & Start Stream' : 'Start Stream', done: purchased, active: phase === 'streaming' && !purchased },
    ...refundSteps,
  ]

  const txHeadline = done
    ? (successSnap?.isFirstOnBoard ? 'Success! Your Markee is Activated' :
       successSnap?.tookTop ? 'Success! Your message is now featured' :
       'Success! Your message is created')
    : refundText ? refundText.headline
    : phase === 'creating'
      ? (isPending ? 'Confirm in your wallet' : 'Creating your Markee…')
      : phase === 'authorizing'
        ? (isPending ? 'Confirm permission in wallet' : 'Allowing stream creation…')
      : phase === 'approving'
        ? (isPending ? 'Confirm approval in wallet' : 'Approving the deposit…')
        : isPending
          ? 'Confirm in your wallet'
          : 'Starting your stream…'

  const txDetail = done
    ? (successSnap?.isFirstOnBoard ? 'You\'re the first on this leaderboard!' :
       successSnap?.tookTop ? 'Your stream is active and your message is featured at #1.' :
       successSnap?.additionalMonthlyWei
         ? `Stream ${parseFloat(formatEther(successSnap.additionalMonthlyWei)).toFixed(4)} ETH/mo more to take the #1 spot.`
         : 'Your stream is active on the leaderboard.')
    : refundText ? refundText.detail
    : phase === 'creating'
      ? (isPending ? 'This transaction is free — it registers your message on-chain.' : 'Usually under 2 seconds on Base.')
      : phase === 'authorizing'
        ? 'Allow this board to create your stream at the requested rate.'
      : phase === 'approving'
        ? 'A quick approval so the stream can pull the deposit.'
        : multiSendPreview
          ? RABBY_MULTISEND_PREVIEW_NOTE
        : isPending && combined
          ? 'One transaction creates your message and starts the stream.'
        : isPending
          ? (mode === 'batch' ? 'Last step — one transaction approves the deposit and opens your stream.' : 'Last step — sign to open your stream.')
          : 'Usually under 2 seconds on Base.'

  const streamPaymentPending = phase === 'idle' && !isPending && !isConfirming && pendingStreams.length > 0
  const btnDisabled = !!boardBlockedReason || streamPaymentPending || !isCorrectChain || !message.trim() || calc.ratePerSec <= 0n || belowMin || !minLoaded || !balancesLoaded || needsFunds
  const btnDisabledReason = !btnDisabled ? null
    : boardBlockedReason ? boardBlockedReason
    : streamPaymentPending ? PENDING_PAYMENT_REASON
    : !isCorrectChain ? `Switch to ${CANONICAL_CHAIN.name} to continue`
    : !minLoaded || !balancesLoaded ? 'Loading on-chain data…'
    : !message.trim() ? 'Enter a message to continue'
    : belowMin ? `Minimum is ${minMonthlyEth} ETH/mo`
    : needsFunds ? 'Add ETH to your wallet to continue'
    : 'Enter a monthly rate'

  const footer = !txActive ? (
    reviewOpen ? (
      <PaymentReviewFooter
        onBack={() => setReviewOpen(false)}
        onConfirm={handleActivate}
        busy={isPending || isConfirming}
        error={error}
        notice={notice}
      />
    ) : (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
      <div style={{ fontSize: 11, color: MUTED, display: 'flex', alignItems: 'center', gap: 4 }}>
        62/38 split
        {boardAdmin && (
          <InfoTip>
            62% to the sign&apos;s beneficiary<br />38% to Markee&apos;s Revnet<br />Your MARKEE is issued by the Revnet
          </InfoTip>
        )}
      </div>
      {needsFunds && authenticated && activeAddress ? (
        <button
          onClick={() => fundWallet({ address: activeAddress, options: { chain: CANONICAL_CHAIN, amount: formatFundingNeeded(calc.fundingNeeded) } })}
          style={{ background: PINK, color: BG, border: 'none', borderRadius: 8, padding: '12px 22px', fontFamily: 'inherit', fontWeight: 700, fontSize: 14, cursor: 'pointer', flexShrink: 0 }}
        >
          Add funds
        </button>
      ) : (
        <BtnTooltip reason={btnDisabledReason}>
          <button
            onClick={() => setReviewOpen(true)}
            disabled={btnDisabled}
            style={{
              background: PINK, color: BG, border: 'none', borderRadius: 8,
              padding: '12px 22px', fontFamily: 'inherit', fontWeight: 700, fontSize: 14,
              cursor: btnDisabled ? 'not-allowed' : 'pointer', flexShrink: 0,
              opacity: btnDisabled ? 0.4 : 1, transition: 'opacity 140ms',
            }}
          >
            {!minLoaded || !balancesLoaded ? 'Loading…' : 'Review Payment Info'}
          </button>
        </BtnTooltip>
      )}
    </div>
    )
  ) : undefined

  return (
    <>
    <ModalShell stepLabel={txActive ? txHeadline.replace(/[🎉✓]/g, '').trim().toUpperCase() : title} onClose={requestClose} footer={footer}>
      {txActive ? (
        <>
          <TxProgress isSuccess={done} headline={txHeadline} detail={txDetail} steps={activationSteps} />
          <RefundConnectActions refund={refund} skipConfirm={skipConfirm} setSkipConfirm={setSkipConfirm} />
          {done && refund.state === 'unknown' && <div style={{ padding: '0 22px' }}><RefundConnectionNotice board={board} isOpen={isOpen} recheckKey={done} /></div>}
        </>
      ) : !hasActiveWalletConnection ? (
        <div style={{ padding: '48px 22px', textAlign: 'center', flex: 1 }}>
          <p style={{ color: TEXT2, marginBottom: 22, fontSize: 15 }}>Connect your wallet to continue.</p>
          <div style={{ display: 'flex', justifyContent: 'center' }}><ConnectButton /></div>
        </div>
      ) : !isCorrectChain ? (
        <div style={{ padding: '48px 22px', textAlign: 'center', flex: 1 }}>
          <p style={{ color: TEXT2, marginBottom: 22, fontSize: 15 }}>Switch to {CANONICAL_CHAIN.name} to activate.</p>
          <button onClick={() => switchChain({ chainId: CANONICAL_CHAIN.id })} style={{ background: PINK, color: BG, border: 'none', borderRadius: 10, padding: '12px 24px', fontFamily: 'inherit', fontWeight: 700, fontSize: 15, cursor: 'pointer' }}>
            Switch to Base
          </button>
        </div>
      ) : reviewOpen ? (
        <div style={{ padding: '22px', overflowY: 'auto', flex: 1 }}>
          <PaymentReviewCard
            kind="rent"
            activating
            message={message}
            amountLabel={`${monthly || '0'} ETH/mo`}
            amountUsd={ethPrice && calc.monthlyWei > 0n ? formatUsd(Number(formatEther(calc.monthlyWei)) * ethPrice) : null}
            depositLabel={calc.value > DISPLAY_DUST_WEI ? `${parseFloat(formatEther(calc.value)).toFixed(4)} ETH` : null}
            runwayLabel={formatRunwayShort(calc.runwaySecs)}
            markeeEarnedLabel={`at least ${markeeEarned.toLocaleString(undefined, { maximumFractionDigits: 2 })} MARKEE/mo`}
            willWin={willWin}
            minToWinLabel={minToWinLabel}
          />
        </div>
      ) : (
        <div style={{ padding: '22px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 16 }}>

          {/* Message field */}
          <ModalField label={messageLabel}>
            <textarea
              value={message}
              onChange={e => setMessage(truncateUtf8(e.target.value, maxLen))}
              placeholder={messagePlaceholder}
              rows={2}
              style={{ ...messageBoxStyle, resize: 'vertical' }}
            />
            <div style={{ fontSize: 11, color: MUTED, textAlign: 'right', marginTop: 4, fontFamily: MONO }}>
              {utf8Length(message)}/{maxLen} bytes
            </div>
          </ModalField>

          {/* Your Name (optional) */}
          <ModalField label="Your Name (optional)">
            <input
              type="text"
              value={name}
              onChange={e => setName(truncateUtf8(e.target.value, maxNameLen))}
              placeholder="tell the world who wrote this..."
              style={inputStyle}
            />
          </ModalField>

          {/* Price card */}
          <RatePriceCard
            monthly={monthly} setMonthly={setMonthly}
            minMonthlyWei={minMonthlyWei} minMonthlyEth={minMonthlyEth} minLoaded={minLoaded} belowMin={belowMin}
            ethPrice={ethPrice} ethxBalance={ethxBalance} walletEthBalance={balanceData?.value}
            calc={calc} topMonthlyWei={topMonthlyWei}
            lastPreset={lastPreset} setLastPreset={setLastPreset}
            runwaySecs={calc.runwaySecs} onOpenDepositManager={() => setDepositManagerOpen(true)}
          />

          {/* You'll receive — horizontal */}
          {calc.monthlyWei > 0n && (
            <div style={{
              borderRadius: 14, padding: '14px 20px',
              background: 'linear-gradient(135deg, rgba(248,151,254,0.16), rgba(123,106,244,0.16))',
              border: `1px solid rgba(248,151,254,0.35)`,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span style={{ color: PINK, fontSize: 14, fontWeight: 600, fontFamily: 'Manrope, system-ui, sans-serif' }}>You&apos;ll receive</span>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <span style={{ color: PINK, fontFamily: 'Manrope, system-ui, sans-serif', fontWeight: 800, fontSize: 26, letterSpacing: -0.5 }}>
                  ≥ {markeeEarned.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                </span>
                <span style={{ color: PINK, fontSize: 13, fontWeight: 700 }}>MARKEE/mo</span>
              </div>
            </div>
          )}

          {needsFunds && <FundingNeededNotice neededWei={calc.fundingNeeded} ethPrice={ethPrice} onOpenDepositManager={() => setDepositManagerOpen(true)} />}
          {streamPaymentPending && <PendingPaymentNotice pending={pendingStreams} />}
          {error && <div style={{ fontFamily: MONO, fontSize: 12, color: '#FF9DA0', lineHeight: 1.5 }}>{error}</div>}
          {notice && <div style={{ fontFamily: MONO, fontSize: 12, color: TEXT2, lineHeight: 1.5 }}>{notice}</div>}
        </div>
      )}
    </ModalShell>
    <DepositManagerModal isOpen={depositManagerOpen} onClose={() => { setDepositManagerOpen(false); refetchBalance(); refetchEthxBalance() }} />
    </>
  )
}
