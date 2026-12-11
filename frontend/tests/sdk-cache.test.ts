import assert from 'node:assert/strict'
import test from 'node:test'
import { createDisplayCache, displayKey, stableDisplayKey, INVALIDATE, RETAIN, RETAIN_SECONDS, snapshotStorage } from '../lib/sdk/cached-display'
import { SDKError } from '../lib/sdk/validation'
import {
  BACKOFF,
  createSnapshotCache,
  PUBLISH,
  RELEASE,
  SnapshotUnavailable,
  type SnapshotStore,
} from '../lib/sdk/snapshot-cache'

function database() {
  let clock = 100000
  const data = new Map<string, { value: unknown; expires: number }>()
  const store: SnapshotStore = {
    async get<T>(key: string) {
      const item = data.get(key)
      if (!item || item.expires <= clock) return null
      return structuredClone(item.value) as T
    },
    async set(key, value, options) {
      if (options.nx && (await store.get(key)) != null) return null
      // The fake's SET must be atomic, like Redis SET NX.
      const existing = data.get(key)
      if (options.nx && existing && existing.expires > clock) return null
      data.set(key, { value: structuredClone(value), expires: clock + options.ex * 1000 })
      return 'OK'
    },
    async eval(script, keys, args) {
      if (script === RETAIN) {
        const previous = await store.get<{ updatedAt: number }>(keys[0])
        const incoming = JSON.parse(String(args[0])) as { data: { blockNumber: string }; updatedAt: number }
        if (previous && (previous.updatedAt >= Number(args[1]) || BigInt((previous as typeof incoming).data.blockNumber) > BigInt(incoming.data.blockNumber))) return 0
        await store.set(keys[0], incoming, { ex: Number(args[2]) })
        return 1
      }
      if (script === INVALIDATE) {
        if (await store.get(keys[1])) return 0
        await store.set(keys[0], args[0], { ex: 100000000 })
        await store.set(keys[1], 1, { ex: 604800 })
        return 1
      }
      if ((await store.get(keys[0])) !== args[0]) return 0
      if (script === RELEASE) {
        data.delete(keys[0])
        return 1
      }
      if (script === PUBLISH) {
        await store.set(keys[1], JSON.parse(String(args[1])), { ex: Number(args[2]) })
        return 1
      }
      if (script === BACKOFF) return store.set(keys[1], 1, { ex: Number(args[1]) })
      throw new Error('Unknown script')
    },
  }
  return {
    store,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

test('display identities isolate boards, chains, accounts and paginated pages', () => {
  const p = { kind: 'board' as const, chainId: 8453, address: '0xAb' as const }
  const first = displayKey(p, '0xCd', 0)
  assert.equal(first, displayKey({ ...p, address: '0xab' }, '0xcd', 0))
  assert.equal(stableDisplayKey(p, 0), displayKey(p, undefined, 0))
  assert.equal(new Set([first, displayKey(p), displayKey(p, '0xef', 0), displayKey(p, '0xCd', 20), displayKey({ ...p, chainId: 11155111 }, '0xCd', 0), displayKey({ ...p, address: '0xef' }, '0xCd', 0)]).size, 6)
})

test('a saved sale or rent board survives an RPC outage without retaining wallet state', async () => {
  for (const strategy of ['sale', 'rent'] as const) {
    const db = database()
    const cache = createDisplayCache(db.store, db.now)
    const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
    const account = '0x2222222222222222222222222222222222222222' as const
    const key = displayKey(placement, account)
    const boardKey = displayKey(placement)
    const data = { apiVersion: 1 as const, placement, board: placement.address, chainId: 8453,
      strategy, name: 'Saved board', minimum: '1', maxMessageBytes: 222, maxNameBytes: 22,
      revnetEnabled: true, token: null, entries: [], nextOffset: null, count: 0,
      top: null, rankedTop: null, wallet: { address: account, eth: '100' },
      warnings: [], blockNumber: '123' }
    await cache.read(key, async () => data, true)
    await cache.read(boardKey, async () => ({ ...data, wallet: null }))
    db.advance(6 * 60 * 1000)
    const unavailable = async (): Promise<typeof data> => { throw new Error('RPC capacity exhausted') }
    const fallback = await cache.read(boardKey, unavailable)
    assert.equal(fallback.stale, true)
    assert.equal(fallback.data.strategy, strategy)
    assert.equal(fallback.data.wallet, null)
    assert.equal(fallback.updatedAt, 100000)
    await cache.invalidate('8453:0xverified-receipt')
    assert.equal((await cache.read(boardKey, unavailable)).data.wallet, null)
    assert.equal((await cache.retained(boardKey))?.data.board, placement.address)
  }
})

test('an account-selected off-page rent message never enters the public retained page', async () => {
  const db = database()
  const cache = createDisplayCache(db.store, db.now)
  const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
  const account = '0x2222222222222222222222222222222222222222' as const
  const publicEntry = { address: '0x3333333333333333333333333333333333333333' as const, message: 'Public' }
  const backedEntry = { address: '0x4444444444444444444444444444444444444444' as const, message: 'Off-page account selection' }
  const data = { apiVersion: 1 as const, placement, board: placement.address, chainId: 8453,
    strategy: 'rent' as const, name: 'Rent', minimum: '1', maxMessageBytes: 222,
    maxNameBytes: 22, revnetEnabled: false, token: null, entries: [publicEntry], nextOffset: 20,
    count: 40, top: publicEntry.address, rankedTop: publicEntry.address, wallet: null,
    warnings: [], blockNumber: '123' }
  const publicKey = stableDisplayKey(placement, 0)
  await cache.read(displayKey(placement, account, 0), async () => ({ ...data,
    entries: [publicEntry, backedEntry], wallet: { address: account, backedMarkee: backedEntry.address },
  }), true)
  assert.equal(await cache.retained(publicKey), null, 'an account-only read cannot seed public retention')
  await cache.read(publicKey, async () => data)
  const retained = await cache.retained(publicKey)
  assert.deepEqual(retained?.data.entries, [publicEntry])
  assert.equal(retained?.data.wallet, null)
  assert.equal(retained?.data.nextOffset, 20)
  await db.store.set(`sdk:snapshots:v1:retained:${stableDisplayKey(placement, 20)}`,
    { data: { ...data, entries: [backedEntry] }, updatedAt: db.now() }, { ex: RETAIN_SECONDS })
  assert.equal(await cache.retained(stableDisplayKey(placement, 20)), null, 'old retained records may contain account-selected entries')
})

test('stale community display still refreshes current owner permissions', async t => {
  const { snapshot } = await import('../lib/sdk/snapshot')
  const { markeeAdapter } = await import('../lib/sdk/gardens/revenue')
  const { getEnvPublicClient } = await import('../lib/sdk/chains')
  const { zeroAddress } = await import('viem')
  const db = database()
  t.mock.method(snapshotStorage, 'get', () => db.store)
  t.mock.method(Date, 'now', () => db.now())
  const previous = { KV_REST_API_URL: process.env.KV_REST_API_URL, KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN }
  process.env.KV_REST_API_URL = 'https://unused.example'
  process.env.KV_REST_API_TOKEN = 'test'
  const account = '0x2222222222222222222222222222222222222222' as const
  const placement = { kind: 'gardens-community' as const, chainId: 8453, community: '0x1111111111111111111111111111111111111111' as const }
  let calls = 0
  t.mock.method(markeeAdapter, 'getCommunityIntegration', async () => {
    if (++calls > 1) throw new Error('RPC unavailable')
    return { integration: { status: 'not_integrated', leaderboardAddress: null, vaultAddress: null }, markeeChainId: 8453,
      revenue: { claimableAmount: '0', symbol: 'ETH' } }
  })
  let council: string = account
  t.mock.method(getEnvPublicClient(8453), 'readContract', async () => council)
  try {
    const fresh = await snapshot(placement, account)
    assert.equal(fresh.community?.permissions?.canClaim, true)
    council = zeroAddress
    db.advance(31000)
    const stale = await snapshot(placement, account)
    assert.equal(stale.freshness?.stale, true)
    assert.equal(stale.community?.permissions?.canClaim, false)
    assert.equal(stale.community?.permissions?.canActivate, false)
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})

test('a pre-deployment short-lived cache can seed the saved board during an outage', async () => {
  const db = database()
  const cache = createDisplayCache(db.store, db.now)
  const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
  const key = displayKey(placement)
  const data = { apiVersion: 1 as const, placement, board: placement.address, chainId: 8453,
    strategy: 'sale' as const, name: 'Existing board', minimum: '1', maxMessageBytes: 222,
    maxNameBytes: 22, revnetEnabled: false, token: null, entries: [], nextOffset: null,
    count: 0, top: null, rankedTop: null, wallet: null, warnings: [], blockNumber: '123' }
  await db.store.set(`sdk:snapshots:v1:initial:${key}`,
    { data, updatedAt: db.now(), freshUntil: db.now() + 30000, staleUntil: db.now() + 330000 }, { ex: 330 })
  db.advance(31000)
  const unavailable = async (): Promise<typeof data> => { throw new Error('RPC unavailable') }
  assert.equal((await cache.read(key, unavailable)).stale, true)
  assert.equal((await cache.retained(key))?.data.name, 'Existing board')
  db.advance(300000)
  assert.equal((await cache.read(key, unavailable)).data.name, 'Existing board')
})

test('an untrusted board rejection cannot be hidden by an older saved snapshot', async () => {
  const db = database()
  const cache = createDisplayCache(db.store, db.now)
  const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
  const key = displayKey(placement)
  const data = { apiVersion: 1 as const, placement, board: placement.address, chainId: 8453,
    strategy: 'sale' as const, name: 'Previously trusted', minimum: '1', maxMessageBytes: 222,
    maxNameBytes: 22, revnetEnabled: false, token: null, entries: [], nextOffset: null,
    count: 0, top: null, rankedTop: null, wallet: null, warnings: [], blockNumber: '123' }
  await cache.read(key, async () => data)
  db.advance(61000)
  await assert.rejects(cache.read(key, async () => { throw new SDKError('UNTRUSTED_FACTORY', 'Board is not trusted', 422) }),
    (error: unknown) => error instanceof SDKError && error.code === 'UNTRUSTED_FACTORY')
})

test('retained snapshots reject an older publisher and expire after the retention window', async () => {
  const db = database()
  const cache = createDisplayCache(db.store, db.now)
  const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
  const key = displayKey(placement)
  const value = (name: string) => ({ apiVersion: 1 as const, placement, board: placement.address,
    chainId: 8453, strategy: 'sale' as const, name, minimum: '1', maxMessageBytes: 222,
    maxNameBytes: 22, revnetEnabled: false, token: null, entries: [], nextOffset: null,
    count: 0, top: null, rankedTop: null, wallet: null, warnings: [], blockNumber: '123' })
  await cache.read(key, async () => value('new'))
  const current = await cache.retained(key)
  assert.ok(current)
  const old = { ...current, data: value('old'), updatedAt: current.updatedAt - 1 }
  assert.equal(await db.store.eval(RETAIN, [`sdk:snapshots:v2:retained:${key}`],
    [JSON.stringify(old), old.updatedAt, RETAIN_SECONDS]), 0)
  const olderBlock = { ...current, data: { ...value('older block'), blockNumber: '122' }, updatedAt: current.updatedAt + 1 }
  assert.equal(await db.store.eval(RETAIN, [`sdk:snapshots:v2:retained:${key}`],
    [JSON.stringify(olderBlock), olderBlock.updatedAt, RETAIN_SECONDS]), 0)
  assert.equal((await cache.retained(key))?.data.name, 'new')
  db.advance((RETAIN_SECONDS + 1) * 1000)
  assert.equal(await cache.retained(key), null)
})

test('fresh cache hits do not rewrite the retained board record', async () => {
  const db = database()
  let retains = 0
  const store: SnapshotStore = { ...db.store, eval: async (script, keys, args) => {
    if (script === RETAIN) retains++
    return db.store.eval(script, keys, args)
  } }
  const cache = createDisplayCache(store, db.now)
  const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
  const key = displayKey(placement)
  const data = { apiVersion: 1 as const, placement, board: placement.address, chainId: 8453,
    strategy: 'sale' as const, name: 'Board', minimum: '1', maxMessageBytes: 222,
    maxNameBytes: 22, revnetEnabled: false, token: null, entries: [], nextOffset: null,
    count: 0, top: null, rankedTop: null, wallet: null, warnings: [], blockNumber: '123' }
  await cache.read(key, async () => data)
  assert.equal(retains, 1)
  for (let i = 0; i < 5; i++) await cache.read(key, async () => { throw new Error('unexpected load') })
  assert.equal(retains, 1, 'cache hits must not send the snapshot to storage again')
})

test('an ordinary stale response during a concurrent refresh is not marked as retained', async () => {
  const db = database()
  const cache = createDisplayCache(db.store, db.now)
  const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
  const key = displayKey(placement, '0x2222222222222222222222222222222222222222')
  await cache.read(key, async () => 'first', true)
  db.advance(21000)
  let release!: () => void
  let started = false
  const refreshing = cache.read(key, async () => {
    started = true
    await new Promise<void>(resolve => { release = resolve })
    return 'second'
  }, true)
  while (!started) await new Promise(resolve => setImmediate(resolve))
  const concurrent = await cache.read(key, async () => 'unexpected', true)
  assert.equal(concurrent.stale, true)
  assert.equal(concurrent.refreshing, true)
  assert.equal(concurrent.retained, undefined)
  release()
  assert.equal((await refreshing).data, 'second')
})

test('an RPC outage serves a saved board without wallet values and applies current manual flags', async t => {
  const { snapshot } = await import('../lib/sdk/snapshot')
  const { prepare } = await import('../lib/sdk/transactions')
  const { getEnvPublicClient } = await import('../lib/sdk/chains')
  const { automaticDeps } = await import('../lib/moderation/automatic')
  const db = database()
  t.mock.method(snapshotStorage, 'get', () => db.store)
  const flagReader = t.mock.method(automaticDeps, 'flags', async () => ({ board: ['8453:0x3333333333333333333333333333333333333333'], site: [] }))
  t.mock.method(automaticDeps, 'approvedDisplay', async () => new Map())
  t.mock.method(automaticDeps, 'requiresApproval', async () => false)
  t.mock.method(getEnvPublicClient(8453), 'getBlockNumber', async () => { throw new Error('RPC unavailable') })
  const previous = { KV_REST_API_URL: process.env.KV_REST_API_URL, KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN, FLAG_AUTO_MODERATION: process.env.FLAG_AUTO_MODERATION }
  process.env.KV_REST_API_URL = 'https://unused.example'
  process.env.KV_REST_API_TOKEN = 'test'
  process.env.FLAG_AUTO_MODERATION = 'false'
  const placement = { kind: 'board' as const, chainId: 8453, address: '0x1111111111111111111111111111111111111111' as const }
  const account = '0x2222222222222222222222222222222222222222' as const
  const entry = { address: '0x3333333333333333333333333333333333333333' as const,
    owner: account, message: 'Saved message', name: 'Name', score: '1', totalFunds: '1',
    aggregateRate: '0', legacyFloor: '0', moderated: false, views: 1 }
  try {
    await createDisplayCache(db.store, db.now).read(displayKey(placement), async () => ({
      apiVersion: 1 as const, placement, board: placement.address, chainId: 8453,
      strategy: 'sale' as const, name: 'Saved board', minimum: '1', maxMessageBytes: 222,
      maxNameBytes: 22, revnetEnabled: true, token: null, entries: [entry], nextOffset: null,
      count: 1, top: entry.address, rankedTop: entry.address,
      wallet: null, warnings: [], blockNumber: '123',
    }))
    await createDisplayCache(db.store, db.now).invalidate('8453:0xreceipt')
    const result = await snapshot(placement, account)
    assert.equal(result.freshness?.stale, true)
    assert.equal(result.wallet, null)
    assert.equal(result.entries[0].moderated, true)
    assert.match(result.warnings.join(' '), /saved board data/)
    await assert.rejects(prepare(placement, account, { kind: 'create', message: 'New message', name: '', amount: '1' }), /RPC unavailable/)
    flagReader.mock.mockImplementation(async () => { throw new Error('Moderation database unavailable') })
    const hidden = await snapshot(placement, account)
    assert.equal(hidden.entries[0].moderated, null)
    assert.match(hidden.warnings.join(' '), /Moderation check unavailable/)
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})

test('community display reads share the cache without caching authorization or quotes', async t => {
  const { GET } = await import('../lib/sdk/gardens/community')
  const { markeeAdapter } = await import('../lib/sdk/gardens/revenue')
  const { NextRequest } = await import('next/server')
  const db = database()
  t.mock.method(snapshotStorage, 'get', () => db.store)
  let calls = 0
  t.mock.method(markeeAdapter, 'getCommunityIntegration', async () => {
    calls++
    return { integration: { status: 'not_integrated', leaderboardAddress: null, vaultAddress: null }, markeeChainId: 8453, revenue: { claimableAmount: String(calls), symbol: 'ETH' } }
  })
  const previous = { KV_REST_API_URL: process.env.KV_REST_API_URL, KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN }
  process.env.KV_REST_API_URL = 'https://unused.example'
  process.env.KV_REST_API_TOKEN = 'test'
  const request = () => new NextRequest('https://markee.example/api/sdk/v1/community?chainId=100&community=0x1111111111111111111111111111111111111111')
  try {
    assert.equal((await GET(request())).status, 200)
    assert.equal((await (await GET(request())).json()).revenue.claimableAmount, '1')
    assert.equal(calls, 1)
    await createDisplayCache(db.store).invalidate('8453:verified-admin-receipt')
    assert.equal((await (await GET(request())).json()).revenue.claimableAmount, '2')
    assert.equal(calls, 2)
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})

test('verified invalidation fences in-flight loads and replay cannot evict rebuilt data', async () => {
  const db = database()
  const cache = createDisplayCache(db.store, db.now)
  let release!: () => void
  let started = false
  const old = cache.read('rent', async () => {
    started = true
    await new Promise<void>(resolve => { release = resolve })
    return 'old'
  })
  while (!started) await new Promise(resolve => setImmediate(resolve))
  await cache.invalidate('8453:0xreceipt')
  assert.equal((await cache.read('rent', async () => 'new')).data, 'new')
  release()
  await old
  await cache.invalidate('8453:0xreceipt')
  assert.equal((await cache.read('rent', async () => 'unexpected')).data, 'new')
})

test('SDK snapshots preserve both sale and rent and reuse cached on-chain reads', async t => {
  // This fixture isolates financial caching; moderation overlays have their own default-on tests.
  const flag = process.env.FLAG_AUTO_MODERATION
  process.env.FLAG_AUTO_MODERATION = 'false'
  t.after(() => flag === undefined ? delete process.env.FLAG_AUTO_MODERATION : process.env.FLAG_AUTO_MODERATION = flag)
  const { snapshot, snapshotReaders, communityPermissions } = await import('../lib/sdk/snapshot')
  const { getEnvPublicClient } = await import('../lib/sdk/chains')
  const { signEnvelope, verifyTransaction, prepare } = await import('../lib/sdk/transactions')
  const { getMarkeeEthxAddress } = await import('../lib/sdk/gardens/streaming')
  const { zeroAddress } = await import('viem')
  const db = database()
  t.mock.method(snapshotStorage, 'get', () => db.store)
  t.mock.method(snapshotReaders, 'presentation', async () => ({ flags: [], views: [], metadata: null }))
  const { automaticDeps } = await import('../lib/moderation/automatic')
  t.mock.method(automaticDeps, 'approvedDisplay', async () => new Map())
  t.mock.method(automaticDeps, 'requiresApproval', async () => false)
  const previous = { KV_REST_API_URL: process.env.KV_REST_API_URL, KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN }
  process.env.KV_REST_API_URL = 'https://unused.example'
  process.env.KV_REST_API_TOKEN = 'test'
  const client = getEnvPublicClient(8453)
  const account = '0x1111111111111111111111111111111111111111' as const
  const sale = '0x2768BC6e90266248BD8bCF5401C36D8049CdF671' as const
  const rent = '0x0590b56430426A38D0fA065b839c10D542E75CCD' as const
  const saleV14 = '0xdF4769a9593CB8E40d0409dEF2645651412A8A97' as const
  const rentV11 = '0x3333333333333333333333333333333333333333' as const
  const rentV12 = '0x4444444444444444444444444444444444444444' as const
  const factoryV14 = '0x2222222222222222222222222222222222222222' as const
  const enabledFactories = process.env.MARKEE_SDK_FACTORIES_8453
  process.env.MARKEE_SDK_FACTORIES_8453 = factoryV14
  t.after(() => enabledFactories === undefined ? delete process.env.MARKEE_SDK_FACTORIES_8453 : process.env.MARKEE_SDK_FACTORIES_8453 = enabledFactories)
  let reads = 0
  const beaconVersions = new Set(['1.4.0', 'streaming-1.1.0', 'streaming-1.2.0'])
  let version = '1.3.0'
  let council = account
  t.mock.method(client, 'getBalance', async () => 1000n)
  t.mock.method(client, 'getBlockNumber', async () => 100n)
  t.mock.method(client, 'readContract', async ({ functionName }: { functionName: string }) => {
    reads++
    const results: Record<string, unknown> = { VERSION: version, factory: beaconVersions.has(version) ? factoryV14 : zeroAddress, isFactoryLeaderboard: true, beneficiaryAddress: account, leaderboardName: 'Test', minimumPrice: 1n, minimumMonthlyRate: 2n, maxMessageLength: 100n, maxNameLength: 30n, revNetEnabled: true, markeeCount: 0n, getTopMarkees: [[], []], topMarkee: zeroAddress,
      ETHX: getMarkeeEthxAddress(8453), HOST: zeroAddress, getAgreementClass: zeroAddress, realtimeBalanceOfNow: [100n, 0n, 0n, 123n], getFlow: [0n, 3n, 0n, 0n], backerMarkee: zeroAddress, backerDeposit: 4n, pendingSettlement: 5n, getNetFlow: -3n, balanceOf: 6n, councilSafe: council, status: 0, markeeSuccessorOf: zeroAddress }
    if (!(functionName in results)) throw new Error(`Unexpected read ${functionName}`)
    return results[functionName]
  })
  try {
    for (const [board, strategy, minimum, boardVersion] of [[sale, 'sale', '1', '1.3.0'], [rent, 'rent', '2', 'streaming-1.0.0'], [saleV14, 'sale', '1', '1.4.0'], [rentV11, 'rent', '2', 'streaming-1.1.0'], [rentV12, 'rent', '2', 'streaming-1.2.0']] as const) {
      version = boardVersion
      const p = { kind: 'board' as const, chainId: 8453, address: board }
      const first = await snapshot(p)
      const count = reads
      assert.equal(first.strategy, strategy)
      assert.equal(first.minimum, minimum)
      assert.equal(first.beneficiary, account)
      assert.equal(first.freshness?.stale, false)
      assert.deepEqual(JSON.parse(JSON.stringify(await snapshot(p))), JSON.parse(JSON.stringify(first)))
      assert.equal(reads, count)
      const wallet = await snapshot(p, account)
      const walletReads = reads
      assert.equal(wallet.wallet?.eth, '1000')
      assert.equal(wallet.wallet?.markee, '6')
      assert.equal(wallet.wallet?.ethx, strategy === 'rent' ? '100' : '0')
      assert.equal(wallet.wallet?.flowRate, strategy === 'rent' ? '3' : '0')
      await snapshot(p, account)
      assert.equal(reads, walletReads)
      if (strategy === 'sale') {
        await assert.rejects(prepare(p, account, { kind: 'create', message: 'test', name: 'test', amount: '0' }), /Minimum payment/)
        assert.ok(reads > walletReads, 'preparation must read live board state')
      }
    }
    assert.equal((await communityPermissions(8453, rent, account)).canClaim, true)
    council = zeroAddress as typeof account
    assert.equal((await communityPermissions(8453, rent, account)).canClaim, false, 'permissions must immediately reflect a new council')
    // Receipt verification invalidates only successful, exactly matching actions.
    const tx = { from: account, to: rent, chainId: 8453, value: '0x0' as const, data: '0x1234' as const, gas: '0x1000' as const }
    const id = signEnvelope({ transaction: tx, placement: { kind: 'board', chainId: 8453, address: rent }, action: { kind: 'stop' }, expiresAt: Date.now() + 1000, issuedAt: Date.now(), board: rent, token: null })
    t.mock.method(client, 'getTransaction', async () => ({ from: account, to: rent, input: tx.data, value: 0n }))
    let status = 'reverted'
    t.mock.method(client, 'getTransactionReceipt', async () => ({ status, blockNumber: 98n, logs: [] }))
    const hash = `0x${'a'.repeat(64)}` as `0x${string}`
    await verifyTransaction(id, hash)
    const p = { kind: 'board' as const, chainId: 8453, address: rent }
    const before = reads
    await snapshot(p)
    assert.equal(reads, before, 'reverted receipt must not flush cache')
    status = 'success'
    await verifyTransaction(id, hash)
    await snapshot(p)
    assert.ok(reads > before, 'confirmed action refreshes display')
    const after = reads
    await verifyTransaction(id, hash)
    await snapshot(p)
    assert.equal(reads, after, 'replay preserves rebuilt snapshot')
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})

test('independent serverless instances share one refresh for a cold key', async () => {
  const db = database()
  let count = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const load = async () => {
    count++
    await gate
    return { balance: '42' }
  }
  const winner = createSnapshotCache(db.store, db.now)('board', load)
  // Let the lease holder reach the loader before concurrent requests arrive.
  while (count === 0) await new Promise((resolve) => setImmediate(resolve))
  const results = await Promise.allSettled(
    Array.from({ length: 40 }, () => createSnapshotCache(db.store, db.now)('board', load)),
  )
  assert.equal(count, 1)
  assert.ok(
    results.every(
      (result) =>
        result.status === 'rejected' &&
        result.reason instanceof SnapshotUnavailable &&
        result.reason.retryAfter === 2,
    ),
  )
  release()
  assert.equal((await winner).data.balance, '42')
  assert.equal((await createSnapshotCache(db.store, db.now)('board', load)).data.balance, '42')
  assert.equal(count, 1)
})

test('concurrent requests receive the last successful snapshot while it refreshes', async () => {
  const db = database()
  const read = createSnapshotCache(db.store, db.now)
  await read('board', async () => 'old', 10)
  db.advance(11000)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let started = false
  const refresh = read(
    'board',
    async () => {
      started = true
      await gate
      return 'new'
    },
    10,
  )
  while (!started) await new Promise((resolve) => setImmediate(resolve))
  const concurrent = await createSnapshotCache(db.store, db.now)(
    'board',
    async () => {
      throw new Error('Must not refresh')
    },
    10,
  )
  assert.equal(concurrent.data, 'old')
  assert.equal(concurrent.stale, true)
  assert.equal(concurrent.refreshing, true)
  release()
  assert.equal((await refresh).data, 'new')
})

test('provider failures preserve balances and suppress retry storms across instances', async () => {
  const db = database()
  const read = createSnapshotCache(db.store, db.now)
  await read('wallet', async () => ({ balance: '123' }), 10, 30)
  db.advance(11000)
  let failures = 0
  const fail = async () => {
    failures++
    throw new Error('RPC unavailable')
  }
  const stale = await read<{ balance: string }>('wallet', fail, 10, 30)
  assert.equal(stale.data.balance, '123')
  assert.equal(stale.stale, true)
  await createSnapshotCache(db.store, db.now)('wallet', fail, 10, 30)
  assert.equal(failures, 1)
  db.advance(30000)
  await assert.rejects(read('wallet', fail, 10, 30), SnapshotUnavailable)
})

test('an expired lease cannot publish over a newer snapshot or release its lock', async () => {
  const db = database()
  let release!: () => void
  let started = false
  const old = createSnapshotCache(db.store, db.now)('board', async () => {
    started = true
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return 'old'
  })
  while (!started) await new Promise((resolve) => setImmediate(resolve))
  db.advance(66000)
  const newer = await createSnapshotCache(db.store, db.now)('board', async () => 'new')
  assert.equal(newer.data, 'new')
  release()
  await assert.rejects(old, SnapshotUnavailable)
  assert.equal(
    (await createSnapshotCache(db.store, db.now)('board', async () => 'unexpected')).data,
    'new',
  )
})

test('a KV outage never falls through to uncoordinated RPC reads', async () => {
  const db = database()
  let loads = 0
  db.store.get = async () => {
    throw new Error('KV unavailable')
  }
  await assert.rejects(
    createSnapshotCache(db.store, db.now)('board', async () => {
      loads++
      return 'data'
    }),
    /KV unavailable/,
  )
  assert.equal(loads, 0)
})

test('cleanup failure does not discard a successfully published snapshot', async () => {
  const db = database()
  const evaluate = db.store.eval
  db.store.eval = async (script, keys, args) => {
    if (script === RELEASE) throw new Error('Storage connection lost')
    return evaluate(script, keys, args)
  }
  const result = await createSnapshotCache(db.store, db.now)('wallet', async () => '42')
  assert.equal(result.data, '42')
  assert.equal(result.stale, false)
})

test('storage failing during refresh preserves the previously loaded balance', async () => {
  const db = database()
  const read = createSnapshotCache(db.store, db.now)
  await read('wallet', async () => '42', 10)
  db.advance(11000)
  db.store.eval = async () => {
    throw new Error('Storage connection lost')
  }
  const result = await read('wallet', async () => '43', 10)
  assert.equal(result.data, '42')
  assert.equal(result.stale, true)
})

test('forced listing refresh bypasses a fresh snapshot and concurrent refreshes share one lease', async () => {
  const db = database(), read = createSnapshotCache(db.store, db.now)
  let calls = 0
  await read('listing', async () => ++calls, 60, 300)
  db.advance(1000)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const requestedAt = db.now()
  const owner = read('listing', async () => { calls++; await gate; return calls }, 60, 300, true)
  // Let the owner acquire its distributed lease and enter the loader.
  for (let i = 0; i < 10 && calls < 2; i++) await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(read('listing', async () => ++calls, 60, 300, requestedAt), (error: unknown) => error instanceof SnapshotUnavailable && error.retryAfter === 2)
  release(); assert.equal((await owner).data, 2)
  assert.equal((await read('listing', async () => ++calls, 60, 300, requestedAt)).data, 2)
  assert.equal((await read('listing', async () => ++calls, 60, 300)).data, 2)
  assert.equal(calls, 2)
})

test('a forced refresh never settles for a load that began before it was requested', async () => {
  const db = database(), read = createSnapshotCache(db.store, db.now)
  let calls = 0
  await read('listing', async () => ++calls, 60, 300)
  db.advance(61000)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const background = read('listing', async () => { calls++; await gate; return 'before tx' }, 60, 300)
  for (let i = 0; i < 10 && calls < 2; i++) await new Promise(resolve => setImmediate(resolve))
  db.advance(1000)
  const requestedAt = db.now()
  const plain = await read('listing', async () => { throw new Error('Must not refresh') }, 60, 300)
  assert.equal(plain.refreshing, true)
  await assert.rejects(read('listing', async () => 'unexpected', 60, 300, requestedAt), SnapshotUnavailable)
  release(); assert.equal((await background).data, 'before tx')
  assert.equal((await read('listing', async () => { calls++; return 'after tx' }, 60, 300, requestedAt)).data, 'after tx')
  assert.equal((await read('listing', async () => ++calls, 60, 300)).data, 'after tx')
  assert.equal(calls, 3)
})

test('listing cache shares one full payload across address filters and rejects failed refreshes', async t => {
  const { cachedListing } = await import('../lib/leaderboards/cached')
  const { NextResponse } = await import('next/server')
  const db = database(); t.mock.method(snapshotStorage, 'get', () => db.store)
  let calls = 0
  const load = async (request: Request) => {
    assert.equal(new URL(request.url).searchParams.has('address'), false)
    calls++; return NextResponse.json({ leaderboards: [{ address: '0xabc' }, { address: '0xdef' }] })
  }
  const get = (address: string) => cachedListing(new Request(`https://markee.example/api/streaming/leaderboards?address=${address}`), 'cache:streaming:leaderboards', load, {})
  assert.deepEqual((await (await get('0xABC')).json()).leaderboards, [{ address: '0xabc' }])
  assert.deepEqual((await (await get('0xdef')).json()).leaderboards, [{ address: '0xdef' }]); assert.equal(calls, 1)
  const unavailable = await cachedListing(new Request('https://markee.example/api'), 'other', async () => NextResponse.json({ error: 'RPC failed' }, { status: 500 }), {})
  assert.equal(unavailable.status, 503)
})

test('simultaneous cold listing requests wait for one loader instead of returning an empty account', async t => {
  const { cachedListing } = await import('../lib/leaderboards/cached')
  const { NextResponse } = await import('next/server')
  const db = database(); t.mock.method(snapshotStorage, 'get', () => db.store)
  let calls = 0
  const load = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 10)); return NextResponse.json({ leaderboards: [{ address: '0xabc' }] }) }
  const results = await Promise.all(Array.from({ length: 3 }, () => cachedListing(new Request('https://markee.example/api'), 'cold', load, {})))
  assert.equal(calls, 1); assert.deepEqual(results.map(result => result.status), [200, 200, 200])
})

test('a post-transaction bust waits out an earlier in-flight refresh and reads chain state again', async t => {
  const { cachedListing } = await import('../lib/leaderboards/cached')
  const { NextResponse } = await import('next/server')
  const db = database(); t.mock.method(snapshotStorage, 'get', () => db.store)
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const load = async () => {
    const call = ++calls
    if (call === 1) await gate
    return NextResponse.json({ leaderboards: [{ address: `0x${call}` }] })
  }
  const get = () => cachedListing(new Request('https://markee.example/api?bust=1'), 'post-tx', load, {})
  const earlier = get()
  while (calls === 0) await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setTimeout(resolve, 5))
  const afterTx = get()
  release()
  assert.deepEqual((await (await earlier).json()).leaderboards, [{ address: '0x1' }])
  assert.deepEqual((await (await afterTx).json()).leaderboards, [{ address: '0x2' }])
  assert.equal(calls, 2)
})

test('ecosystem refresh and concurrent marketplace read share one published listing', async t => {
  const { GET } = await import('../app/api/ecosystem/leaderboards/route')
  const { COOPERATIVE_MULTISIG } = await import('../lib/contracts/addresses')
  const db = database(); t.mock.method(snapshotStorage, 'get', () => db.store)
  const previousUrl = process.env.KV_REST_API_URL, previousToken = process.env.KV_REST_API_TOKEN
  process.env.KV_REST_API_URL = 'https://kv-cache-test.example'
  process.env.KV_REST_API_TOKEN = 'test'
  t.after(() => {
    if (previousUrl === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = previousUrl
    if (previousToken === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = previousToken
  })
  let saleReads = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const board = { address: '0x1111111111111111111111111111111111111111', admin: COOPERATIVE_MULTISIG, topMessage: 'Current winner', totalFundsRaw: '1000' }
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    if (String(input).startsWith('https://kv-cache-test.example')) return Response.json([{ result: null }])
    if (String(input).includes('/api/forsale/leaderboards')) {
      saleReads++; await gate
      return Response.json({ leaderboards: [board] })
    }
    return Response.json({ leaderboards: [] })
  })
  const refreshed = GET(new Request('https://markee.example/api/ecosystem/leaderboards?bust=1'))
  for (let i = 0; i < 20 && !saleReads; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(saleReads, 1)
  const concurrent = GET(new Request('https://markee.example/api/ecosystem/leaderboards'))
  release()
  const results = await Promise.all([refreshed, concurrent])
  for (const response of results) {
    assert.equal(response.status, 200)
    assert.equal((await response.json()).leaderboards[0].topMessage, 'Current winner')
  }
  assert.equal(saleReads, 1, 'a concurrent cold reader must not start a second aggregate loader')
  await GET(new Request('https://markee.example/api/ecosystem/leaderboards'))
  assert.equal(saleReads, 1, 'subsequent marketplace reads must reuse the published snapshot')
})

test('migration resolution caches finished successors permanently and rechecks unmigrated boards', async t => {
  const { currentSdkBoard, migrationDeps, clearMigrationMemoryForTests } = await import('../lib/sdk/migration')
  const db = database()
  t.mock.method(snapshotStorage, 'get', () => db.store)
  const previousUrl = process.env.KV_REST_API_URL, previousToken = process.env.KV_REST_API_TOKEN
  process.env.KV_REST_API_URL = 'https://unused.example'
  process.env.KV_REST_API_TOKEN = 'test'
  t.after(() => {
    if (previousUrl === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = previousUrl
    if (previousToken === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = previousToken
    clearMigrationMemoryForTests()
  })
  const legacy = '0x4444444444444444444444444444444444444444' as const
  const successor = '0x5555555555555555555555555555555555555555' as const
  const unmigrated = '0x6666666666666666666666666666666666666666' as const
  let clock = 1_000_000
  let lookups = 0
  t.mock.method(migrationDeps, 'now', () => clock)
  t.mock.method(migrationDeps, 'boardSuccessor', async (board: string) => { lookups++; return board === legacy ? successor : null })
  clearMigrationMemoryForTests()
  assert.equal(await currentSdkBoard(8453, legacy), successor)
  assert.equal(await currentSdkBoard(8453, unmigrated), unmigrated)
  assert.equal(lookups, 2)
  clearMigrationMemoryForTests()
  assert.equal(await currentSdkBoard(8453, legacy), successor, 'a fresh instance reads the shared finished result')
  assert.equal(lookups, 2)
  db.advance(61_000); clock += 61_000
  clearMigrationMemoryForTests()
  assert.equal(await currentSdkBoard(8453, legacy), successor)
  assert.equal(await currentSdkBoard(8453, unmigrated), unmigrated)
  assert.equal(lookups, 3, 'only the unmigrated board is looked up again')
  assert.equal(await currentSdkBoard(11155111, legacy), legacy)
  assert.equal(lookups, 3)
})

test('legacy board and Markee addresses prepare on the successor while echoing the caller input', async t => {
  const { prepare, verifyEnvelope } = await import('../lib/sdk/transactions')
  const { snapshot, snapshotReaders } = await import('../lib/sdk/snapshot')
  const { getEnvPublicClient } = await import('../lib/sdk/chains')
  const { migrationDeps, clearMigrationMemoryForTests } = await import('../lib/sdk/migration')
  const { checkoutDeps } = await import('../lib/sdk/checkout')
  const { V14_FACTORIES, BASE_STREAMING_FACTORY } = await import('../lib/contracts/addresses')
  const { getMarkeeEthxAddress, CFA_V1_FORWARDER_ADDRESS, cfaV1ForwarderABI } = await import('../lib/sdk/gardens/streaming')
  const { boardABI } = await import('../lib/sdk/abi')
  const { decodeFunctionData, zeroAddress } = await import('viem')
  const flag = process.env.FLAG_AUTO_MODERATION
  process.env.FLAG_AUTO_MODERATION = 'false'
  const previousUrl = process.env.KV_REST_API_URL
  delete process.env.KV_REST_API_URL
  t.after(() => {
    if (flag === undefined) delete process.env.FLAG_AUTO_MODERATION; else process.env.FLAG_AUTO_MODERATION = flag
    if (previousUrl !== undefined) process.env.KV_REST_API_URL = previousUrl
    clearMigrationMemoryForTests()
  })
  clearMigrationMemoryForTests()
  const account = '0x1111111111111111111111111111111111111111' as const
  const legacySale = '0x2768BC6e90266248BD8bCF5401C36D8049CdF671' as const
  const successorSale = '0xe6fDab2eD2eE833b39d37504940A66695fb12f0B' as const
  const legacyRent = '0x82cbe3BdFC4e01940D186Ac5EA151355647DE0d3' as const
  const successorRent = '0x7F625449Bcda0E330B5C97312452F83F0e4b23ed' as const
  const legacyMarkee = '0x7777777777777777777777777777777777777777' as const
  const successorMarkee = '0x8888888888888888888888888888888888888888' as const
  const legacyRentMarkee = '0x9999999999999999999999999999999999999999' as const
  const successorRentMarkee = '0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa' as const
  const ethx = getMarkeeEthxAddress(8453)!
  const boards = new Set([successorSale, successorRent, legacyRent].map(a => a.toLowerCase()))
  const markeeBoard: Record<string, string> = { [successorMarkee.toLowerCase()]: successorSale, [legacyRentMarkee.toLowerCase()]: legacyRent, [successorRentMarkee.toLowerCase()]: successorRent }
  t.mock.method(migrationDeps, 'boardSuccessor', async (board: string) => ({ [legacySale]: successorSale, [legacyRent]: successorRent } as Record<string, string>)[board] ?? null)
  t.mock.method(migrationDeps, 'markeeSuccessor', async (markee: string) => ({ [legacyMarkee]: successorMarkee, [legacyRentMarkee]: successorRentMarkee } as Record<string, string>)[markee] ?? null)
  t.mock.method(snapshotReaders, 'presentation', async () => ({ flags: [], views: [], metadata: null }))
  const { automaticDeps } = await import('../lib/moderation/automatic')
  t.mock.method(automaticDeps, 'approvedDisplay', async () => new Map())
  t.mock.method(automaticDeps, 'requiresApproval', async () => false)
  const client = getEnvPublicClient(8453)
  t.mock.method(client, 'getBalance', async () => 10n ** 18n)
  t.mock.method(client, 'getBlockNumber', async () => 100n)
  t.mock.method(client, 'getGasPrice', async () => 1n)
  t.mock.method(client, 'estimateGas', async () => 100_000n)
  t.mock.method(client, 'readContract', async ({ address, functionName, args = [] }: { address: string; functionName: string; args?: readonly unknown[] }) => {
    const target = address.toLowerCase()
    const legacy = target === legacyRent.toLowerCase()
    if (boards.has(target)) {
      const rent = target !== successorSale.toLowerCase()
      const values: Record<string, unknown> = { VERSION: rent ? 'streaming-1.0.0' : '1.4.0', factory: rent ? BASE_STREAMING_FACTORY : V14_FACTORIES.FOR_SALE, leaderboardName: 'Board', minimumPrice: 1n, minimumMonthlyRate: 1n, maxMessageLength: 100n, maxNameLength: 30n, revNetEnabled: false, markeeCount: 1n, getTopMarkees: [[], []], getMarkees: [], topMarkee: zeroAddress, beneficiaryAddress: account,
        isMarkeeOnLeaderboard: markeeBoard[String(args[0]).toLowerCase()]?.toLowerCase() === target, ETHX: ethx, HOST: zeroAddress, backerMarkee: legacy ? legacyRentMarkee : zeroAddress, backerDeposit: legacy ? 10n ** 18n : 0n, pendingSettlement: 0n, poolOf: zeroAddress, aggregateRate: 0n, currentLegacyFloor: 0n, effectiveRate: 0n }
      if (functionName in values) return values[functionName]
    }
    if (markeeBoard[target]) {
      const values: Record<string, unknown> = { pricingStrategy: markeeBoard[target], owner: account, message: 'Hello', name: 'Name', totalFundsAdded: 0n }
      if (functionName in values) return values[functionName]
    }
    if (functionName === 'isFactoryLeaderboard') return boards.has(String(args[0]).toLowerCase())
    if (functionName === 'getAgreementClass') return zeroAddress
    if (functionName === 'realtimeBalanceOfNow') return [10n ** 18n, 0n, 0n, 123n]
    if (functionName === 'getFlow') return [0n, String(args[2]).toLowerCase() === legacyRent.toLowerCase() ? 5n : 0n, 0n, 0n]
    if (functionName === 'getNetFlow') return 0n
    if (functionName === 'allowance' || functionName === 'balanceOf') return 0n
    throw new Error(`Unexpected read ${functionName} on ${address}`)
  })

  const sale = { kind: 'board' as const, chainId: 8453, address: legacySale }
  const fund = { kind: 'fund' as const, markee: legacyMarkee, amount: '1000' }
  const prepared = await prepare(sale, account, fund)
  assert.equal(prepared.transaction.to, successorSale)
  assert.deepEqual(decodeFunctionData({ abi: boardABI, data: prepared.transaction.data }).args, [successorMarkee])
  assert.deepEqual(prepared.placement, sale, 'old clients match pending records on their own placement')
  assert.deepEqual(prepared.action, fund)
  assert.equal(verifyEnvelope(prepared.id).board, successorSale)

  const saleView = await snapshot(sale)
  assert.equal(saleView.board, successorSale)
  assert.deepEqual(saleView.placement, sale)

  const rent = { kind: 'board' as const, chainId: 8453, address: legacyRent }
  const rentView = await snapshot(rent, account)
  assert.equal(rentView.board, successorRent)
  assert.equal(rentView.wallet?.flowRate, '5', 'an open legacy stream stays visible so the backer can exit it')
  assert.equal(rentView.wallet?.backedMarkee, successorRentMarkee)
  const stop = await prepare(rent, account, { kind: 'stop' })
  assert.equal(stop.transaction.to, CFA_V1_FORWARDER_ADDRESS)
  assert.deepEqual(decodeFunctionData({ abi: cfaV1ForwarderABI, data: stop.transaction.data }).args, [ethx, legacyRent, 0n])
  const withdraw = await prepare(rent, account, { kind: 'withdraw-buffer' })
  assert.equal(withdraw.transaction.to, legacyRent, 'buffers are recovered from the board holding them')
  const claimTop = await prepare(rent, account, { kind: 'claim-top', markee: legacyRentMarkee })
  assert.equal(claimTop.transaction.to, successorRent, 'new activity never reaches the legacy streaming board')
  assert.deepEqual(decodeFunctionData({ abi: boardABI, data: claimTop.transaction.data }).args, [successorRentMarkee])

  t.mock.method(checkoutDeps, 'create', async () => undefined)
  const { boardPolicyDeps } = await import('../lib/moderation/board-policy')
  t.mock.method(boardPolicyDeps, 'get', async () => null)
  await assert.rejects(
    (await import('../lib/sdk/checkout')).createCheckout({ placement: sale, action: fund }, 'https://sample.example'),
    (e: unknown) => (e as { code?: string }).code === 'REWARDS_UNAVAILABLE',
    'checkout membership passes on the successor before the rewards gate',
  )
})
