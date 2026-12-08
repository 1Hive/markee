import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeAbiParameters, decodeFunctionData, encodeFunctionData, parseAbi, type Address } from 'viem'
import { StreamingLeaderboardABI } from '../lib/contracts/abis'
import { bufferFor, CFA_FLOW_OPERATOR_ABI, createStreamPermissionCall, buildOpenStreamOps, buildUpdateStreamOps, computeAutoDeposit, depositShortfall, supportsCreateAndStreamBatch } from '../lib/superfluid/streaming'

const rate = 380_517_503n
const a = '0x1111111111111111111111111111111111111111' as Address

test('the shortfall is only what the held deposit does not cover', () => {
  const buffer = bufferFor(rate)
  assert.equal(depositShortfall(rate, 0n), buffer)
  assert.equal(depositShortfall(rate, buffer / 2n), buffer - buffer / 2n)
  assert.equal(depositShortfall(rate, buffer * 3n), 0n)
})

test('auto deposit with no held deposit behaves as before', () => {
  const buffer = bufferFor(rate)
  const rich = computeAutoDeposit(buffer * 10n, rate, 10n ** 18n)
  assert.equal(rich.wrapValue, 0n)
  assert.equal(rich.prefund, buffer * 9n)
})

test('a held deposit is not pulled again, so the wallet keeps that ETHx', () => {
  const buffer = bufferFor(rate)
  const reused = computeAutoDeposit(buffer * 10n, rate, 10n ** 18n, buffer)
  assert.equal(reused.wrapValue, 0n)
  assert.equal(reused.prefund, buffer * 10n)
})

test('an empty wallet is flagged with the ETH it needs to add', () => {
  const empty = computeAutoDeposit(0n, rate, 0n)
  assert.equal(empty.insufficientEth, true)
  assert.equal(empty.wrapValue, 0n)
  assert.ok(empty.fundingNeeded > 0n)
  const funded = computeAutoDeposit(0n, rate, empty.fundingNeeded)
  assert.equal(funded.insufficientEth, false)
  assert.equal(funded.fundingNeeded, 0n)
})

test('a wallet that can fund the stream needs nothing added', () => {
  assert.equal(computeAutoDeposit(0n, rate, 10n ** 18n).fundingNeeded, 0n)
  assert.equal(computeAutoDeposit(bufferFor(rate) * 10n, rate, 0n).fundingNeeded, 0n)
})

test('a wallet with bytecode can wrap its full ETH balance when required', () => {
  const balance = 20_000_000_000_000n
  assert.ok(computeAutoDeposit(0n, rate, balance).wrapValue < balance)
  assert.equal(computeAutoDeposit(0n, rate, balance, 0n, false).wrapValue, balance)
  assert.equal(computeAutoDeposit(0n, rate, 0n, 0n, false).insufficientEth, true)
})

test('the open batch skips depositBuffer when the board already holds enough', () => {
  const ops = (buffer: bigint) => buildOpenStreamOps({ ethx: a, board: a, markee: a, backer: a, ratePerSec: rate, buffer, cfaAgreement: a, gdaAgreement: a, pool: a, wrapValue: 0n })
  const abi = parseAbi(['function depositBuffer(address,uint256)'])
  const hasDeposit = (list: ReturnType<typeof ops>) => list.some(op => { try { return decodeFunctionData({ abi, data: op.data }).functionName === 'depositBuffer' } catch { return false } })
  assert.equal(hasDeposit(ops(bufferFor(rate))), true)
  assert.equal(hasDeposit(ops(0n)), false)
})

test('create-and-stream permission is create-only and bounded to the requested rate', () => {
  const call = createStreamPermissionCall(a, a, rate, 0, 0n, 8453)!
  assert.equal(call.functionName, 'updateFlowOperatorPermissions')
  const data = encodeFunctionData({ abi: CFA_FLOW_OPERATOR_ABI, functionName: 'updateFlowOperatorPermissions', args: call.args as [Address, Address, number, bigint] })
  assert.deepEqual(decodeFunctionData({ abi: CFA_FLOW_OPERATOR_ABI, data }).args, [a, a, 1, rate])
})

test('sufficient CFA permission is reused and existing rights are preserved', () => {
  assert.equal(createStreamPermissionCall(a, a, rate, 1, rate, 8453), null)
  assert.equal(createStreamPermissionCall(a, a, rate, 7, rate * 2n, 8453), null)
  assert.deepEqual(createStreamPermissionCall(a, a, rate, 2, rate * 2n, 8453)!.args, [a, a, 3, rate * 2n])
  assert.deepEqual(createStreamPermissionCall(a, a, rate, 1, rate - 1n, 8453)!.args, [a, a, 1, rate])
})

test('the new entry point carries message, name and rate without a pending Markee', () => {
  const data = encodeFunctionData({ abi: StreamingLeaderboardABI, functionName: 'createMarkeeAndStream', args: ['a message', 'a name', rate] })
  const decoded = decodeFunctionData({ abi: StreamingLeaderboardABI, data })
  assert.equal(decoded.functionName, 'createMarkeeAndStream')
  assert.deepEqual(decoded.args, ['a message', 'a name', rate])
})

test('only boards with createMarkeeAndStream use the new purchase path', () => {
  assert.equal(supportsCreateAndStreamBatch('streaming-1.2.0'), true)
  assert.equal(supportsCreateAndStreamBatch('streaming-1.1.0'), false)
  assert.equal(supportsCreateAndStreamBatch('streaming-1.0.0'), false)
  assert.equal(supportsCreateAndStreamBatch(undefined), false)
})

test('updating a stream batches wrap, approval, buffer top-up, and rate change', () => {
  const board = '0x2222222222222222222222222222222222222222' as Address
  const update = { ethx: a, board, backer: a, ratePerSec: rate, depositTopUp: 10n, wrapValue: 10n, cfaAgreement: a }
  const ops = buildUpdateStreamOps({ ...update, approvalAmount: 10n })
  assert.deepEqual(ops.map(op => op.operationType), [301, 1, 301, 201])
  assert.equal(ops[1].target, a)
  assert.deepEqual(decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], ops[1].data), [board, 10n])
  assert.deepEqual(buildUpdateStreamOps(update).map(op => op.operationType), [301, 301, 201])
  assert.deepEqual(buildUpdateStreamOps({ ...update, wrapValue: 0n, depositTopUp: 0n }).map(op => op.operationType), [201])
})
