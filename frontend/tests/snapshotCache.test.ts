import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BACKOFF,
  createSnapshotCache,
  PUBLISH,
  RELEASE,
  SnapshotUnavailable,
  type SnapshotStore,
} from '../lib/integrations/snapshotCache'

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
