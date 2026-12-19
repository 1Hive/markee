'use client'

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAccount } from 'wagmi'
import { boardApprovalKey, useBoardApproval } from '@/hooks/useBoardApproval'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import { approvalModeMessage } from '@/lib/moderation/approval-message'
import { PINK, TEXT, TEXT2, MUTED, BORDER, SANS, DANGER } from '@/lib/design-tokens'

// The owner's switch for pre-approval on one board. Off by default.
export function BoardApprovalMode({ board, canEdit }: { board: string; canEdit: boolean }) {
  const { address } = useAccount()
  const walletFetch = useWalletAuthFetch()
  const queryClient = useQueryClient()
  const { requireApproval, isLoading, isError } = useBoardApproval(board)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const toggle = async () => {
    if (!address || busy) return
    const next = !requireApproval
    setBusy(true)
    setError(null)
    try {
      const timestamp = Math.floor(Date.now() / 1000)
      const response = await walletFetch('/api/boards/approval', {
        method: 'POST',
        address,
        body: { board, owner: address, requireApproval: next, timestamp },
        message: () => approvalModeMessage(board, next, timestamp),
      })
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'Could not save the approval setting')
      await queryClient.invalidateQueries({ queryKey: boardApprovalKey(board) })
    } catch (e) {
      const rejected = /user rejected|denied/i.test(e instanceof Error ? e.message : '')
      if (!rejected) setError(e instanceof Error ? e.message : 'Could not save the approval setting')
    } finally {
      setBusy(false)
    }
  }

  if (isLoading) return <div className="skeleton" style={{ height: 28, background: 'rgba(138,143,191,0.08)', borderRadius: 8 }} />
  if (isError) return <p style={{ margin: 0, color: DANGER, fontSize: 13 }}>Could not load this setting.</p>

  return (
    <div style={{ fontFamily: SANS }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
        <span style={{ fontSize: 13.5, color: requireApproval ? TEXT : TEXT2 }}>
          {requireApproval ? 'Messages need approval before purchase' : 'Anyone can buy a message right away'}
        </span>
        <button
          role="switch"
          aria-checked={requireApproval}
          aria-label="Require approval before purchase"
          disabled={!canEdit || busy}
          onClick={toggle}
          style={{ width: 42, height: 24, flexShrink: 0, borderRadius: 99, border: `1px solid ${requireApproval ? PINK : BORDER}`, background: requireApproval ? `${PINK}33` : 'transparent', position: 'relative', cursor: canEdit && !busy ? 'pointer' : 'not-allowed', opacity: busy ? 0.6 : 1, padding: 0 }}
        >
          <span style={{ position: 'absolute', top: 3, left: requireApproval ? 21 : 3, width: 16, height: 16, borderRadius: 99, background: requireApproval ? PINK : MUTED, transition: 'left 140ms' }} />
        </button>
      </div>
      {requireApproval && (
        <p style={{ margin: '8px 0 0', color: MUTED, fontSize: 12.5, lineHeight: 1.5 }}>
          Requests appear at the top of your moderation queue. A message published without approval is not shown until you approve it there.
        </p>
      )}
      {!canEdit && <p style={{ margin: '8px 0 0', color: MUTED, fontSize: 12.5 }}>Only this Markee&apos;s admin wallet can change this.</p>}
      {error && <p role="alert" style={{ margin: '8px 0 0', color: DANGER, fontSize: 12.5 }}>{error}</p>}
    </div>
  )
}
