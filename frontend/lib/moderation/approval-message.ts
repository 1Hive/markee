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
}

// What anyone can learn about a wallet's requests. The text is only returned to that wallet.
export type ListedApprovalRequest = Omit<ApprovalRequest, 'message' | 'name'> & { message?: string; name?: string }

export const APPROVAL_CHAIN_ID = 8453
export const REQUEST_TTL_SECONDS = 30 * 86_400
export const APPROVED_TTL_DAYS = 30
export const APPROVED_TTL_SECONDS = APPROVED_TTL_DAYS * 86_400
export const REJECTED_TTL_SECONDS = 7 * 86_400
export const MAX_OPEN_REQUESTS = 3
export const MAX_REQUEST_BYTES = 4096

/** An approval covers one exact message and display name, published on one board by the wallet that asked. */
export function approvalHash(message: string, name: string): string {
  return keccak256(stringToHex(JSON.stringify([message, name])))
}

export function approvalModeMessage(board: string, required: boolean, timestamp: number): string {
  return `markee-moderation:approval-mode:v1:${JSON.stringify([APPROVAL_CHAIN_ID, board.toLowerCase(), required, timestamp])}`
}

export function approvalRequestMessage(board: string, hash: string, requester: string, timestamp: number): string {
  return `markee-moderation:approval-request:v1:${JSON.stringify([APPROVAL_CHAIN_ID, board.toLowerCase(), hash, requester.toLowerCase(), timestamp])}`
}

export function approvalReviewMessage(board: string, requester: string, hash: string, action: ApprovalReviewAction, timestamp: number): string {
  return `markee-moderation:approval-review:v1:${JSON.stringify([APPROVAL_CHAIN_ID, board.toLowerCase(), requester.toLowerCase(), hash, action, timestamp])}`
}

export function approvalPublishedMessage(markee: string, hash: string, timestamp: number): string {
  return `markee-moderation:approval-published:v1:${JSON.stringify([APPROVAL_CHAIN_ID, markee.toLowerCase(), hash, timestamp])}`
}
