import assert from 'node:assert/strict'
import test from 'node:test'
import type { Address, Hex } from 'viem'
import {
  approveAndCall, batchWithApproval, isBatchUnsupportedError, needsApproval, predictApproveMode, supportsAtomicBatch, BATCH_FAILED_MESSAGE,
  type ApproveAndCallDeps, type ApproveAndCallParams, type CallsOutcome, type ContractCall,
} from '../lib/tx/approveAndCall'

const ACCOUNT = '0x00000000000000000000000000000000000000aa' as Address
const TOKEN = '0x00000000000000000000000000000000000000bb' as Address
const SPENDER = '0x00000000000000000000000000000000000000cc' as Address
const HOST = '0x00000000000000000000000000000000000000dd' as Address
const ACTION_HASH = '0x01' as Hex
const APPROVE_HASH = '0x02' as Hex
const BATCH_HASH = '0x03' as Hex

const params: ApproveAndCallParams = {
  account: ACCOUNT, token: TOKEN, spender: SPENDER, amount: 100n,
  call: { address: HOST, abi: [], functionName: 'batchCall', args: [[]], value: 5n, chainId: 8453 },
}

function harness(opts: { allowance: bigint; atomic?: boolean | Error; calls?: CallsOutcome; approveStatus?: 'success' | 'reverted' }) {
  const log: string[] = []
  const writes: ContractCall[] = []
  let batched: ContractCall[] = []
  const deps: ApproveAndCallDeps = {
    readAllowance: async () => { log.push('allowance'); return opts.allowance },
    supportsAtomicBatch: async () => {
      log.push('capabilities')
      if (opts.atomic instanceof Error) throw opts.atomic
      return opts.atomic ?? false
    },
    write: async call => {
      writes.push(call)
      log.push(`write:${call.functionName}`)
      return call.functionName === 'approve' ? APPROVE_HASH : ACTION_HASH
    },
    waitForReceipt: async hash => { log.push(`receipt:${hash}`); return { status: opts.approveStatus ?? 'success' } },
    sendCalls: async (_account, _chainId, calls) => { batched = calls; log.push('sendCalls'); return 'batch-id' },
    waitForCalls: async () => { log.push('waitForCalls'); return opts.calls ?? { status: 'success', transactionHash: BATCH_HASH } },
    onApproving: () => log.push('approving'),
    onApproved: () => log.push('approved'),
  }
  return { deps, log, writes, batched: () => batched }
}

test('needsApproval only when a positive amount exceeds the allowance', () => {
  assert.equal(needsApproval(0n, 0n), false)
  assert.equal(needsApproval(100n, 100n), false)
  assert.equal(needsApproval(150n, 100n), false)
  assert.equal(needsApproval(99n, 100n), true)
})

test('atomic batching is detected from EIP-5792 capabilities', () => {
  assert.equal(supportsAtomicBatch({ atomic: { status: 'supported' } }), true)
  assert.equal(supportsAtomicBatch({ atomicBatch: { supported: true } }), true)
  assert.equal(supportsAtomicBatch({ atomic: { status: 'ready' } }), false)
  assert.equal(supportsAtomicBatch({ atomic: { status: 'unsupported' } }), false)
  assert.equal(supportsAtomicBatch({ atomicBatch: { supported: false } }), false)
  assert.equal(supportsAtomicBatch({}), false)
  assert.equal(supportsAtomicBatch(undefined), false)
})

test('an allowance that already covers the amount skips the approve entirely', async () => {
  const h = harness({ allowance: 100n, atomic: true })
  const result = await approveAndCall(params, h.deps)
  assert.deepEqual(result, { kind: 'submitted', hash: ACTION_HASH, mode: 'direct' })
  assert.deepEqual(h.log, ['allowance', 'write:batchCall'])
})

test('a zero amount never asks for an approval', async () => {
  const h = harness({ allowance: 0n, atomic: true })
  const result = await approveAndCall({ ...params, amount: 0n }, h.deps)
  assert.equal(result.kind, 'submitted')
  assert.deepEqual(h.log, ['allowance', 'write:batchCall'])
})

test('an atomic-capable wallet gets approve and action as one batch, approve first', async () => {
  const h = harness({ allowance: 0n, atomic: true })
  const result = await approveAndCall(params, h.deps)
  assert.deepEqual(result, { kind: 'submitted', hash: BATCH_HASH, mode: 'batch' })
  assert.deepEqual(h.log, ['allowance', 'capabilities', 'sendCalls', 'waitForCalls'])
  const [approve, action] = h.batched()
  assert.equal(approve.address, TOKEN)
  assert.equal(approve.functionName, 'approve')
  assert.deepEqual(approve.args, [SPENDER, 100n])
  assert.equal(action, params.call)
})

test('a batch still pending (a Safe proposal awaiting signers) is reported as proposed, not resent', async () => {
  const h = harness({ allowance: 0n, atomic: true, calls: { status: 'pending' } })
  const result = await approveAndCall(params, h.deps)
  assert.deepEqual(result, { kind: 'proposed', id: 'batch-id' })
  assert.equal(h.writes.length, 0)
  assert.equal(h.log.filter(l => l === 'sendCalls').length, 1)
})

test('a failed batch throws without falling back to separate transactions', async () => {
  const h = harness({ allowance: 0n, atomic: true, calls: { status: 'failure' } })
  await assert.rejects(approveAndCall(params, h.deps), { message: BATCH_FAILED_MESSAGE })
  assert.equal(h.writes.length, 0)
})

test('wallets without atomic batching fall back to approve, receipt, then action', async () => {
  const h = harness({ allowance: 10n, atomic: false })
  const result = await approveAndCall(params, h.deps)
  assert.deepEqual(result, { kind: 'submitted', hash: ACTION_HASH, mode: 'sequential' })
  assert.deepEqual(h.log, ['allowance', 'capabilities', 'approving', 'write:approve', `receipt:${APPROVE_HASH}`, 'approved', 'write:batchCall'])
})

test('a capability lookup that throws falls back to the two-step flow', async () => {
  const h = harness({ allowance: 0n, atomic: new Error('Method not supported') })
  const result = await approveAndCall(params, h.deps)
  assert.equal(result.kind, 'submitted')
  assert.deepEqual(h.writes.map(c => c.functionName), ['approve', 'batchCall'])
})

test('a reverted approval stops before the action', async () => {
  const h = harness({ allowance: 0n, approveStatus: 'reverted' })
  await assert.rejects(approveAndCall(params, h.deps), /approval transaction reverted/)
  assert.deepEqual(h.writes.map(c => c.functionName), ['approve'])
})

test('closing the flow after the approval does not send the action', async () => {
  const h = harness({ allowance: 0n })
  let active = true
  h.deps.waitForReceipt = async () => { active = false; return { status: 'success' } }
  const result = await approveAndCall(params, { ...h.deps, isActive: () => active })
  assert.deepEqual(result, { kind: 'aborted' })
  assert.deepEqual(h.writes.map(c => c.functionName), ['approve'])
})

test('a wallet that refuses wallet_sendCalls outright falls back to two transactions', async () => {
  const h = harness({ allowance: 0n, atomic: true })
  h.deps.sendCalls = async () => { throw Object.assign(new Error('wrapped'), { cause: { code: 5760 } }) }
  const result = await approveAndCall(params, h.deps)
  assert.deepEqual(result, { kind: 'submitted', hash: ACTION_HASH, mode: 'sequential' })
  assert.deepEqual(h.writes.map(c => c.functionName), ['approve', 'batchCall'])
})

test('a user rejecting the batch does not fall back to separate transactions', async () => {
  const h = harness({ allowance: 0n, atomic: true })
  h.deps.sendCalls = async () => { throw Object.assign(new Error('User rejected'), { code: 4001 }) }
  await assert.rejects(approveAndCall(params, h.deps), /User rejected/)
  assert.equal(h.writes.length, 0)
  assert.equal(isBatchUnsupportedError({ code: 4001 }), false)
  assert.equal(isBatchUnsupportedError({ code: -32601 }), true)
})

test('the chosen path is reported before the wallet is prompted', async () => {
  const run = async (opts: Parameters<typeof harness>[0], tweak?: (deps: ApproveAndCallDeps) => void) => {
    const h = harness(opts)
    const seen: string[] = []
    h.deps.onMode = mode => { seen.push(mode); h.log.push(`mode:${mode}`) }
    tweak?.(h.deps)
    await approveAndCall(params, h.deps)
    return { seen, log: h.log }
  }

  const direct = await run({ allowance: 100n, atomic: true })
  assert.deepEqual(direct.seen, ['direct'])
  assert.ok(direct.log.indexOf('mode:direct') < direct.log.indexOf('write:batchCall'))

  const batch = await run({ allowance: 0n, atomic: true })
  assert.deepEqual(batch.seen, ['batch'])
  assert.ok(batch.log.indexOf('mode:batch') < batch.log.indexOf('sendCalls'))

  const sequential = await run({ allowance: 0n, atomic: false })
  assert.deepEqual(sequential.seen, ['sequential'])
  assert.ok(sequential.log.indexOf('mode:sequential') < sequential.log.indexOf('write:approve'))

  // A wallet that refuses the batch outright ends up on the two-step path, and says so.
  const refused = await run({ allowance: 0n, atomic: true }, deps => {
    deps.sendCalls = async () => { throw Object.assign(new Error('unsupported'), { code: 5700 }) }
  })
  assert.deepEqual(refused.seen, ['batch', 'sequential'])
})

// ── batchWithApproval: prepended calls (e.g. createMarkee) + approval + action, atomically or not at all ──

const CREATE: ContractCall = { address: SPENDER, abi: [], functionName: 'createMarkee', args: ['hi', ''], chainId: 8453 }
const batchParams = { ...params, before: [CREATE] }

test('a wallet without atomic batching gets nothing sent and an unsupported result', async () => {
  const h = harness({ allowance: 0n, atomic: false })
  const modes: string[] = []
  const result = await batchWithApproval(batchParams, { ...h.deps, onMode: m => modes.push(m) })
  assert.deepEqual(result, { kind: 'unsupported' })
  assert.deepEqual(h.log, ['capabilities'])
  assert.deepEqual(modes, [])
})

test('a capability lookup that throws is treated as unsupported', async () => {
  const h = harness({ allowance: 0n, atomic: new Error('boom') })
  assert.deepEqual(await batchWithApproval(batchParams, h.deps), { kind: 'unsupported' })
  assert.deepEqual(h.log, ['capabilities'])
})

test('the prepended calls run first, then the approval, then the action, in one batch', async () => {
  const h = harness({ allowance: 0n, atomic: true })
  const result = await batchWithApproval(batchParams, h.deps)
  assert.deepEqual(result, { kind: 'submitted', hash: BATCH_HASH })
  assert.deepEqual(h.batched().map(c => c.functionName), ['createMarkee', 'approve', 'batchCall'])
  assert.deepEqual(h.batched()[1].args, [SPENDER, 100n])
  assert.equal(h.writes.length, 0, 'nothing may be sent as a separate transaction')
})

test('an allowance that covers the amount leaves the approval out of the batch', async () => {
  const h = harness({ allowance: 100n, atomic: true })
  await batchWithApproval(batchParams, h.deps)
  assert.deepEqual(h.batched().map(c => c.functionName), ['createMarkee', 'batchCall'])
})

test('a pending batch (Safe awaiting signers) is reported as proposed', async () => {
  const h = harness({ allowance: 0n, atomic: true, calls: { status: 'pending' } })
  assert.deepEqual(await batchWithApproval(batchParams, h.deps), { kind: 'proposed', id: 'batch-id' })
})

test('a failed batch throws rather than reporting unsupported', async () => {
  const h = harness({ allowance: 0n, atomic: true, calls: { status: 'failure' } })
  await assert.rejects(batchWithApproval(batchParams, h.deps), { message: BATCH_FAILED_MESSAGE })
})

test('a wallet that refuses wallet_sendCalls as unsupported reports unsupported', async () => {
  const h = harness({ allowance: 0n, atomic: true })
  h.deps.sendCalls = async () => { throw Object.assign(new Error('no'), { code: -32601 }) }
  assert.deepEqual(await batchWithApproval(batchParams, h.deps), { kind: 'unsupported' })
})

test('a user rejecting the batch throws, so the caller does not fall back to separate transactions', async () => {
  const h = harness({ allowance: 0n, atomic: true })
  h.deps.sendCalls = async () => { throw Object.assign(new Error('rejected'), { code: 4001 }) }
  await assert.rejects(batchWithApproval(batchParams, h.deps), /rejected/)
})

test('predictApproveMode names the path approveAndCall would take, without sending anything', async () => {
  const A = '0x00000000000000000000000000000000000000a1' as const
  const deps = (allowance: bigint, atomic: boolean | Error) => ({
    readAllowance: async () => allowance,
    supportsAtomicBatch: async () => { if (atomic instanceof Error) throw atomic; return atomic },
  })
  assert.equal(await predictApproveMode(deps(10n, true), A, A, A, 10n, 8453), 'direct')
  assert.equal(await predictApproveMode(deps(0n, true), A, A, A, 10n, 8453), 'batch')
  assert.equal(await predictApproveMode(deps(0n, false), A, A, A, 10n, 8453), 'sequential')
  assert.equal(await predictApproveMode(deps(0n, new Error('no capabilities')), A, A, A, 10n, 8453), 'sequential')
})
