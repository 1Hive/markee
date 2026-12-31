'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import { useActiveWallet } from '@/hooks/useActiveWallet'
import { boardApprovalKey, fetchBoardApproval, useBoardApproval } from '@/hooks/useBoardApproval'
import { useWalletAuthFetch } from '@/hooks/useWalletAuthFetch'
import { useWalletReadAccess } from '@/hooks/useWalletReadAccess'
import { rememberRequestText, withRememberedText } from '@/lib/moderation/request-text-store'
import { approvalHash, approvalRequestMessage, hasRequestText, type ApprovalRequest, type ListedApprovalRequest } from '@/lib/moderation/approval-message'
import { AMBER, BORDER, DANGER, GREEN, MUTED, PINK, TEXT, TEXT2 } from '@/lib/design-tokens'

export interface ApprovalGateOptions {
  board?: string
  // The Markee being edited, absent when the message is new.
  markee?: string
  // Edits keep the Markee's stored name as it is; new messages publish the trimmed name.
  exactName?: boolean
  // The modal's own main button sends the request (see `step`), so the panel shows status only.
  ownButton?: boolean
  onUse?: (message: string, name: string) => void
}

export const requestsKey = (board: string | undefined, wallet: string | undefined) => ['approval-requests', board?.toLowerCase(), wallet?.toLowerCase()]

// The server returns each request's text only to the wallet that asked (its session or read proof); text
// this browser already knows is filled in by hash.
export async function fetchRequests(board: string, wallet: string, headers: Record<string, string>): Promise<ListedApprovalRequest[]> {
  const res = await fetch(`/api/moderation/requests?requester=${wallet}&board=${board}`, { cache: 'no-store', headers })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return withRememberedText((await res.json()).requests ?? [])
}

const small: React.CSSProperties = { fontSize: 12, margin: 0, lineHeight: 1.5 }
const action: React.CSSProperties = { background: 'transparent', color: PINK, border: `1px solid ${PINK}88`, borderRadius: 6, padding: '4px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }

/**
 * Pre-approval for one message draft. Inactive unless the board's owner switched approval on: then
 * the draft can be paid for only once a moderator approved that exact message and name.
 */
export function useApprovalGate(message: string, name: string, enabled: boolean, options: ApprovalGateOptions | undefined) {
  const board = options?.board
  const active = enabled && !!board
  const { activeAddress } = useActiveWallet()
  const walletFetch = useWalletAuthFetch()
  const { headersFor } = useWalletReadAccess()
  const queryClient = useQueryClient()
  const { requireApproval } = useBoardApproval(board, active)
  const publishedName = options?.exactName ? name : name.trim()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const requestsQuery = useQuery({
    queryKey: requestsKey(board, activeAddress),
    enabled: active && requireApproval && !!activeAddress,
    queryFn: async () => fetchRequests(board!, activeAddress!, await headersFor(activeAddress!)),
    refetchInterval: query => (query.state.data?.some(request => request.state === 'requested') ? 30_000 : false),
  })
  const requests = requestsQuery.data ?? []
  const usable = (request: ApprovalRequest) => !options?.exactName || request.name === name
  const current = message.trim() ? requests.find(request => request.hash === approvalHash(message, publishedName)) : undefined

  // `rawName` is the name as the caller read it when it checked `text`, so a later edit can't change the hash.
  const allows = useCallback(async (text: string, rawName: string = name): Promise<boolean> => {
    if (!active) return true
    let required: boolean
    try {
      required = (await queryClient.fetchQuery({ queryKey: boardApprovalKey(board), queryFn: () => fetchBoardApproval(board!), staleTime: 60_000 })).requireApproval
    } catch {
      setNotice('Could not check whether this Markee needs approval. Try again.')
      return false
    }
    if (!required) return true
    if (!activeAddress) { setNotice('Connect your wallet to request approval.'); return false }
    try {
      const fresh = await queryClient.fetchQuery({ queryKey: requestsKey(board, activeAddress), queryFn: async () => fetchRequests(board!, activeAddress, await headersFor(activeAddress)), staleTime: 0 })
      const hash = approvalHash(text, options?.exactName ? rawName : rawName.trim())
      if (fresh.some(request => request.hash === hash && request.state === 'approved')) { setNotice(null); return true }
      setNotice('This message needs a moderator’s approval before you can pay for it.')
    } catch {
      setNotice('Could not check your approval. Try again.')
    }
    return false
  }, [active, board, activeAddress, name, options?.exactName, queryClient, headersFor])

  const submit = async () => {
    if (!board || !activeAddress || busy || !message.trim()) return
    setBusy(true)
    setNotice(null)
    try {
      const timestamp = Math.floor(Date.now() / 1000)
      const hash = approvalHash(message, publishedName)
      const response = await walletFetch('/api/moderation/requests', {
        method: 'POST',
        address: activeAddress,
        body: { board, message, name: publishedName, requester: activeAddress, ...(options?.markee ? { markee: options.markee } : {}), timestamp },
        message: () => approvalRequestMessage(board, hash, activeAddress, timestamp),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || 'Could not send the request. Try again.')
      rememberRequestText(message, publishedName)
      await queryClient.invalidateQueries({ queryKey: requestsKey(board, activeAddress) })
    } catch (e) {
      const text = e instanceof Error ? e.message : ''
      if (!/user rejected|denied/i.test(text)) setNotice(text || 'Could not send the request. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const others = requests.filter(hasRequestText).filter(request => request !== current && request.state !== 'rejected' && !request.publishedAt && usable(request))
  // The compose area of a buy modal scrolls on short screens, so a refusal brings the panel into view.
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => { if (notice) panel.current?.scrollIntoView({ block: 'nearest' }) }, [notice])
  const canRequest = !!activeAddress && !!message.trim() && !current
  const status: { text: string; color: string } =
    notice ? { text: notice, color: DANGER }
    : !activeAddress ? { text: 'This Markee reviews messages before purchase. Connect your wallet to request approval.', color: TEXT2 }
    : current?.state === 'approved' ? { text: `Approved. You can pay for this message for the next ${formatDistanceToNow(current.expiresAt * 1000)}.`, color: GREEN }
    : current?.state === 'requested' ? { text: 'Waiting for a moderator. You can close this and come back.', color: TEXT2 }
    : current?.state === 'rejected' ? { text: current.reason ? `Not approved: “${current.reason}” Edit it to ask again.` : 'A moderator did not approve this message. Edit it to ask again.', color: DANGER }
    : { text: 'This Markee reviews messages before purchase. Requesting is free.', color: TEXT }
  const ui = !active || !requireApproval ? null : (
    <div ref={panel} style={{ marginTop: 6, padding: '7px 10px', border: `1px solid ${AMBER}55`, borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <p role={notice ? 'alert' : 'status'} style={{ ...small, color: status.color }}>{status.text}</p>
        {canRequest && !options?.ownButton && <button type="button" onClick={submit} disabled={busy} style={{ ...action, flexShrink: 0, opacity: busy ? 0.6 : 1 }}>{busy ? 'Sending…' : 'Request approval'}</button>}
      </div>
      {others.map(request => (
        <div key={request.hash} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 6, borderTop: `1px solid ${BORDER}` }}>
          <span style={{ ...small, color: TEXT2, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <span style={{ color: request.state === 'approved' ? GREEN : MUTED }}>{request.state === 'approved' ? 'Approved' : 'Waiting'}</span>{' '}
            &ldquo;{request.message}&rdquo;
          </span>
          {request.state === 'approved' && options?.onUse && (
            <button type="button" onClick={() => { setNotice(null); options.onUse!(request.message, request.name) }} style={{ ...action, flexShrink: 0 }}>Use this message</button>
          )}
        </div>
      ))}
    </div>
  )

  // What a modal's main button does while this draft still needs approval, or null when it can pay.
  const pending = active && requireApproval && !!activeAddress && current?.state !== 'approved'
  const step = !pending ? null : {
    label: busy ? 'Sending…' : current?.state === 'requested' ? 'Waiting for approval' : current?.state === 'rejected' ? 'Not approved' : 'Request approval',
    disabled: busy || !!current || !message.trim(),
    run: submit,
  }
  return { allows, ui, step, required: active && requireApproval, approved: current?.state === 'approved' }
}
