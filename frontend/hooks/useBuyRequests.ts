'use client'

import { useQuery } from '@tanstack/react-query'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useBoardApproval } from '@/hooks/useBoardApproval'
import { useWalletReadAccess } from '@/hooks/useWalletReadAccess'
import { fetchRequests, requestsKey } from '@/hooks/useApprovalGate'
import { newMessageRequests, type ApprovalRequest, type ListedApprovalRequest } from '@/lib/moderation/approval-message'

export interface BuyRequests {
  // The board's owner requires a moderator's approval before a new message is paid for.
  required: boolean
  // Whether the board requires approval is still being read.
  modeLoading: boolean
  // The wallet's requests are still being read.
  loading: boolean
  // The wallet's approved new-message request not yet published: the one the buy modal sells.
  approved: ApprovalRequest | null
  // Its request when a moderator has not approved it: waiting, or rejected (with a reason when given).
  open: ApprovalRequest[]
  // The wallet has a request here whose text this browser doesn't know, so it is missing from the two above.
  hidden: boolean
  // That request's state, with or without its text.
  listed: ListedApprovalRequest | null
  // Signs a read proof so the request's text can be read, then reloads.
  reveal: () => Promise<void>
  refetch: () => void
}

/**
 * The connected wallet's pre-approval requests for new messages on one board. Shares its query with
 * useApprovalGate, so a request sent from either shows in both.
 */
export function useBuyRequests(board: string | undefined, enabled: boolean): BuyRequests {
  const { activeAddress } = useActiveWallet()
  const { headersFor, prove } = useWalletReadAccess()
  const { requireApproval, isLoading: modeLoading } = useBoardApproval(board, enabled && !!board)
  const query = useQuery({
    queryKey: requestsKey(board, activeAddress),
    enabled: enabled && !!board && requireApproval && !!activeAddress,
    queryFn: async () => fetchRequests(board!, activeAddress!, await headersFor(activeAddress!)),
    refetchInterval: q => (q.state.data?.some(request => request.state === 'requested') ? 30_000 : false),
  })
  const { approved, open, hidden, listed } = newMessageRequests(query.data ?? [])
  return {
    required: enabled && !!board && requireApproval,
    modeLoading: enabled && !!board && modeLoading,
    loading: query.isLoading,
    approved,
    open,
    hidden,
    listed,
    reveal: async () => { if (activeAddress && await prove(activeAddress)) await query.refetch() },
    refetch: () => { void query.refetch() },
  }
}
