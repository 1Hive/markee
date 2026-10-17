import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  keccak256,
  parseAbi,
  toBytes,
  zeroAddress,
} from 'viem'
import { NextRequest } from 'next/server'

// Exercise the actual Next.js handler, Redis REST client, and viem encoders.
// Only the external KV/RPC transports are replaced; no production writes occur.
test('Next.js snapshot requests reuse shared KV and preserve the last snapshot during an RPC outage', async () => {
  const originalFetch = globalThis.fetch
  const originalEnv = { ...process.env }
  const board = '0x1111111111111111111111111111111111111111'
  const factory = '0x2222222222222222222222222222222222222222'
  const markee = '0x3333333333333333333333333333333333333333'
  const community = '0x4444444444444444444444444444444444444444'
  const router = '0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30'
  const communityKey = keccak256(
    encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }], [100n, community]),
  )
  let communityRevenue = 42n
  process.env.NEXT_PUBLIC_STREAMING_FACTORY = factory
  process.env.ALCHEMY_BASE_URL = 'https://rpc.test'
  process.env.KV_REST_API_URL = 'https://kv.test'
  process.env.KV_REST_API_TOKEN = 'test-only-token'
  const data = new Map<string, unknown>()
  const rpcRequests: string[] = []
  let rpcFails = false
  const multicallAbi = parseAbi([
    'function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[] returnData)',
  ])
  const readAbi = parseAbi([
    'function isFactoryLeaderboard(address board) view returns (bool)',
    'function ETHX() view returns (address)',
    'function HOST() view returns (address)',
    'function minimumMonthlyRate() view returns (uint256)',
    'function maxMessageLength() view returns (uint256)',
    'function maxNameLength() view returns (uint256)',
    'function beneficiaryAddress() view returns (address)',
    'function percentToPlatformFeeReceiver() view returns (uint256)',
    'function revNetEnabled() view returns (bool)',
    'function revNetTerminal() view returns (address)',
    'function revNetProjectId() view returns (uint256)',
    'function topMarkee() view returns (address)',
    'function topRate() view returns (uint256)',
    'function markeeCount() view returns (uint256)',
    'function message() view returns (string)',
    'function name() view returns (string)',
    'function owner() view returns (address)',
    'function getAgreementClass(bytes32 id) view returns (address)',
    'function realtimeBalanceOfNow(address account) view returns (int256 availableBalance,uint256 deposit,uint256 owedDeposit,uint256 timestamp)',
    'function backerMarkee(address backer) view returns (address)',
    'function backerDeposit(address backer) view returns (uint256)',
    'function pendingSettlement(address backer) view returns (uint256)',
    'function getFlowrate(address token,address sender,address receiver) view returns (int96)',
    'function getNetFlow(address token,address account) view returns (int96)',
    'function getMarkees(uint256 offset,uint256 limit) view returns (address[])',
    'function getTopMarkees(uint256 limit) view returns (address[] addresses,uint256[] rates)',
    'function aggregateRate(address markee) view returns (uint256)',
    'function poolOf(address markee) view returns (address)',
    'function getUnits(address member) view returns (uint128)',
    'function balanceOf(address account) view returns (uint256)',
    'function communityIntegration(bytes32 key) view returns ((uint256 communityChainId,address registryCommunity,address vault,address factory,address leaderboard,address seedMarkee) integration)',
    'function availableRevenue() view returns (uint256 nativeETH,uint256 ethxBalance,uint256 wethBalance,uint256 combinedETH)',
  ])
  function read(callData: `0x${string}`): `0x${string}` {
    const decoded = decodeFunctionData({ abi: readAbi, data: callData })
    const values: Record<string, unknown> = {
      isFactoryLeaderboard: true,
      ETHX: factory,
      HOST: factory,
      minimumMonthlyRate: 1000000000000000n,
      maxMessageLength: 222n,
      maxNameLength: 22n,
      beneficiaryAddress: factory,
      percentToPlatformFeeReceiver: 3800n,
      revNetEnabled: false,
      revNetTerminal: zeroAddress,
      revNetProjectId: 7n,
      topMarkee: markee,
      topRate: 380517503n,
      markeeCount: 1n,
      message: 'gm',
      name: 'Paul',
      owner: factory,
      getAgreementClass: factory,
      realtimeBalanceOfNow: [123n, 0n, 0n, 1700000000n],
      backerMarkee: markee,
      backerDeposit: 300n,
      pendingSettlement: 0n,
      getFlowrate: 10n,
      getNetFlow: -100n,
      getMarkees: [markee],
      getTopMarkees: [[markee], [10n]],
      aggregateRate: 100n,
      poolOf: factory,
      getUnits: 1n,
      balanceOf: 0n,
      communityIntegration: {
        communityChainId: 100n,
        registryCommunity: community,
        vault: factory,
        factory,
        leaderboard: board,
        seedMarkee: markee,
      },
      availableRevenue: [0n, communityRevenue, 0n, communityRevenue],
    }
    return encodeFunctionResult({
      abi: readAbi,
      functionName: decoded.functionName,
      result: values[decoded.functionName] as never,
    })
  }
  function command(args: unknown[]): unknown {
    const name = String(args[0]).toLowerCase()
    const key = String(args[1])
    if (name === 'get') return data.get(key) ?? null
    if (name === 'set') {
      if (args.some((value) => String(value).toLowerCase() === 'nx') && data.has(key)) return null
      data.set(key, args[2])
      return 'OK'
    }
    if (name === 'incr') {
      const count = Number(data.get(key) ?? 0) + 1
      data.set(key, count)
      return count
    }
    if (name === 'expire') return 1
    if (name === 'eval') {
      const script = key,
        count = Number(args[2]),
        keys = args.slice(3, 3 + count).map(String),
        values = args.slice(3 + count)
      if (script.includes("redis.call('exists'")) {
        if (data.has(keys[0])) return 0
        for (const key of keys.slice(1)) data.delete(key)
        data.set(keys[0], '1')
        return 1
      }
      if (data.get(keys[0]) !== values[0]) return 0
      if (script.includes('KEYS[2], ARGV[2]')) {
        data.set(keys[1], values[1])
        return 1
      }
      if (script.includes("KEYS[2], '1'")) {
        data.set(keys[1], '1')
        return 'OK'
      }
      data.delete(keys[0])
      return 1
    }
    throw new Error(`Unexpected KV command ${name}`)
  }
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const body = JSON.parse(String(init?.body))
    if (url.startsWith('https://kv.test')) {
      const result = url.includes('/pipeline')
        ? body.map((args: unknown[]) => ({ result: command(args) }))
        : { result: command(body) }
      return new Response(JSON.stringify(result), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (typeof body.query === 'string') {
      const result = body.query.includes('BackerStreams')
        ? {
            streams: [
              {
                receiver: { id: board },
                updatedAtTimestamp: '1694498816',
                currentFlowRate: '10',
                streamedUntilUpdatedAt: '1000',
              },
            ],
          }
        : { poolMembers: [] }
      return new Response(JSON.stringify({ data: result }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
    assert.ok(url.startsWith('https://rpc.test'), 'unexpected upstream request')
    if (rpcFails) return new Response('RPC unavailable', { status: 503 })
    const handle = (request: { id: number; method: string; params: [{ data: `0x${string}` }] }) => {
      rpcRequests.push(request.method)
      if (request.method === 'eth_chainId')
        return { jsonrpc: '2.0', id: request.id, result: '0x2105' }
      if (request.method === 'eth_getTransactionByHash')
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            hash: request.params[0],
            blockHash: `0x${'11'.repeat(32)}`,
            blockNumber: '0x2faf080',
            transactionIndex: '0x0',
            from: factory,
            to: String(request.params[0]).includes('cccc') ? router : board,
            gas: '0x10000',
            gasPrice: '0x1',
            input: '0x',
            value: '0x0',
            nonce: '0x1',
            type: '0x0',
            r: '0x1',
            s: '0x1',
            v: '0x1b',
          },
        }
      if (request.method === 'eth_getTransactionReceipt')
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            transactionHash: request.params[0],
            blockHash: `0x${'11'.repeat(32)}`,
            blockNumber: '0x2faf080',
            transactionIndex: '0x0',
            from: factory,
            to: board,
            gasUsed: '0x1000',
            cumulativeGasUsed: '0x1000',
            effectiveGasPrice: '0x1',
            logs: String(request.params[0]).includes('cccc')
              ? [
                  {
                    address: router,
                    topics: [
                      keccak256(toBytes('RevenueSwept(bytes32,address,uint256,bool)')),
                      communityKey,
                    ],
                    data: '0x',
                    blockNumber: '0x2faf080',
                    transactionIndex: '0x0',
                    logIndex: '0x0',
                    transactionHash: request.params[0],
                  },
                ]
              : [],
            status: String(request.params[0]).includes('bbbb') ? '0x0' : '0x1',
            type: '0x0',
            logsBloom: `0x${'00'.repeat(256)}`,
          },
        }
      if (request.method === 'eth_getBlockByNumber') {
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            number: '0x2faf080',
            timestamp: '0x65000000',
            hash: `0x${'11'.repeat(32)}`,
            transactions: [],
          },
        }
      }
      if (request.method === 'eth_getBalance')
        return { jsonrpc: '2.0', id: request.id, result: '0x1000' }
      assert.equal(request.method, 'eth_call')
      const calldata = request.params[0].data
      const result = calldata.startsWith('0x82ad56cb')
        ? encodeFunctionResult({
            abi: multicallAbi,
            functionName: 'aggregate3',
            result: decodeFunctionData({ abi: multicallAbi, data: calldata }).args[0].map(
              (call) => ({ success: true, returnData: read(call.callData) }),
            ),
          })
        : read(calldata)
      return { jsonrpc: '2.0', id: request.id, result }
    }
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(handle) : handle(body)), {
      headers: { 'Content-Type': 'application/json' },
    })
  }
  try {
    const { GET, POST, OPTIONS } = await import('../app/api/integrations/streaming/snapshot/route')
    const request = () =>
      new NextRequest(`https://markee.test/api/integrations/streaming/snapshot?board=${board}`)
    const first = await GET(request())
    assert.equal(first.status, 200, await first.clone().text())
    const snapshot = await first.json()
    assert.equal(snapshot.board.data.message, 'gm')
    assert.equal(snapshot.board.data.blockNumber, '50000000')
    assert.equal(snapshot.board.stale, false)
    const calls = rpcRequests.length
    assert.ok(calls > 0)
    const repeats = await Promise.all(Array.from({ length: 20 }, () => GET(request())))
    assert.ok(repeats.every((response) => response.status === 200))
    assert.equal(rpcRequests.length, calls, 'warm requests must perform zero RPC calls')
    const walletRequest = () =>
      new NextRequest(
        `https://markee.test/api/integrations/streaming/snapshot?board=${board}&wallet=${factory}&leaderboard=1`,
      )
    const walletResult = await GET(walletRequest())
    assert.equal(walletResult.status, 200, await walletResult.clone().text())
    const walletBody = await walletResult.json()
    assert.equal(walletBody.wallet.data.ethxBalance, '123')
    assert.equal(walletBody.wallet.data.nativeBalance, '4096')
    assert.equal(walletBody.wallet.data.netFlowRate, '-200')
    assert.equal(walletBody.wallet.data.ownedMarkee, markee)
    assert.equal(walletBody.wallet.data.pendingMarkee, '0')
    assert.equal(walletBody.wallet.data.streamTotals.gross, '1000')
    assert.equal(walletBody.leaderboard.data.entries[0].message, 'gm')
    const walletCalls = rpcRequests.length
    assert.equal((await GET(walletRequest())).status, 200)
    assert.equal(rpcRequests.length, walletCalls)
    const gardens = await import('../app/api/integrations/gardens/route')
    const communityRequest = () =>
      new NextRequest(
        `https://markee.test/api/integrations/gardens?chainId=100&community=${community}`,
      )
    const communityResult = await gardens.GET(communityRequest())
    assert.equal(communityResult.status, 200, await communityResult.clone().text())
    const communityBody = await communityResult.json()
    assert.equal(communityBody.revenue.claimableAmount, '42')
    const communityCalls = rpcRequests.length
    assert.equal((await gardens.GET(communityRequest())).status, 200)
    assert.equal(rpcRequests.length, communityCalls)
    const key = `integrations:v1:8453:board:${board}`
    const refreshRequest = (hash: string) =>
      new NextRequest('https://markee.test/api/integrations/streaming/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board, wallet: factory, transactionHash: hash }),
      })
    assert.equal((await POST(refreshRequest(`0x${'bb'.repeat(32)}`))).status, 409)
    assert.ok(data.has(key), 'failed transactions must not invalidate snapshots')
    assert.equal((await POST(refreshRequest(`0x${'aa'.repeat(32)}`))).status, 200)
    assert.equal(data.has(key), false)
    const rebuilt = await GET(request())
    assert.equal(rebuilt.status, 200)
    const newest = await rebuilt.json()
    assert.equal((await POST(refreshRequest(`0x${'aa'.repeat(32)}`))).status, 200)
    assert.ok(data.has(key), 'replaying a receipt must not flush the rebuilt snapshot')
    assert.equal(OPTIONS().headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS')
    assert.equal((await gardens.GET(communityRequest())).status, 200)
    const communityRefresh = (hash: string) =>
      new NextRequest('https://markee.test/api/integrations/gardens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chainId: 100, community, transactionHash: hash }),
      })
    assert.equal((await gardens.POST(communityRefresh(`0x${'aa'.repeat(32)}`))).status, 409)
    communityRevenue = 0n
    assert.equal((await gardens.POST(communityRefresh(`0x${'cc'.repeat(32)}`))).status, 200)
    const afterClaim = await gardens.GET(communityRequest())
    assert.equal((await afterClaim.json()).revenue.claimableAmount, '0')
    const expired = JSON.parse(String(data.get(key)))
    expired.freshUntil = Date.now() - 1
    data.set(key, JSON.stringify(expired))
    rpcFails = true
    const stale = await GET(request())
    assert.equal(stale.status, 200)
    const staleBody = await stale.json()
    assert.equal(staleBody.board.data.message, 'gm')
    assert.equal(staleBody.board.stale, true)
    assert.equal(staleBody.board.updatedAt, newest.board.updatedAt)
    const invalid = await GET(
      new NextRequest('https://markee.test/api/integrations/streaming/snapshot?board=invalid'),
    )
    assert.equal(invalid.status, 400)
  } finally {
    globalThis.fetch = originalFetch
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key]
    Object.assign(process.env, originalEnv)
  }
})
