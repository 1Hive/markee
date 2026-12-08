'use client'

// Both stream modals use this flow to change an existing stream's rate in one Superfluid batch.

import { useState, useEffect, useRef } from 'react'
import { useAccount, usePublicClient, useReadContract } from 'wagmi'
import { useApproveAndCall } from '@/hooks/useApproveAndCall'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { recordSubmitted } from '@/lib/tx/stepReceipt'
import { isOnChainTransaction } from '@/lib/tx/onChain'
import { BATCH_PROPOSED_NOTICE, isDefinitelyNotSubmitted, needsApproval, type ApproveAndCallMode, type ContractCall } from '@/lib/tx/approveAndCall'
import {
  browserSafeProposalStore, checkSafeProposal, clearSafeProposal, isRabbyWallet, safeMultiSendRequest, writeSafeProposal,
} from '@/lib/tx/safeMultiSend'
import { erc20Abi, parseAbi, type Address, type Hex } from 'viem'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { StreamingLeaderboardABI } from '@/lib/contracts/abis'
import {
  STREAMING_BASE, SUPERFLUID_HOST_ABI, CFA_AGREEMENT_ID, CFA_FORWARDER_ABI, buildUpdateStreamOps,
} from '@/lib/superfluid/streaming'
import { retryUntilLoaded } from '@/components/modals/StreamUI'
import { formatTransactionError, formatReceiptError, logTransactionError } from '@/lib/transactionErrors'

const ETHX = STREAMING_BASE.ethx as Address
const HOST = STREAMING_BASE.host as Address
const CFA_FORWARDER = STREAMING_BASE.cfaForwarder as Address
const SAFE_THRESHOLD_ABI = parseAbi(['function getThreshold() view returns (uint256)'])
const rateProposalStore = {
  get: (key: string) => browserSafeProposalStore.get(`stream-rate:${key}`),
  set: (key: string, value: string) => browserSafeProposalStore.set(`stream-rate:${key}`, value),
  remove: (key: string) => browserSafeProposalStore.remove(`stream-rate:${key}`),
}

export function useUpdateStreamRateFlow(board: Address, isOpen: boolean) {
  const { address, connector } = useAccount()
  const publicClient = usePublicClient({ chainId: CANONICAL_CHAIN.id })
  const enabled = isOpen && !!address

  const [submitting, setSubmitting] = useState(false)
  // Which path approveAndCall took, so the modal only lists the steps the wallet will ask for.
  const [mode, setMode] = useState<ApproveAndCallMode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [txHash, setTxHash] = useState<Hex | undefined>(undefined)

  const { batchWithApproval, writeContractAsync, isPending, reset } = useApproveAndCall()
  const { isLoading: isConfirming, isSuccess, isError: txReverted, error: receiptError } =
    useTrackedReceipt({ marksListings: true, hash: txHash, chainId: CANONICAL_CHAIN.id })

  const openRef = useRef(isOpen)
  openRef.current = isOpen

  const { data: cfaAgreement } = useReadContract({
    address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'getAgreementClass', args: [CFA_AGREEMENT_ID], chainId: CANONICAL_CHAIN.id,
    query: { enabled, refetchInterval: retryUntilLoaded },
  })
  const { data: backedMarkee, refetch: refetchBacked } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'backerMarkee', args: address ? [address] : undefined, chainId: CANONICAL_CHAIN.id,
    query: { enabled, refetchInterval: retryUntilLoaded },
  })
  const { data: deposit, refetch: refetchDeposit } = useReadContract({
    address: board, abi: StreamingLeaderboardABI, functionName: 'backerDeposit', args: address ? [address] : undefined, chainId: CANONICAL_CHAIN.id,
    query: { enabled, refetchInterval: retryUntilLoaded },
  })
  const { data: currentRate, refetch: refetchRate } = useReadContract({
    address: CFA_FORWARDER, abi: CFA_FORWARDER_ABI, functionName: 'getFlowrate', args: address ? [ETHX, address, board] : undefined, chainId: CANONICAL_CHAIN.id,
    query: { enabled, refetchInterval: retryUntilLoaded },
  })

  useEffect(() => {
    if (!isOpen) {
      setError(null); setNotice(null); setSubmitting(false); setMode(null); setTxHash(undefined); reset()
    }
  }, [isOpen, reset])

  // A reverted batch otherwise leaves the modal on "Confirming" with no error (same as useCreateStreamFlow).
  useEffect(() => {
    if (txReverted && txHash && isOpen) {
      setSubmitting(false)
      setError(formatReceiptError(receiptError, 'useUpdateStreamRateFlow.receipt'))
    }
  }, [txReverted, txHash, isOpen, receiptError])

  async function updateRate(
    next: { nextRate: bigint; depositTopUp: bigint },
    opts: { nextBelowMin: boolean; minMonthlyEth: string; balanceValue: bigint | undefined },
  ) {
    setError(null)
    setNotice(null)
    if (!address || !publicClient) return
    if (!cfaAgreement) return
    if (next.nextRate <= 0n) { setError('Enter a monthly rate.'); return }
    if (opts.nextBelowMin) { setError(`The minimum is ${opts.minMonthlyEth} ETH / month.`); return }
    if (opts.balanceValue !== undefined && opts.balanceValue < next.depositTopUp) {
      setError('Not enough ETH for the larger deposit this rate needs.'); return
    }

    const chainId = CANONICAL_CHAIN.id
    if (checkSafeProposal(rateProposalStore, chainId, address, board) === 'warn') {
      setError('A rate update was already proposed. Check your Safe queue before submitting again.')
      return
    }

    try {
      setSubmitting(true)
      setMode(null)

      const allowance = next.depositTopUp > 0n
        ? await publicClient.readContract({ address: ETHX, abi: erc20Abi, functionName: 'allowance', args: [address, board] })
        : 0n
      if (!openRef.current) return

      // The wrap covers the deposit the board pulls, so raising the rate never eats the runway the
      // stream is already funded with.
      const ops = buildUpdateStreamOps({
        ethx: ETHX,
        board,
        backer: address,
        ratePerSec: next.nextRate,
        depositTopUp: next.depositTopUp,
        approvalAmount: needsApproval(allowance, next.depositTopUp) ? next.depositTopUp : 0n,
        wrapValue: next.depositTopUp,
        cfaAgreement: cfaAgreement as Address,
      })

      const step = { account: address, board, label: 'Your stream', chainId }
      const call = {
        address: HOST, abi: SUPERFLUID_HOST_ABI, functionName: 'batchCall' as const,
        args: [ops] as const, value: next.depositTopUp, chainId,
      } satisfies ContractCall

      // Keep Safe Wallet's native proposal flow when it advertises EIP-5792.
      const result = await batchWithApproval(
        { account: address, token: ETHX, spender: board, amount: 0n, before: [], call },
        { onMode: setMode },
      )
      if (result.kind === 'submitted') {
        recordSubmitted(result.hash, step)
        if (openRef.current) setTxHash(result.hash)
        return
      }
      if (!openRef.current) return
      if (result.kind === 'proposed') {
        setSubmitting(false)
        setNotice(BATCH_PROPOSED_NOTICE)
        return
      }

      setMode('direct')
      const provider = await connector?.getProvider().catch(() => null) as {
        request: (args: { method: string; params: unknown[] }) => Promise<unknown>
      } | null
      const isSafe = provider && isRabbyWallet(connector?.id, provider)
        && await publicClient.readContract({ address, abi: SAFE_THRESHOLD_ABI, functionName: 'getThreshold' })
          .then(threshold => threshold > 0n, () => false)
      if (!openRef.current) return

      let hash: Hex
      if (provider && isSafe) {
        writeSafeProposal(rateProposalStore, chainId, address, board, { at: Date.now(), warned: false })
        try {
          // A single call to the Superfluid host keeps all operations atomic without Safe MultiSend.
          const returned = await provider.request({ method: 'eth_sendTransaction', params: [safeMultiSendRequest(address, [call])] })
          if (typeof returned !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(returned) || !await isOnChainTransaction(publicClient, returned as Hex)) {
            if (openRef.current) {
              setSubmitting(false)
              setNotice('Check your Safe queue for the rate update. The new rate applies once the Safe executes it.')
            }
            return
          }
          hash = returned as Hex
          clearSafeProposal(rateProposalStore, chainId, address, board)
        } catch (error) {
          if (isDefinitelyNotSubmitted(error)) clearSafeProposal(rateProposalStore, chainId, address, board)
          throw error
        }
      } else {
        hash = await writeContractAsync(call)
      }
      recordSubmitted(hash, step)
      if (openRef.current) setTxHash(hash)
    } catch (e: unknown) {
      if (!openRef.current) return
      setSubmitting(false)
      logTransactionError(e, 'useUpdateStreamRateFlow')
      setError(formatTransactionError(e))
    }
  }

  return {
    approving: false, submitting, mode, isPending, isConfirming, isSuccess, error, setError, notice, txHash,
    backedMarkee, currentRate, deposit,
    refetchBacked, refetchDeposit, refetchRate,
    updateRate,
  }
}
