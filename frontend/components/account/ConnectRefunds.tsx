'use client'

// The safety net for Rent bids whose wallet is not connected to the backed Markee's refund pool
// (unconnectedPool from /api/streaming/deposit-manager): refunds collect in the pool instead of
// reaching the wallet. The purchase modal normally connects right after a purchase; this catches a
// skipped step, a Safe proposal that executed later, and bids made before that step existed.

import { useEffect, useRef, useState } from 'react'
import { useAccount, usePublicClient, useSwitchChain } from 'wagmi'
import { type Address, type Hex } from 'viem'
import { useIsWrongChain } from '@/hooks/useIsWrongChain'
import { useSponsoredWriteContract } from '@/hooks/useSponsoredWriteContract'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { GDA_AGREEMENT_ID, STREAMING_BASE, SUPERFLUID_HOST_ABI, buildConnectPoolsOps } from '@/lib/superfluid/streaming'
import { REFUND_PROPOSED_NOTICE } from '@/lib/superfluid/refundPool'
import { isOnChainTransaction, isSafeAccount } from '@/lib/tx/onChain'
import { formatTransactionError, formatReceiptError } from '@/lib/transactionErrors'
import { AMBER, BG, BORDER, DANGER, SANS, TEXT, TEXT2 } from '@/lib/design-tokens'
import type { DepositManagerStream } from '@/components/modals/DepositManagerModal'
import { WalletPending, isUserRejection } from '@/components/account/primitives'
import { useToast } from '@/components/account/Toast'

const HOST = STREAMING_BASE.host as Address

export function ConnectRefunds({ streams, onDone }: { streams: DepositManagerStream[]; onDone: () => void }) {
  const { address } = useAccount()
  const { switchChain } = useSwitchChain()
  const publicClient = usePublicClient({ chainId: CANONICAL_CHAIN.id })
  const { writeContractAsync, isPending } = useSponsoredWriteContract()
  const [hash, setHash] = useState<Hex | undefined>()
  const { isLoading: confirming, isSuccess, isError: reverted, error: receiptError } = useTrackedReceipt({ hash, chainId: CANONICAL_CHAIN.id })
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const submitting = useRef(false)
  const toast = useToast()
  const wrongChain = useIsWrongChain()
  const unconnected = streams.filter(s => s.unconnectedPool)
  const pools = [...new Set(unconnected.map(s => s.unconnectedPool!.toLowerCase()))] as Address[]

  useEffect(() => {
    if (!isSuccess) return
    toast(pools.length === 1 ? 'Refunds connected' : `Refunds connected on ${pools.length} boards`)
    onDone()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess])

  useEffect(() => {
    if (reverted && hash) setError(formatReceiptError(receiptError, 'BuyerHub.ConnectRefunds.receipt'))
  }, [reverted, hash, receiptError])

  if (pools.length === 0) return null

  const go = async () => {
    if (wrongChain) { switchChain({ chainId: CANONICAL_CHAIN.id }); return }
    if (submitting.current || !publicClient || !address) return
    submitting.current = true
    setError(null)
    setNotice(null)
    try {
      const gda = await publicClient.readContract({ address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'getAgreementClass', args: [GDA_AGREEMENT_ID] })
      const sent = await writeContractAsync({ address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'batchCall', args: [buildConnectPoolsOps(gda, pools)], chainId: CANONICAL_CHAIN.id })
      if (!await isSafeAccount(publicClient, address) || await isOnChainTransaction(publicClient, sent)) setHash(sent)
      else setNotice(REFUND_PROPOSED_NOTICE)
    } catch (e) {
      if (!isUserRejection(e)) setError(formatTransactionError(e))
    } finally {
      submitting.current = false
    }
  }

  const busy = isPending || confirming
  const boards = unconnected.map(s => s.boardName)
  return (
    <div style={{ padding: '12px 18px', borderBottom: `1px solid ${BORDER}`, background: 'rgba(255,181,71,0.06)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: AMBER }}>Refunds not connected</div>
          <div style={{ fontSize: 12, color: TEXT2, marginTop: 4, lineHeight: 1.5 }}>
            Your {boards.length === 1 ? `bid on ${boards[0]} sends` : `bids on ${boards.join(', ')} send`} refunds to a pool your wallet isn&apos;t connected to, so they collect there and your wallet pays the full rate. One transaction connects {pools.length === 1 ? 'it' : 'them all'}, and what has collected arrives with it.
          </div>
        </div>
        {busy ? <WalletPending label={isPending ? 'Confirm in wallet…' : 'Confirming…'} /> : (
          <button
            onClick={go}
            style={{ background: AMBER, color: BG, border: 'none', borderRadius: 8, padding: '0 16px', height: 36, fontSize: 13, fontWeight: 700, fontFamily: SANS, cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            {wrongChain ? 'Switch to Base' : pools.length === 1 ? 'Connect refunds' : 'Connect all refunds'}
          </button>
        )}
      </div>
      {notice && <div style={{ fontSize: 12, color: TEXT, marginTop: 8 }}>{notice}</div>}
      {error && <div style={{ fontSize: 12, color: DANGER, marginTop: 8, textAlign: 'right' }}>{error}</div>}
    </div>
  )
}
