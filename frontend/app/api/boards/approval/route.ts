import { NextResponse } from 'next/server'
import { authorizeWallet } from '@/lib/auth/wallet-session'
import { approvalRouteDeps as deps } from '@/lib/moderation/approval-deps'
import { approvalModeMessage } from '@/lib/moderation/approval-message'
import { readLimitedJsonBody } from '@/lib/sdk/gardens/body'

export const dynamic = 'force-dynamic'
// Switching the mode on reads every message on the board once.
export const maxDuration = 60
const ADDRESS = /^0x[0-9a-f]{40}$/i
const NO_CACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' }
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_CACHE })

export async function GET(request: Request) {
  const board = new URL(request.url).searchParams.get('board')
  if (!board || !ADDRESS.test(board)) return json({ error: 'Invalid board' }, 400)
  try {
    if (!await deps.requiresApproval(board)) return json({ requireApproval: false })
    // The last approved message that led the board, which its sign shows while the first-ranked
    // Markee has nothing approved.
    const [leader] = await deps.approvedTopRecords([board])
    return json({ requireApproval: true, lastApproved: leader ? { message: leader.message, name: leader.name } : null })
  } catch {
    return json({ error: 'Approval setting unavailable' }, 503)
  }
}

export async function POST(request: Request) {
  try {
    const body = await readLimitedJsonBody(request, 2048) as Record<string, unknown>
    const { board, owner, requireApproval, signature, timestamp } = body
    if (typeof board !== 'string' || !ADDRESS.test(board) || typeof owner !== 'string' || !ADDRESS.test(owner) ||
      typeof requireApproval !== 'boolean' || typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
      return json({ error: 'Invalid or expired request' }, 400)
    }
    // Any contract can answer `admin()`, so the board must be one of ours before its owner is asked.
    const trusted = (await deps.trustedBoards([board])).get(board.toLowerCase())
    if (trusted === null) return json({ error: 'Could not save the approval setting' }, 503)
    if (!trusted) return json({ error: 'Unknown board' }, 404)
    const [owners] = await deps.readBoardOwners([board.toLowerCase()])
    if (!owners.includes(owner.toLowerCase())) return json({ error: 'Only a board owner can change this setting' }, 403)
    const auth = await authorizeWallet(request, owner, signature, () => approvalModeMessage(board, requireApproval, timestamp))
    if (!auth.ok) return json(auth.body, auth.status)
    const saved = await deps.saveApprovalMode(board, requireApproval, owner, timestamp)
    if (saved === 'busy') return json({ error: 'Another update to this setting is in progress. Try again shortly.' }, 409)
    if (saved === 'stale') return json({ error: 'This update is stale' }, 409)
    return json({ requireApproval })
  } catch {
    return json({ error: 'Could not save the approval setting' }, 503)
  }
}
