/**
 * Moderation API Route
 *
 * GET  /api/moderation          → Flagged markee keys:
 *                                    flagged     -- board flags, set by a board's owner or the
 *                                                   moderators they added. Every site showing the
 *                                                   board hides these (embeds read this field).
 *                                    siteFlagged -- markee.xyz-only flags, set by global admins.
 * POST /api/moderation          → Flag, unflag, or approve markees. Applies in every scope the
 *                                  moderator holds for each markee (see authorizedScopes).
 *                                  Every action requires a wallet signature, including approval.
 *                                  The site approves through /api/moderation/false-positive,
 *                                  which binds the approval to the reviewed text and accepts a
 *                                  Privy session.
 *
 * Markee keys use the format: `{chainId}:{lowercase markeeId}` to support multi-chain.
 *
 * Storage: Vercel KV (Upstash Redis). Flags live in one Set per scope for O(1) lookups; review state
 * for the /account queue lives per markee (see lib/moderation/scan.ts).
 */

import { NextRequest, NextResponse } from 'next/server'
import { moderationWriteDeps } from '@/lib/moderation/write-deps'
import { authorizeWallet } from '@/lib/auth/wallet-session'
import { softRecords, autoEnabled } from '@/lib/moderation/automatic'
import { approvalBoards, unapprovedKeys } from '@/lib/moderation/approval'
import { randomUUID } from 'node:crypto'
import { ADDRESS_PATTERN, MAX_REVIEW_BATCH, reviewItem, reviewMessage, type ModerationAction, type ModerationItem, type ScopeReview } from '@/lib/moderation/queue'
import { clientIp } from '@/lib/rate-limit'
import {
  FLAGGED_KEYS, flagKey, flagKeyVariants, itemKey, pendingKey, readAllFlagged,
} from '@/lib/moderation/server'

// @vercel/kv leaves fetch caching to Next, which would otherwise store (and can replay) KV reads.
export const dynamic = 'force-dynamic'

const ACTIONS: readonly ModerationAction[] = ['flag', 'unflag', 'approve']
const APPROVE_RATE_MAX = 60

// Public flag reads are consumed by third-party embeds; browser credentials are never used.
// CORS is not authorization: every mutation verifies a signed, timestamped wallet action
// and server-derived moderator permissions. Keep those checks when adding POST actions.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS })
}

// ── GET: list all flagged keys ───────────────────────────────────────

export async function GET() {
  try {
    const { board, site } = await readAllFlagged()
    // Sites that read text straight from the contract hide whatever this list names, so it also
    // carries Markees whose published text was not approved on a board that requires approval.
    // `approvalActive`: some board requires approval, so markee.xyz asks for per-message verdicts (which carry
    // the approved text) even when automatic moderation is off.
    const [soft, unapproved, gated] = await Promise.all([softRecords(), unapprovedKeys(), approvalBoards()])
    return NextResponse.json({ flagged: [...new Set([...board, ...soft.map(r => flagKey(r.markee)), ...unapproved])], manualFlagged: board, siteFlagged: site, autoModerationEnabled: autoEnabled(), approvalActive: gated.size > 0 }, { headers: CORS })
  } catch (error) {
    console.error('[moderation] GET error:', error)
    // Never turn a storage outage into an apparently unmoderated board.
    return NextResponse.json({ error: 'Moderation is temporarily unavailable.' }, { status: 503, headers: CORS })
  }
}

// ── POST: flag, unflag, or approve ───────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { markeeId, markeeIds, chainId, action, adminAddress, signature, timestamp } = body as {
      markeeId?: string
      markeeIds?: string[]
      chainId: number | string
      action: ModerationAction
      adminAddress: string
      signature: `0x${string}`
      timestamp: number
    }
    const ids = markeeIds ?? (markeeId ? [markeeId] : [])

    if (ids.length === 0 || !chainId || !action || !adminAddress || !signature || !timestamp) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400, headers: CORS })
    }
    if (!ACTIONS.includes(action)) {
      return NextResponse.json({ error: 'Invalid action. Use "flag", "unflag" or "approve".' }, { status: 400, headers: CORS })
    }
    if (ids.length > MAX_REVIEW_BATCH || ids.some(id => !ADDRESS_PATTERN.test(id))) {
      return NextResponse.json({ error: 'Invalid markee ids' }, { status: 400, headers: CORS })
    }
    if (!ADDRESS_PATTERN.test(adminAddress)) {
      return NextResponse.json({ error: 'Invalid admin address' }, { status: 400, headers: CORS })
    }

    // Reject signatures older than 5 minutes
    const now = Math.floor(Date.now() / 1000)
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > 300) {
      return NextResponse.json({ error: 'Signature expired' }, { status: 401, headers: CORS })
    }

    const message = reviewMessage(action, chainId, ids, timestamp)
    const auth = await authorizeWallet(req, adminAddress, signature, () => message, { allowSession: false })
    if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status, headers: CORS })
    if (action === 'approve' && !await moderationWriteDeps.underRateLimit('moderation:approve', clientIp(req), APPROVE_RATE_MAX, 60)) {
      return NextResponse.json({ error: 'Rate limited' }, { status: 429, headers: { ...CORS, 'Retry-After': '60' } })
    }

    const { scopes, boardMap } = await moderationWriteDeps.authorizedScopes(adminAddress, ids)
    if (ids.some(id => !scopes.has(id.toLowerCase()))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403, headers: CORS })
    }

    const items = await moderationWriteDeps.readItems(ids)
    const reviewedAt = Math.floor(Date.now() / 1000)
    const pipeline = moderationWriteDeps.pipeline()
    let hasWrites = action !== 'approve'
    ids.forEach((id, i) => {
      // Approve only settles scopes where the message is still pending: never a flag, never a stub.
      const held = action === 'approve'
        ? scopes.get(id.toLowerCase())!.filter(scope => items[i]?.reviews[scope].status === 'pending')
        : scopes.get(id.toLowerCase())!
      if (action === 'approve' && held.length === 0) return
      hasWrites = true
      if (action !== 'approve') held.forEach(scope => {
        if (action === 'flag') pipeline.sadd(FLAGGED_KEYS[scope], flagKey(id))
        else pipeline.srem(FLAGGED_KEYS[scope], ...flagKeyVariants(id))
      })

      let item = items[i]
      // When a moderator flags a markee that has never been scanned, create a stub item so the
      // flag appears in the queue immediately rather than waiting for the next cron run.
      if (!item && action === 'flag') {
        const board = boardMap.get(id.toLowerCase())
        if (board) {
          const pending = (): ScopeReview => ({ status: 'pending', reviewedBy: null, reviewedAt: null })
          const flagged = (): ScopeReview => ({ status: 'flagged', reviewedBy: adminAddress, reviewedAt })
          item = {
            markee: id.toLowerCase(),
            board,
            kind: 'created',
            message: '',
            name: '',
            author: '',
            previousMessage: null,
            blockNumber: '0',
            at: reviewedAt,
            reviews: {
              board: held.includes('board') ? flagged() : pending(),
              site: held.includes('site') ? flagged() : pending(),
            },
          } satisfies ModerationItem
        }
      }
      if (item) {
        pipeline.set(itemKey(id), reviewItem(item, action, adminAddress, reviewedAt, held))
        // Flagged items surface via FLAGGED_KEYS (already written above), not the pending sorted set.
        // Stub items (first flag, never scanned) were never in pending, so nothing to remove.
        if (items[i]) held.forEach(scope => pipeline.zrem(pendingKey(scope, item!.board), item!.markee))
      }
    })
    // Board flags are consumed by SDK snapshots. Move reads to a fresh cache namespace
    // in the same write batch so integrations do not wait for the stale snapshot TTL.
    if (action !== 'approve') pipeline.set('sdk:snapshots:generation', randomUUID())
    // Repeated approval of an already settled/flagged item is a successful no-op.
    // Upstash rejects an empty pipeline rather than returning an empty result.
    if (hasWrites) await pipeline.exec()

    const { board, site } = await moderationWriteDeps.readAllFlagged()
    return NextResponse.json({
      success: true,
      action,
      keys: ids.map(flagKey),
      flagged: board,
      siteFlagged: site,
    }, { headers: CORS })
  } catch (error) {
    console.error('[moderation] POST error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS })
  }
}
