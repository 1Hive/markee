// Pre-approval requests, for boards whose owner requires a moderator's approval before a message is paid for.
//
// GET  /api/moderation/requests?requester=0x...&board=0x...  → the wallet's requests (board optional). The message
//      name and rejection reason are returned only to a session of that wallet; anyone else gets hashes and states.
// POST /api/moderation/requests                              → submit { board, message, name, requester, markee?, replaces?, notify? }
//      `replaces` withdraws the wallet's own waiting or rejected request with that hash (signed as v2);
//      `notify` emails the decision to the wallet's verified notification email.

import { NextRequest, NextResponse } from 'next/server'
import { authorizeWallet } from '@/lib/auth/wallet-session'
import { approvalRouteDeps as deps } from '@/lib/moderation/approval-deps'
import { HASH_PATTERN, MAX_OPEN_REQUESTS, MAX_REQUEST_BYTES, approvalHash, approvalRequestMessage, type ListedApprovalRequest } from '@/lib/moderation/approval-message'
import { ADDRESS_PATTERN } from '@/lib/moderation/queue'
import { clientIp } from '@/lib/rate-limit'
import { readLimitedJsonBody, RequestBodyTooLargeError } from '@/lib/sdk/gardens/body'

export const dynamic = 'force-dynamic'
const NO_CACHE = { 'Cache-Control': 'private, no-store' }
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_CACHE })
const text = (value: unknown): value is string => typeof value === 'string' && Buffer.byteLength(value) <= MAX_REQUEST_BYTES

export async function GET(req: NextRequest) {
  const requester = req.nextUrl.searchParams.get('requester')
  const board = req.nextUrl.searchParams.get('board')
  if (!requester || !ADDRESS_PATTERN.test(requester) || (board && !ADDRESS_PATTERN.test(board))) {
    return json({ error: 'Missing or invalid requester or board' }, 400)
  }
  try {
    const [requests, wallets] = await Promise.all([deps.requestsBy(requester, board ?? undefined), deps.sessionWallets(req).catch(() => null)])
    if (wallets?.includes(requester.toLowerCase())) return json({ requests })
    return json({ requests: requests.map(({ message: _message, name: _name, reason: _reason, ...listed }): ListedApprovalRequest => listed) })
  } catch (error) {
    console.error('[moderation/requests] GET error:', error)
    return json({ error: 'Approval requests unavailable' }, 503)
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!await deps.underRateLimit('moderation:request', clientIp(req), 10, 60)) return json({ error: 'Rate limited' }, 429)
    const body = await readLimitedJsonBody(req, 16 * 1024) as Record<string, unknown>
    const { board, message, requester, markee, replaces, notify, signature, timestamp } = body
    const name = body.name ?? ''
    if (typeof board !== 'string' || !ADDRESS_PATTERN.test(board) || typeof requester !== 'string' || !ADDRESS_PATTERN.test(requester) ||
      !text(message) || !text(name) || !message.trim() || (markee !== undefined && (typeof markee !== 'string' || !ADDRESS_PATTERN.test(markee))) ||
      (replaces !== undefined && (typeof replaces !== 'string' || !HASH_PATTERN.test(replaces))) || (notify !== undefined && typeof notify !== 'boolean')) {
      return json({ error: 'Invalid approval request' }, 400)
    }
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
      return json({ error: 'Invalid or expired request' }, 400)
    }
    const hash = approvalHash(message, name)
    const auth = await authorizeWallet(req, requester, signature, () => approvalRequestMessage(board, hash, requester, timestamp, replaces))
    if (!auth.ok) return json(auth.body, auth.status)
    if (!await deps.requiresApproval(board)) return json({ error: 'This board does not require approval' }, 409)

    const verdict = deps.checkDraft(message, await deps.boardModerationPolicy(board), name)
    if (verdict.state === 'unavailable') return json({ error: 'Moderation check unavailable' }, 503)
    if (verdict.state === 'soft-flagged') return json({ error: verdict.reason ?? 'This message matched an automatic moderation rule.', reasonCodes: verdict.reasonCodes }, 422)

    const result = await deps.submitRequest({ board, message, name, requester, markee, replaces, notify: notify === true })
    if (result.status === 'busy') return json({ error: 'Another request from this wallet is being submitted. Try again shortly.' }, 409)
    if (result.status === 'too-many') return json({ error: `You already have ${MAX_OPEN_REQUESTS} requests waiting on this board.` }, 429)
    if (result.status === 'created') {
      try {
        await deps.sendNewItemNotifications({ [board.toLowerCase()]: 1 }, await deps.listModeratedBoards())
      } catch (error) {
        console.error('[moderation/requests] moderator notification failed:', error)
      }
    }
    return json({ request: result.request }, result.status === 'created' ? 201 : 200)
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: 'Request body is too large.' }, 413)
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request.' }, 400)
    console.error('[moderation/requests] POST error:', error)
    return json({ error: 'Could not submit the approval request' }, 503)
  }
}
