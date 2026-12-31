import { contentHash, automaticDeps } from '@/lib/moderation/automatic'
// GET /api/moderation/queue?moderator=0x...
//
// Moderation items for every board the moderator reviews: boards they own or were added to (board
// scope) and, for global admins, every board (site scope). Public, like the on-chain text and the
// flag lists it is built from, so the dashboard polls it without a wallet signature. Every action
// on it still needs one (POST /api/moderation). Pre-approval requests are drafts nobody has paid
// for, so their text, name and requester are returned only to the moderator itself (a Privy session
// or a signed read proof, see canReadAs); anyone else gets how many are waiting on which board.

import { NextRequest, NextResponse } from 'next/server'
import { queueDeps } from '@/lib/moderation/queue-deps'
import { ADDRESS_PATTERN, isBlankMessage, observeMessage, isFlaggedIn, isPendingIn, type ModerationItem, type ModerationScope, type QueueBoard, type QueueResponse } from '@/lib/moderation/queue'
import { PENDING_SITE_KEY, flagKey, isGlobalAdmin, markeeOfFlagKey, pendingKey } from '@/lib/moderation/server'

export const dynamic = 'force-dynamic'

const EMPTY: QueueResponse = { boards: [], items: [], flagged: [], requests: [] }

export async function GET(req: NextRequest) {
  const moderator = req.nextUrl.searchParams.get('moderator')?.toLowerCase()
  if (!moderator || !ADDRESS_PATTERN.test(moderator)) {
    return NextResponse.json({ error: 'Missing or invalid moderator address' }, { status: 400 })
  }

  try {
    const global = isGlobalAdmin(moderator)
    const boards: QueueBoard[] = (await queueDeps.listModeratedBoards()).flatMap(b => {
      const scopes: ModerationScope[] = []
      if (b.moderators.includes(moderator)) scopes.push('board')
      if (global) scopes.push('site')
      return scopes.length > 0 ? [{ address: b.address, name: b.name, platform: b.platform, scopes }] : []
    })
    if (boards.length === 0) return NextResponse.json(EMPTY, { headers: { 'Cache-Control': 'private, no-store' } })

    const scopesOf = new Map(boards.map(b => [b.address, b.scopes]))
    const boardScoped = boards.filter(b => b.scopes.includes('board'))
    const pipeline = queueDeps.pipeline()
    boardScoped.forEach(b => pipeline.zrange(pendingKey('board', b.address), 0, -1))
    if (global) pipeline.zrange(PENDING_SITE_KEY, 0, -1)
    const [pending, flags] = await Promise.all([pipeline.exec<string[][]>(), queueDeps.readAllFlagged()])

    // Flagged markees are only known by key, so read them all and keep the viewer's boards below.
    const flaggedMarkees = [...new Set([...flags.board, ...(global ? flags.site : [])])].map(markeeOfFlagKey)
    const soft = (await queueDeps.softRecords()).filter(r => r.state === 'soft-flagged' && scopesOf.has(r.board!))
    const softMap = new Map(soft.map(r => [r.markee, r]))
    const markees = [...new Set([...pending.flat(), ...flaggedMarkees, ...soft.map(r => r.markee)])]
    const stored = (await queueDeps.readItems(markees)).filter((it): it is ModerationItem => !!it && scopesOf.has(it.board))
    // Revalidate ordinary rows too: older scans could have admitted forged edit-log entries.
    const trusted = await automaticDeps.membership(stored)
    if (trusted.some(value => value === null)) throw new Error('Moderation membership unavailable')
    const verifiedStored = stored.filter((_, i) => trusted[i] === true)
    // Refresh pending/manual rows too, not only automatic flags. Read only queue candidates,
    // in bounded batches; never scan the whole board or return stale text on an RPC failure.
    const freshIds = [...new Set([...verifiedStored.map(it => it.markee), ...soft.map(r => r.markee)])]
    const fresh: Awaited<ReturnType<typeof automaticDeps.read>> = []
    for (let offset = 0; offset < freshIds.length; offset += 50) fresh.push(...await automaticDeps.read(freshIds.slice(offset, offset + 50)))
    const freshById = new Map(fresh.map(o => [o.markee, o]))
    const all = verifiedStored.map(it => {
      const observation = freshById.get(it.markee)
      if (!observation || observation.board !== it.board) throw new Error('Current queue message unavailable')
      return observeMessage(it, { ...it, message: observation.message, name: observation.name ?? it.name, blockNumber: observation.blockNumber ?? it.blockNumber, at: Math.floor(Date.now() / 1000) }, { flagged: { board: false, site: false }, preexisting: false }) ?? it
    })
    for (const record of soft) {
      const observation = freshById.get(record.markee)
      if (!observation || observation.board !== record.board || !scopesOf.has(observation.board) || contentHash(observation.message) !== record.contentHash || (record.nameHash !== undefined && contentHash(observation.name ?? '') !== record.nameHash)) { softMap.delete(record.markee); continue }
      const existing = all.find(it => it.markee === record.markee)
      if (existing) { existing.message = observation.message; existing.name = observation.name ?? existing.name }
      else all.push({ markee: record.markee, board: observation.board, message: observation.message, name: observation.name ?? '', author: '', kind: 'created', previousMessage: null, blockNumber: '0', at: 0, reviews: { board: { status: 'approved', reviewedBy: null, reviewedAt: null }, site: { status: 'approved', reviewedBy: null, reviewedAt: null } } })
    }

    const boardFlagged = new Set(flags.board)
    // A board flag already hides the message on markee.xyz, so a site review would change nothing.
    const siteReviewIsMoot = (it: ModerationItem, scopes: ModerationScope[]) =>
      scopes.length === 1 && scopes[0] === 'site' && boardFlagged.has(flagKey(it.markee))
    const items: ModerationItem[] = []
    const flagged: ModerationItem[] = []
    all.forEach(it => {
      const scopes = scopesOf.get(it.board)
      if (!scopes) return
      const blank = isBlankMessage(it)
      // The empty seed Markee is never listed. A message whose text was later cleared is recorded as
      // an edit of its old text, so a flag on it stays listed and can still be removed.
      if (blank && it.kind !== 'edited') return
      const manual = scopes.some(scope => flags[scope].includes(flagKey(it.markee)))
      if (manual || isFlaggedIn(it, scopes)) flagged.push(it)
      else if (blank) return
      else if (softMap.has(it.markee)) flagged.push({ ...it, automatic: softMap.get(it.markee)! })
      else if (isPendingIn(it, scopes) && !siteReviewIsMoot(it, scopes)) items.push(it)
    })
    items.sort((a, b) => b.at - a.at)
    flagged.sort((a, b) => b.at - a.at)

    const approvalBoards = await queueDeps.approvalBoards()
    const waiting = await queueDeps.pendingRequests(boardScoped.map(b => b.address).filter(address => approvalBoards.has(address)))
    const readable = waiting.length > 0 && await queueDeps.canReadAs(req, moderator)
    const requests = readable ? waiting : waiting.map(({ board, hash, state, requestedAt, expiresAt }) => ({ board, hash, state, requestedAt, expiresAt }))

    const response: QueueResponse = { boards, items, flagged, requests }
    return NextResponse.json(response, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[moderation/queue] GET error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
