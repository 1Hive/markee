// The github-sync cron reads each linked board from the chain every 10 minutes. A board whose top
// message has no moderation verdict yet cannot be written, so the cron must wait before reading it
// again instead of repeating the same chain reads every run, and must resume once the wait ends.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { NextRequest } from 'next/server'
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, parseAbi, toFunctionSelector, type Hex } from 'viem'

const SECRET = 'cron-test-secret'
process.env.CRON_SECRET = SECRET
process.env.ALCHEMY_BASE_URL = 'https://rpc.test/v2/key'
process.env.KV_REST_API_URL = 'https://kv.test'
process.env.KV_REST_API_TOKEN = 'test'
process.env.FLAG_AUTO_MODERATION = 'true'

// Loaded after the env above: markeeSync builds its RPC client at module load.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GET } = require('../app/api/cron/github-sync/route') as typeof import('../app/api/cron/github-sync/route')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { embedModerationDeps } = require('../lib/moderation/embed') as typeof import('../lib/moderation/embed')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { moderationWaitKey, MODERATION_WAIT_MS } = require('../lib/github/syncSchedule') as typeof import('../lib/github/syncSchedule')

const BOARD = '0x00000000000000000000000000000000000b0a2d'
const TOP = '0x0000000000000000000000000000000000007070'
const BOARD_ABI = parseAbi([
  'function VERSION() view returns (string)', 'function topMarkee() view returns (address)',
  'function topRate() view returns (uint256)', 'function minimumMonthlyRate() view returns (uint256)',
  'function message() view returns (string)', 'function name() view returns (string)',
])
const ANSWERS: Record<string, unknown> = { VERSION: 'streaming-1.4', topMarkee: TOP, topRate: 1n, minimumMonthlyRate: 1n, message: 'hello world', name: '' }
const bySelector = new Map(BOARD_ABI.map(f => [toFunctionSelector(f), f.name]))

function answerCall(data: Hex): Hex {
  const fn = bySelector.get(data.slice(0, 10) as Hex)
  if (!fn) throw new Error(`unexpected call ${data.slice(0, 10)}`)
  return encodeFunctionResult({ abi: BOARD_ABI, functionName: fn, result: ANSWERS[fn] } as never)
}

function fakes(t: TestContext, options: { rpcDown?: boolean } = {}) {
  const store = new Map<string, { value: string; expires?: number }>()
  store.set(`github:markee:${BOARD}`, { value: JSON.stringify([{ repoFullName: 'o/r', repoOwner: 'o', repoName: 'r', repoAvatarUrl: '', repoHtmlUrl: '', filePath: 'README.md', verified: true, linkedByUid: '1', linkedAt: '' }]) })
  let rpcRequests = 0
  const live = (key: string) => { const e = store.get(key); if (!e) return null; if (e.expires && e.expires <= Date.now()) { store.delete(key); return null } return e.value }
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body))
    const origin = new URL(url).origin
    if (origin === 'https://rpc.test') {
      rpcRequests++
      if (options.rpcDown) return new Response('upstream down', { status: 502 })
      const calls = Array.isArray(body) ? body : [body]
      const results = calls.map((c: { id: number; method: string; params: [{ to: string; data: Hex }] }) => {
        if (c.method === 'eth_chainId') return { jsonrpc: '2.0', id: c.id, result: '0x2105' }
        if (c.method !== 'eth_call') throw new Error(`unexpected ${c.method}`)
        const { to, data } = c.params[0]
        if (to.toLowerCase() === '0xca11bde05977b3631167028862be2a173976ca11') {
          const { args } = decodeFunctionData({ abi: multicall3Abi, data })
          const inner = (args![0] as readonly { callData: Hex }[]).map(call => ({ success: true, returnData: answerCall(call.callData) }))
          return { jsonrpc: '2.0', id: c.id, result: encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: inner }) }
        }
        return { jsonrpc: '2.0', id: c.id, result: answerCall(data) }
      })
      return Response.json(Array.isArray(body) ? results : results[0])
    }
    if (origin !== 'https://kv.test') throw new Error(`Unexpected fetch ${url}`)
    const run = ([cmd, ...args]: string[]): unknown => {
      switch (cmd.toUpperCase()) {
        case 'SET': {
          if (args.some(a => String(a).toLowerCase() === 'nx') && live(args[0]) !== null) return null
          const ex = args.findIndex(a => String(a).toLowerCase() === 'ex')
          store.set(args[0], { value: args[1], ...(ex >= 0 ? { expires: Date.now() + Number(args[ex + 1]) * 1000 } : {}) }); return 'OK'
        }
        case 'GET': return live(args[0])
        case 'MGET': return args.map(live)
        case 'DEL': return args.filter(k => store.delete(k)).length
        case 'SCAN': return ['0', [...store.keys()].filter(k => k.startsWith('github:markee:'))]
        default: throw new Error(`Unexpected KV command ${cmd}`)
      }
    }
    if (url.endsWith('/pipeline') || url.endsWith('/multi-exec')) return Response.json(body.map((c: string[]) => ({ result: run(c) })))
    return Response.json({ result: run(body) })
  })
  return { store, rpcRequests: () => rpcRequests }
}

const run = () => GET(new NextRequest('http://localhost/api/cron/github-sync', { headers: { authorization: `Bearer ${SECRET}` } }))

test('a board waiting for a moderation verdict is not read again until the wait ends', async t => {
  const { store, rpcRequests } = fakes(t)
  t.mock.method(embedModerationDeps, 'flags', async () => ({ board: [], site: [] }))
  t.mock.method(embedModerationDeps, 'checkPublished', async () => [])
  t.mock.method(console, 'warn', () => {})
  t.mock.method(console, 'log', () => {})

  const first = await (await run()).json()
  assert.deepEqual(first, { boards: 1, synced: 0, unchanged: 0, failed: 0, backoff: 0, moderation: 1 })
  const readsAfterFirst = rpcRequests()
  assert.ok(readsAfterFirst > 0, 'the first run reads the board')
  const wait = store.get(moderationWaitKey(BOARD))
  assert.ok(wait?.expires && wait.expires - Date.now() <= MODERATION_WAIT_MS && wait.expires - Date.now() > MODERATION_WAIT_MS - 5_000)

  const second = await (await run()).json()
  assert.deepEqual(second, { boards: 1, synced: 0, unchanged: 0, failed: 0, backoff: 0, moderation: 1 })
  assert.equal(rpcRequests(), readsAfterFirst, 'a waiting board costs no chain reads')

  store.get(moderationWaitKey(BOARD))!.expires = Date.now() - 1
  await run()
  assert.ok(rpcRequests() > readsAfterFirst, 'the board is read again once the wait ends')
})

test('other read failures still retry on the next run', async t => {
  const { store } = fakes(t, { rpcDown: true })
  t.mock.method(console, 'error', () => {})
  t.mock.method(console, 'log', () => {})
  const result = await (await run()).json()
  assert.deepEqual(result, { boards: 1, synced: 0, unchanged: 0, failed: 1, backoff: 0, moderation: 0 })
  assert.equal(store.has(moderationWaitKey(BOARD)), false)
})
