import { Redis } from '@upstash/redis'
import { createSnapshotCache, type SnapshotStore } from './snapshotCache'

export function integrationStore() {
  // Use the existing Markee database with either supported environment naming.
  const hasLegacyPair = !!process.env.KV_REST_API_URL && !!process.env.KV_REST_API_TOKEN
  const url = hasLegacyPair ? process.env.KV_REST_API_URL : process.env.UPSTASH_REDIS_REST_URL
  const token = hasLegacyPair ? process.env.KV_REST_API_TOKEN : process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) throw new Error('Integration snapshot storage is not configured')
  return new Redis({ url, token, retry: { retries: 0 }, signal: () => AbortSignal.timeout(3000) })
}

export function integrationCache() {
  return createSnapshotCache(integrationStore() as unknown as SnapshotStore)
}
