import 'server-only'
import { randomUUID } from 'node:crypto'
import { kv } from '@vercel/kv'
import {
  APPROVAL_CHAIN_ID, APPROVED_TTL_SECONDS, REJECTED_TTL_SECONDS, REQUEST_TTL_SECONDS, approvalHash,
  type ApprovalRequest, type ApprovalReviewAction,
} from './approval-message'
import { isBlankMessage, type ModerationItem } from './queue'
import { parseAbi, type Address } from 'viem'
import { flagKey, getModerationClient, readFlagged } from './server'

const PREFIX = `moderation:approval`
export const APPROVAL_BOARDS_KEY = `${PREFIX}:boards:${APPROVAL_CHAIN_ID}`
export const approvalModeKey = (board: string) => `${PREFIX}:mode:${APPROVAL_CHAIN_ID}:${board.toLowerCase()}`
export const approvalRequestKey = (board: string, requester: string, hash: string) => `${PREFIX}:request:${APPROVAL_CHAIN_ID}:${board.toLowerCase()}:${requester.toLowerCase()}:${hash}`
export const approvalPendingKey = (board: string) => `${PREFIX}:pending:${APPROVAL_CHAIN_ID}:${board.toLowerCase()}`
export const approvalRequesterKey = (wallet: string) => `${PREFIX}:by:${APPROVAL_CHAIN_ID}:${wallet.toLowerCase()}`
export const approvalApprovedKey = (board: string) => `${PREFIX}:approved:${APPROVAL_CHAIN_ID}:${board.toLowerCase()}`
// The wallets holding a live approval of one text on a board, scored by expiry, so taking one wallet's
// approval away leaves the text approved for the others.
export const approvalApprovedByKey = (board: string, hash: string) => `${PREFIX}:approved-by:${APPROVAL_CHAIN_ID}:${board.toLowerCase()}:${hash}`
export const approvalDisplayKey = (markee: string) => `${PREFIX}:display:${APPROVAL_CHAIN_ID}:${markee.toLowerCase()}`
export const approvalUnapprovedKey = (board: string) => `${PREFIX}:unapproved:${APPROVAL_CHAIN_ID}:${board.toLowerCase()}`
export const approvalTopKey = (board: string) => `${PREFIX}:top:${APPROVAL_CHAIN_ID}:${board.toLowerCase()}`
export const approvalLockKey = (scope: string) => `${PREFIX}:lock:${APPROVAL_CHAIN_ID}:${scope.toLowerCase()}`

export interface ApprovalMode { required: boolean; updatedAt: number; updatedBy: string }
// The text a Markee shows on a board that requires approval: the last text approved for it.
export interface ApprovedDisplay { board: string; message: string; name: string; hash: string; at: number }
// The last approved message that led the board. When the Markee the contract ranks first has nothing
// approved (`heldBy`), the board keeps showing this message in its place.
export interface ApprovedTop { markee: string; message: string; name: string; heldBy?: string }
export type DisplayVerdict =
  // The published text is the approved one.
  | { status: 'approved' }
  // The published text is not approved, so the last approved text is shown in its place.
  // `standIn` marks the board's last approved leading message shown for a Markee with nothing approved.
  | { status: 'substituted'; message: string; name: string; standIn?: true }
  // Nothing was ever approved for this Markee.
  | { status: 'none' }

const BOARD_ABI = parseAbi([
  'function getTopMarkees(uint256 limit) view returns (address[], uint256[])',
  'function markeeCount() view returns (uint256)',
  'function getMarkees(uint256 offset, uint256 limit) view returns (address[])',
])
const MARKEE_ABI = parseAbi(['function message() view returns (string)', 'function name() view returns (string)'])
const SNAPSHOT_PAGE = 1000n
const SNAPSHOT_CHUNK = 250

// Everything live on the board when its owner switches approval on is taken as approved.
async function readBoardMessages(board: string): Promise<{ top: string | null; messages: { markee: string; message: string; name: string }[] }> {
  const client = getModerationClient()
  const address = board as Address
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 })
  const total = await client.readContract({ address, abi: BOARD_ABI, functionName: 'markeeCount', blockNumber })
  const [[top]] = await client.readContract({ address, abi: BOARD_ABI, functionName: 'getTopMarkees', args: [1n], blockNumber })
  const markees: string[] = []
  for (let offset = 0n; offset < total; offset += SNAPSHOT_PAGE) {
    markees.push(...await client.readContract({ address, abi: BOARD_ABI, functionName: 'getMarkees', args: [offset, SNAPSHOT_PAGE], blockNumber }))
  }
  const messages: { markee: string; message: string; name: string }[] = []
  for (let start = 0; start < markees.length; start += SNAPSHOT_CHUNK) {
    const slice = markees.slice(start, start + SNAPSHOT_CHUNK)
    const reads = await client.multicall({
      blockNumber, batchSize: 0, allowFailure: false,
      contracts: slice.flatMap(markee => [
        { address: markee as Address, abi: MARKEE_ABI, functionName: 'message' as const },
        { address: markee as Address, abi: MARKEE_ABI, functionName: 'name' as const },
      ]),
    })
    slice.forEach((markee, i) => messages.push({ markee: markee.toLowerCase(), message: reads[i * 2], name: reads[i * 2 + 1] }))
  }
  return { top: top ? top.toLowerCase() : null, messages }
}

async function readTop(board: string): Promise<string | null> {
  const [[top]] = await getModerationClient().readContract({ address: board as Address, abi: BOARD_ABI, functionName: 'getTopMarkees', args: [1n] })
  return top ? top.toLowerCase() : null
}

export const approvalDeps = {
  now: () => Math.floor(Date.now() / 1000),
  get: <T>(key: string) => kv.get<T>(key),
  mget: <T>(keys: string[]) => kv.mget<(T | null)[]>(...keys),
  set: (key: string, value: unknown, ttlSeconds?: number) => ttlSeconds ? kv.set(key, value, { ex: ttlSeconds }) : kv.set(key, value),
  sadd: (key: string, member: string) => kv.sadd(key, member),
  srem: (key: string, member: string) => kv.srem(key, member),
  smembers: (key: string) => kv.smembers(key),
  sismember: (key: string, member: string) => kv.sismember(key, member),
  zadd: (key: string, score: number, member: string) => kv.zadd(key, { score, member }),
  zrem: (key: string, members: string[]) => kv.zrem(key, ...members),
  zrange: (key: string) => kv.zrange<string[]>(key, 0, -1),
  zscore: (key: string, member: string) => kv.zscore(key, member),
  zremrangebyscore: (key: string, min: number, max: number) => kv.zremrangebyscore(key, min, max),
  del: (key: string) => kv.del(key),
  expire: (key: string, ttlSeconds: number) => kv.expire(key, ttlSeconds),
  lock: async (key: string, token: string, ttlSeconds: number) => (await kv.set(key, token, { nx: true, ex: ttlSeconds })) === 'OK',
  unlock: (key: string, token: string): Promise<unknown> => kv.eval('if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end', [key], [token]),
  setMany: async (entries: [string, unknown][]) => {
    for (let start = 0; start < entries.length; start += 500) {
      const pipeline = kv.pipeline()
      entries.slice(start, start + 500).forEach(([key, value]) => pipeline.set(key, value))
      await pipeline.exec()
    }
  },
  readBoardMessages,
  readTop,
  flagged: () => readFlagged('board'),
}

async function exclusive<T>(scope: string, ttlSeconds: number, run: () => Promise<T>): Promise<T | 'busy'> {
  const key = approvalLockKey(scope)
  const token = randomUUID()
  if (!await approvalDeps.lock(key, token, ttlSeconds)) return 'busy'
  try {
    return await run()
  } finally {
    await approvalDeps.unlock(key, token).catch(() => {})
  }
}

export async function approvalBoards(): Promise<Set<string>> {
  return new Set(((await approvalDeps.smembers(APPROVAL_BOARDS_KEY)) ?? []).map(board => board.toLowerCase()))
}

export async function requiresApproval(board: string): Promise<boolean> {
  return !!await approvalDeps.sismember(APPROVAL_BOARDS_KEY, board.toLowerCase())
}

const MODE_LOCK_SECONDS = 65

export function saveApprovalMode(rawBoard: string, required: boolean, updatedBy: string, timestamp: number): Promise<'saved' | 'stale' | 'busy'> {
  const board = rawBoard.toLowerCase()
  return exclusive(`mode:${board}`, MODE_LOCK_SECONDS, async () => {
    const previous = await approvalDeps.get<ApprovalMode>(approvalModeKey(board))
    if (previous && previous.updatedAt >= timestamp) return 'stale'
    if (required) {
      const now = approvalDeps.now()
      const { top, messages } = await approvalDeps.readBoardMessages(board)
      const live = messages.filter(entry => !isBlankMessage(entry))
      const leader = live.find(entry => entry.markee === top)
      if (leader) await approvalDeps.set(approvalTopKey(board), { markee: leader.markee, message: leader.message, name: leader.name } satisfies ApprovedTop)
      await approvalDeps.setMany(live.map(entry => [approvalDisplayKey(entry.markee), {
        board, message: entry.message, name: entry.name, hash: approvalHash(entry.message, entry.name), at: now,
      } satisfies ApprovedDisplay]))
      await approvalDeps.del(approvalUnapprovedKey(board))
    }
    await approvalDeps.set(approvalModeKey(board), { required, updatedAt: timestamp, updatedBy: updatedBy.toLowerCase() } satisfies ApprovalMode)
    if (required) await approvalDeps.sadd(APPROVAL_BOARDS_KEY, board)
    else await approvalDeps.srem(APPROVAL_BOARDS_KEY, board)
    return 'saved'
  })
}

export interface RequestRef { board: string; requester: string; hash: string }

export async function readRequests(pairs: RequestRef[]): Promise<(ApprovalRequest | null)[]> {
  if (pairs.length === 0) return []
  const now = approvalDeps.now()
  const rows = await approvalDeps.mget<ApprovalRequest>(pairs.map(pair => approvalRequestKey(pair.board, pair.requester, pair.hash)))
  return rows.map(row => (row && row.expiresAt > now ? row : null))
}

const joined = (first: string, hash: string) => `${first.toLowerCase()}:${hash}`
const split = (member: string) => { const at = member.indexOf(':'); return [member.slice(0, at), member.slice(at + 1)] }

async function indexed(key: string, toPair: (member: string) => RequestRef): Promise<ApprovalRequest[]> {
  const members = (await approvalDeps.zrange(key)) ?? []
  const requests = await readRequests(members.map(toPair))
  const expired = members.filter((_, i) => !requests[i])
  if (expired.length) await approvalDeps.zrem(key, expired).catch(() => {})
  return requests.filter((request): request is ApprovalRequest => !!request)
}

export async function requestsBy(requester: string, board?: string): Promise<ApprovalRequest[]> {
  const requests = await indexed(approvalRequesterKey(requester), member => {
    const [memberBoard, hash] = split(member)
    return { board: memberBoard, requester, hash }
  })
  const wanted = board?.toLowerCase()
  return requests.filter(request => !wanted || request.board === wanted).sort((a, b) => b.requestedAt - a.requestedAt)
}

export async function pendingRequests(boards: string[]): Promise<ApprovalRequest[]> {
  const lists = await Promise.all(boards.map(async board => {
    const requests = await indexed(approvalPendingKey(board), member => {
      const [requester, hash] = split(member)
      return { board, requester, hash }
    })
    const settled = requests.filter(request => request.state !== 'requested')
    if (settled.length) await approvalDeps.zrem(approvalPendingKey(board), settled.map(request => joined(request.requester, request.hash))).catch(() => {})
    return requests.filter(request => request.state === 'requested')
  }))
  return lists.flat().sort((a, b) => b.requestedAt - a.requestedAt)
}

export type SubmitResult =
  | { status: 'created' | 'existing'; request: ApprovalRequest }
  | { status: 'busy' }

const SUBMIT_LOCK_SECONDS = 30

// Takes `requester`'s approval of `hash` off the board's approved set, leaving the text approved while
// another wallet still holds a live approval of it.
async function releaseApproval(board: string, requester: string, hash: string): Promise<void> {
  const byKey = approvalApprovedByKey(board, hash)
  await approvalDeps.zrem(byKey, [requester.toLowerCase()])
  await approvalDeps.zremrangebyscore(byKey, 0, approvalDeps.now())
  const holders = (await approvalDeps.zrange(byKey)) ?? []
  if (holders.length === 0) await approvalDeps.zrem(approvalApprovedKey(board), [hash])
}

// Removes the requester's own request. A rejected one is kept, so its text stays refused until it expires.
async function withdraw(request: ApprovalRequest): Promise<void> {
  const { board, requester, hash } = request
  await approvalDeps.del(approvalRequestKey(board, requester, hash))
  await Promise.all([
    approvalDeps.zrem(approvalPendingKey(board), [joined(requester, hash)]),
    approvalDeps.zrem(approvalRequesterKey(requester), [joined(board, hash)]),
  ])
  if (request.state === 'approved') await releaseApproval(board, requester, hash)
}

/**
 * Stores a wallet's request for one exact message and name. A wallet has one request per board at a time:
 * a new one replaces whatever it had there that is still waiting, or approved and not yet published. The
 * same text again returns the stored request, including a rejection, which refuses that text until it
 * expires. `replaces` is accepted from clients that sign it, but every submission replaces.
 */
export async function submitRequest(input: { board: string; message: string; name: string; requester: string; markee?: string; replaces?: string; notify?: boolean }): Promise<SubmitResult> {
  const board = input.board.toLowerCase()
  const requester = input.requester.toLowerCase()
  const hash = approvalHash(input.message, input.name)
  const result = await exclusive<SubmitResult>(`request:${board}:${requester}`, SUBMIT_LOCK_SECONDS, async () => {
    const [existing] = await readRequests([{ board, requester, hash }])
    if (existing) return { status: 'existing', request: existing }
    // One current request per wallet for a new message on the board, and one per live Markee it edits.
    const markee = input.markee?.toLowerCase()
    const current = (await requestsBy(requester, board)).filter(request => (request.markee ?? undefined) === markee
      && (request.state === 'requested' || (request.state === 'approved' && !request.publishedAt)))
    for (const request of current) await withdraw(request)
    const now = approvalDeps.now()
    const request: ApprovalRequest = {
      board, hash, message: input.message, name: input.name, requester,
      ...(input.markee ? { markee: input.markee.toLowerCase() } : {}),
      ...(input.notify ? { notify: true as const } : {}),
      state: 'requested', requestedAt: now, reviewedBy: null, reviewedAt: null, expiresAt: now + REQUEST_TTL_SECONDS,
    }
    await approvalDeps.set(approvalRequestKey(board, requester, hash), request, REQUEST_TTL_SECONDS)
    await Promise.all([
      approvalDeps.zadd(approvalPendingKey(board), now, joined(requester, hash)),
      approvalDeps.zadd(approvalRequesterKey(requester), now, joined(board, hash)),
    ])
    return { status: 'created', request }
  })
  return result === 'busy' ? { status: 'busy' } : result
}

/** The requester's request for this exact message and name on the board, if it has one that hasn't expired. */
export async function requestFor(board: string, requester: string, message: string, name: string): Promise<ApprovalRequest | null> {
  const [request] = await readRequests([{ board: board.toLowerCase(), requester: requester.toLowerCase(), hash: approvalHash(message, name) }])
  return request ?? null
}

/** Whether `requester` holds a live approval of this exact message and name on the board. */
export async function hasLiveApproval(board: string, requester: string, message: string, name: string): Promise<boolean> {
  return (await requestFor(board, requester, message, name))?.state === 'approved'
}

const REVIEW_LOCK_SECONDS = 30

export function reviewRequest(ref: RequestRef, action: ApprovalReviewAction, reviewer: string, reason?: string): Promise<ApprovalRequest | null | 'busy'> {
  const { board, requester, hash } = ref
  return exclusive(`review:${board}:${requester}:${hash}`, REVIEW_LOCK_SECONDS, async () => {
    const [existing] = await readRequests([ref])
    if (!existing) return null
    const now = approvalDeps.now()
    const ttl = action === 'approve' ? APPROVED_TTL_SECONDS : REJECTED_TTL_SECONDS
    const { reason: _previous, ...rest } = existing
    const reviewed: ApprovalRequest = {
      ...rest,
      state: action === 'approve' ? 'approved' : 'rejected',
      reviewedBy: reviewer.toLowerCase(), reviewedAt: now, expiresAt: now + ttl,
      ...(action === 'reject' && reason ? { reason } : {}),
    }
    await approvalDeps.set(approvalRequestKey(board, requester, hash), reviewed, ttl)
    await approvalDeps.zrem(approvalPendingKey(board), [joined(requester, hash)])
    if (action === 'approve') {
      await approvalDeps.zremrangebyscore(approvalApprovedKey(board), 0, now)
      await approvalDeps.zadd(approvalApprovedKey(board), reviewed.expiresAt, hash)
      await approvalDeps.zadd(approvalApprovedByKey(board, hash), reviewed.expiresAt, requester.toLowerCase())
      await approvalDeps.expire(approvalApprovedByKey(board, hash), APPROVED_TTL_SECONDS)
    } else if (existing.state === 'approved') await releaseApproval(board, requester, hash)
    return reviewed
  })
}

// `isTop` says whether the contract ranks this Markee first on its board, when the caller knows.
export interface DisplayEntry { markee: string; board: string; message: string; name?: string; owner?: string; isTop?: boolean }

/**
 * Decides what each Markee shows on boards that require approval. The contract only says which
 * Markees exist and how they rank; the text comes from what a moderator approved. Text published
 * by the wallet an approval was given to becomes the Markee's approved text. When the Markee ranked
 * first has nothing approved, it shows the last approved message that led the board. Only an
 * `authoritative` caller, one that just read the ranking from the chain, updates which message that
 * is: listings and snapshots can be a cached view of who leads. Entries on boards without the mode,
 * and blank ones, get no verdict and are shown as they are.
 */
export async function approvedDisplay(entries: DisplayEntry[], { authoritative = false }: { authoritative?: boolean } = {}): Promise<Map<string, DisplayVerdict>> {
  const verdicts = new Map<string, DisplayVerdict>()
  if (entries.length === 0) return verdicts
  const boards = await approvalBoards()
  const subject = entries.filter(entry => boards.has(entry.board.toLowerCase()) && !isBlankMessage(entry))
  if (subject.length === 0) return verdicts
  const now = approvalDeps.now()
  const hashes = subject.map(entry => approvalHash(entry.message, entry.name ?? ''))
  const stored = await approvalDeps.mget<ApprovedDisplay>(subject.map(entry => approvalDisplayKey(entry.markee)))
  const records = stored.map((record, i) => (record?.board === subject[i].board.toLowerCase() ? record : null))
  const unmatched = subject.map((_, i) => i).filter(i => records[i]?.hash !== hashes[i])
  const owned = unmatched.filter(i => subject[i].owner)
  const requests = await readRequests(owned.map(i => ({ board: subject[i].board, requester: subject[i].owner!, hash: hashes[i] })))
  const approvedFor = new Map(owned.map((i, j) => [i, requests[j]?.state === 'approved' ? requests[j]! : null]))
  await Promise.all(subject.map(async (entry, i) => {
    const key = entry.markee.toLowerCase()
    const record = records[i]
    if (record?.hash === hashes[i]) { verdicts.set(key, { status: 'approved' }); return }
    const request = approvedFor.get(i)
    if (request) {
      await approvalDeps.set(approvalDisplayKey(key), { board: request.board, message: request.message, name: request.name, hash: request.hash, at: now } satisfies ApprovedDisplay)
      if (!request.publishedAt) await approvalDeps.set(approvalRequestKey(request.board, request.requester, request.hash), { ...request, publishedAt: now }, Math.max(1, request.expiresAt - now))
      await approvalDeps.srem(approvalUnapprovedKey(request.board), flagKey(key))
      // A freshly paid approved message becomes the board's last approved leader only if the chain
      // ranks it first right now. A caller's view of the ranking can be cached, and a message paid
      // for lower down must not take the sign.
      const leads = entry.isTop !== false && await approvalDeps.readTop(request.board).then(top => top === key, () => false)
      if (leads) await approvalDeps.set(approvalTopKey(request.board), { markee: key, message: request.message, name: request.name } satisfies ApprovedTop)
      verdicts.set(key, { status: 'approved' })
      return
    }
    // Without the owner the wallet cannot be checked yet, so any live approval of this text counts.
    if (!entry.owner) {
      const expiresAt = await approvalDeps.zscore(approvalApprovedKey(entry.board), hashes[i])
      if (expiresAt && Number(expiresAt) > now) { verdicts.set(key, { status: 'approved' }); return }
    }
    verdicts.set(key, record ? { status: 'substituted', message: record.message, name: record.name } : { status: 'none' })
  }))

  const ranked = subject.filter(entry => entry.isTop === true || (entry.isTop === undefined && verdicts.get(entry.markee.toLowerCase())?.status === 'none'))
  if (ranked.length === 0) return verdicts
  const leaders = await approvedTopRecords(ranked.map(entry => entry.board))
  await Promise.all(ranked.map(async (entry, i) => {
    const key = entry.markee.toLowerCase()
    const verdict = verdicts.get(key)!
    const leader = leaders[i]
    if (verdict.status === 'none') {
      if (!leader || (entry.isTop !== true && leader.heldBy !== key)) return
      if (leader.heldBy !== key) await approvalDeps.set(approvalTopKey(entry.board), { ...leader, heldBy: key } satisfies ApprovedTop)
      verdicts.set(key, { status: 'substituted', message: leader.message, name: leader.name, standIn: true })
      return
    }
    if (!authoritative) return
    const text = verdict.status === 'substituted' ? verdict : { message: entry.message, name: entry.name ?? '' }
    if (leader?.markee === key && leader.message === text.message && leader.name === text.name && !leader.heldBy) return
    await approvalDeps.set(approvalTopKey(entry.board), { markee: key, message: text.message, name: text.name } satisfies ApprovedTop)
  }))
  return verdicts
}

/**
 * The last approved message that led each board, for surfaces that know the board's first-ranked
 * Markee. A message a moderator flagged since never stands in for another.
 */
export async function approvedTopRecords(boards: string[]): Promise<(ApprovedTop | null)[]> {
  if (boards.length === 0) return []
  const records = await approvalDeps.mget<ApprovedTop>(boards.map(approvalTopKey))
  if (!records.some(Boolean)) return records
  const flagged = new Set(await approvalDeps.flagged())
  return records.map(record => (record && !flagged.has(flagKey(record.markee)) ? record : null))
}

/** Records that the board's first-ranked Markee has nothing approved, so it shows the board's last approved message. */
export async function holdTop(board: string, markee: string, leader: ApprovedTop): Promise<void> {
  if (leader.heldBy === markee.toLowerCase()) return
  await approvalDeps.set(approvalTopKey(board), { ...leader, heldBy: markee.toLowerCase() } satisfies ApprovedTop)
}

/** The approved text stored for each Markee, for surfaces that cannot hash what the contract holds. */
export async function approvedRecords(markees: string[]): Promise<(ApprovedDisplay | null)[]> {
  return markees.length ? approvalDeps.mget<ApprovedDisplay>(markees.map(approvalDisplayKey)) : []
}

/** A moderator accepts text that was published without a request, so it becomes the Markee's approved text. */
export async function approvePublished(entry: { board: string; markee: string; message: string; name: string }): Promise<void> {
  await approvalDeps.set(approvalDisplayKey(entry.markee), {
    board: entry.board.toLowerCase(), message: entry.message, name: entry.name, hash: approvalHash(entry.message, entry.name), at: approvalDeps.now(),
  } satisfies ApprovedDisplay)
  await approvalDeps.srem(approvalUnapprovedKey(entry.board), flagKey(entry.markee))
}

/**
 * Run by the scan on the messages it just saw change. It settles approved text, leaves unapproved
 * text in the moderators' queue, and keeps the list of Markees whose published text is unapproved.
 * Sites that read text straight from the contract hide those through the public flag list.
 */
export async function enforceApproval(changed: ModerationItem[]): Promise<void> {
  const verdicts = await approvedDisplay(changed.map(item => ({ markee: item.markee, board: item.board, message: item.message, name: item.name, owner: item.author || undefined })))
  await Promise.all(changed.map(async item => {
    const verdict = verdicts.get(item.markee.toLowerCase())
    if (!verdict) return
    if (verdict.status === 'approved') {
      item.approval = 'approved'
      if (item.reviews.board.status === 'pending') item.reviews = { ...item.reviews, board: { status: 'approved', reviewedBy: null, reviewedAt: null } }
      await approvalDeps.srem(approvalUnapprovedKey(item.board), flagKey(item.markee))
      return
    }
    item.approval = 'missing'
    await approvalDeps.sadd(approvalUnapprovedKey(item.board), flagKey(item.markee))
  }))
}

/** Markees whose published text is unapproved, across every board that currently requires approval. */
export async function unapprovedKeys(): Promise<string[]> {
  const boards = [...await approvalBoards()]
  const lists = await Promise.all(boards.map(board => approvalDeps.smembers(approvalUnapprovedKey(board))))
  return [...new Set(lists.flat().map(key => String(key).toLowerCase()))]
}
