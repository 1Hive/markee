'use client'

import { approveMessage, falsePositiveMessage } from '@/lib/moderation/automatic-message'
import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAccount, useSignMessage } from 'wagmi'
import { CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { MODERATION_API } from '@/lib/moderation/config'
import { useModeration } from '@/components/moderation/ModerationProvider'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import { useWalletReadAccess } from '@/hooks/useWalletReadAccess'
import { MAX_REVIEW_BATCH, isLockedRequest, reviewMessage, type LockedApprovalRequest, type QueueAction, type QueueResponse } from '@/lib/moderation/queue'
import { approvalHash, approvalPublishedMessage, approvalReviewMessage, type ApprovalRequest, type ApprovalReviewAction } from '@/lib/moderation/approval-message'

const POLL_MS = 60_000
const IDLE_POLL_MS = 5 * 60_000

export const moderationQueueKey = (address: string | undefined) => ['moderation-queue', address?.toLowerCase()]

// Shared by the account nav badge and the /account queue: both read the same query, so only one
// poll runs. Reading the queue is public, but a request's text comes back only with the moderator's
// session or read proof: without either, requests arrive locked and `unlock` signs a read proof; flag and unflag (including false-positive clears) require a
// signature, while approval also accepts the Privy session for the moderator wallet.
export function useModerationQueue() {
  const { address } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const walletFetch = useWalletAuthFetch()
  const { replaceFlagged } = useModeration()
  const { headersFor, prove } = useWalletReadAccess()
  const queryClient = useQueryClient()
  const addr = address?.toLowerCase()
  const queryKey = moderationQueueKey(addr)

  const queueQuery = useQuery({
    queryKey,
    enabled: !!addr,
    // A wallet that moderates nothing checks back less often, in case an owner adds it.
    refetchInterval: query => (query.state.data?.boards.length ? POLL_MS : IDLE_POLL_MS),
    queryFn: async (): Promise<QueueResponse> => {
      const res = await fetch(`${MODERATION_API}/queue?moderator=${addr}`, { cache: 'no-store', headers: await headersFor(addr!) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    },
  })

  const review = useCallback(async (action: QueueAction, markeeIds: string[]) => {
    if (!addr || markeeIds.length === 0) return
    try {
      if (action === 'false-positive' || action === 'approve') {
        for (const id of markeeIds) {
          const item = (action === 'approve' ? queueQuery.data?.items : queueQuery.data?.flagged)?.find(it => it.markee === id.toLowerCase())
          if (!item || (action === 'false-positive' && !item.automatic)) throw new Error('Refresh the moderation queue and try again.')
          const timestamp = Math.floor(Date.now() / 1000)
          // Published without a request on a board that requires approval: a board moderator's approval
          // makes this the Markee's approved text, which is what every surface shows. A reviewer with
          // only the site scope approves it for markee.xyz alone.
          const moderatesBoard = !!queueQuery.data?.boards.some(b => b.address.toLowerCase() === item.board.toLowerCase() && b.scopes.includes('board'))
          if (action === 'approve' && item.approval === 'missing' && moderatesBoard) {
            const published = approvalHash(item.message, item.name)
            const accepted = await walletFetch(`${MODERATION_API}/requests/published`, { method: 'POST', address: addr, body: { markee: id, hash: published, moderator: addr, timestamp }, message: () => approvalPublishedMessage(id, published, timestamp) })
            if (!accepted.ok) throw new Error((await accepted.json().catch(() => null))?.error || 'Unable to approve message')
          }
          const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('')
          const hash = action === 'approve' ? await sha256(item.message) : item.automatic!.contentHash
          // Display names are moderated too: the approval covers the name shown in the queue.
          const nameHash = item.name ? await sha256(item.name) : undefined
          const body = { chainId: CANONICAL_CHAIN_ID, markee: id, contentHash: hash, ...(nameHash ? { nameHash } : {}), scope: 'all', intent: action, moderator: addr, timestamp }
          const response = action === 'approve'
            ? await walletFetch(`${MODERATION_API}/false-positive`, { method: 'POST', address: addr, body, message: () => approveMessage(CANONICAL_CHAIN_ID, id, hash, timestamp, nameHash) })
            : await fetch(`${MODERATION_API}/false-positive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, signature: await signMessageAsync({ message: falsePositiveMessage(CANONICAL_CHAIN_ID, id, hash, timestamp, 'all', nameHash) }) }) })
          if (!response.ok) throw new Error((await response.json()).error || 'Unable to approve message')
        }
        await queryClient.invalidateQueries({ queryKey: ['message-moderation'] })
        return
      }
      for (let i = 0; i < markeeIds.length; i += MAX_REVIEW_BATCH) {
        const ids = markeeIds.slice(i, i + MAX_REVIEW_BATCH)
        // Flag and unflag always prove control of the moderator wallet with a signature.
        const timestamp = Math.floor(Date.now() / 1000)
        const signature = await signMessageAsync({ message: reviewMessage(action, CANONICAL_CHAIN_ID, ids, timestamp) })
        const res = await fetch(MODERATION_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ markeeIds: ids, chainId: CANONICAL_CHAIN_ID, action, adminAddress: addr, signature, timestamp }),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        replaceFlagged(await res.json())
        const done = new Set(ids.map(id => id.toLowerCase()))
        queryClient.setQueryData<QueueResponse>(moderationQueueKey(addr), prev => {
          if (!prev) return prev
          const moved = action === 'flag' ? prev.items.filter(it => done.has(it.markee)) : []
          return { ...prev, items: prev.items.filter(it => !done.has(it.markee)), flagged: [...moved, ...prev.flagged.filter(it => !done.has(it.markee))] }
        })
      }
    } finally {
      // A failed batch leaves the earlier ones committed, so refetch either way to show what landed.
      queryClient.invalidateQueries({ queryKey: moderationQueueKey(addr) })
    }
  }, [addr, signMessageAsync, walletFetch, replaceFlagged, queryClient, queueQuery.data])

  // A rejection can carry a reason, which the buyer sees with the request.
  const reviewRequest = useCallback(async (request: ApprovalRequest, action: ApprovalReviewAction, reason?: string) => {
    if (!addr) return
    const note = action === 'reject' ? reason?.trim() || undefined : undefined
    try {
      const timestamp = Math.floor(Date.now() / 1000)
      const response = await walletFetch(`${MODERATION_API}/requests/review`, {
        method: 'POST',
        address: addr,
        body: { board: request.board, requester: request.requester, hash: request.hash, action, moderator: addr, timestamp, ...(note ? { reason: note } : {}) },
        message: () => approvalReviewMessage(request.board, request.requester, request.hash, action, timestamp, note),
      })
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || `HTTP ${response.status}`)
      queryClient.setQueryData<QueueResponse>(moderationQueueKey(addr), prev =>
        prev ? { ...prev, requests: (prev.requests ?? []).filter(r => { const listed = r as Partial<ApprovalRequest>; return !(listed.board === request.board && listed.requester === request.requester && listed.hash === request.hash) }) } : prev)
    } finally {
      queryClient.invalidateQueries({ queryKey: moderationQueueKey(addr) })
    }
  }, [addr, walletFetch, queryClient])

  const unlock = useCallback(async () => {
    if (addr && await prove(addr)) await queryClient.invalidateQueries({ queryKey: moderationQueueKey(addr) })
  }, [addr, prove, queryClient])

  const allRequests = queueQuery.data?.requests ?? []
  return {
    review,
    reviewRequest,
    unlock,
    // Requests whose text this moderator can read, and those waiting on `unlock`.
    requests: allRequests.filter((r): r is ApprovalRequest => !isLockedRequest(r)),
    lockedRequests: allRequests.filter(isLockedRequest) as LockedApprovalRequest[],
    items: queueQuery.data?.items ?? [],
    flagged: queueQuery.data?.flagged ?? [],
    boards: queueQuery.data?.boards ?? [],
    isLoading: queueQuery.isLoading,
    error: queueQuery.error as Error | null,
  }
}
