'use client'

import { useMessageModeration } from '@/hooks/useMessageModeration'
import { authorName } from '@/lib/moderation/author-name'

import { useState, useEffect } from 'react'
import { useAccount, useBalance, useReadContract, useSwitchChain } from 'wagmi'
import { useSponsoredWriteContract } from '@/hooks/useSponsoredWriteContract'
import { parseEther, formatEther } from 'viem'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { TopDawgStrategyABI, TopDawgPartnerStrategyABI, BeneficiaryAddressABI } from '@/lib/contracts/abis'
import { CANONICAL_CHAIN, CANONICAL_CHAIN_ID, V13_LEADERBOARDS } from '@/lib/contracts/addresses'
import { ConnectButton } from '@/components/wallet/ConnectButton'
import { useEthPrice } from '@/hooks/useEthPrice'
import { formatTransactionError, formatReceiptError, logTransactionError } from '@/lib/transactionErrors'
import { formatUsd } from '@/lib/utils'
import { formatMarkeeEstimate, markeeEstimateHeadline } from '@/lib/markee/quote'
import { useMarkeePurchaseQuote } from '@/hooks/useMarkeeQuote'
import { beatsTop, formatEthCeil, shortfallToWin, winAmountWei } from '@/lib/leaderboard/winAmount'
import { DEFAULT_MAX_MESSAGE_BYTES, DEFAULT_MAX_NAME_BYTES, textLimitError, truncateUtf8, utf8Length } from '@/lib/leaderboard/textBytes'
import { TxProgress, InfoTip, PaymentReviewCard, PaymentReviewFooter, MessageLoading, sanitizeDecimalInput } from '@/components/modals/StreamUI'
import { isZeroAddress, NO_BENEFICIARY_REASON } from '@/lib/beneficiary'
import { useBoardTrust } from '@/lib/contracts/boardRegistry'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { usePendingTxsFor } from '@/hooks/usePendingTxs'
import { useWalletTimeoutGuard } from '@/hooks/useWalletTimeoutGuard'
import { PendingPaymentNotice, PENDING_PAYMENT_REASON } from '@/components/tx/PendingPaymentNotice'
import { WalletTimeoutNotice } from '@/components/tx/WalletTimeoutNotice'
import { ModeratedContent, ModeratedAuthor } from '@/components/moderation'
import type { Markee } from '@/types'
import { MONO, PINK, BLUE, BG2, BG, TEXT2, TEXT, MUTED, BORDER } from '@/lib/design-tokens'
import { LiveDot } from '@/components/ui/LiveDot'

// ── Design tokens ─────────────────────────────────────────────────────────────
const GOLD = '#FFD700'
const FAST_TX_GAS_RESERVE = parseEther('0.0002')

const REV_NET_ENABLED_ABI = [
  { inputs: [], name: 'revNetEnabled', outputs: [{ name: '', type: 'bool' }], stateMutability: 'view', type: 'function' },
] as const

// ── Types ─────────────────────────────────────────────────────────────────────
export type MarkeeSlot = { address: string; owner: string; message: string; name?: string; totalFundsAdded: bigint }

// ── Props ─────────────────────────────────────────────────────────────────────
interface BuyMessageModalProps {
  isOpen: boolean
  onClose: () => void
  userMarkee?: MarkeeSlot | null
  allMarkees?: MarkeeSlot[]
  initialMode?: 'create' | 'addFunds' | 'updateMessage'
  onSuccess?: () => void
  strategyAddress?: `0x${string}`
  partnerName?: string
  partnerSplitPercentage?: number
  topFundsAdded?: bigint
  platformId?: 'github' | 'superfluid'
  ctaLabel?: string
  subtitle?: string
  title?: string
  messageLabel?: string
  messagePlaceholder?: string
}

// M/B/T-abbreviated, NaN-safe MARKEE amount display — shows extra decimal places for sub-10 and
// sub-1 amounts instead of collapsing to "0" (e.g. a tiny ETH bid still shows a visible token amount).

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}

type SuccessSnap = {
  tookTop: boolean
  rank: number | null
  additionalWei: bigint | null
  isUpdate: boolean
  tab: 'create' | 'addFunds' | 'updateMessage'
  isFirstOnBoard: boolean
}

type ModalTab = 'create' | 'addFunds' | 'updateMessage'

// ── Small helpers ─────────────────────────────────────────────────────────────
function ModalField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'block' }}>
      <div style={{ fontFamily: MONO, fontSize: 10, color: MUTED, letterSpacing: 1, textTransform: 'uppercase' as const, marginBottom: 6 }}>
        {label}
      </div>
      {children}
    </label>
  )
}

// ── Disabled-button tooltip ───────────────────────────────────────────────────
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

// ── Main modal ────────────────────────────────────────────────────────────────
export function BuyMessageModal({
  isOpen,
  onClose,
  userMarkee,
  allMarkees,
  initialMode,
  onSuccess,
  strategyAddress: customStrategyAddress,
  partnerName,
  topFundsAdded,
  platformId,
  ctaLabel,
  subtitle,
  title,
  messageLabel = 'Set Your Message',
  messagePlaceholder = 'Your message here...',
}: BuyMessageModalProps) {
  const { activeAddress, hasWallet, hasActiveWalletConnection, isWalletConnectionPending } = useActiveWallet()
  const { chain } = useAccount()
  const { switchChain } = useSwitchChain()
  const ethPrice = useEthPrice()
  const [activeTab, setActiveTab] = useState<ModalTab>('create')
  const [message, setMessage] = useState('')
  const [name, setName] = useState('')
  const messageModeration = useMessageModeration(message, isOpen, {
    name: activeTab === 'updateMessage' ? userMarkee?.name ?? '' : name,
    approval: {
      board: customStrategyAddress || V13_LEADERBOARDS.COOPERATIVE,
      markee: activeTab === 'updateMessage' ? userMarkee?.address : undefined,
      exactName: activeTab === 'updateMessage',
      onUse: (m, n) => { setMessage(m); if (activeTab !== 'updateMessage') setName(n) },
    },
  })
  const [amount, setAmount] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [hasUserEdited, setHasUserEdited] = useState(false)
  const [lastPreset, setLastPreset] = useState<'min' | 'max' | 'win' | '2x' | null>('min')
  const [successSnap, setSuccessSnap] = useState<SuccessSnap | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)

  const { writeContract, data: hash, isPending, isError, error: writeError, reset, needsGasReserve } = useSponsoredWriteContract()
  // Sponsored (Privy embedded) wallets don't pay gas, so don't hold any ETH back for it.
  const gasReserve = needsGasReserve ? FAST_TX_GAS_RESERVE : 0n
  const trackedBoard = customStrategyAddress || V13_LEADERBOARDS.COOPERATIVE
  const { isLoading: isConfirming, isUnknown, isSuccess, isError: txReverted, error: receiptError, explorerUrl } = useTrackedReceipt({
    marksListings: true,
    hash, track: { account: activeAddress, board: trackedBoard, label: 'Your Markee payment' },
  })
  const pendingPayments = usePendingTxsFor(activeAddress, trackedBoard).filter(p => p.hash !== hash)
  const walletTimeout = useWalletTimeoutGuard(writeError, activeAddress)

  const { data: balanceData } = useBalance({
    address: activeAddress as `0x${string}` | undefined,
    chainId: CANONICAL_CHAIN.id,
  })

  const strategyAddress = (customStrategyAddress || V13_LEADERBOARDS.COOPERATIVE) as `0x${string}`
  const strategyABI = customStrategyAddress ? TopDawgPartnerStrategyABI : TopDawgStrategyABI
  const { trust: boardTrust } = useBoardTrust(isOpen ? strategyAddress : undefined)
  const retiredBoardReason = boardTrust === 'trusted' ? null
    : boardTrust === 'untrusted' ? 'This is a retired Markee board. It no longer takes payments, but you can still edit your message.'
    : boardTrust === 'unavailable' ? 'Could not confirm this Markee board. Check your connection and try again.'
    : 'Checking this Markee board…'
  const isCorrectChain = hasActiveWalletConnection && chain?.id === CANONICAL_CHAIN.id
  const isWrongChain = hasActiveWalletConnection && chain?.id !== CANONICAL_CHAIN.id

  const { data: minimumPrice } = useReadContract({
    address: strategyAddress, abi: strategyABI, functionName: 'minimumPrice', chainId: CANONICAL_CHAIN.id,
  })
  const { data: maxMessageLength } = useReadContract({
    address: strategyAddress, abi: strategyABI, functionName: 'maxMessageLength', chainId: CANONICAL_CHAIN.id,
  })
  const { data: maxNameLength } = useReadContract({
    address: strategyAddress, abi: strategyABI, functionName: 'maxNameLength', chainId: CANONICAL_CHAIN.id,
  })
  const { data: revNetEnabledData } = useReadContract({
    address: strategyAddress, abi: REV_NET_ENABLED_ABI, functionName: 'revNetEnabled', chainId: CANONICAL_CHAIN.id,
  })
  const revNetEnabled = revNetEnabledData ?? false
  const { data: beneficiaryAddress } = useReadContract({
    address: strategyAddress, abi: BeneficiaryAddressABI, functionName: 'beneficiaryAddress', chainId: CANONICAL_CHAIN.id,
  })
  const noBeneficiaryReason = typeof beneficiaryAddress === 'string' && isZeroAddress(beneficiaryAddress) ? NO_BENEFICIARY_REASON : null

  // ── Preset amount calculations ──────────────────────────────────────────────
  const MIN_INCREMENT = BigInt('1000000000000000') // 0.001 ETH
  const minimumAmount = minimumPrice || parseEther('0.001')

  const rawTakeFirstAmount = topFundsAdded ? winAmountWei(topFundsAdded) : null
  const takeFirstAmount = rawTakeFirstAmount
    ? rawTakeFirstAmount >= minimumAmount ? rawTakeFirstAmount : minimumAmount
    : null

  const userAuthor = userMarkee ? authorName(userMarkee.name, userMarkee.owner) : ''
  const addFundsTakeFirstAmount = topFundsAdded && userMarkee ? winAmountWei(topFundsAdded, userMarkee.totalFundsAdded) : null

  const userIsTop = !!userMarkee && topFundsAdded !== undefined && userMarkee.totalFundsAdded >= topFundsAdded
  const userIsTopDawg = activeTab === 'addFunds' && userIsTop
  const activeTakeFirstAmount = activeTab === 'addFunds' ? addFundsTakeFirstAmount : takeFirstAmount

  const minimumAmountFormatted = formatEthCeil(minimumAmount)
  const takeFirstAmountFormatted = activeTakeFirstAmount ? formatEthCeil(activeTakeFirstAmount) : null

  const hasCompetition = activeTab === 'addFunds'
    ? !!addFundsTakeFirstAmount
    : !!(takeFirstAmount && takeFirstAmount >= minimumAmount)

  // ── Balance / affordability ─────────────────────────────────────────────────
  const canAffordTransaction = () => {
    if (!amount || !balanceData || parseFloat(amount) <= 0) return false
    try {
      return balanceData.value >= parseEther(amount) + gasReserve
    } catch { return false }
  }

  const getInsufficientBalanceMessage = () => {
    if (!amount || !balanceData || parseFloat(amount) <= 0) return null
    try {
      if (balanceData.value < parseEther(amount) + gasReserve) {
        return (!needsGasReserve ? "You don't have enough ETH." : `You don't have enough ETH after reserving ${formatEther(gasReserve)} ETH for gas.`)
      }
    } catch { return 'Invalid amount entered' }
    return null
  }

  const insufficientBalance = !!(amount && parseFloat(amount) > 0 && !canAffordTransaction())
  const balanceWarning = getInsufficientBalanceMessage()
  const spendableBalance = balanceData && balanceData.value > gasReserve
    ? balanceData.value - gasReserve
    : 0n
  const maxSpendableEth = Number(formatEther(spendableBalance))
  const maxSpendableFormatted = maxSpendableEth > 0 && maxSpendableEth < 0.001
    ? maxSpendableEth.toFixed(6)
    : maxSpendableEth.toFixed(3)

  // ── Effects ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isOpen) return
    if (initialMode) setActiveTab(initialMode)
    else if (userMarkee) setActiveTab('addFunds')
    else setActiveTab('create')
    setMessage('')
    setName('')
    setAmount('')
    setError(null)
    setHasUserEdited(false)
    setLastPreset(null)
    setSuccessSnap(null)
    setReviewOpen(false)
    reset()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userMarkee, initialMode, isOpen, reset])

  useEffect(() => {
    if (!isOpen) return
    setAmount(minimumAmountFormatted)
    setLastPreset('min')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  useEffect(() => {
    if (isSuccess && isOpen) {
      const snap: SuccessSnap = {
        tookTop: false, rank: null, additionalWei: null,
        isUpdate: activeTab === 'updateMessage',
        tab: activeTab,
        isFirstOnBoard: activeTab === 'create' && (!topFundsAdded || topFundsAdded === 0n),
      }
      try {
        const amountWei = parseEther(amount || '0')
        const top = topFundsAdded ?? 0n
        if (activeTab === 'create') {
          snap.tookTop = top === 0n || amountWei > top
          if (!snap.tookTop) {
            snap.rank = allMarkees ? allMarkees.filter(m => m.totalFundsAdded > amountWei).length + 1 : null
            if (top > 0n) snap.additionalWei = top + MIN_INCREMENT - amountWei
          }
        } else if (activeTab === 'addFunds' && userMarkee) {
          const newTotal = userMarkee.totalFundsAdded + amountWei
          snap.tookTop = top === 0n || newTotal >= top
          if (!snap.tookTop) {
            snap.rank = allMarkees
              ? allMarkees.filter(m => m.address.toLowerCase() !== userMarkee.address.toLowerCase() && m.totalFundsAdded > newTotal).length + 1
              : null
            if (top > 0n) snap.additionalWei = top + MIN_INCREMENT - newTotal
          }
        } else if (activeTab === 'updateMessage') {
          snap.tookTop = !!userIsTopDawg
        }
      } catch { /* invalid amount */ }
      setSuccessSnap(snap)
      const timer = setTimeout(() => {
        setMessage('')
        setName('')
        setAmount('')
        setError(null)
        onSuccess?.()
        onClose()
      }, 2000)
      return () => clearTimeout(timer)
    }
  }, [isSuccess, onClose, isOpen, onSuccess])

  useEffect(() => {
    if (!isSuccess || !strategyAddress || activeTab === 'updateMessage' || platformId !== 'github') return
    fetch('/api/github/update-markee-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaderboardAddress: strategyAddress }),
    }).catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess])

  useEffect(() => {
    if (writeError) logTransactionError(writeError, 'BuyMessageModal')
  }, [writeError])

  // A reverted tx otherwise just drops back to the form with no error.
  useEffect(() => {
    if (txReverted && hash && isOpen) setError(formatReceiptError(receiptError, 'BuyMessageModal.receipt'))
  }, [txReverted, hash, isOpen, receiptError])

  const txStep = isPending ? 'signing' : isConfirming ? 'pending' : isSuccess ? 'success' : null
  const blockBackdropClose = hasUserEdited && !txStep

  useEffect(() => {
    if (!isOpen) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (blockBackdropClose) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      onClose()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [isOpen, blockBackdropClose, onClose])

  // ── Handlers ─────────────────────────────────────────────────────────────────
  const handleCreateMarkee = async () => {
    if (retiredBoardReason) { setError(retiredBoardReason); return }
    if (noBeneficiaryReason) { setError(noBeneficiaryReason); return }
    if (pendingPayments.length || walletTimeout.blocked) return
    if (!await messageModeration.guard(message)) { setReviewOpen(false); return }
    if (!hasActiveWalletConnection) { setError('Please connect your wallet'); return }
    if (!strategyAddress || !isCorrectChain) { setError(`Please switch to ${CANONICAL_CHAIN.name}`); return }
    if (!message.trim()) { setError('Please enter a message'); return }
    if (!amount || parseFloat(amount) <= 0) { setError('Please enter an amount'); return }
    const amountWei = parseEther(amount)
    const minPrice = minimumPrice || BigInt(0)
    if (amountWei < minPrice) { setError(`Minimum payment is ${formatEther(minPrice)} ETH`); return }
    const textError = textLimitError('Message', message, maxLen) ?? textLimitError('Name', name.trim(), maxNameLen)
    if (textError) { setError(textError); return }
    if (!canAffordTransaction()) { setError(getInsufficientBalanceMessage() || 'Insufficient balance'); return }
    setError(null)
    try {
      writeContract({ address: strategyAddress, abi: strategyABI, functionName: 'createMarkee', args: [message, name.trim()], value: amountWei, chainId: CANONICAL_CHAIN.id })
    } catch (err) {
      logTransactionError(err, 'BuyMessageModal.createMarkee')
      setError(formatTransactionError(err))
    }
  }

  const handleAddFunds = async () => {
    if (retiredBoardReason) { setError(retiredBoardReason); return }
    if (noBeneficiaryReason) { setError(noBeneficiaryReason); return }
    if (pendingPayments.length || walletTimeout.blocked) return
    if (!hasActiveWalletConnection) { setError('Please connect your wallet'); return }
    if (!strategyAddress || !isCorrectChain || !userMarkee) { setError('Please switch to Base and ensure you have a Markee'); return }
    if (!amount || parseFloat(amount) <= 0) { setError('Please enter an amount'); return }
    if (!canAffordTransaction()) { setError(getInsufficientBalanceMessage() || 'Insufficient balance'); return }
    setError(null)
    try {
      writeContract({ address: strategyAddress, abi: strategyABI, functionName: 'addFunds', args: [userMarkee.address as `0x${string}`], value: parseEther(amount), chainId: CANONICAL_CHAIN.id })
    } catch (err) {
      logTransactionError(err, 'BuyMessageModal.addFunds')
      setError(formatTransactionError(err))
    }
  }

  const handleUpdateMessage = async () => {
    if (walletTimeout.blocked) return
    if (!await messageModeration.guard(message)) { setReviewOpen(false); return }
    if (!hasActiveWalletConnection) { setError('Please connect your wallet'); return }
    if (!strategyAddress || !isCorrectChain || !userMarkee) { setError('Please switch to Base and ensure you have a Markee'); return }
    if (!message.trim()) { setError('Please enter a message'); return }
    const textError = textLimitError('Message', message, maxLen)
    if (textError) { setError(textError); return }
    setError(null)
    try {
      writeContract({ address: strategyAddress, abi: strategyABI, functionName: 'updateMessage', args: [userMarkee.address as `0x${string}`, message], chainId: CANONICAL_CHAIN.id })
    } catch (err) {
      logTransactionError(err, 'BuyMessageModal.updateMessage')
      setError(formatTransactionError(err))
    }
  }

  const quoteAmountWei = (() => { try { return activeTab !== 'updateMessage' && amount ? parseEther(amount) : 0n } catch { return 0n } })()
  const markeeQuote = useMarkeePurchaseQuote(strategyAddress, quoteAmountWei, activeAddress as `0x${string}` | undefined, isOpen && activeTab !== 'updateMessage')
  const markeeHeadline = markeeEstimateHeadline(markeeQuote)

  if (!isOpen) return null

  const canSwitchTabs = !isPending && !isConfirming
  const isOwner = userMarkee && activeAddress && userMarkee.owner.toLowerCase() === activeAddress.toLowerCase()

  const boardBlocks = activeTab !== 'updateMessage' && !!retiredBoardReason
  const beneficiaryBlocks = activeTab !== 'updateMessage' && !!noBeneficiaryReason
  const paymentPending = activeTab !== 'updateMessage' && pendingPayments.length > 0
  const btnDisabled =
    isPending || isConfirming || isSuccess || boardBlocks || beneficiaryBlocks || paymentPending || walletTimeout.blocked ||
    (activeTab !== 'updateMessage' && insufficientBalance) ||
    ((activeTab === 'create' || activeTab === 'updateMessage') && !message.trim())
  const btnDisabledReason = !btnDisabled || isSuccess ? null
    : (isPending || isConfirming) ? 'Transaction in progress'
    : boardBlocks ? retiredBoardReason
    : beneficiaryBlocks ? noBeneficiaryReason
    : paymentPending ? PENDING_PAYMENT_REASON
    : walletTimeout.blocked ? 'Check your wallet first'
    : (activeTab !== 'updateMessage' && insufficientBalance) ? 'Insufficient ETH balance'
    : ((activeTab === 'create' || activeTab === 'updateMessage') && !message.trim()) ? 'Enter a message to continue'
    : null
  const maxLen = Number(maxMessageLength || DEFAULT_MAX_MESSAGE_BYTES)
  const maxNameLen = Number(maxNameLength || DEFAULT_MAX_NAME_BYTES)
  const transactionError = error || (isError ? formatTransactionError(writeError) : null)

  const stepLabel =
    activeTab === 'addFunds' ? 'ADD FUNDS' :
    activeTab === 'updateMessage' ? 'UPDATE MESSAGE' :
    (title ?? 'BUY A NEW MESSAGE')

  // Amount section (create + addFunds)
  const parsedBid = parseFloat(amount || '0')
  const bidNum = Number.isFinite(parsedBid) ? parsedBid : 0
  const selFeatured = takeFirstAmountFormatted !== null && amount === takeFirstAmountFormatted
  const selMin = amount === minimumAmountFormatted

  // Review-step prediction: activeTakeFirstAmount is already "total wei needed to take #1" in the
  // right unit for whichever tab is active (a one-time total for create, an increment for addFunds),
  // so willWin/shortfall both fall straight out of it without re-deriving the ranking math.
  // An update pays nothing, so its shortfall is the top-up the user's message needs to reach #1.
  const reviewAmountWei = activeTab === 'updateMessage' ? 0n : (() => { try { return amount ? parseEther(amount) : 0n } catch { return 0n } })()
  const reviewOwnTotal = activeTab === 'create' ? 0n : userMarkee?.totalFundsAdded ?? 0n
  const reviewTopTotal = topFundsAdded ?? 0n
  const reviewWillWin = activeTab === 'updateMessage'
    ? userIsTop
    : reviewTopTotal === 0n || beatsTop(reviewAmountWei, reviewOwnTotal, reviewTopTotal)
  const reviewShortfallWei = reviewWillWin ? 0n : shortfallToWin(reviewAmountWei, reviewOwnTotal, reviewTopTotal)
  const reviewMinToWinLabel = reviewShortfallWei > 0n ? `${formatEthCeil(reviewShortfallWei)} ETH` : null

  const inputStyle = {
    width: '100%', boxSizing: 'border-box' as const, background: BG, color: TEXT,
    border: `1px solid ${BORDER}`, borderRadius: 8, padding: '10px 12px',
    fontFamily: MONO, fontSize: 13, outline: 'none',
  }
  // The message field is the emphasized input (matches MarkeeSignModal/StreamSignModal's
  // convention) -- attention lands on what you're saying before what you're paying.
  const messageBoxStyle = {
    ...inputStyle,
    border: `1.5px solid ${PINK}`,
    boxShadow: '0 0 24px rgba(248,151,254,0.08)',
  }

  return (
    <div
      onClick={() => {
        if (!blockBackdropClose) onClose()
      }}
      style={{
        position: 'fixed', inset: 0, zIndex: 100,
        background: 'rgba(6,10,42,0.8)', backdropFilter: 'blur(8px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
        animation: 'fadeIn 180ms ease forwards',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%', maxWidth: 560,
          background: BG2, borderRadius: 16,
          border: `1px solid ${BORDER}`,
          boxShadow: '0 24px 80px rgba(0,0,0,0.5)',
          fontFamily: 'Manrope, system-ui, sans-serif',
          color: TEXT, overflow: 'visible',
          animation: 'scaleIn 220ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards',
          maxHeight: '90vh', display: 'flex', flexDirection: 'column',
        }}
      >
        {/* ── Header ── */}
        <div style={{
          padding: '18px 22px', borderBottom: `1px solid ${BORDER}`,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: MONO, fontSize: 12, color: MUTED, letterSpacing: 1.5, textTransform: 'uppercase' }}>
              <LiveDot />
              {stepLabel}
            </div>
            {subtitle && !txStep && (
              <div style={{ fontFamily: 'Manrope, system-ui, sans-serif', fontSize: 13, color: MUTED, paddingLeft: 18 }}>{subtitle}</div>
            )}
          </div>
          <button
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: MUTED, fontSize: 22, cursor: 'pointer', lineHeight: 1, padding: 4, fontFamily: 'inherit' }}
          >
            ×
          </button>
        </div>

        {/* ── Tx state panel ── */}
        {txStep ? (
          <TxProgress
            isSuccess={txStep === 'success'}
            headline={
              txStep === 'signing' ? 'Waiting for wallet…' :
              txStep === 'pending' ? (isUnknown ? 'Still checking' : 'Confirming on Base') :
              successSnap?.isUpdate ? 'Success! Your message is updated' :
              successSnap?.isFirstOnBoard ? 'Success! Your Markee is Activated' :
              successSnap?.tookTop ? 'Success! Your message is now featured' :
              successSnap?.tab === 'create' ? 'Success! Your message is created' :
              'Success! Your funds are added'
            }
            detail={
              txStep === 'signing' ? 'Sign the transaction in your wallet.' :
              txStep === 'pending' ? (isUnknown ? 'The network is not answering. Your payment may still go through, so check Basescan before paying again.' : 'Usually under 2 seconds on Base.') :
              successSnap?.isUpdate ? 'Your message has been updated on the leaderboard.' :
              successSnap?.isFirstOnBoard ? 'You\'re the first on this leaderboard!' :
              successSnap?.tookTop ? 'Your message is now featured at #1.' :
              successSnap?.additionalWei
                ? `Add ${parseFloat(formatEther(successSnap.additionalWei)).toFixed(3)} ETH to take the #1 spot.`
                : 'Your message has been added to the leaderboard.'
            }
            explorerUrl={txStep === 'pending' ? explorerUrl : undefined}
          />

        ) : isWalletConnectionPending ? (
          <div style={{ padding: '48px 22px', textAlign: 'center', flex: 1 }}>
            <p style={{ color: TEXT2, marginBottom: 22, fontSize: 15 }}>Preparing your wallet connection...</p>
            <div style={{ display: 'flex', justifyContent: 'center' }}><ConnectButton /></div>
          </div>

        ) : !hasWallet || !hasActiveWalletConnection ? (
          /* ── Connect wallet ── */
          <div style={{ padding: '48px 22px', textAlign: 'center', flex: 1 }}>
            <p style={{ color: TEXT2, marginBottom: 22, fontSize: 15 }}>Connect your wallet to continue.</p>
            <div style={{ display: 'flex', justifyContent: 'center' }}><ConnectButton /></div>
          </div>

        ) : isWrongChain ? (
          /* ── Wrong chain ── */
          <div style={{ padding: '48px 22px', textAlign: 'center', flex: 1 }}>
            <p style={{ color: TEXT2, marginBottom: 22, fontSize: 15 }}>Switch to {CANONICAL_CHAIN.name} to use Markee.</p>
            <button
              onClick={() => switchChain({ chainId: CANONICAL_CHAIN.id })}
              style={{ background: PINK, color: BG, border: 'none', borderRadius: 10, padding: '12px 24px', fontFamily: 'inherit', fontWeight: 700, fontSize: 15, cursor: 'pointer' }}
            >
              Switch to Base
            </button>
          </div>

        ) : (
          <>
            {/* ── Compose body ── */}
            <div style={{ padding: '22px 22px 0', overflowY: 'auto', flex: 1 }}>
              {reviewOpen ? (
                <PaymentReviewCard
                  kind="fixed"
                  message={activeTab === 'addFunds' ? (userMarkee?.message ?? '') : message}
                  amountLabel={activeTab === 'updateMessage' ? 'Free — message update only' : `${amount || '0'} ETH`}
                  amountUsd={activeTab !== 'updateMessage' && ethPrice && bidNum > 0 ? formatUsd(bidNum * ethPrice) : null}
                  markeeEarnedLabel={activeTab === 'updateMessage' ? '0 MARKEE' : formatMarkeeEstimate(markeeQuote) ?? (markeeQuote.loading ? 'Estimating MARKEE…' : 'MARKEE estimate unavailable')}
                  willWin={reviewWillWin}
                  editing={activeTab === 'updateMessage'}
                  alreadyWinning={!!userIsTopDawg}
                  minToWinLabel={reviewMinToWinLabel}
                  chainId={activeTab !== 'create' ? CANONICAL_CHAIN_ID : undefined}
                  markeeId={activeTab !== 'create' ? userMarkee?.address : undefined}
                />
              ) : (
              <>
              {/* Tabs - only when user owns this markee */}
              {userMarkee && isOwner && (
                <div style={{ display: 'flex', borderBottom: `1px solid ${BORDER}`, marginBottom: 18 }}>
                  {(['addFunds', 'updateMessage'] as const).map(tab => (
                    <button
                      key={tab}
                      onClick={() => canSwitchTabs && setActiveTab(tab)}
                      style={{
                        background: 'transparent', border: 'none', cursor: canSwitchTabs ? 'pointer' : 'default',
                        padding: '8px 16px 10px', fontFamily: 'inherit', fontSize: 13,
                        color: activeTab === tab ? PINK : MUTED,
                        borderBottom: `2px solid ${activeTab === tab ? PINK : 'transparent'}`,
                        marginBottom: -1, transition: 'color 140ms',
                        opacity: canSwitchTabs ? 1 : 0.5,
                      }}
                    >
                      {tab === 'addFunds' ? 'Add Funds' : 'Update Message'}
                    </button>
                  ))}
                </div>
              )}

              {/* Create: message input */}
              {activeTab === 'create' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 18 }}>
                  <ModalField label={messageLabel}>
                    <textarea
                      value={message}
                      onChange={e => { setHasUserEdited(true); setMessage(truncateUtf8(e.target.value, maxLen)) }}
                      placeholder={messagePlaceholder}
                      rows={2}
                      style={{ ...messageBoxStyle, resize: 'vertical' }}
                      disabled={isPending || isConfirming}
                    />{messageModeration.ui}
                    <div style={{ fontSize: 11, color: MUTED, textAlign: 'right', marginTop: 4, fontFamily: MONO }}>
                      {utf8Length(message)}/{maxLen} bytes
                    </div>
                  </ModalField>
                  <ModalField label="Your Name (optional)">
                    <input
                      type="text"
                      value={name}
                      onChange={e => { setHasUserEdited(true); setName(truncateUtf8(e.target.value, maxNameLen)) }}
                      placeholder="tell the world who wrote this..."
                      style={inputStyle}
                      disabled={isPending || isConfirming}
                    />
                  </ModalField>
                </div>
              )}

              {/* Funded message read-only (addFunds) */}
              {activeTab === 'addFunds' && (
                <div style={{ borderRadius: 10, border: `1px solid ${BORDER}`, background: 'rgba(15,27,107,0.35)', padding: '14px 16px', marginBottom: 18 }}>
                  <ModeratedContent chainId={CANONICAL_CHAIN_ID} message={userMarkee?.message ?? ''} markeeId={userMarkee?.address ?? ''}>
                    <div style={{ fontFamily: MONO, fontSize: 14, color: TEXT, lineHeight: 1.45, wordBreak: 'break-word' }}>
                      {userMarkee?.message || <MessageLoading />}
                    </div>
                  </ModeratedContent>
                  {userMarkee && userAuthor && (
                    <div style={{ marginTop: 8, fontSize: 11, color: MUTED, fontStyle: 'italic' }}>- <ModeratedAuthor chainId={CANONICAL_CHAIN_ID} name={userMarkee.name ?? ''} message={userMarkee.message ?? ''} markeeId={userMarkee.address}>{userAuthor}</ModeratedAuthor></div>
                  )}
                </div>
              )}

              {/* Update Message: current + new textarea */}
              {activeTab === 'updateMessage' && userMarkee && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 18 }}>
                  <div style={{ borderRadius: 10, border: `1px solid ${BORDER}`, background: 'rgba(15,27,107,0.35)', padding: '14px 16px' }}>
                    <div style={{ fontFamily: MONO, fontSize: 10, color: MUTED, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 8 }}>Current message</div>
                    <ModeratedContent chainId={CANONICAL_CHAIN_ID} message={userMarkee.message ?? ''} markeeId={userMarkee.address}>
                      <div style={{ fontFamily: MONO, fontSize: 14, color: TEXT, lineHeight: 1.45 }}>{userMarkee.message}</div>
                    </ModeratedContent>
                  </div>
                  <ModalField label="New Message">
                    <textarea
                      value={message}
                      onChange={e => { setHasUserEdited(true); setMessage(truncateUtf8(e.target.value, maxLen)) }}
                      placeholder="Enter your new message..."
                      rows={3}
                      style={{ ...messageBoxStyle, resize: 'vertical' }}
                      disabled={isPending || isConfirming}
                    />{messageModeration.ui}
                  </ModalField>
                </div>
              )}

              {/* Amount section (create + addFunds) */}
              {activeTab !== 'updateMessage' && (
                <div style={{ marginBottom: 18 }}>
                  {/* #1 spot banner */}
                  {userIsTopDawg && (
                    <div style={{ borderRadius: 10, border: '1.5px solid rgba(255,215,0,0.4)', background: 'rgba(255,215,0,0.08)', padding: '12px 16px', marginBottom: 12, display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                      <span style={{ fontSize: 16, lineHeight: 1, flexShrink: 0 }}>👑</span>
                      <div>
                        <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#FFD700' }}>This message holds the top spot!</p>
                        <p style={{ margin: '4px 0 0', fontSize: 12, color: 'rgba(255,215,0,0.7)' }}>Add more funds to make it harder for anyone to overtake you.</p>
                      </div>
                    </div>
                  )}

                  {/* Price card */}
                  <div style={{
                    border: `1px solid ${BORDER}`,
                    borderRadius: 12,
                    padding: '12px 16px',
                    background: BG,
                  }}>
                    {/* Number + unit inline on left, MIN/MAX on right */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                        <input
                          inputMode="decimal"
                          value={amount}
                          onChange={e => { const v = sanitizeDecimalInput(e.target.value); if (v === null) return; setHasUserEdited(true); setAmount(v); setLastPreset(null) }}
                          placeholder={minimumAmountFormatted}
                          disabled={isPending || isConfirming}
                          style={{
                            background: 'transparent', border: 'none', outline: 'none',
                            color: TEXT, fontFamily: MONO, fontSize: 22, fontWeight: 800,
                            padding: 0,
                            width: `${Math.max(5, (amount || minimumAmountFormatted).length + 0.5)}ch`,
                          }}
                        />
                        <span style={{ fontFamily: MONO, fontSize: 13, color: MUTED }}>ETH</span>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        {activeTab !== 'addFunds' && (
                          <button
                            type="button"
                            onClick={() => { setHasUserEdited(true); setAmount(minimumAmountFormatted); setLastPreset('min') }}
                            disabled={isPending || isConfirming}
                            style={{
                              border: `1px solid ${lastPreset === 'min' ? PINK : BORDER}`,
                              background: 'transparent',
                              color: lastPreset === 'min' ? PINK : TEXT2,
                              borderRadius: 6, padding: '3px 9px', fontFamily: MONO, fontSize: 10.5,
                              fontWeight: 700, cursor: isPending || isConfirming ? 'default' : 'pointer',
                              opacity: isPending || isConfirming ? 0.4 : 1,
                              transition: 'border-color 120ms, color 120ms',
                            }}
                          >
                            MIN
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => { setHasUserEdited(true); setAmount(maxSpendableFormatted); setLastPreset('max') }}
                          disabled={spendableBalance <= 0n || isPending || isConfirming}
                          style={{
                            border: `1px solid ${lastPreset === 'max' ? PINK : BORDER}`,
                            background: 'transparent',
                            color: lastPreset === 'max' ? PINK : TEXT2,
                            borderRadius: 6, padding: '3px 9px', fontFamily: MONO, fontSize: 10.5,
                            fontWeight: 700, cursor: spendableBalance > 0n ? 'pointer' : 'default',
                            opacity: spendableBalance > 0n && !isPending && !isConfirming ? 1 : 0.4,
                            transition: 'border-color 120ms, color 120ms',
                          }}
                        >
                          MAX
                        </button>
                        {hasCompetition && takeFirstAmountFormatted && !userIsTopDawg && (
                          <button
                            type="button"
                            onClick={() => { setHasUserEdited(true); setAmount(takeFirstAmountFormatted); setLastPreset('win') }}
                            disabled={isPending || isConfirming}
                            style={{
                              border: `1px solid ${lastPreset === 'win' ? GOLD : BORDER}`,
                              background: 'transparent',
                              color: lastPreset === 'win' ? GOLD : TEXT2,
                              borderRadius: 6, padding: '3px 9px', fontFamily: MONO, fontSize: 10.5,
                              fontWeight: 700, cursor: isPending || isConfirming ? 'default' : 'pointer',
                              opacity: isPending || isConfirming ? 0.4 : 1,
                              transition: 'border-color 120ms, color 120ms',
                            }}
                          >
                            WIN
                          </button>
                        )}
                        {userIsTopDawg && userMarkee && (
                          <button
                            type="button"
                            onClick={() => {
                              const twoX = parseFloat(formatEther(userMarkee.totalFundsAdded)).toFixed(3)
                              setHasUserEdited(true); setAmount(twoX); setLastPreset('2x')
                            }}
                            disabled={isPending || isConfirming}
                            style={{
                              border: `1px solid ${lastPreset === '2x' ? GOLD : BORDER}`,
                              background: 'transparent',
                              color: lastPreset === '2x' ? GOLD : TEXT2,
                              borderRadius: 6, padding: '3px 9px', fontFamily: MONO, fontSize: 10.5,
                              fontWeight: 700, cursor: isPending || isConfirming ? 'default' : 'pointer',
                              opacity: isPending || isConfirming ? 0.4 : 1,
                              transition: 'border-color 120ms, color 120ms',
                            }}
                          >
                            2X
                          </button>
                        )}
                      </div>
                    </div>

                    {/* USD equiv + balance */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: MONO, fontSize: 11.5, color: MUTED, marginTop: 6 }}>
                      <span>
                        {ethPrice && bidNum > 0 ? `≈ ${formatUsd(bidNum * ethPrice)}` : ' '}
                      </span>
                      <span>
                        {balanceData ? `Balance ${parseFloat(formatEther(balanceData.value)).toFixed(3)} ETH` : ''}
                      </span>
                    </div>
                  </div>

                  {/* You'll receive */}
                  <div style={{
                    marginTop: 10, boxSizing: 'border-box', borderRadius: 12, padding: '10px 16px',
                    background: 'linear-gradient(135deg, rgba(248,151,254,0.16), rgba(123,106,244,0.16))',
                    border: `1px solid rgba(248,151,254,0.35)`,
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                  }}>
                    <div style={{ overflowX: 'auto', display: 'flex', flexDirection: 'column' }}>
                      <span style={{ color: PINK, fontFamily: 'Manrope, system-ui, sans-serif', fontWeight: 800, fontSize: 22, letterSpacing: -0.5, whiteSpace: 'nowrap' }}>
                        {markeeHeadline.headline}
                      </span>
                      {markeeHeadline.note && <span style={{ color: PINK, fontSize: 11, fontFamily: 'Manrope, system-ui, sans-serif', opacity: 0.8, whiteSpace: 'nowrap' }}>{markeeHeadline.note}</span>}
                    </div>
                    <span style={{ color: PINK, fontSize: 11.5, fontWeight: 400, fontFamily: 'Manrope, system-ui, sans-serif', whiteSpace: 'nowrap', flexShrink: 0 }}>MARKEE earned</span>
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '0 0 14px' }}>
                {activeTab !== 'updateMessage' && <PendingPaymentNotice pending={pendingPayments} />}
                <WalletTimeoutNotice state={walletTimeout.state} accountUrl={walletTimeout.accountUrl} onAcknowledge={walletTimeout.acknowledge} />
              </div>
              {transactionError && !walletTimeout.blocked && (
                <p style={{ fontSize: 12, color: '#FF8E8E', margin: '0 0 14px' }}>
                  {transactionError}
                </p>
              )}
              </>
              )}
            </div>

            {/* ── Footer ── */}
            <div style={{
              padding: '14px 22px', borderTop: `1px solid ${BORDER}`,
              background: 'rgba(6,10,42,0.4)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
              flexShrink: 0,
            }}>
              {reviewOpen ? (
                <div style={{ width: '100%' }}>
                  <PaymentReviewFooter
                    onBack={() => setReviewOpen(false)}
                    onConfirm={() => {
                      if (activeTab === 'create') handleCreateMarkee()
                      else if (activeTab === 'addFunds') handleAddFunds()
                      else handleUpdateMessage()
                    }}
                    busy={isPending || isConfirming}
                    error={transactionError}
                  />
                </div>
              ) : (
              <>
              <div style={{ fontSize: 11, color: MUTED, lineHeight: 1.5, flex: 1 }}>
                {activeTab === 'updateMessage'
                  ? 'Only the message owner can update their message.'
                  : <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      62/38 split
                      <InfoTip>
                        62% to the sign&apos;s beneficiary<br />38% to Markee&apos;s Revnet<br />Your MARKEE is issued by the Revnet
                      </InfoTip>
                    </span>}
              </div>
              <BtnTooltip reason={btnDisabledReason}>
                <button
                  onClick={() => setReviewOpen(true)}
                  disabled={btnDisabled}
                  style={{
                    background: PINK, color: BG, border: 'none', borderRadius: 8,
                    padding: '12px 22px', fontFamily: 'inherit', fontWeight: 700, fontSize: 14,
                    cursor: btnDisabled ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
                    opacity: btnDisabled ? 0.4 : 1,
                    transition: 'opacity 140ms',
                  }}
                >
                  Review Payment Info
                </button>
              </BtnTooltip>
              </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
