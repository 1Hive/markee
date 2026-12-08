'use client'

// Whether the connected wallet, if it backs a Markee on this board, is connected to that Markee's
// refund pool. A backer who is not connected keeps paying the full rate while refunds pile up unclaimed
// in the pool. The step-by-step purchase connects in its stream batch; the one-transaction purchase
// relies on createMarkee's autoconnect, which Superfluid skips when the account opted out or is already
// connected to 4 pools. Read once when the modal opens and after a purchase, never on a timer.

import { useCallback, useEffect, useState } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { parseAbi, type Address, type Hex } from 'viem'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { StreamingLeaderboardABI } from '@/lib/contracts/abis'
import { useApproveAndCall } from '@/hooks/useApproveAndCall'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { isOnChainTransaction, isSafeAccount } from '@/lib/tx/onChain'
import { formatTransactionError, logTransactionError } from '@/lib/transactionErrors'

export const GDA_FORWARDER = '0x6DA13Bde224A05a288748d857b9e7DDEffd1dE08' as Address
const GDA_FORWARDER_ABI = parseAbi([
  'function isMemberConnected(address pool, address member) view returns (bool)',
  'function connectPool(address pool, bytes userData) returns (bool)',
])
const ZERO = '0x0000000000000000000000000000000000000000'

export const REFUND_PROPOSED_NOTICE = 'Proposed to your Safe. Refunds connect once enough signers sign and execute it.'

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
      const markee = await publicClient.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'backerMarkee', args: [address] }) as Address
      if (!markee || markee === ZERO) { setPool(null); return }
      const markeePool = await publicClient.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'poolOf', args: [markee] }) as Address
      if (!markeePool || markeePool === ZERO) { setPool(null); return }
      const connected = await publicClient.readContract({ address: GDA_FORWARDER, abi: GDA_FORWARDER_ABI, functionName: 'isMemberConnected', args: [markeePool, address] })
      setPool(connected ? null : markeePool)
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
