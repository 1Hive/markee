import {
  createPublicClient,
  getAddress,
  http,
  isAddress,
  keccak256,
  parseAbi,
  toBytes,
  zeroAddress,
  type Address,
} from 'viem'
import { base } from 'viem/chains'
import { STREAMING_FACTORY, MARKEE_TOKEN } from '../contracts/addresses'
import {
  MarkeeABI,
  StreamingLeaderboardABI,
  StreamingLeaderboardFactoryABI,
} from '../contracts/abis'
import { CFA_FORWARDER_ABI, STREAMING_BASE } from '../superfluid/streaming'
import { integrationCache } from './store'
import { fetchBackerPositions } from '../streaming/subgraph'

const extraBoardAbi = parseAbi([
  'function ETHX() view returns (address)',
  'function HOST() view returns (address)',
  'function revNetTerminal() view returns (address)',
  'function revNetProjectId() view returns (uint256)',
])
const hostAbi = parseAbi(['function getAgreementClass(bytes32 id) view returns (address)'])
const netFlowAbi = parseAbi([
  'function getNetFlow(address token,address account) view returns (int96)',
])
const tokenAbi = parseAbi([
  'function realtimeBalanceOfNow(address account) view returns (int256 availableBalance,uint256 deposit,uint256 owedDeposit,uint256 timestamp)',
  'function balanceOf(address account) view returns (uint256)',
])
const terminalAbi = parseAbi([
  'function pay(uint256 projectId,address token,uint256 amount,address beneficiary,uint256 minReturnedTokens,string memo,bytes metadata) payable returns (uint256)',
  'function previewPayFor(uint256 projectId,address token,uint256 amount,address beneficiary,bytes metadata) view returns ((uint48 cycleNumber,uint48 id,uint48 basedOnId,uint48 start,uint32 duration,uint112 weight,uint32 weightCutPercent,address approvalHook,uint256 metadata) ruleset,uint256 beneficiaryTokenCount,uint256 reservedTokenCount,(address hook,bool noop,uint256 amount,bytes metadata)[] hookSpecifications)',
])
const poolAbi = parseAbi(['function getUnits(address member) view returns (uint128)'])
const boardAbi = [...StreamingLeaderboardABI, ...extraBoardAbi] as const
const MAX_OWNER_SCAN = 500

export function snapshotClient() {
  return createPublicClient({
    chain: base,
    transport: http(
      process.env.ALCHEMY_BASE_URL ||
        process.env.NEXT_PUBLIC_BASE_RPC_URL ||
        'https://mainnet.base.org',
      {
        timeout: 8000,
        retryCount: 0,
        batch: true,
        fetchOptions: { cache: 'no-store' },
      },
    ),
  })
}

export async function snapshotBlock(client: ReturnType<typeof snapshotClient>) {
  const [chainId, block] = await Promise.all([client.getChainId(), client.getBlock()])
  if (chainId !== 8453) throw new Error('Integration RPC must be Base mainnet')
  return block
}

export async function boardSnapshot(board: Address, beforeRefresh?: () => Promise<void>) {
  const cache = integrationCache()
  const client = snapshotClient()
  return cache(
    `8453:board:${board.toLowerCase()}`,
    async () => {
      await beforeRefresh?.()
      if (!isAddress(STREAMING_FACTORY)) throw new Error('Streaming factory is not configured')
      const factory = getAddress(STREAMING_FACTORY)
      const registered = await cache(
        `8453:registered:${STREAMING_FACTORY.toLowerCase()}:${board.toLowerCase()}`,
        () =>
          client.readContract({
            address: factory,
            abi: StreamingLeaderboardFactoryABI,
            functionName: 'isFactoryLeaderboard',
            args: [board],
          }),
        300,
        0,
      )
      if (!registered.data) throw new Error('Board is not registered with the configured factory')

      const block = await snapshotBlock(client)
      const names = [
        'ETHX',
        'HOST',
        'minimumMonthlyRate',
        'maxMessageLength',
        'maxNameLength',
        'beneficiaryAddress',
        'percentToPlatformFeeReceiver',
        'revNetEnabled',
        'revNetTerminal',
        'revNetProjectId',
        'topMarkee',
        'topRate',
        'markeeCount',
      ] as const
      const values = await client.multicall({
        allowFailure: false,
        blockNumber: block.number,
        contracts: names.map((functionName) => ({ address: board, abi: boardAbi, functionName })),
      })
      const top = getAddress(String(values[10]))
      const topDetails =
        top === zeroAddress
          ? null
          : await client.multicall({
              allowFailure: false,
              blockNumber: block.number,
              contracts: ['message', 'name', 'owner'].map((functionName) => ({
                address: top,
                abi: MarkeeABI,
                functionName: functionName as 'message' | 'name' | 'owner',
              })),
            })
      return {
        chainId: 8453,
        address: board,
        blockNumber: block.number.toString(),
        blockTimestamp: Number(block.timestamp),
        ethx: getAddress(String(values[0])),
        host: getAddress(String(values[1])),
        minimumMonthlyRate: String(values[2]),
        maxMessageLength: String(values[3]),
        maxNameLength: String(values[4]),
        beneficiaryAddress: getAddress(String(values[5])),
        feeBps: String(values[6]),
        revnetEnabled: values[7] === true,
        revnetTerminal: getAddress(String(values[8])),
        projectId: String(values[9]),
        topMarkee: top,
        topRate: String(values[11]),
        markeeCount: String(values[12]),
        message: topDetails ? String(topDetails[0]) : '',
        name: topDetails ? String(topDetails[1]) : '',
        owner: topDetails ? getAddress(String(topDetails[2])) : null,
      }
    },
    30,
    300,
  )
}

export type BoardSnapshot = Awaited<ReturnType<typeof boardSnapshot>>

export async function walletSnapshot(
  board: BoardSnapshot,
  wallet: Address,
  beforeRefresh?: () => Promise<void>,
) {
  const cache = integrationCache()
  const client = snapshotClient()
  const b = board.data
  return cache(
    `8453:wallet:${b.address.toLowerCase()}:${wallet.toLowerCase()}`,
    async () => {
      await beforeRefresh?.()
      if (board.stale) throw new Error('Board snapshot is stale')
      const block = await snapshotBlock(client)
      const blockNumber = block.number
      const agreements = await cache(
        `8453:agreements:${b.host.toLowerCase()}`,
        async () => {
          const result = await client.multicall({
            allowFailure: false,
            blockNumber,
            contracts: ['ConstantFlowAgreement', 'GeneralDistributionAgreement'].map((name) => ({
              address: b.host,
              abi: hostAbi,
              functionName: 'getAgreementClass',
              args: [keccak256(toBytes(`org.superfluid-finance.agreements.${name}.v1`))],
            })),
          })
          return result.map((value) => getAddress(String(value)))
        },
        300,
        300,
      )
      const [nativeBalance, values] = await Promise.all([
        client.getBalance({ address: wallet, blockNumber }),
        client.multicall({
          allowFailure: false,
          blockNumber,
          contracts: [
            {
              address: b.ethx,
              abi: tokenAbi,
              functionName: 'realtimeBalanceOfNow',
              args: [wallet],
            },
            { address: b.address, abi: boardAbi, functionName: 'backerMarkee', args: [wallet] },
            { address: b.address, abi: boardAbi, functionName: 'backerDeposit', args: [wallet] },
            {
              address: b.address,
              abi: boardAbi,
              functionName: 'pendingSettlement',
              args: [wallet],
            },
            {
              address: STREAMING_BASE.cfaForwarder,
              abi: CFA_FORWARDER_ABI,
              functionName: 'getFlowrate',
              args: [b.ethx, wallet, b.address],
            },
            {
              address: agreements.data[0],
              abi: netFlowAbi,
              functionName: 'getNetFlow',
              args: [b.ethx, wallet],
            },
            {
              address: agreements.data[1],
              abi: netFlowAbi,
              functionName: 'getNetFlow',
              args: [b.ethx, wallet],
            },
            { address: MARKEE_TOKEN, abi: tokenAbi, functionName: 'balanceOf', args: [wallet] },
          ],
        }),
      ])
      const activeMarkee = getAddress(values[1])
      // Owner lookup is shared by all wallets, rather than scanning every message
      // independently in each integration's modal.
      const owners = await cache(
        `8453:owners:${b.address.toLowerCase()}`,
        async () => {
          const ownerAbi = parseAbi([
            'function getMarkees(uint256 offset,uint256 limit) view returns (address[])',
          ])
          const count = await client.readContract({
            address: b.address,
            abi: boardAbi,
            functionName: 'markeeCount',
            blockNumber,
          })
          const limit = count < BigInt(MAX_OWNER_SCAN) ? count : BigInt(MAX_OWNER_SCAN)
          const addresses = await client.readContract({
            address: b.address,
            abi: ownerAbi,
            functionName: 'getMarkees',
            args: [count - limit, limit],
            blockNumber,
          })
          const result = await client.multicall({
            allowFailure: false,
            blockNumber,
            contracts: addresses.map((address) => ({
              address,
              abi: MarkeeABI,
              functionName: 'owner' as const,
            })),
          })
          return {
            complete: count <= BigInt(MAX_OWNER_SCAN),
            entries: addresses.map((address, i) => ({ address, owner: getAddress(result[i]) })),
          }
        },
        60,
        60,
      )
      if (owners.stale) throw new Error('Ownership snapshot is stale')
      const activeEntry = owners.data.entries.find(
        (entry) => entry.address.toLowerCase() === activeMarkee.toLowerCase(),
      )
      const activeOwner =
        activeEntry?.owner ??
        (activeMarkee !== zeroAddress
          ? await client.readContract({
              address: activeMarkee,
              abi: MarkeeABI,
              functionName: 'owner',
              blockNumber,
            })
          : null)
      const ownedMarkee =
        activeOwner?.toLowerCase() === wallet.toLowerCase()
          ? activeMarkee
          : [...owners.data.entries]
              .reverse()
              .find((entry) => entry.owner.toLowerCase() === wallet.toLowerCase())?.address ?? null
      const selected = ownedMarkee ?? (activeMarkee === zeroAddress ? null : activeMarkee)
      const details = selected
        ? await client.multicall({
            allowFailure: false,
            blockNumber,
            contracts: [
              { address: selected, abi: MarkeeABI, functionName: 'message' },
              { address: selected, abi: MarkeeABI, functionName: 'name' },
              { address: selected, abi: MarkeeABI, functionName: 'owner' },
              {
                address: b.address,
                abi: boardAbi,
                functionName: 'aggregateRate',
                args: [selected],
              },
              { address: b.address, abi: boardAbi, functionName: 'poolOf', args: [selected] },
            ],
          })
        : null
      let pendingMarkee: string | null = values[3] === 0n ? '0' : null
      let expectedRoute: 'revnet-mint' | 'uniswap-buyback' | null = null
      let buybackHookAddress: Address | null = null
      if (values[3] > 0n && b.revnetEnabled && b.revnetTerminal !== zeroAddress) {
        const amount = values[3] - (values[3] * BigInt(b.feeBps)) / 10000n
        try {
          const quote = await client.simulateContract({
            account: wallet,
            address: b.revnetTerminal,
            abi: terminalAbi,
            functionName: 'pay',
            args: [
              BigInt(b.projectId),
              '0x000000000000000000000000000000000000EEEe',
              amount,
              wallet,
              0n,
              '',
              '0x',
            ],
            value: amount,
            blockNumber,
          })
          pendingMarkee = quote.result.toString()
        } catch {
          // A failed preview is unknown, never a zero reward balance.
        }
        try {
          const preview = await client.readContract({
            account: wallet,
            address: b.revnetTerminal,
            abi: terminalAbi,
            functionName: 'previewPayFor',
            args: [
              BigInt(b.projectId),
              '0x000000000000000000000000000000000000EEEe',
              amount,
              wallet,
              '0x',
            ],
            blockNumber,
          })
          const swap = preview[3].find((hook) => !hook.noop && hook.amount > 0n)
          buybackHookAddress = swap?.hook ?? preview[3].find((hook) => hook.noop)?.hook ?? null
          expectedRoute = swap ? 'uniswap-buyback' : 'revnet-mint'
        } catch {
          // Route preview failures are represented explicitly, not guessed.
        }
      }
      let settlementRate = 0n
      if (
        selected &&
        details &&
        selected.toLowerCase() === b.topMarkee.toLowerCase() &&
        BigInt(String(details[3])) > 0n &&
        String(details[4]) !== zeroAddress
      ) {
        const [beneficiaryRate, units] = await client.multicall({
          allowFailure: false,
          blockNumber,
          contracts: [
            {
              address: STREAMING_BASE.cfaForwarder,
              abi: CFA_FORWARDER_ABI,
              functionName: 'getFlowrate',
              args: [b.ethx, b.address, b.beneficiaryAddress],
            },
            {
              address: getAddress(String(details[4])),
              abi: poolAbi,
              functionName: 'getUnits',
              args: [wallet],
            },
          ],
        })
        const retainedRate =
          BigInt(b.topRate) > beneficiaryRate && beneficiaryRate >= 0n
            ? BigInt(b.topRate) - beneficiaryRate
            : 0n
        settlementRate = (retainedRate * units) / BigInt(String(details[3]))
      }
      let streamTotals: {
        gross: string
        refunded: string
        net: string
        rate: string
        sampledAt: number
      } | null = null
      try {
        const positions = await fetchBackerPositions(
          wallet,
          [b.address],
          b.ethx,
          block.timestamp,
          AbortSignal.timeout(8000),
        )
        const position = positions.get(b.address.toLowerCase())
        if (position?.gross != null && position.refunded != null) {
          streamTotals = {
            gross: position.gross.toString(),
            refunded: position.refunded.toString(),
            net: position.contributed.toString(),
            rate: position.rate.toString(),
            sampledAt: Number(block.timestamp),
          }
        }
      } catch {
        // History indexing is optional; unknown totals do not become zero.
      }
      return {
        chainId: 8453,
        address: wallet,
        board: b.address,
        blockNumber: blockNumber.toString(),
        blockTimestamp: Number(block.timestamp),
        nativeBalance: nativeBalance.toString(),
        ethxBalance: values[0][0].toString(),
        balanceTimestamp: Number(values[0][3]),
        netFlowRate: (values[5] + values[6]).toString(),
        activeMarkee,
        backerDeposit: values[2].toString(),
        pendingSettlement: values[3].toString(),
        flowRate: values[4].toString(),
        settledMarkeeBalance: values[7].toString(),
        pendingMarkee,
        expectedRoute,
        buybackHookAddress,
        settlementRate: settlementRate.toString(),
        streamTotals,
        ownedMarkee,
        ownershipComplete: owners.data.complete,
        selectedMarkee:
          selected && details
            ? {
                address: selected,
                message: String(details[0]),
                name: String(details[1]),
                owner: getAddress(String(details[2])),
                aggregateRate: String(details[3]),
                pool: getAddress(String(details[4])),
              }
            : null,
      }
    },
    20,
    60,
  )
}

export type WalletSnapshot = Awaited<ReturnType<typeof walletSnapshot>>

export async function leaderboardSnapshot(
  board: BoardSnapshot,
  beforeRefresh?: () => Promise<void>,
) {
  const b = board.data
  return integrationCache()(
    `8453:leaderboard:${b.address.toLowerCase()}`,
    async () => {
      await beforeRefresh?.()
      if (board.stale) throw new Error('Board snapshot is stale')
      const client = snapshotClient()
      const block = await snapshotBlock(client)
      const count = await client.readContract({
        address: b.address,
        abi: boardAbi,
        functionName: 'markeeCount',
        blockNumber: block.number,
      })
      const [addresses, rates] = await client.readContract({
        address: b.address,
        abi: boardAbi,
        functionName: 'getTopMarkees',
        args: [count < 500n ? count : 500n],
        blockNumber: block.number,
      })
      const details = await client.multicall({
        allowFailure: false,
        blockNumber: block.number,
        contracts: addresses.flatMap((address) => [
          { address, abi: MarkeeABI, functionName: 'message' as const },
          { address, abi: MarkeeABI, functionName: 'name' as const },
        ]),
      })
      return {
        blockNumber: block.number.toString(),
        blockTimestamp: Number(block.timestamp),
        totalCount: count.toString(),
        truncated: count > 500n,
        entries: addresses.map((address, i) => ({
          address,
          message: String(details[i * 2]),
          name: String(details[i * 2 + 1]),
          rate: rates[i].toString(),
          rank: i + 1,
        })),
      }
    },
    30,
    300,
  )
}
