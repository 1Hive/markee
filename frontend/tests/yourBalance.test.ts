import assert from 'node:assert/strict'
import test from 'node:test'
import { DEPOSIT_GAS_RESERVE, balanceAt, balanceFigures, maxDeposit, maxWithdraw, percentOf, presetAmount, runwayOf, winningRate } from '../lib/streaming/balance'
import type { StreamingEarnings } from '../lib/streaming/earnings'

const ETH = 10n ** 18n
const board = (rateRaw: string) => ({ boardAddress: '0x1', boardName: 'b', rateRaw, earnedRaw: '0', isBeneficiary: true, payers: [] })
const earnings = (netRateRaw: string, rates: string[]): StreamingEarnings =>
  ({ ethxBalanceRaw: '1000', netRateRaw, outgoingRateRaw: '0', boards: rates.map(board), at: 50 })
const snapshot = { ethxBalanceRaw: '900', at: 40_000, streams: [{ isTop: true, rateRaw: '3' }, { isTop: false, rateRaw: '5' }], legacyStreams: [{ isTop: true, rateRaw: '2' }] }

test('paying is whatever leaves beyond board income, so earning minus paying is the net', () => {
  // Earns 10, winning bids drain 4: net +6.
  assert.deepEqual(balanceFigures(earnings('6', ['7', '3']), snapshot), { balance: 1000n, at: 50, earningRate: 10n, payingRate: 4n, netRate: 6n })
  // Pays more than it earns: net -15, paying 25.
  const f = balanceFigures(earnings('-15', ['10']), null)!
  assert.equal(f.payingRate, 25n)
  assert.equal(f.earningRate! - f.payingRate, f.netRate)
  // Income from outside boards never makes paying negative.
  assert.equal(balanceFigures(earnings('12', ['10']), null)!.payingRate, 0n)
})

test('without the earnings read, winning bids are the known drain and income is unknown', () => {
  assert.equal(winningRate(snapshot), 5n)
  assert.deepEqual(balanceFigures(null, snapshot), { balance: 900n, at: 40, earningRate: null, payingRate: 5n, netRate: -5n })
  assert.equal(balanceFigures(null, null), null)
})

test('the live balance and runway follow the signed net rate', () => {
  assert.equal(balanceAt({ balance: 100n, netRate: -3n }, 10), 70n)
  assert.equal(balanceAt({ balance: 100n, netRate: -3n }, 1000), 0n)
  assert.equal(balanceAt({ balance: 100n, netRate: 2n }, 5.9), 110n)
  assert.equal(runwayOf(100n, -4n), 25n)
  assert.equal(runwayOf(100n, 0n), null)
  assert.equal(runwayOf(100n, 4n), null)
})

test('shortcuts never ask for more than can go through', () => {
  assert.equal(maxDeposit(ETH), ETH - DEPOSIT_GAS_RESERVE)
  assert.equal(maxDeposit(DEPOSIT_GAS_RESERVE / 2n), 0n)
  // A draining balance keeps 5 minutes of drain back; a growing one can go in full.
  assert.equal(maxWithdraw(ETH, -1_000_000n), ETH - 300_000_000n)
  assert.equal(maxWithdraw(ETH, 1_000_000n), ETH)
  assert.equal(maxWithdraw(100n, -1n), 0n)
  // Rounded down to 6 decimals.
  assert.equal(presetAmount(1_234_567_890_123_456_789n, 100), 1_234_567_000_000_000_000n)
  assert.equal(presetAmount(ETH, 25), ETH / 4n)
  assert.equal(presetAmount(ETH, 150), ETH)
  assert.equal(presetAmount(ETH, -5), 0n)
})

test('the slider sits where the typed amount is', () => {
  assert.equal(percentOf(ETH / 2n, ETH), 50)
  assert.equal(percentOf(2n * ETH, ETH), 100)
  assert.equal(percentOf(0n, ETH), 0)
  assert.equal(percentOf(ETH, 0n), 0)
})
