import assert from 'node:assert/strict'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { privateKeyToAccount } from 'viem/accounts'
import { approvalApprovedKey, approvalDeps, hasLiveApproval, approvalLockKey, approvePublished, approvedDisplay, approvedTopRecords, enforceApproval, pendingRequests, requestsBy, reviewRequest, saveApprovalMode, submitRequest, unapprovedKeys } from '../lib/moderation/approval'
import { approvalRouteDeps as routeDeps } from '../lib/moderation/approval-deps'
import {
  APPROVED_TTL_SECONDS, REJECTED_TTL_SECONDS, approvalHash, approvalModeMessage, approvalPublishedMessage, approvalRequestMessage, approvalReviewMessage, newMessageRequests, type ListedApprovalRequest,
} from '../lib/moderation/approval-message'
import { observeMessage, type ModerationItem } from '../lib/moderation/queue'
import { flagKey } from '../lib/moderation/server'
import { HIDDEN_TOP_MESSAGE, hideFlaggedTops, listingModerationDeps } from '../lib/moderation/listing'
import { POST as saveMode } from '../app/api/boards/approval/route'
import { GET as listRequests, POST as submit } from '../app/api/moderation/requests/route'
import { POST as review } from '../app/api/moderation/requests/review/route'
import { POST as acceptPublished } from '../app/api/moderation/requests/published/route'
import { automaticDeps, contentHash } from '../lib/moderation/automatic'
import { embedModerationDeps, moderateEmbed } from '../lib/moderation/embed'
import { applySnapshotModeration } from '../lib/sdk/snapshot'
import type { Snapshot } from '../../packages/sdk/src/types'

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
  t.mock.method(approvalDeps, 'readTop', async () => board.top)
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
  t.mock.method(approvalDeps, 'expire', async () => 1)
  const flagged: string[] = []
  t.mock.method(approvalDeps, 'flagged', async () => flagged)
  return Object.assign(clock, { live, board, flagged })
}

const observed = (message: string, prev: ModerationItem | null = null) =>
  observeMessage(prev, { markee, board, message, name: 'Ann', author: buyer.address.toLowerCase(), blockNumber: '10', at: now() }, { flagged: { board: false, site: false }, preexisting: false })!

test('a request is stored once, listed for its requester and moderators, and a new one replaces it', async t => {
  memoryStore(t)
  const first = await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  assert.equal(first.status, 'created')
  assert.equal((await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })).status, 'existing')
  assert.equal((await submitRequest({ board, message: 'Hello', name: 'Ann', requester: stranger.address })).status, 'created')
  assert.equal((await requestsBy(buyer.address, board)).length, 1)
  assert.equal((await requestsBy(stranger.address)).length, 1)
  assert.deepEqual((await pendingRequests([board])).map(request => request.requester).sort(), [buyer.address, stranger.address].map(a => a.toLowerCase()).sort())
  // One request per wallet per board: a new text replaces the open one.
  assert.equal((await submitRequest({ board, message: 'Hello again', name: 'Ann', requester: buyer.address })).status, 'created')
  const mine = await requestsBy(buyer.address, board)
  assert.deepEqual(mine.map(request => request.message), ['Hello again'])
  assert.deepEqual((await pendingRequests([board])).filter(request => request.requester === buyer.address.toLowerCase()).map(request => request.message), ['Hello again'])
})

test('a new request withdraws an unpublished approval, which stays live for another holder of the same text', async t => {
  memoryStore(t)
  const hash = approvalHash('Shared', 'Ann')
  await submitRequest({ board, message: 'Shared', name: 'Ann', requester: buyer.address })
  await submitRequest({ board, message: 'Shared', name: 'Ann', requester: stranger.address })
  await reviewRequest({ board, requester: buyer.address, hash }, 'approve', owner.address)
  await reviewRequest({ board, requester: stranger.address, hash }, 'approve', owner.address)
  assert.equal(await hasLiveApproval(board, buyer.address, 'Shared', 'Ann'), true)
  await submitRequest({ board, message: 'Something else', name: 'Ann', requester: buyer.address })
  assert.equal(await hasLiveApproval(board, buyer.address, 'Shared', 'Ann'), false)
  assert.equal(await hasLiveApproval(board, stranger.address, 'Shared', 'Ann'), true)
  assert.ok(await approvalDeps.zscore(approvalApprovedKey(board), hash))
  await submitRequest({ board, message: 'Also else', name: 'Ann', requester: stranger.address })
  assert.equal(await approvalDeps.zscore(approvalApprovedKey(board), hash), null)
})

test('a new-message request leaves the wallet\u2019s edit request for a live Markee alone', async t => {
  memoryStore(t)
  await submitRequest({ board, message: 'Edit of mine', name: 'Ann', requester: buyer.address, markee })
  await submitRequest({ board, message: 'A new one', name: 'Ann', requester: buyer.address })
  assert.deepEqual((await requestsBy(buyer.address, board)).map(request => request.message).sort(), ['A new one', 'Edit of mine'])
  await submitRequest({ board, message: 'Edit again', name: 'Ann', requester: buyer.address, markee })
  assert.deepEqual((await requestsBy(buyer.address, board)).map(request => request.message).sort(), ['A new one', 'Edit again'])
})

test('submissions racing from one wallet leave one request', async t => {
  memoryStore(t)
  const results = await Promise.all(Array.from({ length: 4 }, (_, i) => submitRequest({ board, message: `Race ${i}`, name: 'Ann', requester: buyer.address })))
  assert.deepEqual(results.map(result => result.status).sort(), ['busy', 'busy', 'busy', 'created'])
  assert.equal((await requestsBy(buyer.address, board)).length, 1)
  assert.equal((await submitRequest({ board, message: 'After the race', name: 'Ann', requester: buyer.address })).status, 'created')
})

test('a review settles the request, clears it from the queue, and expires after 30 days', async t => {
  const clock = memoryStore(t)
  await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  const hash = approvalHash('Hello', 'Ann')
  const approved = await reviewRequest({ board, requester: buyer.address, hash }, 'approve', owner.address)
  assert.ok(approved && approved !== 'busy')
  assert.equal(approved.state, 'approved')
  assert.equal(approved.reviewedBy, owner.address.toLowerCase())
  assert.deepEqual(await pendingRequests([board]), [])
  assert.equal((await requestsBy(buyer.address))[0].state, 'approved')
  clock.at += APPROVED_TTL_SECONDS - 1
  assert.equal((await requestsBy(buyer.address))[0].state, 'approved')
  clock.at += 2
  assert.deepEqual(await requestsBy(buyer.address), [])
  assert.equal(await reviewRequest({ board, requester: buyer.address, hash }, 'reject', owner.address), null)
  await submitRequest({ board, message: 'Later', name: 'Ann', requester: buyer.address })
  await reviewRequest({ board, requester: buyer.address, hash: approvalHash('Later', 'Ann') }, 'approve', owner.address)
  assert.equal(await approvalDeps.zscore(approvalApprovedKey(board), hash), null, 'a later approval drops expired hashes')
  assert.ok(await approvalDeps.zscore(approvalApprovedKey(board), approvalHash('Later', 'Ann')))
})

test('two moderators deciding at once cannot leave a rejected text approved', async t => {
  memoryStore(t)
  await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  const ref = { board, requester: buyer.address, hash: approvalHash('Hello', 'Ann') }
  const [first, second] = await Promise.all([reviewRequest(ref, 'reject', owner.address), reviewRequest(ref, 'approve', stranger.address)])
  assert.ok(first && first !== 'busy' && first.state === 'rejected')
  assert.equal(second, 'busy')
  assert.equal(await approvalDeps.zscore(approvalApprovedKey(board), ref.hash), null)
})

test('a rejected text can be sent again after a week', async t => {
  const clock = memoryStore(t)
  const request = { board, message: 'Hello', name: 'Ann', requester: buyer.address }
  await submitRequest(request)
  await reviewRequest({ board, requester: buyer.address, hash: approvalHash('Hello', 'Ann') }, 'reject', owner.address)
  clock.at += REJECTED_TTL_SECONDS - 1
  assert.equal((await submitRequest(request)).status, 'existing')
  clock.at += 2
  assert.equal((await submitRequest(request)).status, 'created')
})

test('a changed message replaces the wallet\u2019s request, and a rejection still blocks its text', async t => {
  memoryStore(t)
  await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  const first = approvalHash('Hello', 'Ann')
  const changed = await submitRequest({ board, message: 'Hello there', name: 'Ann', requester: buyer.address, replaces: first, notify: true })
  assert.equal(changed.status, 'created')
  assert.equal(changed.status === 'created' && changed.request.notify, true)
  assert.deepEqual((await requestsBy(buyer.address, board)).map(request => request.message), ['Hello there'])
  assert.deepEqual((await pendingRequests([board])).map(request => request.message), ['Hello there'])

  const second = approvalHash('Hello there', 'Ann')
  await reviewRequest({ board, requester: buyer.address, hash: second }, 'reject', owner.address, 'Too vague')
  assert.equal((await requestsBy(buyer.address, board))[0].reason, 'Too vague')
  await submitRequest({ board, message: 'Hello, world', name: 'Ann', requester: buyer.address, replaces: second })
  // The newest request is the wallet's current one; the rejection stays until it expires so its text can't be resent.
  assert.deepEqual(newMessageRequests(await requestsBy(buyer.address, board)).open.map(request => [request.message, request.state]), [['Hello, world', 'requested']])
  assert.equal((await submitRequest({ board, message: 'Hello there', name: 'Ann', requester: buyer.address })).status, 'existing')

  const third = approvalHash('Hello, world', 'Ann')
  await reviewRequest({ board, requester: buyer.address, hash: third }, 'approve', owner.address)
  await submitRequest({ board, message: 'Another', name: 'Ann', requester: buyer.address, replaces: third })
  assert.deepEqual((await requestsBy(buyer.address, board)).map(request => request.state).sort(), ['rejected', 'requested'], 'an edit withdraws the unpublished approval')
  // Only the requester's own requests are replaced.
  await submitRequest({ board, message: 'Mine', name: '', requester: stranger.address, replaces: approvalHash('Another', 'Ann') })
  assert.equal((await requestsBy(buyer.address, board)).length, 2)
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

test('text approved for a Markee on one board does not approve it on another', async t => {
  const store = memoryStore(t)
  const elsewhere = '0x8888888888888888888888888888888888888888'
  await saveApprovalMode(board, true, owner.address, now())
  store.live.push({ markee, message: 'Unapproved', name: 'Ann' })
  await saveApprovalMode(elsewhere, true, stranger.address, now())
  assert.deepEqual(await shown({ message: 'Unapproved' }), { status: 'none' })
})

test('a message a moderator flagged never stands in for the first-ranked Markee', async t => {
  const store = memoryStore(t)
  store.live.push({ markee, message: 'Leading text', name: 'Ann' })
  store.board.top = markee
  await saveApprovalMode(board, true, owner.address, now())
  const bypass = { markee: other, message: 'Bypass', name: 'Mallory', owner: stranger.address.toLowerCase(), isTop: true }
  store.flagged.push(flagKey(markee))
  assert.deepEqual(await shown(bypass), { status: 'none' })
  assert.deepEqual(await approvedTopRecords([board]), [null])
  store.flagged.length = 0
  assert.deepEqual(await shown(bypass), { status: 'substituted', message: 'Leading text', name: 'Ann', standIn: true }, 'it stands in again once the flag is lifted')
})

test('an approved message paid for below first place does not become the board\u2019s last approved leader', async t => {
  const store = memoryStore(t)
  const third = '0x9999999999999999999999999999999999999999'
  store.live.push({ markee, message: 'Leading text', name: 'Ann' })
  store.board.top = markee
  await saveApprovalMode(board, true, owner.address, now())
  // A wallet holds one request per board, so the two messages come from two wallets.
  for (const [text, wallet] of [['Low message', stranger.address], ['Top message', buyer.address]] as const) {
    await submitRequest({ board, message: text, name: 'Ann', requester: wallet })
    await reviewRequest({ board, requester: wallet, hash: approvalHash(text, 'Ann') }, 'approve', owner.address)
  }
  assert.deepEqual(await shown({ markee: other, message: 'Low message', owner: stranger.address.toLowerCase(), isTop: true }), { status: 'approved' })
  assert.equal((await approvedTopRecords([board]))[0]?.message, 'Leading text', 'a cached view that ranks it first is checked against the chain')
  store.board.top = third
  assert.deepEqual(await shown({ markee: third, message: 'Top message', owner: buyer.address.toLowerCase() }), { status: 'approved' })
  assert.deepEqual((await approvedTopRecords([board]))[0], { markee: third, message: 'Top message', name: 'Ann' }, 'the message the chain ranks first becomes the last approved leader at once')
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
  let recognized: boolean | null = true
  t.mock.method(routeDeps, 'trustedBoards', async () => new Map([[board, recognized]]))
  const timestamp = now()
  const body = (account: typeof owner, signature: string) => ({ board, owner: account.address, requireApproval: true, timestamp, signature })
  const forged = await stranger.signMessage({ message: approvalModeMessage(board, true, timestamp) })
  assert.equal((await saveMode(post('/api/boards/approval', body(stranger, forged)))).status, 403)
  assert.equal((await saveMode(post('/api/boards/approval', body(owner, forged)))).status, 401)
  const signature = await owner.signMessage({ message: approvalModeMessage(board, true, timestamp) })
  recognized = false
  assert.equal((await saveMode(post('/api/boards/approval', body(owner, signature)))).status, 404, 'a contract that only claims an admin is not a board')
  recognized = null
  assert.equal((await saveMode(post('/api/boards/approval', body(owner, signature)))).status, 503)
  assert.equal(await approvalDeps.sismember('moderation:approval:boards:8453', board), 0)
  recognized = true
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

test('a replacement and a rejection reason are part of what is signed', async t => {
  memoryStore(t)
  t.mock.method(routeDeps, 'underRateLimit', async () => true)
  t.mock.method(routeDeps, 'boardModerationPolicy', async () => 'standard')
  t.mock.method(routeDeps, 'listModeratedBoards', async () => [])
  t.mock.method(routeDeps, 'sendNewItemNotifications', async () => ({ sent: 0, errors: 0 }))
  t.mock.method(routeDeps, 'readBoardOwners', async () => [[owner.address.toLowerCase()]])
  t.mock.method(routeDeps, 'readBoardModerators', async () => [{ moderators: [], updatedAt: 0, updatedBy: '' }])
  t.mock.method(routeDeps, 'notifyApprovalDecision', async () => 1)
  const timestamp = now()
  await saveApprovalMode(board, true, owner.address, timestamp)
  await submitRequest({ board, message: 'Hello', name: 'Ann', requester: buyer.address })
  const first = approvalHash('Hello', 'Ann')
  const hash = approvalHash('Hi', 'Ann')
  const request = { board, message: 'Hi', name: 'Ann', requester: buyer.address, timestamp, replaces: first }
  const unsignedReplace = { ...request, signature: await buyer.signMessage({ message: approvalRequestMessage(board, hash, buyer.address, timestamp) }) }
  assert.equal((await submit(post('/api/moderation/requests', unsignedReplace))).status, 401)
  assert.equal((await submit(post('/api/moderation/requests', { ...request, replaces: 'nope' }))).status, 400)
  const replaced = await submit(post('/api/moderation/requests', { ...request, signature: await buyer.signMessage({ message: approvalRequestMessage(board, hash, buyer.address, timestamp, first) }) }))
  assert.equal(replaced.status, 201)
  assert.deepEqual((await requestsBy(buyer.address, board)).map(entry => entry.message), ['Hi'])

  const reviewBody = async (reason: string, signed = reason) => ({
    board, requester: buyer.address, hash, action: 'reject', moderator: owner.address, timestamp, reason,
    signature: await owner.signMessage({ message: approvalReviewMessage(board, buyer.address, hash, 'reject', timestamp, signed || undefined) }),
  })
  assert.equal((await review(post('/api/moderation/requests/review', await reviewBody('Off topic', 'Polite')))).status, 401)
  assert.equal((await review(post('/api/moderation/requests/review', await reviewBody('x'.repeat(281))))).status, 400)
  assert.equal((await review(post('/api/moderation/requests/review', { ...await reviewBody('Off topic'), action: 'approve' }))).status, 400)
  const rejected = await review(post('/api/moderation/requests/review', await reviewBody('Off topic')))
  assert.equal(rejected.status, 200)
  assert.equal((await rejected.json()).request.reason, 'Off topic')
  // A stranger listing the wallet's requests sees neither the text nor the reason.
  const listed = await (await listRequests(new NextRequest(`http://localhost/api/moderation/requests?requester=${buyer.address}`))).json()
  assert.equal(listed.requests[0].reason, undefined)
  assert.equal(listed.requests[0].message, undefined)
})

test('a moderator can accept text that was published without a request, bound to what is on-chain', async t => {
  memoryStore(t)
  await saveApprovalMode(board, true, owner.address, now())
  t.mock.method(routeDeps, 'readBoardOwners', async () => [[owner.address.toLowerCase()]])
  t.mock.method(routeDeps, 'readBoardModerators', async () => [{ moderators: [], updatedAt: 0, updatedBy: '' }])
  let onChain = 'Bypass'
  t.mock.method(routeDeps, 'readPublished', async () => [{ markee, board, message: onChain, name: 'Ann' }])
  const settled: string[] = []
  t.mock.method(routeDeps, 'settleQueueItem', async (id: string) => { settled.push(id) })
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
  assert.deepEqual(settled, [markee], 'the queue item stops saying the text is unapproved')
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

  // The approved text under a name written straight to the contract shows the approved name.
  const renamed = await hideFlaggedTops({ leaderboards: [{ address: board, topMarkeeAddress: markee, topMessage: 'Approved text', topMessageOwner: 'Mallory' }] })
  assert.equal(renamed.leaderboards[0].topMessageOwner, 'Ann')
  const kept = { address: board, topMarkeeAddress: markee, topMessage: 'Approved text', topMessageOwner: 'Ann' }
  assert.equal((await hideFlaggedTops({ leaderboards: [kept] })).leaderboards[0], kept, 'an unchanged row is passed through')

  t.mock.method(listingModerationDeps, 'hiddenKeys', async () => { throw new Error('KV down') })
  const closed = await hideFlaggedTops(payload)
  assert.deepEqual(closed.leaderboards.map(row => row.topMessage), [HIDDEN_TOP_MESSAGE, HIDDEN_TOP_MESSAGE, HIDDEN_TOP_MESSAGE, HIDDEN_TOP_MESSAGE, null], 'unknown state hides every message')
})

test('a wallet\u2019s request text is returned only to its own session', async t => {
  memoryStore(t)
  await submitRequest({ board, message: 'Private draft', name: 'Ann', requester: buyer.address })
  let session: string[] | null = null
  t.mock.method(routeDeps, 'sessionWallets', async () => session)
  const list = async () => (await (await listRequests(new NextRequest(`http://localhost/api/moderation/requests?requester=${buyer.address}&board=${board}`))).json()).requests
  const hash = approvalHash('Private draft', 'Ann')
  for (const wallets of [null, [stranger.address.toLowerCase()]]) {
    session = wallets
    const [listed] = await list()
    assert.equal(listed.hash, hash)
    assert.equal(listed.state, 'requested')
    assert.equal('message' in listed || 'name' in listed, false)
  }
  session = [buyer.address.toLowerCase()]
  assert.equal((await list())[0].message, 'Private draft')
})

test('an approved request listed without its text is reported as hidden, not offered for purchase', () => {
  const listed = (hash: string, extra: Partial<ListedApprovalRequest> = {}): ListedApprovalRequest => ({
    board, hash, requester: buyer.address, state: 'approved', requestedAt: 1, reviewedBy: owner.address, reviewedAt: 2, expiresAt: 3, ...extra,
  })
  const readable = listed('0x01', { message: 'hello', name: '' })
  assert.deepEqual(newMessageRequests([listed('0x02')]), { approved: null, open: [], hidden: true, listed: listed('0x02') })
  assert.deepEqual(newMessageRequests([readable]), { approved: readable, open: [], hidden: false, listed: readable })
  assert.deepEqual(newMessageRequests([listed('0x03', { publishedAt: 4 }), listed('0x04', { markee })]), { approved: null, open: [], hidden: false, listed: null })
})

test('embeds show the approved text, never what was written straight to the contract', async t => {
  const prior = process.env.FLAG_AUTO_MODERATION
  t.after(() => prior === undefined ? delete process.env.FLAG_AUTO_MODERATION : process.env.FLAG_AUTO_MODERATION = prior)
  const payload = { topMarkeeAddress: markee, topMarkeeOwner: buyer.address.toLowerCase(), message: 'Unapproved edit', name: 'Mallory', flagged: false }
  t.mock.method(embedModerationDeps, 'flags', async () => ({ board: [], site: [] }))
  const verdict = { markee, board, contentHash: contentHash('Unapproved edit'), state: 'visible' as const, siteState: 'visible' as const, policyVersion: 'test' }

  process.env.FLAG_AUTO_MODERATION = 'true'
  t.mock.method(embedModerationDeps, 'checkPublished', async () => [{ ...verdict, shown: { message: 'Approved text', name: 'Ann' } }])
  assert.deepEqual(await moderateEmbed(payload, board), { ...payload, message: 'Approved text', name: 'Ann' })
  t.mock.method(embedModerationDeps, 'checkPublished', async () => [{ ...verdict, shown: { message: 'Last leading text', name: 'Ann' }, standIn: true }])
  assert.deepEqual(await moderateEmbed(payload, board), { ...payload, message: 'Last leading text', name: 'Ann', topMarkeeOwner: null }, 'a stand-in is not attributed to the first-ranked Markee\u2019s owner')

  process.env.FLAG_AUTO_MODERATION = 'false'
  let display: unknown = { status: 'substituted', message: 'Approved text', name: 'Ann' }
  const asked: unknown[] = []
  t.mock.method(embedModerationDeps, 'approvedDisplay', async (entries: unknown[]) => { asked.push(...entries); return new Map(display ? [[markee, display]] : []) })
  assert.deepEqual(await moderateEmbed(payload, board), { ...payload, message: 'Approved text', name: 'Ann' }, 'approval still applies with automatic moderation off')
  assert.deepEqual(asked[0], { markee, board, message: 'Unapproved edit', name: 'Mallory', owner: buyer.address.toLowerCase(), isTop: true })
  display = { status: 'none' }
  assert.deepEqual(await moderateEmbed(payload, board), { ...payload, flagged: true, message: '', name: '' })
  display = null
  assert.deepEqual(await moderateEmbed(payload, board), payload, 'a board without approval is shown as it is')
})

test('SDK snapshots keep an unapproved leader\u2019s own entry hidden and carry the last approved message beside it', async t => {
  const prior = process.env.FLAG_AUTO_MODERATION
  process.env.FLAG_AUTO_MODERATION = 'false'
  t.after(() => prior === undefined ? delete process.env.FLAG_AUTO_MODERATION : process.env.FLAG_AUTO_MODERATION = prior)
  t.mock.method(automaticDeps, 'requiresApproval', async () => true)
  t.mock.method(automaticDeps, 'approvedDisplay', async () => new Map<string, unknown>([
    [other, { status: 'substituted', message: 'Last leading text', name: 'Ann', standIn: true }],
    [markee, { status: 'substituted', message: 'Approved text', name: 'Ann' }],
  ]))
  const entry = (address: string, message: string) => ({ address, owner: buyer.address, message, name: 'Mallory', moderated: false })
  const snapshot = { chainId: 8453, board, top: other, entries: [entry(other, 'Bypass'), entry(markee, 'Unapproved edit')], warnings: [] } as unknown as Snapshot
  const result = await applySnapshotModeration(snapshot)
  assert.equal(result.requireApproval, true)
  assert.deepEqual(result.lastApproved, { message: 'Last leading text', name: 'Ann' })
  assert.deepEqual(result.entries[0], { ...entry(other, 'Bypass'), moderated: true, unapproved: true }, 'a client that predates the field hides the row instead of showing another Markee\u2019s text on it')
  assert.deepEqual(result.entries[1], { ...entry(markee, 'Unapproved edit'), message: 'Approved text', name: 'Ann' })
})

test('a listing ignores an approved record that belongs to another board', async t => {
  const row = { address: board, topMarkeeAddress: markee, topMessage: 'Unapproved', topMessageOwner: 'Mallory' }
  t.mock.method(listingModerationDeps, 'hiddenKeys', async () => new Set<string>())
  t.mock.method(listingModerationDeps, 'approvalBoards', async () => new Set([board]))
  t.mock.method(listingModerationDeps, 'approvedRecords', async () => [{ board: '0x8888888888888888888888888888888888888888', message: 'Unapproved', name: 'Mallory', hash: approvalHash('Unapproved', 'Mallory'), at: 1 }])
  t.mock.method(listingModerationDeps, 'approvedTopRecords', async () => [null])
  const result = await hideFlaggedTops({ leaderboards: [row] })
  assert.deepEqual(result.leaderboards[0], { ...row, topMessage: HIDDEN_TOP_MESSAGE, topMessageOwner: null, topMessageHidden: true })
})

test('SDK snapshots still apply approval when the board\u2019s setting could not be read', async t => {
  const prior = process.env.FLAG_AUTO_MODERATION
  process.env.FLAG_AUTO_MODERATION = 'false'
  t.after(() => prior === undefined ? delete process.env.FLAG_AUTO_MODERATION : process.env.FLAG_AUTO_MODERATION = prior)
  t.mock.method(automaticDeps, 'requiresApproval', async () => { throw new Error('kv down') })
  t.mock.method(automaticDeps, 'approvedDisplay', async () => new Map<string, unknown>([[markee, { status: 'substituted', message: 'Approved text', name: 'Ann' }]]))
  const snapshot = { chainId: 8453, board, top: markee, entries: [{ address: markee, owner: buyer.address, message: 'Unapproved edit', name: 'Mallory', moderated: false }], warnings: [] } as unknown as Snapshot
  const result = await applySnapshotModeration(snapshot)
  assert.equal(result.requireApproval, undefined, 'the flag is left out when unknown')
  assert.equal(result.entries[0].message, 'Approved text')
})

test('a signed read proof lets a wallet read its own data for 12 hours, and only its own', async t => {
  const { canReadAs, readAccessDeps } = await import('../lib/moderation/read-access')
  const { verifyMessage } = await import('viem')
  const { walletReadMessage, READ_WALLET_HEADER, READ_ISSUED_HEADER, READ_SIGNATURE_HEADER, READ_PROOF_MAX_AGE_SECONDS } = await import('../lib/moderation/approval-message')
  const clock = { at: now() }
  t.mock.method(readAccessDeps, 'now', () => clock.at)
  t.mock.method(readAccessDeps, 'verify', (address: `0x${string}`, message: string, signature: `0x${string}`) => verifyMessage({ address, message, signature }))
  const wallet = buyer.address.toLowerCase()
  const issuedAt = clock.at
  const signature = await buyer.signMessage({ message: walletReadMessage(wallet, issuedAt) })
  const req = (headers: Record<string, string>) => new Request('http://localhost/', { headers })
  const proof = { [READ_WALLET_HEADER]: wallet, [READ_ISSUED_HEADER]: String(issuedAt), [READ_SIGNATURE_HEADER]: signature }
  const noSession = async () => null
  assert.equal(await canReadAs(req(proof), buyer.address, noSession), true)
  assert.equal(await canReadAs(req(proof), stranger.address, noSession), false, 'a proof covers only its own wallet')
  assert.equal(await canReadAs(req({ ...proof, [READ_WALLET_HEADER]: stranger.address.toLowerCase() }), stranger.address, noSession), false, 'another wallet cannot reuse it')
  assert.equal(await canReadAs(req({ ...proof, [READ_ISSUED_HEADER]: String(issuedAt + 1) }), buyer.address, noSession), false, 'the time is signed')
  clock.at += READ_PROOF_MAX_AGE_SECONDS + 1
  assert.equal(await canReadAs(req(proof), buyer.address, noSession), false, 'it expires')
  assert.equal(await canReadAs(req({}), buyer.address, async () => [wallet]), true, 'a session for the wallet still works')
  assert.equal(await canReadAs(req({}), buyer.address, async () => { throw new Error('privy down') }), false)
})

test('the SDK prepares a message on an approval board only for the exact approved text', async t => {
  const { approvalChecks, assertApprovedText } = await import('../lib/sdk/transactions')
  const context = { chainId: 8453, board } as unknown as Parameters<typeof assertApprovedText>[0]
  const create = { kind: 'create', message: 'Hello', name: 'Ann', amount: '1' } as Parameters<typeof assertApprovedText>[2]
  let required: boolean | Error = false
  const asked: unknown[] = []
  t.mock.method(approvalChecks, 'requiresApproval', async () => { if (required instanceof Error) throw required; return required })
  const stored: Record<string, { state: string; reason?: string }> = { 'Hello|Ann': { state: 'approved' }, 'Rude|Ann': { state: 'rejected', reason: 'Keep it civil' }, 'Soon|Ann': { state: 'requested' } }
  t.mock.method(approvalChecks, 'requestFor', async (...args: unknown[]) => { asked.push(args); return (stored[`${args[2]}|${args[3]}`] ?? null) as never })
  const code = (expected: string) => (e: unknown) => (e as { code?: string }).code === expected
  await assertApprovedText(context, buyer.address, create)
  assert.equal(asked.length, 0, 'boards without approval are not checked')
  required = true
  await assertApprovedText(context, buyer.address, create)
  await assert.rejects(assertApprovedText(context, buyer.address, { ...create, name: 'Mallory' } as typeof create), code('APPROVAL_REQUIRED'))
  await assert.rejects(assertApprovedText(context, buyer.address, { ...create, message: 'Rude' } as typeof create), (e: unknown) => code('APPROVAL_REJECTED')(e) && /Keep it civil/.test((e as Error).message))
  await assert.rejects(assertApprovedText(context, buyer.address, { ...create, message: 'Soon' } as typeof create), code('APPROVAL_PENDING'))
  required = new Error('kv down')
  await assert.rejects(assertApprovedText(context, buyer.address, create), code('MODERATION_UNAVAILABLE'))
  await assertApprovedText({ ...context, chainId: 10 } as typeof context, buyer.address, create)
})
