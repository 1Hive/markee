'use client'

import { useQuery } from '@tanstack/react-query'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import type { ApprovalRequest } from '@/lib/moderation/approval-message'

/** The connected wallet's approved pre-approval requests that are still waiting to be paid for. */
export function useMyApprovedRequests(): ApprovalRequest[] {
  const { activeAddress } = useActiveWallet()
  const wallet = activeAddress?.toLowerCase()
  const query = useQuery({
    queryKey: ['approval-requests', 'all', wallet],
    enabled: !!wallet,
    staleTime: 60_000,
    queryFn: async (): Promise<ApprovalRequest[]> => {
      const res = await fetch(`/api/moderation/requests?requester=${wallet}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()).requests ?? []
    },
  })
  return (query.data ?? []).filter(request => request.state === 'approved')
}
