'use client'

import { useQuery } from '@tanstack/react-query'

export const boardApprovalKey = (board: string | undefined) => ['board-approval', board?.toLowerCase()]

export interface BoardApproval {
  requireApproval: boolean
  // The last approved message that led the board, shown as its sign while the first-ranked Markee has nothing approved.
  lastApproved: { message: string; name: string } | null
}

export async function fetchBoardApproval(board: string): Promise<BoardApproval> {
  const res = await fetch(`/api/boards/approval?board=${board}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json()
  return { requireApproval: body.requireApproval === true, lastApproved: body.lastApproved ?? null }
}

/** Whether a board's owner requires a moderator's approval before a message is paid for. Off unless the owner enabled it. */
export function useBoardApproval(board: string | undefined, enabled = true) {
  const query = useQuery({
    queryKey: boardApprovalKey(board),
    enabled: enabled && !!board,
    staleTime: 60_000,
    queryFn: () => fetchBoardApproval(board!),
  })
  return { requireApproval: query.data?.requireApproval === true, lastApproved: query.data?.lastApproved ?? null, isLoading: query.isLoading, isError: query.isError }
}
