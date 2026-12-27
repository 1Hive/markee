'use client'

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAccount } from 'wagmi'
import { boardApprovalKey, useBoardApproval } from '@/hooks/useBoardApproval'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import { approvalModeMessage } from '@/lib/moderation/approval-message'
import { PINK, TEXT, TEXT2, MUTED, BORDER, SANS, DANGER } from '@/lib/design-tokens'

// The owner's switch for pre-approval on one board, as a row of the Manage drawer's Settings. Off by default.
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

  const label = <span style={{ fontSize: 13, color: TEXT2 }}>Approval Required</span>
  const row = (value: React.ReactNode, control: React.ReactNode) => (
    <div style={{ display: 'grid', gridTemplateColumns: '170px minmax(0,1fr) auto', gap: 12, alignItems: 'center' }}>
      {label}{value}{control}
    </div>
  )
  const note = (text: string, color = MUTED) => <div style={{ fontSize: 12, color, marginTop: 6, paddingLeft: 182, lineHeight: 1.45 }}>{text}</div>

  // A settings row in the Manage drawer's Settings table, laid out like AdminSettingRow.
  return (
    <div style={{ padding: '11px 0', borderTop: `1px solid ${BORDER}`, fontFamily: SANS }}>
      {isLoading ? row(<div className="skeleton" style={{ height: 18, background: 'rgba(138,143,191,0.08)', borderRadius: 6 }} />, null)
      : isError ? row(<span style={{ fontSize: 13, color: DANGER }}>Could not load this setting.</span>, null)
      : row(
        <span style={{ fontSize: 13.5, color: requireApproval ? TEXT : TEXT2 }}>Messages don&apos;t show until approved</span>,
        <button
          role="switch"
          aria-checked={requireApproval}
          aria-label="Approval Required: messages don't show until approved"
          disabled={!canEdit || busy}
          onClick={toggle}
          style={{ width: 42, height: 24, flexShrink: 0, borderRadius: 99, border: `1px solid ${requireApproval ? PINK : BORDER}`, background: requireApproval ? `${PINK}33` : 'transparent', position: 'relative', cursor: canEdit && !busy ? 'pointer' : 'not-allowed', opacity: busy ? 0.6 : 1, padding: 0 }}
        >
          <span style={{ position: 'absolute', top: 3, left: requireApproval ? 21 : 3, width: 16, height: 16, borderRadius: 99, background: requireApproval ? PINK : MUTED, transition: 'left 140ms' }} />
        </button>,
      )}
      {requireApproval && !isLoading && !isError && note('Messages that need approval show at the top of your moderation queue.')}
      {error && <div role="alert">{note(error, DANGER)}</div>}
    </div>
  )
}
