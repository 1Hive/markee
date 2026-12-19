import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeAbiParameters, decodeFunctionData, parseAbi, type Address, type Hex } from 'viem'
import { autoconnectWillFail, refundPoolStatus, usedConnectionSlots, MAX_POOL_AUTO_CONNECT_SLOTS } from '../lib/superfluid/refundPool'
import { buildConnectPoolsOps, buildMoveStreamOps, buildOpenStreamOps } from '../lib/superfluid/streaming'

const gda = '0xfE6c87BE05feDB2059d2EC41bA0A09826C9FD7aa' as Address
const acl = '0xA90E28d1D0eb9ff67018dBdD315eA3E7D28783e1' as Address
const account = '0x1111111111111111111111111111111111111111' as Address
const board = '0x2222222222222222222222222222222222222222' as Address
const markee = '0x3333333333333333333333333333333333333333' as Address
const pool = '0x4444444444444444444444444444444444444444' as Address
const otherPool = '0x5555555555555555555555555555555555555555' as Address
const ZERO = '0x0000000000000000000000000000000000000000' as Address
const CONNECT_ABI = parseAbi(['function connectPool(address pool, bytes ctx) returns (bytes)'])

const bitmap = (bits: bigint) => `0x${bits.toString(16).padStart(64, '0')}` as Hex

type Call = { functionName: string; args?: readonly unknown[] }
function reader(answer: (call: Call) => unknown) {
  return { readContract: async (call: Call) => answer(call) } as unknown as Parameters<typeof autoconnectWillFail>[0]
}
function chainState({ slots, optedOut }: { slots: bigint; optedOut: boolean }) {
  return reader(call => {
    if (call.functionName === 'getAgreementClass') return gda
    if (call.functionName === 'getSimpleACL') return acl
    if (call.functionName === 'getAgreementStateSlot') {
      assert.deepEqual(call.args, [gda, account, 1n, 1n])
      return [bitmap(slots)]
    }
    if (call.functionName === 'hasRole') return optedOut
    throw new Error(`unexpected ${call.functionName}`)
  })
}

test('used connection slots count the set bits of the pool bitmap', () => {
  assert.equal(usedConnectionSlots(undefined), 0)
  assert.equal(usedConnectionSlots(bitmap(0n)), 0)
  assert.equal(usedConnectionSlots(bitmap(0b1011n)), 3)
  assert.equal(usedConnectionSlots(bitmap(0xfn)), 4)
})

test('autoconnect is predicted to fail only without a free slot or after opting out', async () => {
  assert.equal(MAX_POOL_AUTO_CONNECT_SLOTS, 4)
  assert.equal(await autoconnectWillFail(chainState({ slots: 0b111n, optedOut: false }), account), false)
  assert.equal(await autoconnectWillFail(chainState({ slots: 0xfn, optedOut: false }), account), true)
  assert.equal(await autoconnectWillFail(chainState({ slots: 0b10001n, optedOut: false }), account), false)
  assert.equal(await autoconnectWillFail(chainState({ slots: 0n, optedOut: true }), account), true)
})

test('an unreadable autoconnect state predicts nothing', async () => {
  assert.equal(await autoconnectWillFail(reader(() => { throw new Error('rpc down') }), account), null)
})

test('refund pool status follows the backed Markee to its pool', async () => {
  const state = (backed: Address, connected: boolean) => reader(call => {
    if (call.functionName === 'backerMarkee') return backed
    if (call.functionName === 'poolOf') { assert.deepEqual(call.args, [markee]); return pool }
    if (call.functionName === 'isMemberConnected') { assert.deepEqual(call.args, [pool, account]); return connected }
    throw new Error(`unexpected ${call.functionName}`)
  })
  assert.deepEqual(await refundPoolStatus(state(markee, false), board, account), { markee, pool, connected: false })
  assert.deepEqual(await refundPoolStatus(state(markee, true), board, account), { markee, pool, connected: true })
  assert.equal(await refundPoolStatus(state(ZERO, false), board, account), null)
})

test('connecting several refund pools is one agreement op per pool, sent straight to the GDA', () => {
  const ops = buildConnectPoolsOps(gda, [pool, otherPool])
  assert.deepEqual(ops.map(op => op.operationType), [201, 201])
  assert.deepEqual(ops.map(op => op.target), [gda, gda])
  ops.forEach((op, i) => {
    const [callData, userData] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], op.data)
    assert.equal(userData, '0x')
    assert.deepEqual(decodeFunctionData({ abi: CONNECT_ABI, data: callData }).args, [[pool, otherPool][i], '0x'])
  })
})

test('opening and moving a stream still end with the refund pool connect', () => {
  const open = { ethx: account, board, markee, backer: account, ratePerSec: 1n, buffer: 1n, cfaAgreement: account, gdaAgreement: gda, pool, wrapValue: 1n }
  const [expected] = buildConnectPoolsOps(gda, [pool])
  assert.deepEqual(buildOpenStreamOps(open).at(-1), expected)
  assert.deepEqual(buildMoveStreamOps({ ...open, depositTopUp: 1n }).at(-1), expected)
})
