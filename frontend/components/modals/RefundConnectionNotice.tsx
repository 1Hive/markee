'use client'

import type { Address } from 'viem'
import { useRefundConnection } from '@/hooks/useRefundConnection'
import { MONO, PINK, RED, TEXT, TEXT2 } from '@/components/modals/StreamUI'

// Shown when the connected wallet backs a Markee on this board but is not connected to its refund
// pool (see useRefundConnection). Renders nothing otherwise.
export function RefundConnectionNotice({ board, isOpen, recheckKey }: { board: Address; isOpen: boolean; recheckKey: unknown }) {
  const refund = useRefundConnection(board, isOpen, recheckKey)
  if (!refund.unconnectedPool) return null
  return (
    <div style={{ border: '1px solid rgba(255,142,142,0.4)', background: 'rgba(255,142,142,0.08)', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: TEXT2, lineHeight: 1.5, margin: '0 0 14px' }}>
      <div style={{ fontWeight: 700, color: TEXT, marginBottom: 4 }}>Connect to receive refunds</div>
      Your stream is live, but your wallet isn&apos;t connected to your message&apos;s refund pool, so refunds collect there instead of reaching you. One transaction connects it.{' '}
      <button
        type="button"
        onClick={() => { void refund.connect() }}
        disabled={refund.busy}
        style={{ background: 'transparent', border: 'none', color: PINK, fontFamily: MONO, fontWeight: 700, fontSize: 13, cursor: refund.busy ? 'default' : 'pointer', padding: 0, opacity: refund.busy ? 0.6 : 1 }}
      >
        {refund.busy ? 'Connecting…' : 'Connect refunds →'}
      </button>
      {refund.error && <div style={{ color: RED, fontSize: 12, marginTop: 6 }}>{refund.error}</div>}
      {refund.notice && <div style={{ fontSize: 12, marginTop: 6 }}>{refund.notice}</div>}
    </div>
  )
}
