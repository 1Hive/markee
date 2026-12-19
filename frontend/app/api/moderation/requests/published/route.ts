// POST /api/moderation/requests/published → a board's owner or moderator accepts text that was
// published without a request, so it becomes that Markee's approved text.

import { NextRequest, NextResponse } from 'next/server'
import { authorizeWallet } from '@/lib/auth/wallet-session'
import { approvalRouteDeps as deps } from '@/lib/moderation/approval-deps'
import { approvalHash, approvalPublishedMessage } from '@/lib/moderation/approval-message'
import { ADDRESS_PATTERN } from '@/lib/moderation/queue'
import { readLimitedJsonBody, RequestBodyTooLargeError } from '@/lib/sdk/gardens/body'

export const dynamic = 'force-dynamic'
const NO_CACHE = { 'Cache-Control': 'private, no-store' }
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_CACHE })

export async function POST(req: NextRequest) {
  try {
    const body = await readLimitedJsonBody(req, 2048) as Record<string, unknown>
    const { markee, hash, moderator, signature, timestamp } = body
    if (typeof markee !== 'string' || !ADDRESS_PATTERN.test(markee) || typeof moderator !== 'string' || !ADDRESS_PATTERN.test(moderator) ||
      typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/.test(hash)) {
      return json({ error: 'Invalid review' }, 400)
    }
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
      return json({ error: 'Invalid or expired request' }, 400)
    }
    const auth = await authorizeWallet(req, moderator, signature, () => approvalPublishedMessage(markee, hash, timestamp))
    if (!auth.ok) return json(auth.body, auth.status)

    // The text and its board come from the chain, never from the caller.
    const [published] = await deps.readPublished([markee.toLowerCase()])
    if (!published) return json({ error: 'This message could not be read' }, 503)
    const wallet = moderator.toLowerCase()
    const [[owners], [added]] = await Promise.all([deps.readBoardOwners([published.board]), deps.readBoardModerators([published.board])])
    if (!owners.includes(wallet) && !added.moderators.some(entry => entry.wallet === wallet)) return json({ error: 'Unauthorized' }, 403)
    const name = published.name ?? ''
    if (approvalHash(published.message, name) !== hash) return json({ error: 'The message changed. Refresh the queue and review it again.' }, 409)

    await deps.approvePublished({ board: published.board, markee, message: published.message, name })
    await deps.settleQueueItem(markee).catch(error => console.error('[moderation/requests/published] queue item not settled:', error))
    return json({ approved: true })
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return json({ error: 'Request body is too large.' }, 413)
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request.' }, 400)
    console.error('[moderation/requests/published] POST error:', error)
    return json({ error: 'Could not approve the message' }, 503)
  }
}
