import {
  encodeAbiParameters,
  getAddress,
  keccak256,
  parseAbi,
  zeroAddress,
  type Address,
} from 'viem'
import { boardSnapshot, snapshotClient, snapshotBlock } from './streamingSnapshot'
import { integrationCache, integrationStore } from './store'

const routerAbi = parseAbi([
  'function communityIntegration(bytes32 key) view returns ((uint256 communityChainId,address registryCommunity,address vault,address factory,address leaderboard,address seedMarkee) integration)',
])
const vaultAbi = parseAbi([
  'function availableRevenue() view returns (uint256 nativeETH,uint256 ethxBalance,uint256 wethBalance,uint256 combinedETH)',
])

export function gardensCacheIdentity(chainId: number, community: Address) {
  const router = getAddress(
    process.env.GARDENS_MARKEE_ROUTER_BASE || '0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30',
  )
  const key = keccak256(
    encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }], [BigInt(chainId), community]),
  )
  return { router, key, cacheKey: `integrations:v1:8453:gardens:${router.toLowerCase()}:${key}` }
}

export async function gardensSnapshot(
  chainId: number,
  community: Address,
  beforeRefresh?: () => Promise<void>,
) {
  const { router, key } = gardensCacheIdentity(chainId, community)
  const cache = integrationCache()
  return cache(
    `8453:gardens:${router.toLowerCase()}:${key}`,
    async () => {
      await beforeRefresh?.()
      const client = snapshotClient()
      const block = await snapshotBlock(client)
      const integration = await client.readContract({
        address: router,
        abi: routerAbi,
        functionName: 'communityIntegration',
        args: [key],
        blockNumber: block.number,
      })
      if (integration.leaderboard === zeroAddress || integration.vault === zeroAddress) {
        return {
          integration: {
            leaderboardAddress: null,
            vaultAddress: null,
            status: 'not_integrated' as const,
          },
          leaderboard: {
            maxMessageLength: '0',
            maxNameLength: '0',
            message: '',
            name: '',
            minimumMonthlyRate: '0',
            topMarkeeAddress: null,
            topMarkeeOwner: null,
            topRate: '0',
          },
          markeeChainId: 8453,
          preview: true,
          revenue: { claimableAmount: '0', symbol: 'ETH' as const },
          sourceBlock: block.number.toString(),
          sourceTimestamp: Number(block.timestamp),
        }
      }
      if (
        integration.communityChainId !== BigInt(chainId) ||
        integration.registryCommunity.toLowerCase() !== community.toLowerCase()
      )
        throw new Error('Community integration mismatch')
      const [board, revenue] = await Promise.all([
        boardSnapshot(integration.leaderboard, beforeRefresh),
        client.readContract({
          address: integration.vault,
          abi: vaultAbi,
          functionName: 'availableRevenue',
          blockNumber: block.number,
        }),
      ])
      // Never relabel a stale nested board snapshot as fresh community data.
      if (board.stale) throw new Error('Board snapshot is stale')
      const b = board.data
      await integrationStore().set(
        `integrations:v1:gardens-index:${integration.leaderboard.toLowerCase()}`,
        `integrations:v1:8453:gardens:${router.toLowerCase()}:${key}`,
        { ex: 7 * 86400 },
      )
      return {
        integration: {
          leaderboardAddress: integration.leaderboard,
          vaultAddress: integration.vault,
          status: 'active' as const,
        },
        leaderboard: {
          maxMessageLength: b.maxMessageLength,
          maxNameLength: b.maxNameLength,
          message: b.message,
          name: b.name,
          minimumMonthlyRate: b.minimumMonthlyRate,
          topMarkeeAddress: b.topMarkee === zeroAddress ? null : b.topMarkee,
          topMarkeeOwner: b.owner,
          topRate: b.topRate,
        },
        markeeChainId: 8453,
        preview: false,
        revenue: { claimableAmount: revenue[3].toString(), symbol: 'ETH' as const },
        sourceBlock: block.number.toString(),
        sourceTimestamp: Number(block.timestamp),
        leaderboardBlock: b.blockNumber,
      }
    },
    20,
    300,
  )
}
