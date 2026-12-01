import assert from 'node:assert/strict'
import test from 'node:test'
import { EXCLUDED_DEPOSIT_TXS, sumRevnetInflow } from '../lib/revenue/revnet'
import { BENEFICIARY_SHARE_BPS, beneficiaryPayoutsWei, platformRevenue } from '../lib/revenue/platformRevenue'

const ETH = 10n ** 18n
const MIGRATION_TX = [...EXCLUDED_DEPOSIT_TXS][0]

test('Revnet inflow adds every version\'s payments and non-migration deposits', () => {
  const inflow = sumRevnetInflow({
    groupVolumesWei: [3n * ETH, 1n * ETH],
    loanRepaymentsWei: [],
    deposits: [{ amountWei: 2n * ETH, txHash: '0xabc' }],
  })
  assert.deepEqual(inflow, { paymentsWei: 4n * ETH, depositsWei: 2n * ETH, totalWei: 6n * ETH })
})

test('the v5 → v6 treasury migration is not counted again', () => {
  const inflow = sumRevnetInflow({
    groupVolumesWei: [3n * ETH],
    loanRepaymentsWei: [],
    deposits: [{ amountWei: 3n * ETH, txHash: MIGRATION_TX.toUpperCase().replace('0X', '0x') }, { amountWei: ETH, txHash: '0xdef' }],
  })
  assert.equal(inflow.depositsWei, ETH)
  assert.equal(inflow.totalWei, 4n * ETH)
})

test('REV Loans repayments are taken out of payment volume', () => {
  const inflow = sumRevnetInflow({ groupVolumesWei: [5n * ETH], loanRepaymentsWei: [ETH, ETH / 2n], deposits: [] })
  assert.equal(inflow.paymentsWei, 5n * ETH - ETH - ETH / 2n)
})

test('beneficiaries get 62% of what every sign raised, unverified included, disqualified left out', () => {
  assert.equal(BENEFICIARY_SHARE_BPS, 6200n)
  const wei = beneficiaryPayoutsWei([
    { totalFundsRaw: (10n * ETH).toString() },
    { totalFundsRaw: (5n * ETH).toString() }, // unverified signs are passed in like any other
    { totalFundsRaw: (100n * ETH).toString(), disqualified: true },
    { totalFundsRaw: null },
  ])
  assert.equal(wei, (15n * ETH * 62n) / 100n)
})

test('revenue is the Revnet inflow plus beneficiary payouts, priced in USD', () => {
  const r = platformRevenue({ paymentsWei: 4n * ETH, depositsWei: ETH, totalWei: 5n * ETH }, 3n * ETH, 2000)
  assert.equal(r.totalEth, '8')
  assert.equal(r.revnetEth, '5')
  assert.equal(r.beneficiariesEth, '3')
  assert.deepEqual([r.totalUsd, r.revnetUsd, r.beneficiariesUsd], [16000, 10000, 6000])
  assert.equal(platformRevenue({ paymentsWei: 0n, depositsWei: 0n, totalWei: 0n }, 0n, null).totalUsd, null)
})
