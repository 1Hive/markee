'use client'

// Whether the connected wallet, if it backs a Markee on this board, is connected to that Markee's
// refund pool. A backer who is not connected keeps paying the full rate while refunds pile up unclaimed
// in the pool. Backing an existing Markee connects in its stream batch, and creating one connects in
// the purchase modal (useCreateStreamFlow), so this mostly catches a skipped or later connect. Read
// once when the modal opens and after a purchase, never on a timer.

import { useCallback, useEffect, useState } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { type Address, type Hex } from 'viem'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { GDA_FORWARDER, GDA_FORWARDER_ABI, REFUND_PROPOSED_NOTICE, refundPoolStatus } from '@/lib/superfluid/refundPool'
import { useApproveAndCall } from '@/hooks/useApproveAndCall'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { isOnChainTransaction, isSafeAccount } from '@/lib/tx/onChain'
import { formatTransactionError, logTransactionError } from '@/lib/transactionErrors'

export function useRefundConnection(board: Address, isOpen: boolean, recheckKey: unknown) {
  const { address } = useAccount()
  const publicClient = usePublicClient({ chainId: CANONICAL_CHAIN.id })
  const { writeContractAsync, isPending } = useApproveAndCall()
  const [pool, setPool] = useState<Address | null>(null)
  const [txHash, setTxHash] = useState<Hex | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const { isLoading: isConfirming, isSuccess } = useTrackedReceipt({ hash: txHash, chainId: CANONICAL_CHAIN.id })

  const check = useCallback(async () => {
    if (!publicClient || !address) { setPool(null); return }
    try {
      const status = await refundPoolStatus(publicClient, board, address)
      setPool(status && !status.connected ? status.pool : null)
    } catch {
      setPool(null) // unknown: say nothing rather than warn wrongly
    }
  }, [publicClient, address, board])

  useEffect(() => {
    if (!isOpen) { setPool(null); setTxHash(undefined); setError(null); setNotice(null); return }
    void check()
  }, [isOpen, check, recheckKey])

  useEffect(() => { if (isSuccess) void check() }, [isSuccess, check])

  const connect = useCallback(async () => {
    if (!pool || !publicClient) return
    setError(null); setNotice(null)
    try {
      const hash = await writeContractAsync({
        address: GDA_FORWARDER, abi: GDA_FORWARDER_ABI, functionName: 'connectPool', args: [pool, '0x'], chainId: CANONICAL_CHAIN.id,
      }) as Hex
      // Only a Safe can hand back a proposal hash that never reaches the chain. Any other wallet's
      // hash is tracked even if the RPC is slow to see it.
      if (!address || !await isSafeAccount(publicClient, address) || await isOnChainTransaction(publicClient, hash)) setTxHash(hash)
      else setNotice(REFUND_PROPOSED_NOTICE)
    } catch (e) {
      logTransactionError(e, 'useRefundConnection')
      setError(formatTransactionError(e))
    }
  }, [pool, publicClient, address, writeContractAsync])

  return { unconnectedPool: pool, connect, busy: isPending || isConfirming, error, notice }
}
