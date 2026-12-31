'use client'

// Activity Feed "Needs Attention": everything waiting on this wallet, in one amber card. Each source
// shows as soon as it has loaded, so a slow moderation queue never hides the Markee groups.

import { ShieldCheck, X } from 'lucide-react'
import { ApprovalRequestRow, LockedRequestsRow, ModerationItemRow, queueEntries, queueEntryKey } from '@/components/moderation'
import { MONO, PINK, GREEN, BG, TEXT, TEXT2, MUTED, BORDER, SANS, AMBER, CARD_BG, DANGER } from '@/lib/design-tokens'
import { ExpiryChip } from '@/components/modals/ApprovalUI'
import type { ModerationItem, QueueAction, QueueBoard } from '@/lib/moderation/queue'
import type { ApprovalRequest, ApprovalReviewAction } from '@/lib/moderation/approval-message'
import type { AnyLeaderboard } from '@/components/account/types'
import { AttnGroup, WalletPending } from '@/components/account/primitives'
import { MarkeeAttnGroups } from '@/components/account/CreatorHub'
import { useMyApprovedRequests, useMyRejections } from '@/hooks/useMyApprovalRequests'

// "3d 4h" / "14h" -- the low-balance line only needs days and hours.
function runsOutIn(seconds: bigint): string {
  const days = seconds / 86_400n
  const hours = (seconds % 86_400n) / 3600n
  return days > 0n ? `${days}d ${hours}h` : `${hours > 0n ? hours : 1n}h`
}

export function NeedsAttention({ boardName, modLocked = 0, modLoading, modItems, modRequests, modBoards, onReview, onReviewRequest, markeesLoading, inactive, awaiting, ethPrice, onActivate, onArchive, onAddToSite, lowRunway, onDeposit }: {
  boardName: (board: string) => string
  // Requests the queue holds back until the moderator signs a read proof.
  modLocked?: number
  modLoading: boolean
  modItems: ModerationItem[]
  // Pre-approval requests, listed first in the moderation queue.
  modRequests: ApprovalRequest[]
  modBoards: QueueBoard[]
  onReview: (action: QueueAction, ids: string[]) => Promise<void>
  onReviewRequest: (request: ApprovalRequest, action: ApprovalReviewAction, reason?: string) => Promise<void>
  markeesLoading: boolean
  inactive: AnyLeaderboard[]
  awaiting: AnyLeaderboard[]
  ethPrice: number | null
  onActivate: (lb: AnyLeaderboard) => void
  onArchive: (lb: AnyLeaderboard) => void
  onAddToSite: (lb: AnyLeaderboard) => void
  lowRunway: bigint | null
  onDeposit: () => void
}) {
  const markees = markeesLoading ? [] : [...inactive, ...awaiting]
  const approved = useMyApprovedRequests()
  const { rejections, dismiss, reveal } = useMyRejections()
  const total = modLocked + modRequests.length + modItems.length + markees.length + approved.length + rejections.length + (lowRunway != null ? 1 : 0)
  const loading = modLoading || markeesLoading

  if (total === 0) {
    if (loading) {
      return (
        <div style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, padding: '18px 20px' }}>
          <WalletPending label="Checking what needs your attention…" />
        </div>
      )
    }
    return (
      <div style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, display: 'flex', alignItems: 'center', gap: 14, padding: '16px 20px' }}>
        <ShieldCheck size={26} strokeWidth={1.8} style={{ color: GREEN, flexShrink: 0 }} />
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, color: TEXT }}>All Caught Up</div>
          <div style={{ fontSize: 13, color: MUTED, marginTop: 2 }}>Nothing to moderate, activate or add to a site.</div>
        </div>
      </div>
    )
  }

  return (
    <section style={{ background: 'rgba(255,181,71,0.05)', border: '1px solid rgba(255,181,71,0.28)', borderRadius: 14, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '15px 18px', minHeight: 56, boxSizing: 'border-box', borderBottom: '1px solid rgba(255,181,71,0.22)', background: 'rgba(255,181,71,0.08)' }}>
        <span style={{ width: 7, height: 7, borderRadius: 99, background: AMBER, boxShadow: `0 0 10px ${AMBER}` }} />
        <span style={{ fontFamily: MONO, fontSize: 11.5, fontWeight: 700, letterSpacing: 1.6, textTransform: 'uppercase', color: AMBER }}>Needs Attention</span>
        <span style={{ fontFamily: MONO, fontSize: 11, color: AMBER, background: `${AMBER}24`, borderRadius: 99, padding: '1px 8px' }}>{total}</span>
        {loading && <span style={{ marginLeft: 'auto' }}><WalletPending label="Checking for more…" /></span>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 22, padding: '18px 18px 20px' }}>
        {rejections.length > 0 && (
          <AttnGroup
            title="Not approved"
            sub=""
            accent={DANGER}
            items={rejections}
            noun={['message', 'messages']}
            pageSize={5}
            render={request => (
              <div key={`${request.board}:${request.hash}`} style={{ background: CARD_BG, border: '1px solid rgba(138,143,191,0.18)', borderRadius: 14, boxShadow: `inset 3px 0 0 ${DANGER}`, padding: '12px 12px 12px 18px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {request.message
                    ? <span style={{ fontSize: 14, fontWeight: 600, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{request.message}</span>
                    : <button type="button" onClick={() => void reveal()} title="Sign with your wallet to see your message and the moderator's reason. It costs nothing." style={{ alignSelf: 'flex-start', background: 'transparent', border: 'none', padding: 0, color: PINK, fontSize: 13, fontWeight: 700, fontFamily: SANS, cursor: 'pointer' }}>Show message</button>}
                  {request.reason && <span style={{ fontSize: 12.5, color: DANGER, lineHeight: 1.45, overflowWrap: 'anywhere' }}>&ldquo;{request.reason}&rdquo;</span>}
                  <span style={{ fontFamily: MONO, fontSize: 11.5, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{boardName(request.board)}</span>
                </span>
                <a href={request.markee ? `/markee/${request.board}` : `/markee/${request.board}?buy=1`} style={{ background: PINK, color: BG, borderRadius: 8, padding: '0 14px', height: 32, display: 'inline-flex', alignItems: 'center', fontSize: 12.5, fontWeight: 700, fontFamily: SANS, textDecoration: 'none', whiteSpace: 'nowrap' }}>New message</a>
                <button type="button" onClick={() => dismiss(request)} aria-label="Dismiss" title="Dismiss" style={{ background: 'transparent', border: 'none', color: MUTED, cursor: 'pointer', padding: 6, display: 'inline-flex' }}><X size={15} /></button>
              </div>
            )}
          />
        )}
        {approved.length > 0 && (
          <AttnGroup
            title="Approved"
            sub=""
            accent={GREEN}
            items={approved}
            noun={['message', 'messages']}
            pageSize={5}
            render={request => (
              <div key={`${request.board}:${request.hash}`} style={{ background: CARD_BG, border: '1px solid rgba(138,143,191,0.18)', borderRadius: 14, boxShadow: `inset 3px 0 0 ${GREEN}`, padding: '12px 16px 12px 18px', display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {request.message && <span style={{ fontSize: 14, fontWeight: 600, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{request.message}</span>}
                  <span style={{ fontFamily: MONO, fontSize: 11.5, color: request.message ? MUTED : TEXT2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{boardName(request.board)}</span>
                </span>
                <ExpiryChip expiresAt={request.expiresAt} />
                <a href={`/markee/${request.board}?buy=1`} style={{ background: PINK, color: BG, borderRadius: 8, padding: '0 14px', height: 32, display: 'inline-flex', alignItems: 'center', fontSize: 12.5, fontWeight: 700, fontFamily: SANS, textDecoration: 'none', whiteSpace: 'nowrap' }}>Buy</a>
              </div>
            )}
          />
        )}
        {modLocked > 0 && <LockedRequestsRow />}
        {(modRequests.length > 0 || modItems.length > 0) && (
          <AttnGroup
            title="Moderation Queue"
            sub="Approve or flag new messages."
            items={queueEntries(modRequests, modItems)}
            noun={['message', 'messages']}
            pageSize={5}
            render={entry => entry.kind === 'request' ? (
              <ApprovalRequestRow
                key={queueEntryKey(entry)}
                request={entry.request}
                board={modBoards.find(b => b.address === entry.request.board)}
                onReview={onReviewRequest}
              />
            ) : (
              <ModerationItemRow
                key={queueEntryKey(entry)}
                item={entry.item}
                board={modBoards.find(b => b.address === entry.item.board)}
                onReview={onReview}
              />
            )}
          />
        )}
        {!markeesLoading && (
          <MarkeeAttnGroups inactive={inactive} awaiting={awaiting} ethPrice={ethPrice} onActivate={onActivate} onArchive={onArchive} onAddToSite={onAddToSite} />
        )}
        {lowRunway != null && (
          <AttnGroup
            title="Your Balance"
            sub="Your balance is running low."
            items={[lowRunway]}
            render={r => (
              <div key="low" style={{ background: CARD_BG, border: '1px solid rgba(138,143,191,0.18)', borderRadius: 14, boxShadow: `inset 3px 0 0 ${AMBER}`, padding: '12px 16px 12px 18px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span style={{ flex: 1, fontSize: 13, color: TEXT2 }}>
                  Runs out in <b style={{ color: AMBER, fontFamily: MONO }}>{runsOutIn(r)}</b>. Your Rent bids stop streaming when it does.
                </span>
                <button onClick={onDeposit} style={{ background: PINK, color: BG, border: 'none', borderRadius: 8, padding: '0 14px', height: 32, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: SANS, whiteSpace: 'nowrap' }}>Deposit</button>
              </div>
            )}
          />
        )}
      </div>
    </section>
  )
}
