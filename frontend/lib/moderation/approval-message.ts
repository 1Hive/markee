import { keccak256, stringToHex } from 'viem'

export type ApprovalState = 'requested' | 'approved' | 'rejected'
export type ApprovalReviewAction = 'approve' | 'reject'

export interface ApprovalRequest {
  board: string
  hash: string
  message: string
  name: string
  requester: string
  // The Markee being edited, absent for a new message.
  markee?: string
  state: ApprovalState
  requestedAt: number
  reviewedBy: string | null
  reviewedAt: number | null
  expiresAt: number
  // Set once the moderation scan saw the approved text published by its requester.
  publishedAt?: number
  // The moderator's reason for a rejection, shown to the requester.
  reason?: string
  // The requester asked to be emailed the decision (sent only to their verified notification email).
  notify?: true
}

// What anyone can learn about a wallet's requests. The text is only returned to that wallet.
export type ListedApprovalRequest = Omit<ApprovalRequest, 'message' | 'name' | 'reason'> & { message?: string; name?: string; reason?: string }

export const hasRequestText = (request: ListedApprovalRequest): request is ApprovalRequest => typeof request.message === 'string' && typeof request.name === 'string'

/**
 * A wallet's request for a new message on one board. A wallet has one request per board at a time (a new one
 * replaces it), so this is the newest unpublished one: `approved` when a moderator approved it, otherwise in
 * `open` (waiting, or rejected with a reason). `listed` is that same request with or without its text, so its
 * state can be shown when this browser doesn't know the text (`hidden`).
 */
// Newest first. A rejection kept to block its text loses a tie to the request that replaced it.
export const byCurrentRequest = (a: ListedApprovalRequest, b: ListedApprovalRequest) =>
  b.requestedAt - a.requestedAt || Number(a.state === 'rejected') - Number(b.state === 'rejected')

export function newMessageRequests(listed: ListedApprovalRequest[]): { approved: ApprovalRequest | null; open: ApprovalRequest[]; hidden: boolean; listed: ListedApprovalRequest | null } {
  const current = listed.filter(request => !request.markee && !request.publishedAt).sort(byCurrentRequest)[0] ?? null
  const readable = current && hasRequestText(current) ? current : null
  return {
    approved: readable?.state === 'approved' ? readable : null,
    open: readable && readable.state !== 'approved' ? [readable] : [],
    hidden: !!current && !readable,
    listed: current,
  }
}

export const APPROVAL_CHAIN_ID = 8453
export const REQUEST_TTL_SECONDS = 30 * 86_400
export const APPROVED_TTL_DAYS = 30
export const APPROVED_TTL_SECONDS = APPROVED_TTL_DAYS * 86_400
export const REJECTED_TTL_SECONDS = 7 * 86_400
export const MAX_REQUEST_BYTES = 4096
export const MAX_REASON_BYTES = 280
export const HASH_PATTERN = /^0x[0-9a-f]{64}$/
// An approval this close to expiring shows when it expires.
export const EXPIRY_NOTICE_SECONDS = 3 * 86_400

// A signed read proof lets a wallet without a Privy session read its own request text (and a moderator the
// text of the requests it reviews). It only grants reads, so it lasts longer than a write signature.
export const READ_PROOF_MAX_AGE_SECONDS = 12 * 3600
export const READ_WALLET_HEADER = 'x-markee-read-wallet'
export const READ_ISSUED_HEADER = 'x-markee-read-issued'
export const READ_SIGNATURE_HEADER = 'x-markee-read-signature'
export function walletReadMessage(wallet: string, issuedAt: number): string {
  return `markee-moderation:read:v1:${JSON.stringify([APPROVAL_CHAIN_ID, wallet.toLowerCase(), issuedAt])}`
}

/** An approval covers one exact message and display name, published on one board by the wallet that asked. */
export function approvalHash(message: string, name: string): string {
  return keccak256(stringToHex(JSON.stringify([message, name])))
}

export function approvalModeMessage(board: string, required: boolean, timestamp: number): string {
  return `markee-moderation:approval-mode:v1:${JSON.stringify([APPROVAL_CHAIN_ID, board.toLowerCase(), required, timestamp])}`
}

// `replaces` names the requester's own request that this one takes the place of. Any new request replaces the
// wallet's current one on the board, so it is kept only for clients that sign it.
export function approvalRequestMessage(board: string, hash: string, requester: string, timestamp: number, replaces?: string): string {
  const fields = [APPROVAL_CHAIN_ID, board.toLowerCase(), hash, requester.toLowerCase(), timestamp]
  return replaces
    ? `markee-moderation:approval-request:v2:${JSON.stringify([...fields, replaces])}`
    : `markee-moderation:approval-request:v1:${JSON.stringify(fields)}`
}

// A rejection may carry the moderator's reason, which is then part of what they sign.
export function approvalReviewMessage(board: string, requester: string, hash: string, action: ApprovalReviewAction, timestamp: number, reason?: string): string {
  const fields = [APPROVAL_CHAIN_ID, board.toLowerCase(), requester.toLowerCase(), hash, action, timestamp]
  return reason
    ? `markee-moderation:approval-review:v2:${JSON.stringify([...fields, reason])}`
    : `markee-moderation:approval-review:v1:${JSON.stringify(fields)}`
}

export function approvalPublishedMessage(markee: string, hash: string, timestamp: number): string {
  return `markee-moderation:approval-published:v1:${JSON.stringify([APPROVAL_CHAIN_ID, markee.toLowerCase(), hash, timestamp])}`
}
