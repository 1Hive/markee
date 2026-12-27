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

/** A wallet's requests for new messages: the newest approved one to buy, the undecided or rejected ones, and whether any came without text. */
export function newMessageRequests(listed: ListedApprovalRequest[]): { approved: ApprovalRequest | null; open: ApprovalRequest[]; hidden: boolean } {
  const unpublished = listed.filter(request => !request.markee && !request.publishedAt)
  const readable = unpublished.filter(hasRequestText)
  return {
    approved: readable.filter(request => request.state === 'approved').sort((a, b) => (b.reviewedAt ?? 0) - (a.reviewedAt ?? 0))[0] ?? null,
    open: readable.filter(request => request.state !== 'approved').sort((a, b) => b.requestedAt - a.requestedAt),
    hidden: readable.length < unpublished.length,
  }
}

export const APPROVAL_CHAIN_ID = 8453
export const REQUEST_TTL_SECONDS = 30 * 86_400
export const APPROVED_TTL_DAYS = 30
export const APPROVED_TTL_SECONDS = APPROVED_TTL_DAYS * 86_400
export const REJECTED_TTL_SECONDS = 7 * 86_400
export const MAX_OPEN_REQUESTS = 3
export const MAX_REQUEST_BYTES = 4096
export const MAX_REASON_BYTES = 280
export const HASH_PATTERN = /^0x[0-9a-f]{64}$/

/** An approval covers one exact message and display name, published on one board by the wallet that asked. */
export function approvalHash(message: string, name: string): string {
  return keccak256(stringToHex(JSON.stringify([message, name])))
}

export function approvalModeMessage(board: string, required: boolean, timestamp: number): string {
  return `markee-moderation:approval-mode:v1:${JSON.stringify([APPROVAL_CHAIN_ID, board.toLowerCase(), required, timestamp])}`
}

// `replaces` names the requester's own unreviewed or rejected request that this one takes the place of.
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
