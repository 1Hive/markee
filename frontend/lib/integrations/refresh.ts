import { getAddress, keccak256, toBytes, type Address, type Hex } from 'viem'
import { boardSnapshot, snapshotClient } from './streamingSnapshot'
import { integrationStore } from './store'
import { gardensCacheIdentity } from './gardensSnapshot'

async function invalidateSnapshots(marker: string, keys: string[]) {
  const store = integrationStore()
  await store.eval(
    `if redis.call('exists', KEYS[1]) == 1 then return 0 end
    for i = 2, #KEYS do redis.call('del', KEYS[i]) end
    redis.call('set', KEYS[1], '1', 'EX', ARGV[1])
    return 1`,
    [marker, ...keys.flatMap((key) => [key, `${key}:lock`, `${key}:retry`])],
    [30 * 86400],
  )
}

export async function refreshAfterTransaction(board: Address, wallet: Address, hash: Hex) {
  const snapshot = await boardSnapshot(board)
  const client = snapshotClient()
  const [transaction, receipt] = await Promise.all([
    client.getTransaction({ hash }),
    client.getTransactionReceipt({ hash }),
  ])
  const safeSuccess = keccak256(toBytes('ExecutionSuccess(bytes32,uint256)'))
  const sentByWallet =
    transaction.from.toLowerCase() === wallet.toLowerCase() ||
    receipt.logs.some(
      (log) => log.address.toLowerCase() === wallet.toLowerCase() && log.topics[0] === safeSuccess,
    )
  const targets = [board, wallet, snapshot.data.ethx, snapshot.data.host].map((address) =>
    address.toLowerCase(),
  )
  if (
    receipt.status !== 'success' ||
    !sentByWallet ||
    !transaction.to ||
    !targets.includes(transaction.to.toLowerCase())
  ) {
    throw new Error('A successful related wallet transaction is required')
  }
  const store = integrationStore()
  const marker = `integrations:v1:receipt:${board.toLowerCase()}:${wallet.toLowerCase()}:${hash.toLowerCase()}`
  const keys = [
    `integrations:v1:8453:board:${board.toLowerCase()}`,
    `integrations:v1:8453:wallet:${board.toLowerCase()}:${wallet.toLowerCase()}`,
    `integrations:v1:8453:owners:${board.toLowerCase()}`,
    `integrations:v1:8453:leaderboard:${board.toLowerCase()}`,
  ]
  const communityKey = await store.get<string>(
    `integrations:v1:gardens-index:${getAddress(board).toLowerCase()}`,
  )
  if (communityKey) keys.push(communityKey)
  // Revoke in-flight leases too, so pre-transaction reads cannot publish later.
  await invalidateSnapshots(marker, keys)
}

export async function refreshGardensAfterClaim(chainId: number, community: Address, hash: Hex) {
  const { router, key, cacheKey } = gardensCacheIdentity(chainId, community)
  const client = snapshotClient()
  const [transaction, receipt] = await Promise.all([
    client.getTransaction({ hash }),
    client.getTransactionReceipt({ hash }),
  ])
  const event = keccak256(toBytes('RevenueSwept(bytes32,address,uint256,bool)'))
  if (
    receipt.status !== 'success' ||
    transaction.to?.toLowerCase() !== router.toLowerCase() ||
    !receipt.logs.some(
      (log) =>
        log.address.toLowerCase() === router.toLowerCase() &&
        log.topics[0] === event &&
        log.topics[1] === key,
    )
  ) {
    throw new Error('A confirmed revenue sweep for this community is required')
  }
  await invalidateSnapshots(`integrations:v1:gardens-receipt:${key}:${hash.toLowerCase()}`, [
    cacheKey,
  ])
}
