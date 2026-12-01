// lib/revenue/platformRevenue.ts
//
// Platform revenue = ETH into the Markee Revnet + ETH paid out to sign beneficiaries.
// The Revnet side (lib/revenue/revnet.ts) already includes the Revnet share of every sign payment, so
// sign payments only add their beneficiary share here; counting full sign totals would count that
// share twice.

import { formatEther } from 'viem'
import { LEADERBOARD_REVNET_SHARE } from '@/lib/tokenPhases'
import type { RevnetInflow } from '@/lib/revenue/revnet'

const BPS = 10_000n
export const BENEFICIARY_SHARE_BPS = BPS - BigInt(Math.round(LEADERBOARD_REVNET_SHARE * 10_000))

export interface RevenueBoard {
  totalFundsRaw?: string | null
  disqualified?: boolean
}

// Beneficiary share of what every sign raised, verified or not. Disqualified boards (recycled ETH) are
// left out, as they are from every platform total. Legacy TopDawg boards never reach this list.
export function beneficiaryPayoutsWei(boards: readonly RevenueBoard[]): bigint {
  const raised = boards.reduce((sum, b) => (b.disqualified ? sum : sum + BigInt(b.totalFundsRaw ?? '0')), 0n)
  return (raised * BENEFICIARY_SHARE_BPS) / BPS
}

export interface PlatformRevenue {
  totalEth: string
  revnetEth: string
  beneficiariesEth: string
  totalUsd: number | null
  revnetUsd: number | null
  beneficiariesUsd: number | null
}

export function platformRevenue(revnet: RevnetInflow, beneficiariesWei: bigint, ethPriceUsd: number | null): PlatformRevenue {
  const totalWei = revnet.totalWei + beneficiariesWei
  const usd = (wei: bigint) => (ethPriceUsd ? Math.round(parseFloat(formatEther(wei)) * ethPriceUsd) : null)
  return {
    totalEth: formatEther(totalWei),
    revnetEth: formatEther(revnet.totalWei),
    beneficiariesEth: formatEther(beneficiariesWei),
    totalUsd: usd(totalWei),
    revnetUsd: usd(revnet.totalWei),
    beneficiariesUsd: usd(beneficiariesWei),
  }
}
