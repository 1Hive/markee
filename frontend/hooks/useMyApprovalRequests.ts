'use client'

import { useQuery } from '@tanstack/react-query'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useWalletReadAccess } from '@/hooks/useWalletReadAccess'
import { withRememberedText } from '@/lib/moderation/request-text-store'
import { byCurrentRequest, type ListedApprovalRequest } from '@/lib/moderation/approval-message'

/**
 * The connected wallet's current pre-approval request on each board (a wallet has one per board), with its
 * text when the wallet's session or read proof was presented or this browser knows it. Published ones are
 * left out: they are done.
 */
export function useMyApprovalRequests(): ListedApprovalRequest[] {
  const { activeAddress } = useActiveWallet()
  const { headersFor } = useWalletReadAccess()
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
  return [...current.values()].filter(request => !request.publishedAt)
}

/** The connected wallet's approved requests that are still waiting to be paid for. */
export function useMyApprovedRequests(): ListedApprovalRequest[] {
  return useMyApprovalRequests().filter(request => request.state === 'approved')
}
