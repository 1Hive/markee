// The Your Balance card's figures: one ETHx balance that rent streams into and Rent bids stream out of.
import type { StreamingEarnings } from '@/lib/streaming/earnings'

export interface BalanceStream {
  isTop: boolean
  rateRaw: string
}

export interface BalanceSnapshot {
  ethxBalanceRaw: string
  streams: BalanceStream[]
  legacyStreams?: BalanceStream[]
  /** Milliseconds. */
  at: number
}

export interface BalanceFigures {
  balance: bigint
  /** Seconds: when `balance` was read. */
  at: number
  /** What boards stream to the wallet as their beneficiary, null when that couldn't be read. */
  earningRate: bigint | null
  /** What leaves the balance beyond that income: winning bids, plus refunds stuck in unconnected pools. */
  payingRate: bigint
  /** Signed change of the balance per second. */
  netRate: bigint
}

// What the balance drains at by the bids alone: every winning stream, legacy boards included.
export function winningRate(snapshot: Pick<BalanceSnapshot, 'streams' | 'legacyStreams'> | null): bigint {
  return [...(snapshot?.streams ?? []), ...(snapshot?.legacyStreams ?? [])].filter(s => s.isTop).reduce((s, x) => s + BigInt(x.rateRaw), 0n)
}

// The earnings read nets every Superfluid flow of the wallet on-chain, so it is preferred. Without it
// the snapshot's winning bids are the only known drain.
export function balanceFigures(earnings: StreamingEarnings | null, snapshot: BalanceSnapshot | null): BalanceFigures | null {
  if (earnings) {
    const earningRate = earnings.boards.reduce((total, b) => total + BigInt(b.rateRaw), 0n)
    const netRate = BigInt(earnings.netRateRaw)
    return { balance: BigInt(earnings.ethxBalanceRaw), at: earnings.at, earningRate, payingRate: earningRate > netRate ? earningRate - netRate : 0n, netRate }
  }
  if (!snapshot) return null
  const payingRate = winningRate(snapshot)
  return { balance: BigInt(snapshot.ethxBalanceRaw), at: Math.floor(snapshot.at / 1000), earningRate: null, payingRate, netRate: -payingRate }
}

// The balance `seconds` after it was read, never below zero.
export function balanceAt(figures: Pick<BalanceFigures, 'balance' | 'netRate'>, seconds: number): bigint {
  const value = figures.balance + figures.netRate * BigInt(Math.max(0, Math.floor(seconds)))
  return value > 0n ? value : 0n
}

// Seconds until the balance runs out, or null while it isn't shrinking.
export function runwayOf(balance: bigint, netRate: bigint): bigint | null {
  return netRate < 0n ? balance / -netRate : null
}

const WEI_STEP = 1_000_000_000_000n // amounts are offered to 6 decimals
// Left in the wallet by a 100% deposit, for gas when the wallet pays its own.
export const DEPOSIT_GAS_RESERVE = 100_000_000_000_000n // 0.0001 ETH
// A shrinking balance keeps shrinking until the withdrawal lands, and asking for more than is there reverts.
const WITHDRAW_SETTLE_SECONDS = 300n

export function maxDeposit(walletWei: bigint): bigint {
  return walletWei > DEPOSIT_GAS_RESERVE ? walletWei - DEPOSIT_GAS_RESERVE : 0n
}

export function maxWithdraw(balance: bigint, netRate: bigint): bigint {
  const margin = netRate < 0n ? -netRate * WITHDRAW_SETTLE_SECONDS : 0n
  return balance > margin ? balance - margin : 0n
}

// `pct` of `max`, rounded down to what the input shows, so it never asks for more than `max`.
export function presetAmount(max: bigint, pct: number): bigint {
  const wei = (max * BigInt(Math.round(Math.min(100, Math.max(0, pct))))) / 100n
  return wei - (wei % WEI_STEP)
}

// Where `wei` sits on the 0 to 100 slider for `max`.
export function percentOf(wei: bigint, max: bigint): number {
  if (max <= 0n || wei <= 0n) return 0
  return wei >= max ? 100 : Number((wei * 100n) / max)
}
