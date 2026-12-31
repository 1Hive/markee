'use client'

// Buyer Hub "Requests": the wallet's approval request on each board that requires one (one per board),
// shown by a coloured status chip. Its text appears when this browser or the wallet's session can read
// it. Edit and Buy open the board's buy modal, which carries on from the request's state.

import { Pencil } from 'lucide-react'
import { PanelHead } from '@/components/account/primitives'
import { ApprovalChip, ExpiryChip } from '@/components/modals/ApprovalUI'
import { useMyApprovalRequests } from '@/hooks/useMyApprovalRequests'
import { BG, BORDER, CARD_BG, DANGER, MONO, MUTED, PINK, SANS, TEXT, TEXT2 } from '@/lib/design-tokens'

const action: React.CSSProperties = { width: 104, height: 32, padding: '0 8px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, boxSizing: 'border-box', borderRadius: 8, fontFamily: SANS, whiteSpace: 'nowrap', textDecoration: 'none' }

export function YourRequests({ boardName }: { boardName: (board: string) => string }) {
  const requests = useMyApprovalRequests()
  if (requests.length === 0) return null
  return (
    <section style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, overflow: 'hidden' }}>
      <PanelHead label="Requests" n={requests.length > 1 ? requests.length : undefined} />
      {requests.map(request => (
        <div key={`${request.board}:${request.hash}`} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 18px', borderTop: '1px solid rgba(138,143,191,0.12)' }}>
          <ApprovalChip state={request.state} />
          <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {request.message && (
              <span style={{ fontSize: 14, fontWeight: 600, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {request.message}{request.name && <span style={{ color: TEXT2, fontWeight: 400 }}> - {request.name}</span>}
              </span>
            )}
            {request.state === 'rejected' && request.reason && <span style={{ fontSize: 12.5, color: DANGER, lineHeight: 1.45, overflowWrap: 'anywhere' }}>&ldquo;{request.reason}&rdquo;</span>}
            <span style={{ fontFamily: MONO, fontSize: 11.5, color: request.message ? MUTED : TEXT2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{boardName(request.board)}</span>
          </span>
          {request.state === 'approved' && <ExpiryChip expiresAt={request.expiresAt} />}
          {request.state === 'approved'
            ? <a href={`/markee/${request.board}?buy=1`} style={{ ...action, background: PINK, color: BG, border: `1px solid ${PINK}` }}>Buy</a>
            : request.state === 'rejected'
              ? <a href={request.markee ? `/markee/${request.board}` : `/markee/${request.board}?buy=1`} style={{ ...action, background: PINK, color: BG, border: `1px solid ${PINK}` }}>New message</a>
              : <a href={`/markee/${request.board}?buy=1`} style={{ ...action, background: 'transparent', color: TEXT, border: '1px solid rgba(237,238,255,0.45)' }}><Pencil size={12} /> Edit</a>}
        </div>
      ))}
    </section>
  )
}
