'use client'

// "Request to Buy a Message": what a buyer sees on a board whose owner requires a moderator's
// approval, until one of their new messages is approved. No price or existing messages, just the
// message, an optional author name and an optional email for the decision. Once sent, the buyer sees
// their request and can change the text while it waits or after it was rejected. The parent buy modal
// takes over, with the approved text locked, once a moderator approves it.

import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import { requestsKey } from '@/hooks/useApprovalGate'
import type { BuyRequests } from '@/hooks/useBuyRequests'
import { approvalHash, approvalRequestMessage, type ApprovalRequest } from '@/lib/moderation/approval-message'
import { notifyEmailMessage } from '@/lib/moderation/queue'
import { MODERATION_API } from '@/lib/moderation/config'
import { CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { truncateUtf8, utf8Length } from '@/lib/leaderboard/textBytes'
import { ConnectButton } from '@/components/wallet/ConnectButton'
import { LiveDot } from '@/components/ui/LiveDot'
import { messageBoxStyle, inputStyle } from '@/components/modals/StreamUI'
import { MONO, PINK, BG, BG2, TEXT, TEXT2, MUTED, BORDER, AMBER, DANGER } from '@/lib/design-tokens'

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/
const label: React.CSSProperties = { fontFamily: MONO, fontSize: 11.5, color: MUTED, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 6 }
const ghost: React.CSSProperties = { background: 'transparent', color: PINK, border: `1px solid ${PINK}88`, borderRadius: 8, padding: '0 12px', height: 32, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }

interface NotifyState { email: string | null; verified: boolean }

function Tooltip({ reason, children }: { reason: string | null; children: React.ReactNode }) {
  const [visible, setVisible] = useState(false)
  return (
    <div style={{ position: 'relative' }} onMouseEnter={() => reason && setVisible(true)} onMouseLeave={() => setVisible(false)}>
      {children}
      {visible && reason && (
        <div style={{ position: 'absolute', bottom: 'calc(100% + 8px)', right: 0, background: BG2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '7px 12px', fontFamily: MONO, fontSize: 11, color: MUTED, whiteSpace: 'nowrap', pointerEvents: 'none', boxShadow: '0 4px 16px rgba(0,0,0,0.4)', zIndex: 10 }}>
          {reason}
        </div>
      )}
    </div>
  )
}

function RequestCard({ request, onChange }: { request: ApprovalRequest; onChange: () => void }) {
  const rejected = request.state === 'rejected'
  const color = rejected ? DANGER : AMBER
  return (
    <div style={{ border: `1px solid ${BORDER}`, borderRadius: 12, boxShadow: `inset 3px 0 0 ${color}`, padding: '14px 16px 14px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: TEXT, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
        {request.message}
        {request.name && <span style={{ color: TEXT2, fontWeight: 400 }}> - {request.name}</span>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: MUTED }}>
        <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', color, border: `1px solid ${color}66`, borderRadius: 99, padding: '1px 7px' }}>
          {rejected ? 'Not approved' : 'Waiting for approval'}
        </span>
        <span>{rejected && request.reviewedAt ? `Reviewed ${formatDistanceToNow(request.reviewedAt * 1000, { addSuffix: true })}` : `Sent ${formatDistanceToNow(request.requestedAt * 1000, { addSuffix: true })}`}</span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={onChange} style={ghost}>Change message</button>
      </div>
      {rejected && (
        <p style={{ margin: 0, fontSize: 13, color: TEXT2, lineHeight: 1.5 }}>
          {request.reason ? <>Moderator&apos;s reason: &ldquo;{request.reason}&rdquo;</> : 'The moderator did not give a reason.'}
        </p>
      )}
    </div>
  )
}

export function RequestToBuyModal({ board, requests, maxLen, maxNameLen, onClose }: {
  board: string
  requests: BuyRequests
  maxLen: number
  maxNameLen: number
  onClose: () => void
}) {
  const { activeAddress, privyReady } = useActiveWallet()
  const walletFetch = useWalletAuthFetch()
  const queryClient = useQueryClient()
  // The request being changed, 'new' for a fresh one, or null to show the wallet's requests.
  const [editing, setEditing] = useState<ApprovalRequest | 'new' | null>(null)
  const [message, setMessage] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [emailMe, setEmailMe] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const notifyQuery = useQuery({
    queryKey: ['notify-state', activeAddress?.toLowerCase()],
    enabled: !!activeAddress,
    staleTime: 60_000,
    queryFn: async (): Promise<NotifyState> => {
      const res = await fetch(`${MODERATION_API}/notify?wallet=${activeAddress}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    },
  })
  const notify = notifyQuery.data
  const showForm = editing !== null || (!requests.loading && requests.open.length === 0)
  const replacing = editing && editing !== 'new' ? editing : null

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const startEdit = (request: ApprovalRequest) => {
    setEditing(request); setMessage(request.message); setName(request.name); setError(null); setNotice(null)
  }

  const trimmedEmail = email.trim().toLowerCase()
  const emailInvalid = !!trimmedEmail && (trimmedEmail.length > 254 || !EMAIL_RE.test(trimmedEmail))
  const unchanged = !!replacing && message === replacing.message && name.trim() === replacing.name
  const disabledReason = busy ? 'Sending…'
    : !message.trim() ? 'Enter a message to continue'
    : unchanged ? 'Change the message to ask again'
    : emailInvalid ? 'Enter a valid email or leave it empty'
    : null

  const submit = async () => {
    if (!activeAddress || disabledReason) return
    setBusy(true); setError(null); setNotice(null)
    const author = name.trim()
    const replaces = replacing?.hash
    const wantsEmail = notify?.verified ? emailMe : !!trimmedEmail || !!notify?.email
    try {
      const timestamp = Math.floor(Date.now() / 1000)
      const hash = approvalHash(message, author)
      const response = await walletFetch('/api/moderation/requests', {
        method: 'POST',
        address: activeAddress,
        body: { board, message, name: author, requester: activeAddress, timestamp, notify: wantsEmail, ...(replaces ? { replaces } : {}) },
        message: () => approvalRequestMessage(board, hash, activeAddress, timestamp, replaces),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || 'Could not send the request. Try again.')
      if (result?.request?.state === 'rejected') setNotice('This exact message was already rejected. Change it to ask again.')

      // A new address is saved as the wallet's notification email and confirmed by link first.
      if (trimmedEmail && !notify?.verified) {
        try {
          const ts = Math.floor(Date.now() / 1000)
          const saved = await walletFetch(`${MODERATION_API}/notify`, {
            method: 'POST',
            address: activeAddress,
            body: { wallet: activeAddress, email: trimmedEmail, timestamp: ts },
            message: () => notifyEmailMessage(CANONICAL_CHAIN_ID, activeAddress, trimmedEmail, ts),
          })
          if (saved.status === 409) setNotice('Your request was sent, but that email is already used by another wallet.')
          else if (!saved.ok) setNotice('Your request was sent, but the email could not be saved. Add it in Settings.')
          else setNotice(`Request sent. Confirm ${trimmedEmail} from the link we emailed to get the decision.`)
          await queryClient.invalidateQueries({ queryKey: ['notify-state', activeAddress.toLowerCase()] })
        } catch (e) {
          if (!/user rejected|denied/i.test(e instanceof Error ? e.message : '')) setNotice('Your request was sent, but the email could not be saved. Add it in Settings.')
        }
      }
      await queryClient.invalidateQueries({ queryKey: requestsKey(board, activeAddress) })
      setEditing(null); setMessage(''); setName(''); setEmail('')
    } catch (e) {
      const text = e instanceof Error ? e.message : ''
      if (!/user rejected|denied/i.test(text)) setError(text || 'Could not send the request. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const emailField = !activeAddress || notifyQuery.isLoading ? null : notify?.verified ? (
    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 13, color: TEXT2, cursor: 'pointer', lineHeight: 1.45 }}>
      <input type="checkbox" checked={emailMe} onChange={e => setEmailMe(e.target.checked)} disabled={busy} style={{ marginTop: 2, accentColor: PINK }} />
      Email me at {notify.email} when a moderator approves or rejects it
    </label>
  ) : (
    <div>
      <div style={label}>Email (optional)</div>
      <input
        type="email"
        value={email}
        onChange={e => setEmail(e.target.value)}
        onBlur={() => setEmail(value => value.trim())}
        placeholder="you@example.com"
        style={{ ...inputStyle, ...(emailInvalid ? { borderColor: DANGER } : {}) }}
        disabled={busy}
      />
      <p style={{ margin: '6px 0 0', fontSize: 12, color: MUTED, lineHeight: 1.5 }}>
        {notify?.email
          ? `Confirm ${notify.email} from the link we sent to get an email when a moderator decides, or enter a different address.`
          : 'Get an email when a moderator approves or rejects your message. We send a link to confirm it first.'}
      </p>
    </div>
  )

  return (
    <div
      onClick={() => { if (!busy) onClose() }}
      style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(6,10,42,0.8)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, animation: 'fadeIn 180ms ease forwards' }}
    >
      <div
        role="dialog"
        aria-label="Request to Buy a Message"
        onClick={e => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 560, background: BG2, borderRadius: 16, border: `1px solid ${BORDER}`, boxShadow: '0 24px 80px rgba(0,0,0,0.5)', fontFamily: 'Manrope, system-ui, sans-serif', color: TEXT, overflow: 'hidden', animation: 'scaleIn 220ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
      >
        <div style={{ padding: '18px 22px', borderBottom: `1px solid ${BORDER}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: MONO, fontSize: 16, color: TEXT, fontWeight: 800, letterSpacing: 0.5, textTransform: 'uppercase' }}>
            <LiveDot size={9} />
            Request to Buy a Message
          </div>
          <button onClick={onClose} aria-label="Close" style={{ background: 'transparent', border: 'none', color: MUTED, fontSize: 22, cursor: 'pointer', lineHeight: 1, padding: 4, fontFamily: 'inherit' }}>×</button>
        </div>

        {!activeAddress ? (
          <div style={{ padding: '48px 22px', textAlign: 'center' }}>
            <p style={{ color: TEXT2, marginBottom: 22, fontSize: 15 }}>
              {privyReady ? 'This Markee approves messages before they are bought. Connect your wallet to send a request.' : 'Preparing your wallet connection...'}
            </p>
            <div style={{ display: 'flex', justifyContent: 'center' }}><ConnectButton /></div>
          </div>
        ) : requests.loading && editing === null ? (
          <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[1, 2].map(i => <div key={i} className="skeleton" style={{ height: 56, background: 'rgba(138,143,191,0.08)', borderRadius: 12 }} />)}
          </div>
        ) : showForm ? (
          <div style={{ padding: 22, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 18 }}>
            <p style={{ margin: 0, fontSize: 13.5, color: TEXT2, lineHeight: 1.55 }}>
              {replacing
                ? 'Change your message and send it again. It replaces the one you sent before.'
                : 'This Markee’s moderators approve each new message before it can be bought. Requesting is free, and you pay only after it is approved.'}
            </p>
            {requests.hidden && (
              <p role="status" style={{ margin: 0, fontSize: 13, color: AMBER, lineHeight: 1.5 }}>
                This wallet already has requests on this Markee. Log out and log back in with this wallet to see them and buy an approved message.
              </p>
            )}
            <div>
              <div style={{ ...label, display: 'flex', justifyContent: 'space-between' }}>
                <span>Set your message</span>
                <span style={{ letterSpacing: 0, textTransform: 'none' }}>{utf8Length(message)}/{maxLen} bytes</span>
              </div>
              <textarea
                autoFocus
                value={message}
                onChange={e => { setMessage(truncateUtf8(e.target.value, maxLen)); setError(null) }}
                placeholder={`Your message here... (${maxLen} bytes max)`}
                rows={3}
                style={{ ...messageBoxStyle, resize: 'vertical' }}
                disabled={busy}
              />
            </div>
            <div>
              <div style={label}>Your Name (optional)</div>
              <input
                type="text"
                value={name}
                onChange={e => setName(truncateUtf8(e.target.value, maxNameLen))}
                placeholder="tell the world who wrote this..."
                style={inputStyle}
                disabled={busy}
              />
            </div>
            {emailField}
            {error && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: DANGER, lineHeight: 1.5 }}>{error}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12 }}>
              {editing !== null && requests.open.length > 0 && (
                <button type="button" onClick={() => { setEditing(null); setError(null) }} disabled={busy} style={{ background: 'transparent', border: 'none', color: TEXT2, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Cancel</button>
              )}
              <Tooltip reason={disabledReason}>
                <button
                  type="button"
                  onClick={submit}
                  disabled={!!disabledReason}
                  style={{ background: PINK, color: BG, border: 'none', borderRadius: 10, padding: '14px 28px', fontFamily: 'inherit', fontWeight: 800, fontSize: 16, cursor: disabledReason ? 'not-allowed' : 'pointer', opacity: disabledReason ? 0.4 : 1, transition: 'opacity 140ms' }}
                >
                  {busy ? 'Sending…' : 'Request to Buy'}
                </button>
              </Tooltip>
            </div>
          </div>
        ) : (
          <div style={{ padding: 22, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {notice && <p role="status" style={{ margin: 0, fontSize: 13, color: TEXT2, lineHeight: 1.5 }}>{notice}</p>}
            {requests.open.map(request => <RequestCard key={request.hash} request={request} onChange={() => startEdit(request)} />)}
            <p style={{ margin: '4px 0 0', fontSize: 12.5, color: MUTED, lineHeight: 1.5 }}>
              {requests.open.some(request => request.state === 'requested')
                ? 'You can buy your message once a moderator approves it. You can close this and come back.'
                : 'Change your message to ask again.'}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
