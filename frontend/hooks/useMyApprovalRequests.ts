'use client'

import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useWalletReadAccess } from '@/hooks/useWalletReadAccess'
import { withRememberedText } from '@/lib/moderation/request-text-store'
import { byCurrentRequest, type ListedApprovalRequest } from '@/lib/moderation/approval-message'
import { dismissRejection, useDismissedRejections } from '@/lib/moderation/dismissed-rejections'

/**
 * The connected wallet's current pre-approval request on each board (a wallet has one per board), with its
 * text when the wallet's session or read proof was presented or this browser knows it. Published ones are
 * left out: they are done.
 */
export function useMyApprovalRequests(): ListedApprovalRequest[] {
  return useMyApprovalRequestsQuery().requests
}

function useMyApprovalRequestsQuery() {
  const { activeAddress } = useActiveWallet()
  const { headersFor, prove } = useWalletReadAccess()
  const wallet = activeAddress?.toLowerCase()
  const query = useQuery({
    queryKey: ['approval-requests', 'all', wallet],
    enabled: !!wallet,
    staleTime: 60_000,
    queryFn: async (): Promise<ListedApprovalRequest[]> => {
      const res = await fetch(`/api/moderation/requests?requester=${wallet}`, { cache: 'no-store', headers: await headersFor(wallet!) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return withRememberedText((await res.json()).requests ?? [])
    },
  })
  const current = new Map<string, ListedApprovalRequest>()
  for (const request of [...(query.data ?? [])].sort(byCurrentRequest)) {
    // A new message on a board, or an edit of one live Markee: each has one current request.
    const key = `${request.board}:${request.markee ?? ''}`
    if (!current.has(key)) current.set(key, request)
  }
  const requests = [...current.values()].filter(request => !request.publishedAt)
  const { refetch } = query
  // Signs a read proof so text and reasons this browser doesn't know can be read, then reloads.
  const reveal = useCallback(async () => { if (wallet && await prove(wallet)) await refetch() }, [wallet, prove, refetch])
  return { requests, reveal }
}

/**
 * The connected wallet's rejected requests it hasn't dismissed in this browser: what Needs Attention shows
 * until the buyer sends a new message (which replaces the request) or acknowledges it.
 */
export function useMyRejections() {
  const { requests, reveal } = useMyApprovalRequestsQuery()
  const dismissed = useDismissedRejections()
  return {
    rejections: requests.filter(request => request.state === 'rejected' && !dismissed[`${request.board}:${request.hash}`]),
    dismiss: (request: ListedApprovalRequest) => dismissRejection(request.board, request.hash),
    reveal,
  }
}

/** The connected wallet's approved requests that are still waiting to be paid for. */
export function useMyApprovedRequests(): ListedApprovalRequest[] {
  return useMyApprovalRequests().filter(request => request.state === 'approved')
}
