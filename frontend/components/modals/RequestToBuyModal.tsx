'use client'

// "Request a message": what a buyer sees on a board whose owner requires a moderator's approval,
// until their message is approved. A wallet has one request per board: the form sends it, then the
// request shows as a card with its status, which the buyer can edit while it waits or after a
// rejection. The parent buy modal takes over, with the approved text locked, once it is approved.

import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import { Pencil } from 'lucide-react'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import type { BuyRequests } from '@/hooks/useBuyRequests'
import { approvalHash, type ApprovalRequest } from '@/lib/moderation/approval-message'
import { rememberRequestText } from '@/lib/moderation/request-text-store'
import { ApprovalChip, useSubmitApprovalRequest } from '@/components/modals/ApprovalUI'
import { notifyEmailMessage } from '@/lib/moderation/queue'
import { MODERATION_API } from '@/lib/moderation/config'
import { CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { truncateUtf8, utf8Length } from '@/lib/leaderboard/textBytes'
import { ConnectButton } from '@/components/wallet/ConnectButton'
import { LiveDot } from '@/components/ui/LiveDot'
import { messageBoxStyle, inputStyle, InfoTip } from '@/components/modals/StreamUI'
import { MONO, PINK, BG, BG2, TEXT, TEXT2, MUTED, BORDER, DANGER } from '@/lib/design-tokens'

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/
const label: React.CSSProperties = { fontFamily: MONO, fontSize: 11.5, color: MUTED, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 6 }
const ghost: React.CSSProperties = { background: 'transparent', color: PINK, border: `1px solid ${PINK}88`, borderRadius: 8, padding: '0 12px', height: 32, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 6 }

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
  const at = rejected && request.reviewedAt ? request.reviewedAt : request.requestedAt
  return (
    <div style={{ border: `1px solid ${BORDER}`, borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: TEXT, lineHeight: 1.45, overflowWrap: 'anywhere' }}>
        {request.message}
        {request.name && <span style={{ color: TEXT2, fontWeight: 400 }}> - {request.name}</span>}
      </div>
      {rejected && request.reason && (
        <p style={{ margin: 0, fontSize: 13, color: DANGER, lineHeight: 1.5, overflowWrap: 'anywhere' }}>&ldquo;{request.reason}&rdquo;</p>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, color: MUTED }}>
        <ApprovalChip state={request.state} />
        <span>{formatDistanceToNow(at * 1000, { addSuffix: true })}</span>
        <span style={{ flex: 1 }} />
        {rejected
          ? <button type="button" onClick={onChange} style={{ ...ghost, background: PINK, color: BG, border: `1px solid ${PINK}` }}>New message</button>
          : <button type="button" onClick={onChange} style={ghost}><Pencil size={12} /> Edit</button>}
      </div>
    </div>
  )
}

export function RequestToBuyModal({ board, requests, maxLen, maxNameLen, onClose, priceToWin }: {
  board: string
  requests: BuyRequests
  maxLen: number
  maxNameLen: number
  onClose: () => void
  // What it costs today to take the top spot, e.g. "0.012 ETH", shown so the buyer knows before asking.
  priceToWin?: string | null
}) {
  const { activeAddress, privyReady } = useActiveWallet()
  const walletFetch = useWalletAuthFetch()
  const queryClient = useQueryClient()
  const submitRequest = useSubmitApprovalRequest(board)
  const messageRef = useRef<HTMLTextAreaElement>(null)
  const [nudge, setNudge] = useState(false)
  const [revealing, setRevealing] = useState(false)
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
  // A request this browser can't read the text of, whose hash the typed text matches: it's theirs.
  const typedIsListed = !!requests.listed && requests.hidden && !!message.trim() && approvalHash(message, name.trim()) === requests.listed.hash
  const emptyMessage = !message.trim()
  const disabledReason = busy ? 'Sending…'
    : emptyMessage ? 'Enter a message to continue'
    : unchanged ? 'Change the message to ask again'
    : emailInvalid ? 'Enter a valid email or leave it empty'
    : null

  const submit = async () => {
    if (!activeAddress || disabledReason) return
    setBusy(true); setError(null); setNotice(null)
    const author = name.trim()
    const replaces = replacing?.hash ?? requests.listed?.hash
    const wantsEmail = notify?.verified ? emailMe : !!trimmedEmail || !!notify?.email
    try {
      const request = await submitRequest({ message, name: author, notify: wantsEmail, ...(replaces ? { replaces } : {}) })
      if (request?.state === 'rejected') setNotice('This exact message was already rejected.')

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
      setEditing(null); setMessage(''); setName(''); setEmail('')
    } catch (e) {
      const text = e instanceof Error ? e.message : ''
      if (!/user rejected|denied/i.test(text)) setError(text || 'Could not send the request. Try again.')
    } finally {
      setBusy(false)
    }
  }

  // The typed text is the wallet's request: remember it here so its status and Buy show.
  const claimTyped = () => { rememberRequestText(message, name.trim()); requests.refetch(); setEditing(null) }
  const reveal = async () => { setRevealing(true); try { await requests.reveal() } finally { setRevealing(false) } }
  const onMainClick = () => {
    if (typedIsListed) return claimTyped()
    if (emptyMessage) { messageRef.current?.focus(); setNudge(true); window.setTimeout(() => setNudge(false), 900); return }
    void submit()
  }

  const emailField = !activeAddress || notifyQuery.isLoading ? null : notify?.verified ? (
    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: TEXT2, cursor: 'pointer', lineHeight: 1.45 }}>
      <input type="checkbox" checked={emailMe} onChange={e => setEmailMe(e.target.checked)} disabled={busy} style={{ accentColor: PINK }} />
      Email {notify.email} the decision
      <a href="/account?section=settings" style={{ color: MUTED, fontSize: 12, textDecoration: 'underline' }}>change</a>
    </label>
  ) : (
    <div>
      <div style={{ ...label, display: 'flex', alignItems: 'center' }}>Email (optional)<InfoTip align="left">We email you when a moderator decides, after you confirm the address from a link.</InfoTip></div>
      <input
        type="email"
        value={email}
        onChange={e => setEmail(e.target.value)}
        onBlur={() => setEmail(value => value.trim())}
        placeholder="you@example.com"
        style={{ ...inputStyle, ...(emailInvalid ? { borderColor: DANGER } : {}) }}
        disabled={busy}
      />
      {notify?.email && (
        <p style={{ margin: '6px 0 0', fontSize: 12, color: MUTED, lineHeight: 1.5 }}>Confirm {notify.email} from the link we sent, or enter another.</p>
      )}
    </div>
  )

  return (
    <div
      onClick={() => { if (!busy) onClose() }}
      style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(6,10,42,0.8)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, animation: 'fadeIn 180ms ease forwards' }}
    >
      <div
        role="dialog"
        aria-label="Request a message"
        onClick={e => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 560, background: BG2, borderRadius: 16, border: `1px solid ${BORDER}`, boxShadow: '0 24px 80px rgba(0,0,0,0.5)', fontFamily: 'Manrope, system-ui, sans-serif', color: TEXT, overflow: 'hidden', animation: 'scaleIn 220ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
      >
        <div style={{ padding: '18px 22px', borderBottom: `1px solid ${BORDER}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: MONO, fontSize: 16, color: TEXT, fontWeight: 800, letterSpacing: 0.5, textTransform: 'uppercase' }}>
            <LiveDot size={9} />
            Request a message
            <InfoTip align="left" side="bottom">This Markee&apos;s moderators approve each message before it can be bought. Requesting is free; you pay only once it&apos;s approved.</InfoTip>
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
            {requests.hidden && requests.listed && editing === null && (
              // A request from another browser: its state is public, its text is shown after a signature.
              <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 10, border: `1px solid ${BORDER}`, borderRadius: 12, padding: '10px 14px' }}>
                <ApprovalChip state={requests.listed.state} />
                <span style={{ fontSize: 12, color: MUTED }}>{formatDistanceToNow(requests.listed.requestedAt * 1000, { addSuffix: true })}</span>
                <span style={{ flex: 1 }} />
                <button type="button" onClick={() => void reveal()} disabled={revealing} style={{ ...ghost, opacity: revealing ? 0.5 : 1 }}>
                  {revealing ? 'Signing…' : 'Show my message'}
                </button>
                <InfoTip align="right">Sign with your wallet to see the message you sent. It costs nothing. Or type it again below.</InfoTip>
              </div>
            )}
            <div>
              <div style={{ ...label, display: 'flex', justifyContent: 'space-between' }}>
                <span>Set your message</span>
                <span style={{ letterSpacing: 0, textTransform: 'none' }}>{utf8Length(message)}/{maxLen} bytes</span>
              </div>
              <textarea
                ref={messageRef}
                autoFocus
                value={message}
                onChange={e => { setMessage(truncateUtf8(e.target.value, maxLen)); setError(null) }}
                placeholder="Your message here..."
                rows={3}
                style={{ ...messageBoxStyle, resize: 'vertical', transition: 'box-shadow 200ms', ...(nudge ? { boxShadow: `0 0 0 3px ${PINK}55` } : {}) }}
                disabled={busy}
              />
            </div>
            <div>
              <div style={{ ...label, display: 'flex', alignItems: 'center' }}>Your Name (optional)<InfoTip align="left">Approved together with your message, and shown with it.</InfoTip></div>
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
              {priceToWin && (
                <span style={{ flex: 1, fontFamily: MONO, fontSize: 12.5, color: MUTED, display: 'inline-flex', alignItems: 'center' }}>
                  {priceToWin} to win
                  <InfoTip align="left">What it takes to lead this Markee today. You choose the amount once your message is approved.</InfoTip>
                </span>
              )}
              {editing !== null && requests.open.length > 0 && (
                <button type="button" onClick={() => { setEditing(null); setError(null) }} disabled={busy} style={{ background: 'transparent', border: 'none', color: TEXT2, fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Cancel</button>
              )}
              <Tooltip reason={typedIsListed ? null : disabledReason}>
                <button
                  type="button"
                  onClick={onMainClick}
                  // An empty message leaves the button clickable, to point at the field.
                  disabled={!typedIsListed && !!disabledReason && !emptyMessage}
                  style={{ background: PINK, color: BG, border: 'none', borderRadius: 10, padding: '14px 28px', fontFamily: 'inherit', fontWeight: 800, fontSize: 16, cursor: !typedIsListed && disabledReason && !emptyMessage ? 'not-allowed' : 'pointer', opacity: !typedIsListed && disabledReason ? 0.4 : 1, transition: 'opacity 140ms' }}
                >
                  {busy ? 'Sending…' : typedIsListed ? (requests.listed?.state === 'approved' ? 'Buy' : 'Show status') : 'Request approval'}
                </button>
              </Tooltip>
            </div>
          </div>
        ) : (
          <div style={{ padding: 22, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {notice && <p role="status" style={{ margin: 0, fontSize: 13, color: TEXT2, lineHeight: 1.5 }}>{notice}</p>}
            {requests.open.map(request => <RequestCard key={request.hash} request={request} onChange={() => startEdit(request)} />)}
          </div>
        )}
      </div>
    </div>
  )
}
