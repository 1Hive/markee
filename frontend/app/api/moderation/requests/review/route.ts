// POST /api/moderation/requests/review → a board's owner or moderator approves or rejects a pre-approval request.
// A rejection may carry a `reason` for the requester, signed with it (approvalReviewMessage v2).

import { NextRequest, NextResponse } from 'next/server'
import { authorizeWallet } from '@/lib/auth/wallet-session'
import { approvalRouteDeps as deps } from '@/lib/moderation/approval-deps'
import { HASH_PATTERN, MAX_REASON_BYTES, approvalReviewMessage } from '@/lib/moderation/approval-message'
import { ADDRESS_PATTERN } from '@/lib/moderation/queue'
import { readLimitedJsonBody, RequestBodyTooLargeError } from '@/lib/sdk/gardens/body'

export const dynamic = 'force-dynamic'
const NO_CACHE = { 'Cache-Control': 'private, no-store' }
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_CACHE })

export async function POST(req: NextRequest) {
  try {
    const body = await readLimitedJsonBody(req, 2048) as Record<string, unknown>
    const { board, requester, hash, action, moderator, signature, timestamp } = body
    const reason = typeof body.reason === 'string' ? body.reason.trim() : body.reason
    if (typeof board !== 'string' || !ADDRESS_PATTERN.test(board) || typeof moderator !== 'string' || !ADDRESS_PATTERN.test(moderator) ||
      typeof requester !== 'string' || !ADDRESS_PATTERN.test(requester) ||
      typeof hash !== 'string' || !HASH_PATTERN.test(hash) || (action !== 'approve' && action !== 'reject') ||
      (reason !== undefined && (typeof reason !== 'string' || Buffer.byteLength(reason) > MAX_REASON_BYTES || (reason && action !== 'reject')))) {
      return json({ error: 'Invalid review' }, 400)
    }
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
      return json({ error: 'Invalid or expired request' }, 400)
    }
    const auth = await authorizeWallet(req, moderator, signature, () => approvalReviewMessage(board, requester, hash, action, timestamp, reason || undefined))
    if (!auth.ok) return json(auth.body, auth.status)

    const wallet = moderator.toLowerCase()
    const [[owners], [added]] = await Promise.all([deps.readBoardOwners([board.toLowerCase()]), deps.readBoardModerators([board.toLowerCase()])])
    if (!owners.includes(wallet) && !added.moderators.some(entry => entry.wallet === wallet)) return json({ error: 'Unauthorized' }, 403)

    const request = await deps.reviewRequest({ board, requester, hash }, action, wallet, reason || undefined)
    if (request === 'busy') return json({ error: 'Another review of this request is in progress. Try again shortly.' }, 409)
    if (!request) return json({ error: 'This request no longer exists' }, 404)
    try {
      await deps.notifyApprovalDecision(request)
    } catch (error) {
      console.error('[moderation/requests] buyer notification failed:', error)
    }
    return json({ request })
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: 'Request body is too large.' }, 413)
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request.' }, 400)
    console.error('[moderation/requests/review] POST error:', error)
    return json({ error: 'Could not review the request' }, 503)
  }
}
