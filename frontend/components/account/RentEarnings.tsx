'use client'

// Creator Hub "Rent Earnings": what For Rent boards stream to this wallet as their beneficiary, in
// ETHx, and the one-click conversion of that ETHx to ETH. Renders nothing for a wallet no board pays.

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { erc20Abi, type Address, type Hex } from 'viem'
import { useAccount, useBalance, usePublicClient, useSwitchChain, type UsePublicClientReturnType } from 'wagmi'
import useFlowingAmount from '@/hooks/useFlowingAmount'
import { formatLiveEth } from '@/hooks/useLiveBalance'
import { useIsWrongChain } from '@/hooks/useIsWrongChain'
import { useSponsoredWriteContract } from '@/hooks/useSponsoredWriteContract'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { GDA_FORWARDER, GDA_FORWARDER_ABI } from '@/lib/superfluid/refundPool'
import { CFA_FORWARDER_ABI, ETHX_WRAP_ABI, STREAMING_BASE } from '@/lib/superfluid/streaming'
import { convertReserve, convertibleBalance, outgoingRate, type EarningBoard, type StreamingEarnings } from '@/lib/streaming/earnings'
import { isOnChainTransaction, isSafeAccount } from '@/lib/tx/onChain'
import { formatTransactionError, formatReceiptError } from '@/lib/transactionErrors'
import { BG, BORDER, CARD_BG, DANGER, GREEN, MONO, MUTED, PINK, SANS, TEXT, TEXT2 } from '@/lib/design-tokens'
import { PulseDot } from '@/components/account/CreatorHub'
import { PanelHead, SECONDS_PER_MONTH, WalletPending, fmtWeiUsd, isUserRejection } from '@/components/account/primitives'
import { useToast } from '@/components/account/Toast'

const ETHX = STREAMING_BASE.ethx as Address
const CFA_FORWARDER = STREAMING_BASE.cfaForwarder as Address
const LIVE_DECIMALS = 10
const label: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, fontWeight: 600, letterSpacing: 1.6, textTransform: 'uppercase', color: MUTED }
const amount: React.CSSProperties = { fontFamily: MONO, fontWeight: 700, color: TEXT, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }

function useStreamingEarnings(wallet: string | undefined) {
  const [loaded, setLoaded] = useState<{ wallet: string; earnings: StreamingEarnings } | null>(null)
  const [failed, setFailed] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const latest = useRef<{ wallet: string; updatedAt: number } | null>(null)

  useEffect(() => {
    if (!wallet) return
    let cancelled = false
    setFailed(false)
    fetch(`/api/streaming/earnings?wallet=${wallet}${refreshKey ? '&fresh=1' : ''}`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then((body: { data: StreamingEarnings; updatedAt: number; stale: boolean }) => {
        if (cancelled) return
        // A refresh that was rate limited gets the cached copy back without it being marked stale.
        const unchanged = refreshKey > 0 && latest.current?.wallet === wallet && body.updatedAt <= latest.current.updatedAt
        setFailed(body.stale || unchanged)
        latest.current = { wallet, updatedAt: body.updatedAt }
        setLoaded({ wallet, earnings: body.data })
      })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [wallet, refreshKey])

  return {
    earnings: loaded && loaded.wallet === wallet ? loaded.earnings : null,
    failed,
    refresh: () => setRefreshKey(k => k + 1),
  }
}

async function readConvertible(client: NonNullable<UsePublicClientReturnType>, wallet: Address, payers: string[]): Promise<bigint> {
  const [balance, cfaNet, gdaNet, inflows] = await Promise.all([
    client.readContract({ address: ETHX, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] }),
    client.readContract({ address: CFA_FORWARDER, abi: CFA_FORWARDER_ABI, functionName: 'getAccountFlowrate', args: [ETHX, wallet] }),
    client.readContract({ address: GDA_FORWARDER, abi: GDA_FORWARDER_ABI, functionName: 'getNetFlow', args: [ETHX, wallet] }),
    client.multicall({
      allowFailure: false,
      contracts: payers.map(payer => ({ address: CFA_FORWARDER, abi: CFA_FORWARDER_ABI, functionName: 'getFlowrate' as const, args: [ETHX, payer as Address, wallet] as const })),
    }),
  ])
  const boardInflow = inflows.reduce((total, rate) => total + rate, 0n)
  return convertibleBalance(balance, outgoingRate({ cfaNet, gdaNet, boardInflow }))
}

function ConvertToEth({ available, payers, onDone }: { available: bigint; payers: string[]; onDone: () => void }) {
  const { address } = useAccount()
  const { switchChain } = useSwitchChain()
  const publicClient = usePublicClient({ chainId: CANONICAL_CHAIN.id })
  const { writeContractAsync, isPending } = useSponsoredWriteContract()
  const [sent, setSent] = useState<{ hash: Hex; wei: bigint } | null>(null)
  const { isLoading: confirming, isSuccess, isError: reverted, error: receiptError } = useTrackedReceipt({ hash: sent?.hash, chainId: CANONICAL_CHAIN.id })
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const submitting = useRef(false)
  const toast = useToast()
  const wrongChain = useIsWrongChain()

  useEffect(() => {
    if (!isSuccess || !sent) return
    toast(`Converted ${formatLiveEth(sent.wei, 6)} ETHx to ETH`)
    setSent(null)
    onDone()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess])

  useEffect(() => {
    if (reverted && sent) setError(formatReceiptError(receiptError, 'RentEarnings.ConvertToEth.receipt'))
  }, [reverted, sent, receiptError])

  const convert = async () => {
    if (wrongChain) { switchChain({ chainId: CANONICAL_CHAIN.id }); return }
    if (submitting.current || !publicClient || !address) return
    submitting.current = true
    setPreparing(true)
    setError(null)
    setNotice(null)
    try {
      const wei = await readConvertible(publicClient, address, payers)
      if (wei === 0n) { setError('There is no ETHx to convert right now.'); return }
      const hash = await writeContractAsync({ address: ETHX, abi: ETHX_WRAP_ABI, functionName: 'downgradeToETH', args: [wei], chainId: CANONICAL_CHAIN.id })
      if (!await isSafeAccount(publicClient, address) || await isOnChainTransaction(publicClient, hash)) setSent({ hash, wei })
      else setNotice('Proposed to your Safe. The ETH arrives once enough signers sign and execute it.')
    } catch (e) {
      if (!isUserRejection(e)) setError(formatTransactionError(e))
    } finally {
      submitting.current = false
      setPreparing(false)
    }
  }

  const busy = preparing || isPending || confirming
  const disabled = !wrongChain && available === 0n
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
      {busy ? <WalletPending label={confirming ? 'Confirming…' : 'Confirm in wallet…'} /> : (
        <button
          className="acct-btn-lg"
          disabled={disabled}
          onClick={convert}
          style={{ background: PINK, color: BG, border: 'none', borderRadius: 8, padding: '0 16px', height: 38, fontSize: 13, fontWeight: 700, fontFamily: SANS, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1, whiteSpace: 'nowrap' }}
        >
          {wrongChain ? 'Switch to Base' : 'Convert to ETH'}
        </button>
      )}
      {notice && <div style={{ fontSize: 12, color: TEXT, textAlign: 'right' }}>{notice}</div>}
      {error && <div style={{ fontSize: 12, color: DANGER, textAlign: 'right' }}>{error}</div>}
    </div>
  )
}

function idleStatus(board: EarningBoard): string {
  return board.isBeneficiary ? 'No winning message' : 'No longer pays you'
}

function EarningBoardRow({ board, at, ethPrice }: { board: EarningBoard; at: number; ethPrice: number | null }) {
  const rate = BigInt(board.rateRaw)
  const earned = useFlowingAmount(BigInt(board.earnedRaw ?? '0'), at, board.earnedRaw === null ? 0n : rate)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', padding: '11px 18px', borderTop: `1px solid ${BORDER}` }}>
      <Link href={`/markee/${board.boardAddress}`} style={{ flex: '1 1 180px', minWidth: 0, fontSize: 13.5, fontWeight: 600, color: TEXT, textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {board.boardName}
      </Link>
      <span style={{ fontSize: 13, fontWeight: 700, color: rate > 0n ? GREEN : MUTED, whiteSpace: 'nowrap' }}>
        {rate > 0n ? <>{fmtWeiUsd(rate * SECONDS_PER_MONTH, ethPrice)}<span style={{ fontSize: 11.5, fontWeight: 500, color: MUTED }}>/mo</span></> : <span style={{ fontWeight: 500 }}>{idleStatus(board)}</span>}
      </span>
      <span title="Streamed to you by this Markee so far" style={{ ...amount, fontSize: 12.5, minWidth: 150, textAlign: 'right' }}>
        {board.earnedRaw === null ? '-' : <>{formatLiveEth(earned, LIVE_DECIMALS)} <span style={{ fontSize: 11, fontWeight: 500, color: MUTED }}>ETHx</span></>}
      </span>
    </div>
  )
}

function RefreshFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 13, color: DANGER }}>
      {message}
      <button onClick={onRetry} style={{ background: 'transparent', color: TEXT2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '0 12px', height: 32, fontSize: 12.5, fontWeight: 600, fontFamily: SANS, cursor: 'pointer' }}>Retry</button>
    </div>
  )
}

export function RentEarnings({ wallet, ethPrice, onConverted }: { wallet: string | undefined; ethPrice: number | null; onConverted: () => void }) {
  const { earnings, failed, refresh } = useStreamingEarnings(wallet)
  const { data: ethInWallet, refetch: refetchEth } = useBalance({ address: wallet as Address | undefined, chainId: CANONICAL_CHAIN.id })
  const flowing = useFlowingAmount(BigInt(earnings?.ethxBalanceRaw ?? '0'), earnings?.at ?? 0, BigInt(earnings?.netRateRaw ?? '0'))

  if (!earnings) {
    if (!failed) return null
    return (
      <section style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, padding: '16px 18px' }}>
        <RefreshFailed message="Could not load your rent earnings." onRetry={refresh} />
      </section>
    )
  }
  if (earnings.boards.length === 0) return null

  const balance = flowing > 0n ? flowing : 0n
  const drainRate = BigInt(earnings.outgoingRateRaw)
  const reserve = convertReserve(drainRate)
  const paying = earnings.boards.filter(b => BigInt(b.rateRaw) > 0n || b.earnedRaw === null || BigInt(b.earnedRaw) > 0n)
  const unpaidCount = earnings.boards.length - paying.length
  const earningRate = earnings.boards.reduce((total, b) => total + BigInt(b.rateRaw), 0n)

  return (
    <section aria-label="Rent Earnings" style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, overflow: 'hidden' }}>
      <PanelHead label="Rent Earnings" sub="What your For Rent Markees stream to this wallet." />
      <div style={{ padding: '16px 18px' }}>
        {failed && <div style={{ marginBottom: 14 }}><RefreshFailed message="Could not refresh your rent earnings. These amounts may be out of date." onRetry={refresh} /></div>}
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 210px' }}>
            <div style={label}>ETHx Balance</div>
            <div style={{ ...amount, fontSize: 22, marginTop: 4 }}>{formatLiveEth(balance, LIVE_DECIMALS)} <span style={{ fontSize: 12, color: MUTED, fontWeight: 500 }}>ETHx</span></div>
          </div>
          <div style={{ flex: '1 1 110px' }}>
            <div style={label}>Earning Now</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 15, fontWeight: 700, color: earningRate > 0n ? GREEN : TEXT2, whiteSpace: 'nowrap' }}>
              {earningRate > 0n && <PulseDot />}
              <span>{fmtWeiUsd(earningRate * SECONDS_PER_MONTH, ethPrice)}<span style={{ fontSize: 11.5, fontWeight: 500, color: MUTED }}>/mo</span></span>
            </div>
          </div>
          <div style={{ flex: '1 1 130px' }}>
            <div style={label}>ETH in Wallet</div>
            <div style={{ ...amount, fontSize: 15, marginTop: 6 }}>{ethInWallet ? formatLiveEth(ethInWallet.value, 6) : '-'} <span style={{ fontSize: 11.5, color: MUTED, fontWeight: 500 }}>ETH</span></div>
          </div>
          <ConvertToEth
            available={convertibleBalance(balance, drainRate)}
            payers={earnings.boards.flatMap(b => b.payers)}
            onDone={() => { refresh(); refetchEth(); onConverted() }}
          />
        </div>
        <p style={{ margin: '14px 0 0', fontSize: 12.5, color: TEXT2, lineHeight: 1.5 }}>
          Rent arrives every second as ETHx, which is ETH that can stream. Convert it 1 to 1 and the ETH lands in this wallet.
          {reserve > 0n && ` ${formatLiveEth(reserve, 6)} ETHx stays behind to cover 30 days of the streams this wallet pays for. You can withdraw any amount from Stream Balance in the Buyer Hub.`}
        </p>
      </div>
      {paying.map(b => <EarningBoardRow key={b.boardAddress} board={b} at={earnings.at} ethPrice={ethPrice} />)}
      {unpaidCount > 0 && (
        <div style={{ padding: '11px 18px', borderTop: `1px solid ${BORDER}`, fontSize: 12.5, color: MUTED }}>
          {unpaidCount} {paying.length > 0 ? 'more ' : ''}{unpaidCount === 1 ? 'Markee pays' : 'Markees pay'} this wallet once a message is winning.
        </div>
      )}
    </section>
  )
}
