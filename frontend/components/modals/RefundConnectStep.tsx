'use client'

import type { useCreateStreamFlow } from '@/hooks/useCreateStreamFlow'
import { REFUND_SKIP_CONSEQUENCE } from '@/lib/superfluid/refundPool'
import { BG, BORDER, MUTED, PINK, RED, TEXT2 } from '@/components/modals/StreamUI'

type RefundConnect = ReturnType<typeof useCreateStreamFlow>['refund']

const REFUND_WHY = 'Your stream is live. This connects your wallet to your message\'s refund pool, so refunds reach you instead of collecting in the pool.'

export const refundConnectStep = (refund: RefundConnect, purchased: boolean, done: boolean) =>
  refund.step ? [{ label: 'Connect Refunds', done, active: purchased && !done }] : []

// Progress text while the purchase has confirmed and its refund connection is still outstanding.
export function refundProgress(refund: RefundConnect, isPending: boolean): { headline: string; detail: string } | null {
  if (!refund.outstanding) return null
  if (refund.state === 'none' || refund.state === 'checking') return { headline: 'Checking your refunds…', detail: 'Making sure refunds from your stream reach your wallet.' }
  if (refund.state === 'needed') return { headline: 'Connect to receive refunds', detail: REFUND_WHY }
  return isPending
    ? { headline: 'Confirm in your wallet', detail: REFUND_WHY }
    : { headline: 'Connecting your refunds…', detail: 'Usually under 2 seconds on Base.' }
}

const primary: React.CSSProperties = { background: PINK, color: BG, border: 'none', borderRadius: 8, padding: '10px 18px', fontFamily: 'inherit', fontWeight: 700, fontSize: 13, cursor: 'pointer' }

// Connect and Skip after a failed or refused prompt, and the consequence a skip needs confirmed.
// skipConfirm is the modal's, so closing the modal while a connect is outstanding can open it too.
export function RefundConnectActions({ refund, skipConfirm, setSkipConfirm }: {
  refund: RefundConnect
  skipConfirm: boolean
  setSkipConfirm: (open: boolean) => void
}) {
  if (refund.proposedNotice) {
    return <div style={{ padding: '0 22px 22px', fontSize: 13, color: TEXT2, lineHeight: 1.5, textAlign: 'center' }}>{refund.proposedNotice}</div>
  }
  if (!refund.outstanding || (!skipConfirm && refund.state !== 'needed')) return null
  return (
    <div style={{ padding: '0 22px 22px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, textAlign: 'center' }}>
      {skipConfirm ? (
        <>
          <div style={{ fontSize: 13, color: TEXT2, lineHeight: 1.5, maxWidth: 380 }}>{REFUND_SKIP_CONSEQUENCE}</div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" onClick={() => setSkipConfirm(false)} style={primary}>Go back</button>
            <button
              type="button"
              onClick={() => { setSkipConfirm(false); refund.skip() }}
              style={{ background: 'transparent', color: TEXT2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '10px 18px', fontFamily: 'inherit', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
            >
              Skip anyway
            </button>
          </div>
        </>
      ) : (
        <>
          {refund.error && <div style={{ fontSize: 12, color: RED, lineHeight: 1.5 }}>{refund.error}</div>}
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" onClick={refund.connect} style={primary}>Connect refunds</button>
            <button
              type="button"
              onClick={() => setSkipConfirm(true)}
              style={{ background: 'transparent', color: MUTED, border: 'none', padding: '10px 8px', fontFamily: 'inherit', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
            >
              Skip
            </button>
          </div>
        </>
      )}
    </div>
  )
}
