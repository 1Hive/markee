'use client'

import { formatDistanceToNow } from 'date-fns'
import type { ApprovalRequest } from '@/lib/moderation/approval-message'
import { GREEN, PINK, TEXT2 } from '@/lib/design-tokens'

// Under a buy modal's locked message: the text and name were approved by a moderator and are bought
// exactly as approved. The buyer can go back and request a different message instead.
export function ApprovedMessageNote({ request, onRequestAnother }: { request: ApprovalRequest; onRequestAnother: () => void }) {
  return (
    <div style={{ marginTop: 6, padding: '7px 10px', border: `1px solid ${GREEN}55`, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
      <p role="status" style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: TEXT2 }}>
        <span style={{ color: GREEN, fontWeight: 700 }}>Approved.</span>{' '}
        This message and name are published exactly as approved. Buy within {formatDistanceToNow(request.expiresAt * 1000)}.
      </p>
      <button type="button" onClick={onRequestAnother} style={{ background: 'transparent', border: 'none', color: PINK, fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: 0, fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
        Request a different message
      </button>
    </div>
  )
}
