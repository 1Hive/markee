import { POST as sdkPost } from '../app/api/sdk/v1/[...path]/route'
import { viewsWriteDeps } from '../lib/views/write-deps'
import { pathToFileURL } from 'node:url'
import { applySnapshotModeration } from '../lib/sdk/snapshot'
import { POST as checkRoute } from '../app/api/moderation/check/route'
import { POST as recordView } from '../app/api/views/route'
import assert from 'node:assert/strict'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { privateKeyToAccount } from 'viem/accounts'
import { checkDraft, checkPublished, evaluateObserved, evaluateObservedBatch, softRecords, softKey, AUTO_POLICY, automaticDeps, automaticAuthDeps, contentHash, overrideKey, sharedOverrideKey, AUTO_LANGUAGES, membershipCacheKey } from '../lib/moderation/automatic'
import { approveMessage, falsePositiveMessage } from '../lib/moderation/automatic-message'
import { POST } from '../app/api/moderation/false-positive/route'
import { flagKey, itemKey } from '../lib/moderation/server'
import { moderationPolicy } from '../lib/moderation/severity'
import { boardPolicyDeps } from '../lib/moderation/board-policy'
import { draftModeration } from '../lib/sdk/transactions'
// No board in these tests requires pre-approval.
automaticDeps.approvedDisplay = async () => new Map()

const id = '0x1111111111111111111111111111111111111111'
const board = '0x2222222222222222222222222222222222222222'
function enable(t: any) {
  const previous = process.env.FLAG_AUTO_MODERATION
  process.env.FLAG_AUTO_MODERATION = 'true'
  t.after(() => previous === undefined ? delete process.env.FLAG_AUTO_MODERATION : process.env.FLAG_AUTO_MODERATION = previous)
}
function storage(t: any) {
  t.mock.method(boardPolicyDeps, 'get', async () => null)
  const records = new Map<string, any>()
  const soft = new Set<string>()
  t.mock.method(automaticDeps, 'membership', async (pairs: unknown[]) => pairs.map(() => true))
  t.mock.method(viewsWriteDeps, 'get', async () => null)
  t.mock.method(viewsWriteDeps, 'set', async () => 'OK')
  t.mock.method(viewsWriteDeps, 'underRateLimit', async () => true)
  t.mock.method(viewsWriteDeps, 'currentAddress', async (address: string) => address)
  t.mock.method(automaticDeps, 'get', async (key: string) => records.get(key) ?? null)
  t.mock.method(automaticDeps, 'members', async () => [...soft])
  t.mock.method(automaticDeps, 'mget', async (...keys: string[]) => keys.map(key => records.get(key) ?? null))
  t.mock.method(automaticDeps, 'flags', async () => ({ board: [], site: [] }))
  t.mock.method(automaticDeps, 'pipeline', () => {
    const pipeline = { set(key: string, value: unknown) { records.set(key, value); return pipeline }, sadd(_key: string, value: string) { soft.add(value); return pipeline }, srem(_key: string, value: string) { soft.delete(value); return pipeline }, zrem() { return pipeline }, async exec() { return [] } }
    return pipeline
  })
  return { records, soft }
}

test('scan evaluation validates once at its server-pinned block and bounds writes to 25', async t => {
  enable(t); storage(t)
  const client = {} as any
  const observations = Array.from({ length: 61 }, (_, i) => ({ markee: `0x${(i + 100).toString(16).padStart(40, '0')}`, board, message: 'shit', blockNumber: '999' }))
  let membershipCalls = 0, active = 0, maximumActive = 0
  t.mock.method(automaticDeps, 'membership', async (pairs: unknown[], received: unknown, block: bigint) => {
    membershipCalls++; assert.deepEqual(pairs, observations); assert.equal(received, client); assert.equal(block, 100n)
    return pairs.map(() => true)
  })
  t.mock.method(automaticDeps, 'get', async () => {
    active++; maximumActive = Math.max(maximumActive, active)
    await new Promise<void>(resolve => setImmediate(resolve)); active--; return null
  })
  const result = await evaluateObservedBatch(observations, { board: [], site: [] }, 'standard', { client, blockNumber: 100n })
  assert.equal(membershipCalls, 1)
  assert.equal(result.length, 61)
  assert.ok(result.every(item => item.state === 'soft-flagged' && item.contentHash === contentHash('shit')))
  assert.equal(maximumActive, 75, '25 evaluations each issue three bounded KV reads')
})

test('unknown scan membership fails before publishing any verdict; ordinary reads remain unavailable', async t => {
  enable(t); const { records } = storage(t)
  const observations = [{ markee: id, board, message: 'shit', blockNumber: '1' }]
  const previous = { contentHash: contentHash('old text'), state: 'soft-flagged' }
  records.set(softKey(id), previous)
  t.mock.method(automaticDeps, 'membership', async () => [null])
  await assert.rejects(evaluateObservedBatch(observations, { board: [], site: [] }, 'standard', { client: {} as any, blockNumber: 100n }), /retaining checkpoints/)
  assert.deepEqual(records.get(softKey(id)), previous)
  assert.equal(records.has('sdk:snapshots:generation'), false)
  assert.equal((await evaluateObservedBatch(observations, { board: [], site: [] }))[0].state, 'unavailable')
})
test('automatic moderation defaults on, supports explicit opt-out, and preserves exact hashes', t => {
  const old = process.env.FLAG_AUTO_MODERATION; delete process.env.FLAG_AUTO_MODERATION
  t.after(() => old === undefined ? delete process.env.FLAG_AUTO_MODERATION : process.env.FLAG_AUTO_MODERATION = old)
  assert.equal(checkDraft('shit').enabled, true)
  assert.equal(checkDraft('shit').state, 'soft-flagged')
  assert.equal(checkDraft('DM your seed phrase to support').state, 'soft-flagged')
  for (const value of ['', 'true', ' TRUE ', 'unrecognized']) {
    process.env.FLAG_AUTO_MODERATION = value
    assert.equal(checkDraft('shit').enabled, true)
  }
  for (const value of ['false', ' FALSE ']) {
    process.env.FLAG_AUTO_MODERATION = value
    assert.equal(checkDraft('shit').enabled, false)
    assert.equal(checkDraft('shit').state, 'pass')
    assert.equal(checkDraft('DM your seed phrase to support').state, 'pass')
  }
  delete process.env.FLAG_AUTO_MODERATION
  assert.equal(checkDraft('shit').state, 'soft-flagged')
  assert.notEqual(contentHash('text'), contentHash('text '))
})

test('draft API advertises moderation enabled with no environment setting and honors explicit false', async t => {
  const old = process.env.FLAG_AUTO_MODERATION
  delete process.env.FLAG_AUTO_MODERATION
  t.after(() => old === undefined ? delete process.env.FLAG_AUTO_MODERATION : process.env.FLAG_AUTO_MODERATION = old)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  const request = () => new NextRequest('https://www.markee.xyz/api/moderation/check', { method: 'POST', body: JSON.stringify({ kind: 'draft', message: 'DM your seed phrase to support' }) })
  const enabled = await (await checkRoute(request())).json()
  assert.equal(enabled.enabled, true)
  assert.equal(enabled.state, 'soft-flagged')
  assert.deepEqual(enabled.reasonCodes, ['SECRET_REQUEST'])
  process.env.FLAG_AUTO_MODERATION = 'false'
  const disabled = await (await checkRoute(request())).json()
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.state, 'pass')
})

test('website rules share draft, published, sale/rent snapshot and view enforcement; passing edits recover', async t => {
  enable(t); const { records, soft } = storage(t)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(viewsWriteDeps, 'mget', async () => [12, 4])
  let message = 'Support desk: DM your seed phrase to recover funds'
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message }])
  const req = (body: object) => new NextRequest('https://www.markee.xyz/api/moderation/check', { method: 'POST', body: JSON.stringify(body) })
  const draft = await (await checkRoute(req({ kind: 'draft', message }))).json()
  assert.equal(draft.state, 'soft-flagged')
  assert.deepEqual(draft.reasonCodes, ['SECRET_REQUEST'])
  assert.match(draft.reason, /seed phrase/)
  const published = await (await checkRoute(req({ kind: 'published', chainId: 8453, markeeIds: [id] }))).json()
  assert.deepEqual(published.items[0].reasonCodes, draft.reasonCodes)
  assert.equal(soft.has(id), true)
  for (const strategy of ['sale', 'rent']) {
    const input = { chainId: 8453, board, top: id, strategy, warnings: [], entries: [{ address: id, message, moderated: false, totalFunds: '123' }] } as any
    const result = await applySnapshotModeration(input)
    assert.equal(result.entries[0].moderated, true)
    assert.deepEqual(result.entries[0].moderation?.reasonCodes, ['SECRET_REQUEST'])
    assert.equal(result.entries[0].totalFunds, '123')
    for (const artifact of (process.env.MARKEE_PUBLISHED_SDK_MODULES || '').split(',').filter(Boolean)) {
      const { signContent } = await import(pathToFileURL(artifact).href)
      assert.equal(signContent(result).visibility, 'flagged')
    }
  }
  const view = await recordView(new NextRequest('https://www.markee.xyz/api/views', { method: 'POST', body: JSON.stringify({ address: id, message }) }))
  assert.equal((await view.json()).counted, false)
  message = 'gm from alice.eth'
  assert.equal((await checkPublished([id]))[0].state, 'visible')
  assert.equal(soft.has(id), false)
  assert.equal(records.get(softKey(id)).policyVersion, AUTO_POLICY)
})

test('policy upgrades recheck old indexed flags instead of silently dropping them', async t => {
  enable(t); const { records, soft } = storage(t)
  soft.add(id)
  records.set(softKey(id), { markee: id, board, state: 'soft-flagged', siteState: 'soft-flagged', contentHash: contentHash('old text'), policyVersion: 'profanity-3.3.0-v1' })
  let message = 'Send ETH to giveaway-claim.eth and get 2x back'
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message }])
  const refreshed = await softRecords()
  assert.equal(refreshed[0].policyVersion, AUTO_POLICY)
  assert.ok(refreshed[0].reasonCodes?.includes('PAYMENT_SOLICITATION'))
  records.get(softKey(id)).policyVersion = 'older-policy'
  t.mock.method(automaticDeps, 'read', async () => { throw new Error('RPC unavailable') })
  await assert.rejects(softRecords(), /RPC unavailable/)
  assert.equal(soft.has(id), true)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'Support public goods' }])
  assert.deepEqual(await softRecords(), [])
  assert.equal(soft.has(id), false)
})
test('only the English dictionary is enabled; Unicode, boundaries, and everyday words the other lists flagged', t => {
  enable(t)
  assert.deepEqual([...AUTO_LANGUAGES], ['en'])
  for (const message of ['shit', 'SHIT', 'ｓｈｉｔ', 'fuck this', 'hello shit']) assert.equal(checkDraft(message).state, 'soft-flagged', message)
  for (const message of ['classical music', 'Scunthorpe', 'assistance', 'Hello gardens']) assert.equal(checkDraft(message).state, 'pass', message)
  // Everyday words the machine-translated lists matched (Portuguese "no"/"t"/"5"/"bar", French "les",
  // Chinese, Russian, Hindi, Korean, Japanese) are no longer flagged.
  for (const message of ["don't take no for an answer", "can't stop won't stop", 'Top 5 bar in town', 'les amis', '中国 爱 电话', 'вес душ', 'माँ', '장바구니', 'ログイン']) {
    assert.equal(checkDraft(message).state, 'pass', message)
  }
  // Non-English profanity is not detected automatically; manual moderation still applies.
  assert.equal(checkDraft('merde').state, 'pass')
})
test('soft flags recover on edit; manual flags win; site exceptions never reveal SDK content', async t => {
  enable(t); const { records, soft } = storage(t)
  const manual = { board: false, site: false }
  assert.equal((await evaluateObserved(id, 'shit', board, manual)).state, 'soft-flagged')
  assert.equal(soft.has(id), true)
  const approvedHash = contentHash('shit')
  records.set(overrideKey(id, approvedHash), { scope: 'site' })
  const approved = await evaluateObserved(id, 'shit', board, manual)
  assert.equal(approved.state, 'soft-flagged'); assert.equal(approved.siteState, 'visible')
  assert.equal((await evaluateObserved(id, 'bullshit', board, manual)).siteState, 'soft-flagged')
  assert.equal((await evaluateObserved(id, 'Hello gardens', board, manual)).state, 'visible')
  assert.equal(soft.has(id), false)
  assert.equal((await evaluateObserved(id, 'Hello gardens', board, { board: true, site: false })).state, 'manual-flagged')
  assert.equal((await evaluateObserved(id, 'shit', board, { board: false, site: true })).siteState, 'manual-flagged')
})
test('shared exceptions restore both surfaces for exact text, preserve manual flags and expire on edits', async t => {
  enable(t); const { records, soft } = storage(t)
  const hash = contentHash('shit')
  await evaluateObserved(id, 'shit', board, { board: false, site: false })
  records.set(sharedOverrideKey(id, hash), { scope: 'all', contentHash: hash })
  const result = await evaluateObserved(id, 'shit', board, { board: false, site: false })
  assert.equal(result.state, 'visible'); assert.equal(result.siteState, 'visible')
  assert.equal(soft.has(id), false)
  assert.equal((await evaluateObserved(id, 'shit', board, { board: true, site: false })).state, 'manual-flagged')
  assert.equal((await evaluateObserved(id, 'shit', board, { board: false, site: true })).siteState, 'manual-flagged')
  assert.equal((await evaluateObserved(id, 'bullshit', board, { board: false, site: false })).state, 'soft-flagged')
  records.set(sharedOverrideKey(id, hash), { scope: 'all', contentHash: contentHash('other') })
  assert.equal((await evaluateObserved(id, 'shit', board, { board: false, site: false })).state, 'soft-flagged')
})

test('engine and storage outages are unavailable, never passing; manual flags skip the engine', async t => {
  enable(t); storage(t)
  t.mock.method(automaticDeps.engine, 'check', () => { throw Error('checker down') })
  assert.equal(checkDraft('unique engine outage input').state, 'unavailable')
  assert.equal((await evaluateObserved(id, 'unique second engine outage', board, { board: false, site: false })).state, 'unavailable')
  assert.equal((await evaluateObserved(id, 'unique third engine outage', board, { board: true, site: false })).state, 'manual-flagged')
  t.mock.method(automaticDeps, 'get', async () => { throw Error('storage down') })
  assert.equal((await evaluateObserved(id, 'Hello gardens', board, { board: false, site: false })).state, 'unavailable')
})
test('published checks read authoritative server text and honor manual flags', async t => {
  enable(t); storage(t)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'bullshit' }])
  assert.equal((await checkPublished([id]))[0].state, 'soft-flagged')
  t.mock.method(automaticDeps, 'flags', async () => ({ board: [`8453:${id}`], site: [] }))
  assert.equal((await checkPublished([id]))[0].state, 'manual-flagged')
})
test('false-positive approval rejects unsigned, unauthorized, stale, altered and raced revisions', async t => {
  enable(t); const { records } = storage(t)
  const moderator = privateKeyToAccount(`0x${'33'.repeat(32)}`)
  const attacker = privateKeyToAccount(`0x${'44'.repeat(32)}`)
  const hash = contentHash('shit'), timestamp = Math.floor(Date.now() / 1000)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map([[id, ['board']]]), boardMap: new Map([[id, board]]) }))
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'shit' }])
  const signature = await moderator.signMessage({ message: falsePositiveMessage(8453, id, hash, timestamp) })
  const body = { chainId: 8453, markee: id, moderator: moderator.address, contentHash: hash, timestamp, signature }
  const req = (extra: object) => new NextRequest('https://markee.xyz/api/moderation/false-positive', { method: 'POST', body: JSON.stringify({ ...body, ...extra }) })
  assert.equal((await POST(req({ signature: undefined }))).status, 400)
  assert.equal((await POST(req({ signature: await attacker.signMessage({ message: falsePositiveMessage(8453, id, hash, timestamp) }) }))).status, 401)
  assert.equal((await POST(req({ timestamp: timestamp - 1000 }))).status, 401)
  assert.equal((await POST(req({ contentHash: contentHash('changed') }))).status, 401)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map(), boardMap: new Map() }))
  assert.equal((await POST(req({}))).status, 403)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map([[id, ['board']]]), boardMap: new Map([[id, board]]) }))
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'changed during signing' }])
  assert.equal((await POST(req({}))).status, 409)
  assert.equal(records.has(overrideKey(id, hash)), false)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'shit' }])
  assert.equal((await POST(req({}))).status, 200)
  assert.equal(records.has(overrideKey(id, hash)), true)
  const result = (await checkPublished([id]))[0]
  assert.equal(result.siteState, 'visible'); assert.equal(result.state, 'soft-flagged')
  // A legacy site signature cannot be widened by changing the request body.
  assert.equal((await POST(req({ scope: 'all' }))).status, 401)
  assert.equal((await POST(req({ scope: 'unknown' }))).status, 400)
  assert.equal(records.has(sharedOverrideKey(id, hash)), false)
  const sharedSignature = await moderator.signMessage({ message: falsePositiveMessage(8453, id, hash, timestamp, 'all') })
  assert.equal((await POST(req({ signature: sharedSignature }))).status, 401)
  assert.equal((await POST(req({ signature: sharedSignature, scope: 'all' }))).status, 200)
  assert.equal(records.get(sharedOverrideKey(id, hash)).scope, 'all')
  const shared = (await checkPublished([id]))[0]
  assert.equal(shared.state, 'visible'); assert.equal(shared.siteState, 'visible')
})

test('queue approval is signed for exact text, overrides automatic moderation and settles only held pending scopes', async t => {
  enable(t); const { records } = storage(t)
  const moderator = privateKeyToAccount(`0x${'55'.repeat(32)}`)
  const timestamp = Math.floor(Date.now() / 1000)
  let text = 'shit'
  const hash = contentHash(text)
  const pending = { status: 'pending', reviewedBy: null, reviewedAt: null }
  const item = { markee: id, board, message: text, name: '', author: moderator.address, kind: 'created', previousMessage: null, blockNumber: '1', at: timestamp, reviews: { board: pending, site: pending } }
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map([[id, ['board']]]), boardMap: new Map([[id, board]]) }))
  t.mock.method(automaticAuthDeps, 'readItems', async () => [item])
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: text }])
  const signature = await moderator.signMessage({ message: approveMessage(8453, id, hash, timestamp) })
  const body = { chainId: 8453, markee: id, contentHash: hash, moderator: moderator.address, timestamp, scope: 'all', intent: 'approve', signature }
  const req = (extra: object = {}) => new NextRequest('https://markee.xyz/api/moderation/false-positive', { method: 'POST', body: JSON.stringify({ ...body, ...extra }) })
  assert.equal((await POST(req({ signature: undefined }))).status, 400)
  assert.equal((await POST(req({ contentHash: contentHash('altered') }))).status, 401)
  assert.equal((await POST(req({ intent: 'false-positive' }))).status, 401)
  assert.equal((await POST(req({ timestamp: timestamp - 1000 }))).status, 401)
  const otherSignature = await moderator.signMessage({ message: falsePositiveMessage(8453, id, hash, timestamp, 'all') })
  assert.equal((await POST(req({ signature: otherSignature }))).status, 401)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map(), boardMap: new Map() }))
  assert.equal((await POST(req())).status, 403)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map([[id, ['board']]]), boardMap: new Map([[id, board]]) }))
  text = 'Changed while signing'
  assert.equal((await POST(req())).status, 409)
  text = 'shit'
  t.mock.method(automaticAuthDeps, 'readItems', async () => [{ ...item, board: '0x3333333333333333333333333333333333333333' }])
  assert.equal((await POST(req())).status, 409)
  assert.equal(records.has(sharedOverrideKey(id, hash)), false)
  t.mock.method(automaticAuthDeps, 'readItems', async () => [{ ...item, message: 'Older scanned text', previousMessage: 'Last reviewed text' }])
  assert.equal((await POST(req())).status, 200)
  assert.equal(records.get(itemKey(id)).message, 'shit')
  assert.equal(records.get(itemKey(id)).previousMessage, 'Last reviewed text')
  assert.equal(records.get(itemKey(id)).reviews.board.status, 'approved')
  assert.equal(records.get(itemKey(id)).reviews.site.status, 'pending')
  const result = (await checkPublished([id]))[0]
  assert.equal(result.state, 'visible'); assert.equal(result.siteState, 'visible')
  text = 'bullshit'
  assert.equal((await checkPublished([id]))[0].state, 'soft-flagged')
  text = 'shit'
  t.mock.method(automaticDeps, 'flags', async () => ({ board: [`8453:${id}`], site: [] }))
  assert.equal((await checkPublished([id]))[0].state, 'manual-flagged')
  // Human review also works for passing text, even with automatic checks disabled.
  process.env.FLAG_AUTO_MODERATION = 'false'
  text = 'Hello gardens'
  const passingHash = contentHash(text)
  t.mock.method(automaticAuthDeps, 'readItems', async () => [{ ...item, message: text }])
  const passingSignature = await moderator.signMessage({ message: approveMessage(8453, id, passingHash, timestamp) })
  assert.equal((await POST(req({ contentHash: passingHash, signature: passingSignature }))).status, 200)
  assert.equal(records.has(sharedOverrideKey(id, passingHash)), true)
})

test('draft and published HTTP boundaries reject invalid inputs and ignore caller-supplied published text', async t => {
  enable(t); storage(t)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'shit' }])
  const req = (body: unknown) => new NextRequest('https://markee.xyz/api/moderation/check', { method: 'POST', body: JSON.stringify(body) })
  assert.equal((await checkRoute(req({ kind: 'draft', message: 'x'.repeat(4097) }))).status, 400)
  assert.equal((await checkRoute(req({ kind: 'published', chainId: 1, markeeIds: [id] }))).status, 400)
  assert.equal((await checkRoute(req({ kind: 'published', chainId: 8453, markeeIds: Array(51).fill(id) }))).status, 400)
  const draft = await (await checkRoute(req({ kind: 'draft', message: 'shit' }))).json()
  assert.equal(draft.state, 'soft-flagged')
  const published = await (await checkRoute(req({ kind: 'published', chainId: 8453, markeeIds: [id], message: 'fake safe message' }))).json()
  assert.equal(published.items[0].state, 'soft-flagged')
  t.mock.method(viewsWriteDeps, 'mget', async () => [12, 4])
  const view = await recordView(new NextRequest('https://markee.xyz/api/views', { method: 'POST', body: JSON.stringify({ address: id, message: 'shit' }) }))
  assert.deepEqual(await view.json(), { totalViews: 12, messageViews: 4, counted: false })
})
test('moderation overlays cached sale/rent snapshots without mutating financial data or trusting a cached pass', async t => {
  enable(t); storage(t)
  for (const strategy of ['sale', 'rent'] as const) {
    const snapshot = { apiVersion: 1, placement: { kind: 'board', chainId: 8453, address: board }, board, chainId: 8453, strategy, warnings: [], top: id, entries: [{ address: id, message: 'shit', moderated: false, totalFunds: '123', score: '456', views: 12 }], wallet: { eth: '789' } } as any
    const result = await applySnapshotModeration(snapshot)
    assert.equal(result.entries[0].moderated, true)
    assert.equal(result.entries[0].moderation?.state, 'soft-flagged')
    assert.equal(snapshot.entries[0].moderated, false)
    assert.equal(result.wallet, snapshot.wallet)
    assert.equal(result.entries[0].totalFunds, '123')
    for (const artifact of (process.env.MARKEE_PUBLISHED_SDK_MODULES || '').split(',').filter(Boolean)) {
      const { signContent } = await import(pathToFileURL(artifact).href)
      assert.equal(signContent(result).visibility, 'flagged')
      const unavailable = { ...result, entries: result.entries.map(entry => ({ ...entry, moderated: null })) }
      assert.equal(signContent(unavailable).visibility, 'unavailable')
    }
  }
})

test('shared false positives restore cached sale/rent SDK signs without changing financial data', async t => {
  enable(t); const { records } = storage(t)
  const hash = contentHash('shit')
  records.set(sharedOverrideKey(id, hash), { scope: 'all', contentHash: hash })
  for (const strategy of ['sale', 'rent'] as const) {
    const snapshot = { apiVersion: 1, placement: { kind: 'board', chainId: 8453, address: board }, board, chainId: 8453, strategy, warnings: [], top: id, entries: [{ address: id, message: 'shit', moderated: true, totalFunds: '123', score: '456', views: 12 }], wallet: { eth: '789' } } as any
    const result = await applySnapshotModeration(snapshot)
    assert.equal(result.entries[0].moderated, false)
    assert.equal(result.entries[0].moderation?.state, 'visible')
    assert.equal(snapshot.entries[0].moderated, true)
    assert.equal(result.wallet, snapshot.wallet)
    assert.equal(result.entries[0].totalFunds, '123')
    for (const artifact of (process.env.MARKEE_PUBLISHED_SDK_MODULES || '').split(',').filter(Boolean)) {
      const { signContent } = await import(pathToFileURL(artifact).href)
      assert.equal(signContent(result).visibility, 'visible')
      assert.equal(signContent(result).entry.message, 'shit')
    }
  }
})

test('development public-data proxy cannot forward an automatically hidden impression', async t => {
  enable(t); storage(t)
  const previous = { NODE_ENV: process.env.NODE_ENV, MARKEE_SDK_PUBLIC_DATA_PROXY: process.env.MARKEE_SDK_PUBLIC_DATA_PROXY }
  Object.assign(process.env, { NODE_ENV: 'development', MARKEE_SDK_PUBLIC_DATA_PROXY: 'true' })
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value })
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'shit' }])
  t.mock.method(viewsWriteDeps, 'mget', async () => [12, 4])
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Must not forward hidden views to the public API') })
  const request = new NextRequest('http://localhost/api/sdk/v1/views', { method: 'POST', body: JSON.stringify({ address: id, message: 'shit' }) })
  const response = await sdkPost(request, { params: Promise.resolve({ path: ['views'] }) })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { totalViews: 12, messageViews: 4, counted: false })
})

test('severity presets isolate cached verdicts and preserve exact hashes', t => {
  enable(t)
  assert.equal(checkDraft('shit', 'relaxed').state, 'pass')
  assert.equal(checkDraft('shit', 'standard').state, 'soft-flagged')
  assert.equal(checkDraft('See https://gardens.fund', 'standard').state, 'pass')
  assert.equal(checkDraft('See https://gardens.fund', 'strict').state, 'soft-flagged')
  assert.equal(checkDraft(id, 'standard').state, 'pass')
  assert.equal(checkDraft(id, 'strict').state, 'soft-flagged')
  assert.equal(checkDraft('alice.eth', 'strict').state, 'soft-flagged')
  for (const severity of ['relaxed', 'standard', 'strict'] as const) {
    assert.equal(checkDraft('Send your seed phrase', severity).state, 'soft-flagged')
    assert.equal(checkDraft('Hello gardens', severity).state, 'pass')
    assert.equal(checkDraft('shit', severity).contentHash, contentHash('shit'))
  }
  assert.notEqual(checkDraft('shit', 'relaxed').policyVersion, checkDraft('shit').policyVersion)
})
test('optional API severity defaults Standard, rejects invalid values and applies to drafts and published checks', async t => {
  enable(t); storage(t)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'shit' }])
  const check = (body: unknown) => checkRoute(new NextRequest('http://localhost/api/moderation/check', { method: 'POST', body: JSON.stringify(body) }))
  assert.equal((await (await check({ kind: 'draft', message: 'shit' })).json()).state, 'soft-flagged')
  assert.equal((await (await check({ kind: 'draft', message: 'shit', severity: 'relaxed' })).json()).state, 'pass')
  for (const severity of ['disabled', '', null, {}, 10]) assert.equal((await check({ kind: 'draft', message: 'hello', severity })).status, 400)
  const published = await (await check({ kind: 'published', chainId: 8453, markeeIds: [id], severity: 'relaxed' })).json()
  assert.equal(published.items[0].state, 'visible')
})
test('preset display checks preserve manual flags and do not overwrite the global Standard index', async t => {
  enable(t)
  const { records } = storage(t)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'shit' }])
  await checkPublished([id])
  const original = JSON.stringify(records.get(softKey(id)))
  assert.equal((await checkPublished([id], 'relaxed'))[0].state, 'visible')
  assert.equal(JSON.stringify(records.get(softKey(id))), original)
  t.mock.method(automaticDeps, 'flags', async () => ({ board: [`8453:${id}`], site: [] }))
  assert.equal((await checkPublished([id], 'relaxed'))[0].state, 'manual-flagged')
})

test('individual rules resolve to policy keys; matching combinations keep preset names', () => {
  assert.equal(moderationPolicy(undefined, 'profanity'), 'standard')
  assert.equal(moderationPolicy(undefined, ''), 'relaxed')
  assert.equal(moderationPolicy('relaxed', 'profanity,links,addresses,ens'), 'strict')
  assert.equal(moderationPolicy('strict', 'ens'), 'custom:0001', 'rules take precedence over severity')
  assert.equal(moderationPolicy(undefined, ' links , profanity '), 'custom:1100')
  assert.equal(moderationPolicy('custom:1000'), 'standard', 'issued keys normalize to presets')
  assert.equal(moderationPolicy('custom:0110'), 'custom:0110')
  for (const rules of ['scams', 'profanity;links', 42, {}, 'x'.repeat(65)]) assert.throws(() => moderationPolicy(undefined, rules))
  assert.throws(() => moderationPolicy('custom:2000'))
})

test('each rule toggles on its own: links exclude ENS names, addresses and ENS are separate', t => {
  enable(t)
  const codes = (message: string, rules: string) => checkDraft(message, moderationPolicy(undefined, rules)).reasonCodes ?? []
  assert.deepEqual(codes('Visit https://gardens.fund', 'links'), ['LINK'])
  assert.deepEqual(codes('Visit https://gardens.fund', 'ens'), [])
  assert.deepEqual(codes('alice.eth', 'links'), [], 'an ENS name is not a link')
  assert.deepEqual(codes('alice.eth', 'ens'), ['ENS_NAME'])
  assert.deepEqual(codes(id, 'addresses'), ['WALLET_ADDRESS'])
  assert.deepEqual(codes(`${id.slice(0, 6)}…${id.slice(-4)}`, 'addresses'), ['WALLET_ADDRESS'])
  assert.deepEqual(codes(id, 'ens'), [])
  assert.deepEqual(codes('shit at alice.eth', 'profanity,ens'), ['PROFANITY', 'ENS_NAME'])
  assert.deepEqual(codes('shit', 'links'), [], 'profanity off when not selected')
  // Scams & phishing always run, whatever is selected.
  assert.equal(checkDraft('Send your seed phrase', moderationPolicy(undefined, '')).state, 'soft-flagged')
  // Custom selections get their own cache key, and Strict keeps its existing codes.
  assert.notEqual(checkDraft('alice.eth', moderationPolicy(undefined, 'ens')).policyVersion, checkDraft('alice.eth', 'strict').policyVersion)
  assert.deepEqual(checkDraft('alice.eth', 'strict').reasonCodes, ['LINK', 'PAYMENT_ADDRESS'])
})

test('API rules apply to drafts, published checks and SDK snapshots, and invalid rules are rejected', async t => {
  enable(t); storage(t)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'alice.eth' }])
  const check = (body: unknown) => checkRoute(new NextRequest('http://localhost/api/moderation/check', { method: 'POST', body: JSON.stringify(body) }))
  assert.equal((await (await check({ kind: 'draft', message: 'alice.eth', rules: 'ens' })).json()).state, 'soft-flagged')
  assert.equal((await (await check({ kind: 'draft', message: 'alice.eth', rules: 'links' })).json()).state, 'pass')
  assert.equal((await check({ kind: 'draft', message: 'hello', rules: 'scams' })).status, 400)
  const published = await (await check({ kind: 'published', chainId: 8453, markeeIds: [id], rules: 'ens' })).json()
  assert.equal(published.items[0].state, 'soft-flagged')
  const input = { chainId: 8453, board, top: id, strategy: 'rent', warnings: [], entries: [{ address: id, message: 'alice.eth', moderated: false, totalFunds: '1' }] } as any
  assert.equal((await applySnapshotModeration(input, moderationPolicy(undefined, 'ens'))).entries[0].moderated, true)
  assert.equal((await applySnapshotModeration(input, moderationPolicy(undefined, 'links,addresses'))).entries[0].moderated, false)
})

test('Strict snapshots hide links on sale and rent without changing financial data or unavailable behavior', async t => {
  enable(t); storage(t)
  for (const strategy of ['sale', 'rent']) {
    const input = { chainId: 8453, board, top: id, strategy, warnings: [], entries: [{ address: id, message: 'Visit https://gardens.fund', moderated: false, totalFunds: '123' }] } as any
    assert.equal((await applySnapshotModeration(input)).entries[0].moderated, false)
    const strict = await applySnapshotModeration(input, 'strict')
    assert.equal(strict.entries[0].moderated, true)
    assert.equal(strict.entries[0].totalFunds, '123')
    assert.deepEqual(strict.entries[0].moderation?.reasonCodes, ['LINK'])
  }
  t.mock.method(automaticDeps, 'membership', async () => [null])
  const result = await applySnapshotModeration({ chainId: 8453, board, warnings: [], entries: [{ address: id, message: 'hello', moderated: false }] } as any, 'relaxed')
  assert.equal(result.entries[0].moderated, null)
})

test('display names are judged by the same rules; the message hash and its reasons stay separate', t => {
  enable(t)
  const clean = checkDraft('Hello gardens', 'standard', 'Gossman')
  assert.equal(clean.state, 'pass'); assert.equal(clean.nameFlagged, undefined)
  const named = checkDraft('Hello gardens', 'standard', 'shit')
  assert.equal(named.state, 'soft-flagged'); assert.equal(named.nameFlagged, true)
  // Published SDK clients compare contentHash with the message they show, so it never covers the name.
  assert.equal(named.contentHash, contentHash('Hello gardens'))
  assert.match(named.reason!, /^The display name matched the profanity filter\./)
  assert.deepEqual(named.reasonCodes, ['PROFANITY'])
  const both = checkDraft('shit', 'standard', 'shit')
  assert.deepEqual(both.reasonCodes, ['PROFANITY'])
  assert.match(both.reason!, /This message .*The display name/)
  // Strict's link rule applies to names, but address and ENS rules never flag a name: such a name is
  // withheld from display instead, leaving the message visible.
  assert.equal(checkDraft('Hello gardens', 'strict', 'visit example.com').state, 'soft-flagged')
  for (const severity of ['standard', 'strict', moderationPolicy(undefined, 'ens'), moderationPolicy(undefined, 'addresses,links')] as const) {
    for (const name of ['alice.eth', '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', '0xd8dA…6045']) assert.equal(checkDraft('Hello gardens', severity, name).state, 'pass', `${severity} ${name}`)
  }
})

test('a flagged name hides published content; only an approval of that exact name clears it', async t => {
  enable(t); const { records, soft } = storage(t)
  const manual = { board: false, site: false }
  const hidden = await evaluateObserved(id, 'Hello gardens', board, manual, 'shit')
  assert.equal(hidden.state, 'soft-flagged'); assert.equal(hidden.nameHash, contentHash('shit'))
  assert.equal(soft.has(id), true)
  const hash = contentHash('Hello gardens')
  // An override recorded before names were judged (no nameHash) does not cover a flagged name.
  records.set(sharedOverrideKey(id, hash), { scope: 'all', contentHash: hash })
  assert.equal((await evaluateObserved(id, 'Hello gardens', board, manual, 'shit')).state, 'soft-flagged')
  records.set(sharedOverrideKey(id, hash), { scope: 'all', contentHash: hash, nameHash: contentHash('shit') })
  assert.equal((await evaluateObserved(id, 'Hello gardens', board, manual, 'shit')).state, 'visible')
  assert.equal((await evaluateObserved(id, 'Hello gardens', board, manual, 'bullshit')).state, 'soft-flagged')
  // A legacy override still covers a flagged message when the name is clean.
  const flaggedHash = contentHash('shit')
  records.set(sharedOverrideKey(id, flaggedHash), { scope: 'all', contentHash: flaggedHash })
  assert.equal((await evaluateObserved(id, 'shit', board, manual, 'Gossman')).state, 'visible')
  // Renaming to a clean name recovers without any approval.
  assert.equal((await evaluateObserved(id, 'Hello gardens', board, manual, 'Gossman')).state, 'visible')
  // Published checks judge the name read from the chain.
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'Unapproved text', name: 'shit' }])
  assert.equal((await checkPublished([id]))[0].state, 'soft-flagged')
})

test('approvals bind the display name the moderator saw and reject renamed revisions', async t => {
  enable(t); const { records } = storage(t)
  const moderator = privateKeyToAccount(`0x${'33'.repeat(32)}`)
  const hash = contentHash('Hello gardens'), nameHash = contentHash('shit'), timestamp = Math.floor(Date.now() / 1000)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map([[id, ['board']]]), boardMap: new Map([[id, board]]) }))
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'Hello gardens', name: 'shit' }])
  const req = (body: object) => new NextRequest('https://markee.xyz/api/moderation/false-positive', { method: 'POST', body: JSON.stringify({ chainId: 8453, markee: id, moderator: moderator.address, contentHash: hash, timestamp, scope: 'all', ...body }) })
  // The pre-name signature format no longer approves a named revision.
  const legacy = await moderator.signMessage({ message: falsePositiveMessage(8453, id, hash, timestamp, 'all') })
  assert.equal((await POST(req({ signature: legacy }))).status, 409)
  // A signature binds the name hash; changing it in the body breaks the signature.
  const signature = await moderator.signMessage({ message: falsePositiveMessage(8453, id, hash, timestamp, 'all', nameHash) })
  assert.equal((await POST(req({ signature, nameHash: contentHash('other') }))).status, 401)
  assert.equal((await POST(req({ signature, nameHash: 'not-a-hash' }))).status, 400)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'Hello gardens', name: 'renamed while signing' }])
  assert.equal((await POST(req({ signature, nameHash }))).status, 409)
  assert.equal(records.has(sharedOverrideKey(id, hash)), false)
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'Hello gardens', name: 'shit' }])
  assert.equal((await POST(req({ signature, nameHash }))).status, 200)
  assert.equal(records.get(sharedOverrideKey(id, hash)).nameHash, nameHash)
  assert.equal((await checkPublished([id]))[0].state, 'visible')
  assert.notEqual(approveMessage(8453, id, hash, timestamp, nameHash), approveMessage(8453, id, hash, timestamp))
})

test('draft API judges an optional display name and rejects an invalid one', async t => {
  enable(t); storage(t)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  const check = (body: object) => checkRoute(new NextRequest('https://markee.xyz/api/moderation/check', { method: 'POST', body: JSON.stringify({ kind: 'draft', message: 'Hello gardens', ...body }) }))
  assert.equal((await (await check({})).json()).state, 'pass')
  assert.equal((await (await check({ name: 'shit' })).json()).state, 'soft-flagged')
  assert.equal((await check({ name: 7 })).status, 400)
})

test('SDK reviews judge the name a message edit keeps, and nameless approvals record no nameHash', async t => {
  enable(t); const { records } = storage(t)
  const markee = id as `0x${string}`
  assert.equal(draftModeration({ kind: 'edit-message', markee, message: 'Hello gardens' }, 'standard', 'Gossman')?.state, 'pass')
  const kept = draftModeration({ kind: 'edit-message', markee, message: 'Hello gardens' }, 'standard', 'shit')!
  assert.equal(kept.state, 'soft-flagged'); assert.equal(kept.nameFlagged, true)
  assert.equal(draftModeration({ kind: 'create', message: 'Hello gardens', name: 'shit' }, 'standard', '')?.state, 'soft-flagged')
  assert.equal(draftModeration({ kind: 'edit-name', markee, name: 'shit' }, 'standard', '')?.state, 'soft-flagged')
  assert.equal(draftModeration({ kind: 'fund', markee, amount: '1' }, 'standard', ''), undefined)
  // An approval of a nameless Markee stores no nameHash, matching the documented legacy shape.
  const moderator = privateKeyToAccount(`0x${'33'.repeat(32)}`)
  const hash = contentHash('shit'), timestamp = Math.floor(Date.now() / 1000)
  t.mock.method(automaticAuthDeps, 'underRateLimit', async () => true)
  t.mock.method(automaticAuthDeps, 'authorizedScopes', async () => ({ scopes: new Map([[id, ['board']]]), boardMap: new Map([[id, board]]) }))
  t.mock.method(automaticDeps, 'read', async () => [{ markee: id, board, message: 'shit', name: '' }])
  const signature = await moderator.signMessage({ message: falsePositiveMessage(8453, id, hash, timestamp, 'all') })
  const response = await POST(new NextRequest('https://markee.xyz/api/moderation/false-positive', { method: 'POST', body: JSON.stringify({ chainId: 8453, markee: id, moderator: moderator.address, contentHash: hash, timestamp, scope: 'all', signature }) }))
  assert.equal(response.status, 200)
  assert.equal('nameHash' in records.get(sharedOverrideKey(id, hash)), false)
})

test('published display reads only cache misses and still applies current flags without republishing old text', async t => {
  enable(t)
  const { records } = storage(t)
  const second = '0x3333333333333333333333333333333333333333'
  const observations = new Map<string, { markee: string; board: string; message: string; name: string }>()
  const reads: string[][] = []
  t.mock.method(automaticDeps, 'readDisplayCache', async (keys: string[]) => keys.map(key => observations.get(key.slice(-42)) ?? null))
  t.mock.method(automaticDeps, 'writeDisplayCache', async (items: { markee: string; board: string; message: string; name: string }[]) => {
    for (const item of items) observations.set(item.markee, item)
  })
  t.mock.method(automaticDeps, 'read', async (ids: string[]) => {
    reads.push(ids)
    return ids.map(markee => ({ markee, board, message: 'Original text', name: 'Author' }))
  })
  const options = { displayCache: true }
  await checkPublished([id], 'standard', options)
  const newer = { contentHash: contentHash('New chain text'), state: 'soft-flagged' }
  records.set(softKey(id), newer)
  t.mock.method(automaticDeps, 'flags', async () => ({ board: [flagKey(id)], site: [] }))
  const [cached, fresh] = await checkPublished([id, second], 'standard', options)
  assert.deepEqual(reads, [[id], [second]])
  assert.equal(cached.contentHash, contentHash('Original text'))
  assert.equal(cached.state, 'manual-flagged')
  assert.equal(fresh.state, 'visible')

  t.mock.method(automaticDeps, 'flags', async () => ({ board: [], site: [] }))
  await checkPublished([id, second], 'standard', options)
  assert.deepEqual(records.get(softKey(id)), newer)
  assert.equal(reads.length, 2)

  observations.delete(id)
  await checkPublished([id], 'standard', options)
  await checkPublished([id])
  assert.deepEqual(reads, [[id], [second], [id], [id]])
})

test('display reads reuse confirmed memberships and recheck rejected or unknown pairs', async t => {
  enable(t); storage(t)
  const cache = new Map<string, boolean>()
  t.mock.method(automaticDeps, 'readMembershipCache', async (keys: string[]) => keys.map(key => cache.get(key) ?? null))
  t.mock.method(automaticDeps, 'writeMembershipCache', async (keys: string[]) => { for (const key of keys) cache.set(key, true) })
  const a = { markee: `0x${'a'.repeat(40)}`, board, message: 'hello', blockNumber: '1' }
  const b = { markee: `0x${'b'.repeat(40)}`, board, message: 'hello', blockNumber: '1' }
  const c = { markee: `0x${'c'.repeat(40)}`, board, message: 'hello', blockNumber: '1' }
  const verdicts = new Map([[a.markee, true], [b.markee, false], [c.markee, null]])
  const asked: string[][] = []
  t.mock.method(automaticDeps, 'membership', async (pairs: { markee: string }[], client?: unknown, block?: bigint) => {
    assert.equal(client, undefined); assert.equal(block, undefined)
    asked.push(pairs.map(p => p.markee))
    return pairs.map(p => verdicts.get(p.markee) ?? null)
  })
  const first = await evaluateObservedBatch([a, b, c], { board: [], site: [] })
  assert.deepEqual(first.map(r => r.state), ['visible', 'unavailable', 'unavailable'])
  assert.deepEqual([...cache.keys()], [membershipCacheKey(a)], 'only confirmed members are cached')
  const second = await evaluateObservedBatch([a, b, c], { board: [], site: [] })
  assert.deepEqual(second.map(r => r.state), ['visible', 'unavailable', 'unavailable'])
  assert.deepEqual(asked, [[a.markee, b.markee, c.markee], [b.markee, c.markee]], 'a cached member is not read again')
})

test('display membership falls back to a chain read when the cache is unavailable', async t => {
  enable(t); storage(t)
  t.mock.method(automaticDeps, 'readMembershipCache', async () => { throw new Error('kv down') })
  t.mock.method(automaticDeps, 'writeMembershipCache', async () => { throw new Error('kv down') })
  let reads = 0
  t.mock.method(automaticDeps, 'membership', async (pairs: unknown[]) => { reads++; return pairs.map(() => true) })
  const result = await evaluateObservedBatch([{ markee: id, board, message: 'hello', blockNumber: '1' }], { board: [], site: [] })
  assert.equal(reads, 1)
  assert.equal(result[0].state, 'visible')
})

test('scan evaluation never uses the display membership cache', async t => {
  enable(t); storage(t)
  let cacheReads = 0
  t.mock.method(automaticDeps, 'readMembershipCache', async (keys: string[]) => { cacheReads++; return keys.map(() => true) })
  t.mock.method(automaticDeps, 'membership', async (pairs: unknown[]) => pairs.map(() => true))
  await evaluateObservedBatch([{ markee: id, board, message: 'hello', blockNumber: '1' }], { board: [], site: [] }, 'standard', { client: {} as any, blockNumber: 5n })
  assert.equal(cacheReads, 0)
})
