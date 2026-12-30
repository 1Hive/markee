'use client'

import { useQuery } from '@tanstack/react-query'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useBoardApproval } from '@/hooks/useBoardApproval'
import { useWalletSessionHeaders } from '@/hooks/useWalletAuthFetch'
import { fetchRequests, requestsKey } from '@/hooks/useApprovalGate'
import { newMessageRequests, type ApprovalRequest } from '@/lib/moderation/approval-message'

export interface BuyRequests {
  // The board's owner requires a moderator's approval before a new message is paid for.
  required: boolean
  // Whether the board requires approval is still being read.
  modeLoading: boolean
  // The wallet's requests are still being read.
  loading: boolean
  // The newest approved new-message request not yet published: the one the buy modal sells.
  approved: ApprovalRequest | null
  // New-message requests a moderator has not approved: waiting, or rejected (with a reason when given).
  open: ApprovalRequest[]
  // The wallet has requests here whose text its login may not read, so they are missing from the two above.
  hidden: boolean
  refetch: () => void
}

/**
 * The connected wallet's pre-approval requests for new messages on one board. Shares its query with
 * useApprovalGate, so a request sent from either shows in both.
 */
export function useBuyRequests(board: string | undefined, enabled: boolean): BuyRequests {
  const { activeAddress } = useActiveWallet()
  const sessionHeaders = useWalletSessionHeaders()
  const { requireApproval, isLoading: modeLoading } = useBoardApproval(board, enabled && !!board)
  const query = useQuery({
    queryKey: requestsKey(board, activeAddress),
    enabled: enabled && !!board && requireApproval && !!activeAddress,
    queryFn: async () => fetchRequests(board!, activeAddress!, await sessionHeaders(activeAddress!)),
    refetchInterval: q => (q.state.data?.some(request => request.state === 'requested') ? 30_000 : false),
  })
  const { approved, open, hidden } = newMessageRequests(query.data ?? [])
  return {
    required: enabled && !!board && requireApproval,
    modeLoading: enabled && !!board && modeLoading,
    loading: query.isLoading,
    approved,
    open,
    hidden,
    refetch: () => { void query.refetch() },
  }
}
