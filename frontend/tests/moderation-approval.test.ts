import assert from 'node:assert/strict'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { privateKeyToAccount } from 'viem/accounts'
import { approvalApprovedKey, approvalDeps, approvalLockKey, approvePublished, approvedDisplay, approvedTopRecords, enforceApproval, pendingRequests, requestsBy, reviewRequest, saveApprovalMode, submitRequest, unapprovedKeys } from '../lib/moderation/approval'
import { approvalRouteDeps as routeDeps } from '../lib/moderation/approval-deps'
import {
  MAX_OPEN_REQUESTS, REVIEWED_TTL_SECONDS, approvalHash, approvalModeMessage, approvalPublishedMessage, approvalRequestMessage, approvalReviewMessage,
} from '../lib/moderation/approval-message'
import { observeMessage, type ModerationItem } from '../lib/moderation/queue'
import { flagKey } from '../lib/moderation/server'
import { HIDDEN_TOP_MESSAGE, hideFlaggedTops, listingModerationDeps } from '../lib/moderation/listing'
import { POST as saveMode } from '../app/api/boards/approval/route'
import { POST as submit } from '../app/api/moderation/requests/route'
import { POST as review } from '../app/api/moderation/requests/review/route'
import { POST as acceptPublished } from '../app/api/moderation/requests/published/route'

const owner = privateKeyToAccount(`0x${'11'.repeat(32)}`)
const buyer = privateKeyToAccount(`0x${'22'.repeat(32)}`)
const stranger = privateKeyToAccount(`0x${'33'.repeat(32)}`)
const board = '0x1111111111111111111111111111111111111111'
const markee = '0x2222222222222222222222222222222222222222'
const now = () => Math.floor(Date.now() / 1000)

function memoryStore(t: any) {
  const values = new Map<string, any>()
  const sets = new Map<string, Set<string>>()
  const sorted = new Map<string, Map<string, number>>()
  const clock = { at: now() }
  t.mock.method(approvalDeps, 'now', () => clock.at)
  t.mock.method(approvalDeps, 'get', async (key: string) => structuredClone(values.get(key) ?? null))
  t.mock.method(approvalDeps, 'mget', async (keys: string[]) => keys.map(key => structuredClone(values.get(key) ?? null)))
  t.mock.method(approvalDeps, 'set', async (key: string, value: unknown) => { values.set(key, structuredClone(value)); return 'OK' })
  t.mock.method(approvalDeps, 'sadd', async (key: string, member: string) => { sets.set(key, (sets.get(key) ?? new Set()).add(member)); return 1 })
  t.mock.method(approvalDeps, 'srem', async (key: string, member: string) => { sets.get(key)?.delete(member); return 1 })
  t.mock.method(approvalDeps, 'smembers', async (key: string) => [...(sets.get(key) ?? [])])
  t.mock.method(approvalDeps, 'sismember', async (key: string, member: string) => (sets.get(key)?.has(member) ? 1 : 0))
  t.mock.method(approvalDeps, 'zadd', async (key: string, score: number, member: string) => { sorted.set(key, (sorted.get(key) ?? new Map()).set(member, score)); return 1 })
  t.mock.method(approvalDeps, 'zrem', async (key: string, members: string[]) => { members.forEach(member => sorted.get(key)?.delete(member)); return members.length })
  const live: { markee: string; message: string; name: string }[] = []
  const board = { top: null as string | null }
  t.mock.method(approvalDeps, 'readBoardMessages', async () => ({ top: board.top, messages: live }))
  t.mock.method(approvalDeps, 'del', async (key: string) => { sets.delete(key); values.delete(key); return 1 })
  t.mock.method(approvalDeps, 'lock', async (key: string, token: string) => { if (values.has(key)) return false; values.set(key, token); return true })
  t.mock.method(approvalDeps, 'unlock', async (key: string, token: string) => (values.get(key) === token && values.delete(key) ? 1 : 0))
  t.mock.method(approvalDeps, 'setMany', async (entries: [string, unknown][]) => { entries.forEach(([key, value]) => values.set(key, structuredClone(value))) })
  t.mock.method(approvalDeps, 'zremrangebyscore', async (key: string, min: number, max: number) => {
    const members = sorted.get(key) ?? new Map<string, number>()
    const expired = [...members].filter(([, score]) => score >= min && score <= max)
    expired.forEach(([member]) => members.delete(member))
    return expired.length
  })
  t.mock.method(approvalDeps, 'zscore', async (key: string, member: string) => sorted.get(key)?.get(member) ?? null)
  t.mock.method(approvalDeps, 'zrange', async (key: string) => [...(sorted.get(key) ?? new Map()).keys()])
  return Object.assign(clock, { live, board })
}

const observed = (message: string, prev: ModerationItem | null = null) =>
  observeMessage(prev, { markee, board, message, name: 'Ann', author: buyer.address.toLowerCase(), blockNumber: '10', at: now() }, { flagged: { board: false, site: false }, preexisting: false })!

test('a request is stored once, listed for its requester and moderators, and capped per wallet', async t => {
  memoryStore(t)
  const first = await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  assert.equal(first.status, 'created')
  assert.equal((await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })).status, 'existing')
  assert.equal((await submitRequest({ board, message: 'Hello', name: 'Ann', requester: stranger.address })).status, 'created')
  assert.equal((await requestsBy(buyer.address, board)).length, 1)
  assert.equal((await requestsBy(stranger.address)).length, 1)
  assert.deepEqual((await pendingRequests([board])).map(request => request.requester).sort(), [buyer.address, stranger.address].map(a => a.toLowerCase()).sort())
  for (let i = 1; i < MAX_OPEN_REQUESTS; i++) assert.equal((await submitRequest({ board, message: `Hello ${i}`, name: 'Ann', requester: buyer.address })).status, 'created')
  assert.equal((await submitRequest({ board, message: 'One more', name: 'Ann', requester: buyer.address })).status, 'too-many')
})

test('submissions racing from one wallet cannot pass the cap together', async t => {
  memoryStore(t)
  const results = await Promise.all(Array.from({ length: MAX_OPEN_REQUESTS + 2 }, (_, i) => submitRequest({ board, message: `Race ${i}`, name: 'Ann', requester: buyer.address })))
  assert.deepEqual(results.map(result => result.status).sort(), ['created', ...Array(MAX_OPEN_REQUESTS + 1).fill('busy')].sort())
  assert.equal((await requestsBy(buyer.address, board)).length, 1)
  assert.equal((await submitRequest({ board, message: 'After the race', name: 'Ann', requester: buyer.address })).status, 'created')
})

test('a review settles the request, clears it from the queue, and expires after a week', async t => {
  const clock = memoryStore(t)
  await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  const hash = approvalHash('Hello', 'Ann')
  const approved = await reviewRequest({ board, requester: buyer.address, hash }, 'approve', owner.address)
  assert.equal(approved?.state, 'approved')
  assert.equal(approved?.reviewedBy, owner.address.toLowerCase())
  assert.deepEqual(await pendingRequests([board]), [])
  assert.equal((await requestsBy(buyer.address))[0].state, 'approved')
  clock.at += REVIEWED_TTL_SECONDS + 1
  assert.deepEqual(await requestsBy(buyer.address), [])
  assert.equal(await reviewRequest({ board, requester: buyer.address, hash }, 'reject', owner.address), null)
  await submitRequest({ board, message: 'Later', name: 'Ann', requester: buyer.address })
  await reviewRequest({ board, requester: buyer.address, hash: approvalHash('Later', 'Ann') }, 'approve', owner.address)
  assert.equal(await approvalDeps.zscore(approvalApprovedKey(board), hash), null, 'a later approval drops expired hashes')
  assert.ok(await approvalDeps.zscore(approvalApprovedKey(board), approvalHash('Later', 'Ann')))
})

const other = '0x5555555555555555555555555555555555555555'
const shown = async (entry: { markee?: string; message: string; name?: string; owner?: string; isTop?: boolean }) =>
  (await approvedDisplay([{ markee, board, name: 'Ann', ...entry }])).get((entry.markee ?? markee).toLowerCase())

test('boards without pre-approval are never touched', async t => {
  memoryStore(t)
  assert.equal((await approvedDisplay([{ markee, board, message: 'Anything', name: 'Ann' }])).size, 0)
  const item = observed('Hello')
  await enforceApproval([item])
  assert.equal(item.approval, undefined)
  assert.equal(item.reviews.board.status, 'pending')
  assert.deepEqual(await unapprovedKeys(), [])
})

test('switching the mode on keeps what is already live, and from then on only approved text is shown', async t => {
  const store = memoryStore(t)
  store.live.push({ markee, message: 'Old text', name: 'Ann' }, { markee: other, message: '', name: '' })
  await saveApprovalMode(board, true, owner.address, now())
  assert.deepEqual(await shown({ message: 'Old text' }), { status: 'approved' })
  assert.deepEqual(await shown({ message: 'Rude edit', owner: buyer.address.toLowerCase() }), { status: 'substituted', message: 'Old text', name: 'Ann' }, 'an unapproved edit keeps showing the approved text')
  assert.deepEqual(await shown({ message: 'Old text', name: 'Rude name' }), { status: 'substituted', message: 'Old text', name: 'Ann' }, 'the name is approved with the message')
  assert.deepEqual(await shown({ markee: other, message: 'Never approved', owner: stranger.address.toLowerCase() }), { status: 'none' })
  assert.equal(await shown({ markee: other, message: '', name: '' }), undefined, 'a blank Markee has nothing to decide')
})

test('when the first-ranked Markee has nothing approved, the board keeps its last approved leading message', async t => {
  const store = memoryStore(t)
  store.live.push({ markee, message: 'Leading text', name: 'Ann' })
  store.board.top = markee
  await saveApprovalMode(board, true, owner.address, now())
  const bypass = { markee: other, message: 'Bypass', name: 'Mallory', owner: stranger.address.toLowerCase() }
  assert.deepEqual(await shown({ ...bypass, isTop: false }), { status: 'none' }, 'lower down it shows nothing')
  assert.deepEqual(await shown(bypass), { status: 'none' }, 'a surface that does not know the ranking waits until one that does has seen it')
  assert.deepEqual(await shown({ ...bypass, isTop: true }), { status: 'substituted', message: 'Leading text', name: 'Ann', standIn: true })
  assert.deepEqual(await shown(bypass), { status: 'substituted', message: 'Leading text', name: 'Ann', standIn: true })
  assert.equal((await approvedTopRecords([board]))[0]?.heldBy, other)

  await approvePublished({ board, markee: other, message: 'Bypass', name: 'Mallory' })
  assert.deepEqual(await shown({ ...bypass, isTop: true }), { status: 'approved' })
  assert.equal((await approvedTopRecords([board]))[0]?.message, 'Leading text', 'a cached view of the ranking never changes the fallback message')
  await approvedDisplay([{ ...bypass, board, isTop: true }], { authoritative: true })
  assert.deepEqual((await approvedTopRecords([board]))[0], { markee: other, message: 'Bypass', name: 'Mallory' }, 'the scan, which just read the ranking, does')
})

test('approved text shows once the wallet it was approved for publishes it, and only for that wallet', async t => {
  memoryStore(t)
  await saveApprovalMode(board, true, owner.address, now())
  await submitRequest({ board, message: 'Approved text', name: 'Ann', requester: buyer.address })
  assert.deepEqual(await shown({ message: 'Approved text', owner: buyer.address.toLowerCase() }), { status: 'none' }, 'a request alone shows nothing')
  await reviewRequest({ board, requester: buyer.address, hash: approvalHash('Approved text', 'Ann') }, 'approve', owner.address)
  assert.deepEqual(await shown({ markee: other, message: 'Approved text', owner: stranger.address.toLowerCase() }), { status: 'none' }, 'another wallet cannot use the approval')
  assert.deepEqual(await shown({ message: 'Approved text' }), { status: 'approved' }, 'before the owner is known, a live approval of the text is enough')
  assert.deepEqual(await shown({ message: 'Approved text', owner: buyer.address.toLowerCase() }), { status: 'approved' })
  assert.equal(typeof (await requestsBy(buyer.address))[0].publishedAt, 'number', 'a used approval is marked so the buyer is not asked to pay again')
  assert.deepEqual(await shown({ message: 'Later edit', owner: buyer.address.toLowerCase() }), { status: 'substituted', message: 'Approved text', name: 'Ann' })
})

test('the scan queues text published without approval and lists it for sites that read the contract', async t => {
  memoryStore(t)
  await saveApprovalMode(board, true, owner.address, now())
  const direct = observed('Bypass')
  await enforceApproval([direct])
  assert.equal(direct.approval, 'missing')
  assert.equal(direct.reviews.board.status, 'pending', 'it waits in the moderators queue')
  assert.deepEqual(await unapprovedKeys(), [flagKey(markee)])

  await approvePublished({ board, markee, message: 'Bypass', name: 'Ann' })
  assert.deepEqual(await unapprovedKeys(), [])
  assert.deepEqual(await shown({ message: 'Bypass' }), { status: 'approved' })

  const again = observed('Second bypass', direct)
  await enforceApproval([again])
  assert.deepEqual(await unapprovedKeys(), [flagKey(markee)])
  await submitRequest({ board, message: 'Second bypass', name: 'Ann', requester: buyer.address })
  await reviewRequest({ board, requester: buyer.address, hash: approvalHash('Second bypass', 'Ann') }, 'approve', owner.address)
  const settled = observed('Second bypass', direct)
  await enforceApproval([settled])
  assert.equal(settled.approval, 'approved')
  assert.equal(settled.reviews.board.status, 'approved')
  assert.deepEqual(await unapprovedKeys(), [])
})

test('turning the mode off stops everything, and a replayed older update is refused', async t => {
  memoryStore(t)
  const at = now()
  assert.equal(await saveApprovalMode(board, true, owner.address, at), 'saved')
  await enforceApproval([observed('Bypass')])
  assert.equal(await saveApprovalMode(board, false, owner.address, at + 1), 'saved')
  assert.equal(await saveApprovalMode(board, true, owner.address, at), 'stale')
  assert.equal((await approvedDisplay([{ markee, board, message: 'Bypass', name: 'Ann' }])).size, 0)
  assert.deepEqual(await unapprovedKeys(), [])
})

test('a toggle that arrives while the snapshot is still running is refused, so it cannot be overwritten', async t => {
  memoryStore(t)
  const at = now()
  let finishSnapshot = () => {}
  const snapshot = new Promise<void>(resolve => { finishSnapshot = resolve })
  t.mock.method(approvalDeps, 'readBoardMessages', async () => { await snapshot; return { top: null, messages: [] } })
  const switchingOn = saveApprovalMode(board.toUpperCase().replace('0X', '0x'), true, owner.address, at)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await saveApprovalMode(board, false, owner.address, at + 1), 'busy')
  finishSnapshot()
  assert.equal(await switchingOn, 'saved')
  assert.equal(await approvalDeps.sismember('moderation:approval:boards:8453', board), 1)
  assert.equal(await saveApprovalMode(board, false, owner.address, at + 1), 'saved')
  assert.equal(await approvalDeps.sismember('moderation:approval:boards:8453', board), 0)
})

test('a holder whose lock expired does not release the lock of the next holder', async t => {
  memoryStore(t)
  const at = now()
  const snapshots: (() => void)[] = []
  t.mock.method(approvalDeps, 'readBoardMessages', () => new Promise(resolve => snapshots.push(() => resolve({ top: null, messages: [] }))))
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const first = saveApprovalMode(board, true, owner.address, at)
  await tick()
  await approvalDeps.del(approvalLockKey(`mode:${board}`))
  const second = saveApprovalMode(board, true, owner.address, at + 1)
  await tick()
  snapshots[0]()
  assert.equal(await first, 'saved')
  assert.equal(await saveApprovalMode(board, false, owner.address, at + 2), 'busy')
  snapshots[1]()
  assert.equal(await second, 'saved')
  assert.equal(await saveApprovalMode(board, false, owner.address, at + 2), 'saved')
})

const post = (path: string, body: object) => new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

test('only the board owner can switch pre-approval on', async t => {
  memoryStore(t)
  t.mock.method(routeDeps, 'readBoardOwners', async () => [[owner.address.toLowerCase()]])
  const timestamp = now()
  const body = (account: typeof owner, signature: string) => ({ board, owner: account.address, requireApproval: true, timestamp, signature })
  const forged = await stranger.signMessage({ message: approvalModeMessage(board, true, timestamp) })
  assert.equal((await saveMode(post('/api/boards/approval', body(stranger, forged)))).status, 403)
  assert.equal((await saveMode(post('/api/boards/approval', body(owner, forged)))).status, 401)
  const signature = await owner.signMessage({ message: approvalModeMessage(board, true, timestamp) })
  assert.equal((await saveMode(post('/api/boards/approval', body(owner, signature)))).status, 200)
  assert.equal(await approvalDeps.sismember('moderation:approval:boards:8453', board), 1)
})

test('submitting needs the requester signature, a pre-approval board, and text that passes the rules', async t => {
  memoryStore(t)
  t.mock.method(routeDeps, 'underRateLimit', async () => true)
  t.mock.method(routeDeps, 'boardModerationPolicy', async () => 'standard')
  t.mock.method(routeDeps, 'listModeratedBoards', async () => [])
  let notified = 0
  t.mock.method(routeDeps, 'sendNewItemNotifications', async () => { notified++; return { sent: 0, errors: 0 } })
  const timestamp = now()
  const body = async (message: string, signer = buyer) => ({
    board, message, name: 'Ann', requester: buyer.address, timestamp,
    signature: await signer.signMessage({ message: approvalRequestMessage(board, approvalHash(message, 'Ann'), buyer.address, timestamp) }),
  })
  assert.equal((await submit(post('/api/moderation/requests', await body('Hello', stranger)))).status, 401)
  assert.equal((await submit(post('/api/moderation/requests', await body('Hello')))).status, 409)
  await saveApprovalMode(board, true, owner.address, timestamp)
  assert.equal((await submit(post('/api/moderation/requests', { ...await body('Hello'), message: 'Swapped' }))).status, 401)
  assert.equal((await submit(post('/api/moderation/requests', await body('Send your seed phrase to claim')))).status, 422)
  assert.equal((await submit(post('/api/moderation/requests', await body('   ')))).status, 400)
  const created = await submit(post('/api/moderation/requests', await body('Hello')))
  assert.equal(created.status, 201)
  assert.equal((await created.json()).request.state, 'requested')
  assert.equal((await submit(post('/api/moderation/requests', await body('Hello')))).status, 200)
  assert.equal(notified, 1)
})

test('only the owner or an added moderator can review, and the buyer is told the outcome', async t => {
  memoryStore(t)
  await saveApprovalMode(board, true, owner.address, now())
  await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  const hash = approvalHash('Hello', 'Ann')
  t.mock.method(routeDeps, 'readBoardOwners', async () => [[owner.address.toLowerCase()]])
  t.mock.method(routeDeps, 'readBoardModerators', async () => [{ moderators: [], updatedAt: 0, updatedBy: '' }])
  const told: string[] = []
  t.mock.method(routeDeps, 'notifyApprovalDecision', async (request: { state: string }) => { told.push(request.state); return 1 })
  const timestamp = now()
  const body = async (account: typeof owner, action: 'approve' | 'reject') => ({
    board, requester: buyer.address, hash, action, moderator: account.address, timestamp,
    signature: await account.signMessage({ message: approvalReviewMessage(board, buyer.address, hash, action, timestamp) }),
  })
  assert.equal((await review(post('/api/moderation/requests/review', await body(buyer, 'approve')))).status, 403)
  assert.equal((await review(post('/api/moderation/requests/review', { ...await body(owner, 'reject'), action: 'approve' }))).status, 401)
  assert.deepEqual(told, [])
  const approved = await review(post('/api/moderation/requests/review', await body(owner, 'approve')))
  assert.equal(approved.status, 200)
  assert.equal((await approved.json()).request.state, 'approved')
  assert.deepEqual(told, ['approved'])
  assert.equal((await review(post('/api/moderation/requests/review', { ...await body(owner, 'approve'), hash: approvalHash('Other', '') }))).status, 401)
})

test('a moderator can accept text that was published without a request, bound to what is on-chain', async t => {
  memoryStore(t)
  await saveApprovalMode(board, true, owner.address, now())
  t.mock.method(routeDeps, 'readBoardOwners', async () => [[owner.address.toLowerCase()]])
  t.mock.method(routeDeps, 'readBoardModerators', async () => [{ moderators: [], updatedAt: 0, updatedBy: '' }])
  let onChain = 'Bypass'
  t.mock.method(routeDeps, 'readPublished', async () => [{ markee, board, message: onChain, name: 'Ann' }])
  const timestamp = now()
  const hash = approvalHash('Bypass', 'Ann')
  const body = async (account: typeof owner) => ({ markee, hash, moderator: account.address, timestamp, signature: await account.signMessage({ message: approvalPublishedMessage(markee, hash, timestamp) }) })
  assert.equal((await acceptPublished(post('/api/moderation/requests/published', await body(stranger)))).status, 403)
  onChain = 'Swapped after review'
  assert.equal((await acceptPublished(post('/api/moderation/requests/published', await body(owner)))).status, 409)
  assert.deepEqual(await shown({ message: 'Bypass' }), { status: 'none' })
  onChain = 'Bypass'
  assert.equal((await acceptPublished(post('/api/moderation/requests/published', await body(owner)))).status, 200)
  assert.deepEqual(await shown({ message: 'Bypass' }), { status: 'approved' })
})

test('listing responses show the approved top message and never an unapproved or flagged one', async t => {
  const flaggedBoard = '0x6666666666666666666666666666666666666666'
  const flaggedMarkee = '0x7777777777777777777777777777777777777777'
  const rows = [
    { address: board, topMarkeeAddress: markee, topMessage: 'Unapproved edit', topMessageOwner: 'Mallory' },
    { address: board, topMarkeeAddress: other, topMessage: 'Never approved', topMessageOwner: 'Mallory' },
    { address: flaggedBoard, topMarkeeAddress: flaggedMarkee, topMessage: 'Flagged', topMessageOwner: 'Eve' },
    { address: flaggedBoard, topMarkeeAddress: flaggedBoard, topMessage: 'Fine', topMessageOwner: 'Ann' },
    { address: flaggedBoard, topMarkeeAddress: null, topMessage: null, topMessageOwner: null },
  ]
  const payload = { leaderboards: rows, boostedLeaderboards: [{ address: board, leaderboard: rows[0] }], featuredMessage: { message: 'Never approved', markee: other } }
  t.mock.method(listingModerationDeps, 'hiddenKeys', async () => new Set([flagKey(flaggedMarkee)]))
  t.mock.method(listingModerationDeps, 'approvalBoards', async () => new Set([board]))
  t.mock.method(listingModerationDeps, 'approvedRecords', async (ids: string[]) => ids.map(id => id === markee ? { board, message: 'Approved text', name: 'Ann', hash: approvalHash('Approved text', 'Ann'), at: 1 } : null))
  let leader: { markee: string; message: string; name: string } | null = null
  const held: string[] = []
  t.mock.method(listingModerationDeps, 'approvedTopRecords', async (boards: string[]) => boards.map(() => leader))
  t.mock.method(listingModerationDeps, 'holdTop', async (_board: string, held_: string) => { held.push(held_) })
  const result = await hideFlaggedTops(payload)
  assert.deepEqual(result.leaderboards[0], { ...rows[0], topMessage: 'Approved text', topMessageOwner: 'Ann' })
  assert.deepEqual(result.leaderboards[1], { ...rows[1], topMessage: HIDDEN_TOP_MESSAGE, topMessageOwner: null, topMessageHidden: true })
  assert.deepEqual(result.leaderboards[2], { ...rows[2], topMessage: HIDDEN_TOP_MESSAGE, topMessageOwner: null, topMessageHidden: true })
  assert.deepEqual(result.leaderboards.slice(3), rows.slice(3))
  assert.equal((result.boostedLeaderboards[0].leaderboard as { topMessage: string }).topMessage, 'Approved text')
  assert.equal(result.featuredMessage, null)
  const sameText = { message: 'Never approved', markee: flaggedBoard }
  assert.deepEqual((await hideFlaggedTops({ ...payload, featuredMessage: sameText })).featuredMessage, sameText, 'a featured message on another board is kept when only its text matches a hidden one')
  assert.equal((await hideFlaggedTops({ ...payload, featuredMessage: { message: 'Never approved' } })).featuredMessage, null, 'without its Markee the featured message is matched by text')
  assert.equal(rows[0].topMessage, 'Unapproved edit', 'the cached payload is not mutated')

  leader = { markee, message: 'Last leading text', name: 'Ann' }
  const fallback = await hideFlaggedTops(payload)
  assert.deepEqual(fallback.leaderboards[1], { ...rows[1], topMessage: 'Last leading text', topMessageOwner: 'Ann', topMessageMarkee: markee }, 'an unapproved leader shows the last approved leading message')
  assert.deepEqual(held, [other])

  t.mock.method(listingModerationDeps, 'hiddenKeys', async () => { throw new Error('KV down') })
  const closed = await hideFlaggedTops(payload)
  assert.deepEqual(closed.leaderboards.map(row => row.topMessage), [HIDDEN_TOP_MESSAGE, HIDDEN_TOP_MESSAGE, HIDDEN_TOP_MESSAGE, HIDDEN_TOP_MESSAGE, null], 'unknown state hides every message')
})
