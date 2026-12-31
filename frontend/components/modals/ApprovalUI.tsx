'use client'

// Shared pieces of the pre-approval flow in the buy modals. The state is shown, not explained: a coloured
// chip says where a request stands, an approved message sits in locked fields with a lock and an edit
// pencil, and anything more is on hover.

import { useCallback, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { formatDistanceToNowStrict } from 'date-fns'
import { AlertTriangle, Check, Lock, Pencil } from 'lucide-react'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import { requestsKey } from '@/hooks/useApprovalGate'
import { InfoTip } from '@/components/modals/StreamUI'
import { EXPIRY_NOTICE_SECONDS, approvalHash, approvalRequestMessage, type ApprovalRequest, type ApprovalState } from '@/lib/moderation/approval-message'
import { rememberRequestText } from '@/lib/moderation/request-text-store'
import { AMBER, BG2, BORDER, DANGER, GREEN, MONO, MUTED, PINK, TEXT2 } from '@/lib/design-tokens'

const CHIP: Record<ApprovalState, { color: string; label: string }> = {
  requested: { color: AMBER, label: 'Waiting' },
  approved: { color: GREEN, label: 'Approved' },
  rejected: { color: DANGER, label: 'Not approved' },
}

/** Where a request stands: a coloured dot and one word. A rejection's reason is on hover. */
export function ApprovalChip({ state, reason }: { state: ApprovalState; reason?: string }) {
  const { color, label } = CHIP[state]
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: MONO, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', color, border: `1px solid ${color}55`, borderRadius: 99, padding: '2px 8px', whiteSpace: 'nowrap' }}>
      {state === 'approved' ? <Check size={11} strokeWidth={3} /> : <span style={{ width: 6, height: 6, borderRadius: '50%', background: color }} />}
      {label}
      {state === 'rejected' && reason && <InfoTip align="left">{reason}</InfoTip>}
    </span>
  )
}

/** Shown only when an approval is close to expiring. */
export function ExpiryChip({ expiresAt }: { expiresAt: number }) {
  if (expiresAt - Math.floor(Date.now() / 1000) > EXPIRY_NOTICE_SECONDS) return null
  return (
    <span style={{ fontFamily: MONO, fontSize: 10.5, color: AMBER, whiteSpace: 'nowrap' }}>
      expires in {formatDistanceToNowStrict(expiresAt * 1000)}
    </span>
  )
}

/** Under an approved message that is open for editing: a changed message has to be approved again. */
export function ApprovedEditNotice() {
  return (
    <p role="note" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, fontSize: 12, color: AMBER, lineHeight: 1.45 }}>
      <AlertTriangle size={13} aria-hidden style={{ flexShrink: 0 }} />
      If you change your message, a Moderator needs to approve it again before you can buy.
    </p>
  )
}

/** A field holding approved text: looks fixed, with no focus ring or resize handle. */
export const lockedFieldStyle: React.CSSProperties = {
  border: `1px solid ${BORDER}`, boxShadow: 'none', background: BG2, color: TEXT2, resize: 'none', cursor: 'default',
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  const [tip, setTip] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'inline-flex' }} onMouseEnter={() => setTip(true)} onMouseLeave={() => setTip(false)}>
      <button type="button" aria-label={label} onClick={onClick} style={{ background: 'transparent', border: `1px solid ${BORDER}`, borderRadius: 6, width: 26, height: 26, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: PINK, cursor: 'pointer', padding: 0 }}>
        {children}
      </button>
      {tip && (
        <span role="tooltip" style={{ position: 'absolute', bottom: 'calc(100% + 6px)', right: 0, background: '#030714', border: `1px solid ${BORDER}`, borderRadius: 8, padding: '7px 10px', fontSize: 11.5, color: TEXT2, whiteSpace: 'nowrap', pointerEvents: 'none', zIndex: 20 }}>
          {label}
        </span>
      )}
    </span>
  )
}

/**
 * The row in a field label beside an approved message: the Approved chip, an expiry only when it is near,
 * and an edit pencil. Editing unlocks the fields; changed text then needs a new approval before it can be
 * bought, which the modal's main button shows by turning into "Request approval".
 */
export function ApprovedControls({ request, editing, onEdit, onCancel }: { request: ApprovalRequest; editing: boolean; onEdit: () => void; onCancel: () => void }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      {!editing && <Lock size={11} color={MUTED} aria-hidden />}
      <ApprovalChip state="approved" />
      <ExpiryChip expiresAt={request.expiresAt} />
      {editing
        ? <button type="button" onClick={onCancel} style={{ background: 'transparent', border: 'none', color: MUTED, fontFamily: MONO, fontSize: 11, cursor: 'pointer', padding: 0, letterSpacing: 0.5, textTransform: 'uppercase' }}>Cancel</button>
        : <IconButton label="Edits need a moderator's approval before you can buy" onClick={onEdit}><Pencil size={12} /></IconButton>}
    </span>
  )
}

/** Sends a request for one exact message and name. A wallet has one request per board, so it replaces any other. */
export function useSubmitApprovalRequest(board: string | undefined) {
  const { activeAddress } = useActiveWallet()
  const walletFetch = useWalletAuthFetch()
  const queryClient = useQueryClient()
  return useCallback(async ({ message, name, replaces, notify, markee }: { message: string; name: string; replaces?: string; notify?: boolean; markee?: string }): Promise<ApprovalRequest> => {
    if (!board || !activeAddress) throw new Error('Connect your wallet first.')
    const timestamp = Math.floor(Date.now() / 1000)
    const hash = approvalHash(message, name)
    const response = await walletFetch('/api/moderation/requests', {
      method: 'POST',
      address: activeAddress,
      body: { board, message, name, requester: activeAddress, timestamp, ...(notify !== undefined ? { notify } : {}), ...(replaces ? { replaces } : {}), ...(markee ? { markee } : {}) },
      message: () => approvalRequestMessage(board, hash, activeAddress, timestamp, replaces),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok) throw new Error(result?.error || 'Could not send the request. Try again.')
    rememberRequestText(message, name)
    await queryClient.invalidateQueries({ queryKey: requestsKey(board, activeAddress) })
    return result.request as ApprovalRequest
  }, [board, activeAddress, walletFetch, queryClient])
}

/**
 * Editing an approved message inside a buy modal. The fields start locked on the approved text; the pencil
 * unlocks them, Cancel puts the approved text back, and once the text differs `changed` is true so the
 * modal's main button sends it for approval instead of buying.
 */
export function useApprovedEdit({ board, locked, message, name, setMessage, setName }: {
  board: string | undefined
  locked: ApprovalRequest | null
  message: string
  name: string
  setMessage: (value: string) => void
  setName: (value: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = useSubmitApprovalRequest(board)
  const lockedHash = locked?.hash
  // A different approved request (or none) ends the edit.
  useEffect(() => { setEditing(false); setError(null) }, [lockedHash])
  const changed = editing && !!locked && approvalHash(message, name.trim()) !== locked.hash
  return {
    editing,
    changed,
    busy,
    error,
    start: () => { setEditing(true); setError(null) },
    cancel: () => { if (locked) { setMessage(locked.message); setName(locked.name) } setEditing(false); setError(null) },
    request: async () => {
      if (!locked || busy || !message.trim()) return
      setBusy(true); setError(null)
      try {
        await submit({ message, name: name.trim(), replaces: locked.hash, ...(locked.markee ? { markee: locked.markee } : {}) })
      } catch (e) {
        const text = e instanceof Error ? e.message : ''
        if (!/user rejected|denied/i.test(text)) setError(text || 'Could not send the request. Try again.')
      } finally {
        setBusy(false)
      }
    },
  }
}
