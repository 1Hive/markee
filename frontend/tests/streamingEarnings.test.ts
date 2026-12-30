import assert from 'node:assert/strict'
import test from 'node:test'
import { convertReserve, convertibleBalance, earningBoards, outgoingRate } from '../lib/streaming/earnings'
import { earningsDeps, loadStreamingEarnings } from '../lib/streaming/loadEarnings'
import { fetchReceivedFromBoards } from '../lib/streaming/subgraph'

const wallet = '0xAAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa' as const
const board = '0x1111111111111111111111111111111111111111'
const legacy = '0x2222222222222222222222222222222222222222'
const other = '0x3333333333333333333333333333333333333333'
const name = (b: { address: string }) => b.address
const DAY = 86_400n

test('converts everything unless the wallet pays for streams of its own', () => {
  assert.equal(convertibleBalance(5n, 0n), 5n)
  assert.equal(convertReserve(-1n), 0n)
  assert.equal(convertReserve(2n), 60n * DAY)
  assert.equal(convertibleBalance(60n * DAY + 7n, 2n), 7n)
  assert.equal(convertibleBalance(60n * DAY, 2n), 0n)
  assert.equal(convertibleBalance(1n, 2n), 0n)
})

test('the reserve rate counts outgoing streams and pool distributions, never board rent as cover', () => {
  assert.equal(outgoingRate({ cfaNet: 10n, gdaNet: 0n, boardInflow: 10n }), 0n)
  assert.equal(outgoingRate({ cfaNet: 4n, gdaNet: 3n, boardInflow: 10n }), 6n)
  assert.equal(outgoingRate({ cfaNet: 10n, gdaNet: -5n, boardInflow: 10n }), 5n)
  assert.equal(outgoingRate({ cfaNet: 4n, gdaNet: -5n, boardInflow: 10n }), 11n)
  assert.equal(outgoingRate({ cfaNet: 12n, gdaNet: 0n, boardInflow: 10n }), 0n)
})

test('lists only boards that pay, name or have paid the wallet, highest rate first', () => {
  const listing = [
    { address: other, beneficiary: other },
    { address: board, beneficiary: wallet.toLowerCase() },
    { address: legacy, beneficiary: other },
  ]
  const rows = earningBoards(wallet, listing, new Map([[legacy, 9n]]), new Map([[legacy, 100n]]), name)
  assert.deepEqual(rows.map(r => [r.boardAddress, r.rateRaw, r.earnedRaw, r.isBeneficiary]), [
    [legacy, '9', '100', false],
    [board, '0', '0', true],
  ])
})

test('a former beneficiary keeps the boards that paid it', () => {
  const [row] = earningBoards(wallet, [{ address: board, beneficiary: other }], new Map(), new Map([[board, 3n]]), name)
  assert.equal(row.isBeneficiary, false)
  assert.equal(row.earnedRaw, '3')
})

test('a migrated board includes what its legacy original paid and still pays', () => {
  const rows = earningBoards(wallet, [{ address: board, beneficiary: wallet, migratedFrom: legacy }], new Map([[board, 1n], [legacy, 2n]]), new Map([[board, 10n], [legacy, 20n]]), name)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].rateRaw, '3')
  assert.equal(rows[0].earnedRaw, '30')
})

function mockChain(t: test.TestContext, reads: { cfaNet: bigint; gdaNet: bigint; rates: bigint[] }) {
  t.mock.method(earningsDeps, 'listing', async () => [{ address: board, beneficiary: wallet, migratedFrom: legacy, name: 'My sign' }])
  t.mock.method(earningsDeps, 'client', () => ({
    getBlock: async () => ({ timestamp: 1_000n }),
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === 'balanceOf' ? 500n : functionName === 'getAccountFlowrate' ? reads.cfaNet : reads.gdaNet,
    multicall: async () => reads.rates,
  }) as unknown as ReturnType<typeof earningsDeps.client>)
}

test('the loader nets the wallet flows and derives what its own streams drain', async t => {
  mockChain(t, { cfaNet: 4n, gdaNet: 3n, rates: [6n, 4n] })
  t.mock.method(earningsDeps, 'received', async () => new Map([[board, 50n]]))
  assert.deepEqual(await loadStreamingEarnings(wallet), {
    ethxBalanceRaw: '500', netRateRaw: '7', outgoingRateRaw: '6', at: 1_000,
    boards: [{ boardAddress: board, boardName: 'My sign', rateRaw: '10', earnedRaw: '50', isBeneficiary: true, payers: [board, legacy] }],
  })
})

test('an indexer outage hides the all-time total and keeps the balance and rates', async t => {
  mockChain(t, { cfaNet: 10n, gdaNet: 0n, rates: [10n, 0n] })
  t.mock.method(console, 'warn', () => {})
  t.mock.method(earningsDeps, 'received', async () => { throw new Error('down') })
  const earnings = await loadStreamingEarnings(wallet)
  assert.equal(earnings.outgoingRateRaw, '0')
  assert.equal(earnings.boards[0].earnedRaw, null)
  assert.equal(earnings.boards[0].rateRaw, '10')
})

test('received totals sum every stream a board opened to the wallet, carried to the read time', async t => {
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).variables.receiver, wallet.toLowerCase())
    return Response.json({ data: { streams: [
      { sender: { id: board }, updatedAtTimestamp: '10', currentFlowRate: '0', streamedUntilUpdatedAt: '100' },
      { sender: { id: board }, updatedAtTimestamp: '90', currentFlowRate: '2', streamedUntilUpdatedAt: '5' },
    ] } })
  })
  assert.deepEqual(await fetchReceivedFromBoards(wallet, [board], other, 100n), new Map([[board, 125n]]))
})
