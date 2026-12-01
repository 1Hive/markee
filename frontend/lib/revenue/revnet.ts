// lib/revenue/revnet.ts
//
// All-time ETH that has gone into the Markee Revnet, read from Bendystraw (Juicebox's public indexer):
//   - every payment into the v5 and v6 Revnets on every chain: the Revnet share of Markee sign payments,
//     For Rent shares settled by the keeper, and payments made straight into the Revnet;
//   - plus ETH added to its balance without a payment (e.g. revenue migrated in by hand);
//   - less the v5 → v6 treasury migration, which only moved ETH already counted as v5 payments;
//   - less REV Loans payments, which are loans being repaid, not new money.
// Cached in KV for 10 minutes, with the last good value kept as a fallback for when Bendystraw is down.

import { kv } from '@vercel/kv'

const BENDYSTRAW_URL = 'https://bendystraw.xyz/graphql'
const PAGE_SIZE = 100
const FETCH_TIMEOUT_MS = 8_000

// One sucker group per Revnet version: the same Revnet deployed on Ethereum, Optimism, Base and Arbitrum.
export const MARKEE_REVNET_SUCKER_GROUPS = [
  '01a5a210e1b3b4411134962cc2e9fa72', // v5: project 119 on Base, 56 Ethereum, 63 Optimism, 62 Arbitrum
  'e01f19361c503df61072d6579fb8f17f', // v6: project 7 on all four
] as const

// REV Loans calls pay() when a loan is repaid; that ETH left the treasury as a loan first.
export const REV_LOANS_CONTRACTS = ['0x1880d832aa283d05b8eab68877717e25fbd550bb'] as const

// addToBalance transactions that moved existing Revnet ETH rather than bringing in new money.
export const EXCLUDED_DEPOSIT_TXS: ReadonlySet<string> = new Set([
  // "Migrating Markee funds from Revnet v5 to v6" (3.207 ETH), 2026-08-01
  '0x887b7196c5ef03031284ebcac1faa29472709b4c88c23fcbd214ad68456f70c4',
])

export const REVNET_INFLOW_CACHE_KEY = 'cache:revnet:inflow'
export const REVNET_INFLOW_LAST_KEY = 'cache:revnet:inflow:last'
const CACHE_TTL_SECONDS = 600

export interface RevnetInflow {
  paymentsWei: bigint
  depositsWei: bigint
  totalWei: bigint
}

export interface RevnetInflowInput {
  groupVolumesWei: readonly bigint[]
  loanRepaymentsWei: readonly bigint[]
  deposits: readonly { amountWei: bigint; txHash: string }[]
}

export function sumRevnetInflow({ groupVolumesWei, loanRepaymentsWei, deposits }: RevnetInflowInput): RevnetInflow {
  const volume = groupVolumesWei.reduce((sum, v) => sum + v, 0n)
  const loans = loanRepaymentsWei.reduce((sum, v) => sum + v, 0n)
  const paymentsWei = volume > loans ? volume - loans : 0n
  const depositsWei = deposits
    .filter((d) => !EXCLUDED_DEPOSIT_TXS.has(d.txHash.toLowerCase()))
    .reduce((sum, d) => sum + d.amountWei, 0n)
  return { paymentsWei, depositsWei, totalWei: paymentsWei + depositsWei }
}

async function query<T>(q: string): Promise<T> {
  const res = await fetch(BENDYSTRAW_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q }),
    cache: 'no-store',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`bendystraw HTTP ${res.status}`)
  const json = await res.json() as { data?: T; errors?: { message: string }[] }
  if (json.errors?.length) throw new Error(`bendystraw: ${json.errors[0].message}`)
  if (!json.data) throw new Error('bendystraw: empty response')
  return json.data
}

type Page<T> = { items: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }

async function allPages<T>(field: 'payEvents' | 'addToBalanceEvents', where: string, fields: string): Promise<T[]> {
  const items: T[] = []
  let after: string | null = null
  for (let page = 0; page < 100; page++) {
    const cursor: string = after ? `, after: ${JSON.stringify(after)}` : ''
    const data: Record<string, Page<T>> = await query<Record<string, Page<T>>>(
      `{ ${field}(where: ${where}, limit: ${PAGE_SIZE}${cursor}) { items { ${fields} } pageInfo { hasNextPage endCursor } } }`,
    )
    const result: Page<T> = data[field]
    items.push(...result.items)
    if (!result.pageInfo.hasNextPage || !result.pageInfo.endCursor) return items
    after = result.pageInfo.endCursor
  }
  throw new Error(`bendystraw: ${field} has more pages than expected`)
}

export async function fetchRevnetInflow(): Promise<RevnetInflow> {
  const groups = MARKEE_REVNET_SUCKER_GROUPS.map((id) => JSON.stringify(id)).join(', ')
  const inGroups = `suckerGroupId_in: [${groups}]`
  const volumeQuery = MARKEE_REVNET_SUCKER_GROUPS
    .map((id, i) => `g${i}: suckerGroup(id: ${JSON.stringify(id)}) { volume }`)
    .join(' ')

  const [volumes, loanPayments, deposits] = await Promise.all([
    query<Record<string, { volume: string } | null>>(`{ ${volumeQuery} }`),
    Promise.all(REV_LOANS_CONTRACTS.map((caller) =>
      allPages<{ amount: string }>('payEvents', `{ ${inGroups}, caller: ${JSON.stringify(caller)} }`, 'amount'))),
    allPages<{ amount: string; txHash: string }>('addToBalanceEvents', `{ ${inGroups} }`, 'amount txHash'),
  ])

  const groupVolumesWei = MARKEE_REVNET_SUCKER_GROUPS.map((id, i) => {
    const group = volumes[`g${i}`]
    if (!group) throw new Error(`bendystraw: sucker group ${id} not found`)
    return BigInt(group.volume)
  })
  return sumRevnetInflow({
    groupVolumesWei,
    loanRepaymentsWei: loanPayments.flat().map((p) => BigInt(p.amount)),
    deposits: deposits.map((d) => ({ amountWei: BigInt(d.amount), txHash: d.txHash })),
  })
}

type Stored = { paymentsWei: string; depositsWei: string; totalWei: string }
const store = (v: RevnetInflow): Stored =>
  ({ paymentsWei: v.paymentsWei.toString(), depositsWei: v.depositsWei.toString(), totalWei: v.totalWei.toString() })
const load = (v: Stored): RevnetInflow =>
  ({ paymentsWei: BigInt(v.paymentsWei), depositsWei: BigInt(v.depositsWei), totalWei: BigInt(v.totalWei) })

// Never throws: returns null only when Bendystraw is unreachable and no earlier value was ever stored.
export async function getRevnetInflow(): Promise<RevnetInflow | null> {
  try {
    const cached = await kv.get<Stored>(REVNET_INFLOW_CACHE_KEY)
    if (cached) return load(cached)
  } catch { /* KV unavailable: fall through to a live read */ }

  try {
    const fresh = await fetchRevnetInflow()
    await Promise.allSettled([
      kv.set(REVNET_INFLOW_CACHE_KEY, store(fresh), { ex: CACHE_TTL_SECONDS }),
      kv.set(REVNET_INFLOW_LAST_KEY, store(fresh)),
    ])
    return fresh
  } catch (error) {
    console.warn('[revnet-inflow] live read failed; using last stored value', error instanceof Error ? error.message : String(error))
    try {
      const last = await kv.get<Stored>(REVNET_INFLOW_LAST_KEY)
      return last ? load(last) : null
    } catch {
      return null
    }
  }
}
