'use client'

import { useQuery } from '@tanstack/react-query'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useWalletSessionHeaders } from '@/hooks/useWalletAuthFetch'
import type { ListedApprovalRequest } from '@/lib/moderation/approval-message'

/**
 * The connected wallet's approved pre-approval requests that are still waiting to be paid for. Their
 * text is present only when the wallet's session could be presented.
 */
export function useMyApprovedRequests(): ListedApprovalRequest[] {
  const { activeAddress } = useActiveWallet()
  const sessionHeaders = useWalletSessionHeaders()
  const wallet = activeAddress?.toLowerCase()
  const query = useQuery({
    queryKey: ['approval-requests', 'all', wallet],
    enabled: !!wallet,
    staleTime: 60_000,
    queryFn: async (): Promise<ListedApprovalRequest[]> => {
      const res = await fetch(`/api/moderation/requests?requester=${wallet}`, { cache: 'no-store', headers: (await sessionHeaders(wallet!)) ?? {} })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()).requests ?? []
    },
  })
  return (query.data ?? []).filter(request => request.state === 'approved' && !request.publishedAt)
}
