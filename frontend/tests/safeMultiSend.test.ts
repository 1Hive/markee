import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeFunctionData, encodeFunctionData, erc20Abi, hexToBigInt, parseAbi, size, slice, type Address, type Hex } from 'viem'
import type { ContractCall } from '../lib/tx/approveAndCall'
import {
  SAFE_MULTI_SEND_141, SAFE_PROPOSAL_TTL_MS, checkSafeProposal, clearSafeProposal, encodeSafeMultiSend, isRabbyWallet, readSafeProposal,
  safeMultiSendRequest, writeSafeProposal, type SafeProposalStore,
} from '../lib/tx/safeMultiSend'

const SAFE = '0x00000000000000000000000000000000000000aa' as Address
const BOARD = '0x00000000000000000000000000000000000000bb' as Address
const TOKEN = '0x00000000000000000000000000000000000000cc' as Address
const HOST = '0x00000000000000000000000000000000000000dd' as Address
const BOARD_ABI = parseAbi(['function createMarkee(string,string) returns (address)'])
const HOST_ABI = parseAbi(['function batchCall((uint32,address,bytes)[]) payable'])

const calls: ContractCall[] = [
  { address: BOARD, abi: BOARD_ABI, functionName: 'createMarkee', args: ['hi', ''], chainId: 8453 },
  { address: TOKEN, abi: erc20Abi, functionName: 'approve', args: [BOARD, 7n], chainId: 8453 },
  { address: HOST, abi: HOST_ABI, functionName: 'batchCall', args: [[]], value: 5n, chainId: 8453 },
]

// Unpacks MultiSend's operation | to | value | data length | data encoding.
function unpack(transactions: Hex) {
  const out: { operation: number; to: string; value: bigint; data: Hex }[] = []
  for (let i = 0; i < size(transactions);) {
    const operation = Number(hexToBigInt(slice(transactions, i, i + 1))); i += 1
    const to = slice(transactions, i, i + 20).toLowerCase(); i += 20
    const value = hexToBigInt(slice(transactions, i, i + 32)); i += 32
    const length = Number(hexToBigInt(slice(transactions, i, i + 32))); i += 32
    out.push({ operation, to, value, data: slice(transactions, i, i + length) }); i += length
  }
  return out
}

test('multiSend packs every call, in order, as a plain call with its value and data', () => {
  const { functionName, args } = decodeFunctionData({ abi: parseAbi(['function multiSend(bytes)']), data: encodeSafeMultiSend(calls) })
  assert.equal(functionName, 'multiSend')
  const inner = unpack(args[0] as Hex)
  assert.deepEqual(inner.map(c => c.to), [BOARD, TOKEN, HOST])
  assert.deepEqual(inner.map(c => c.operation), [0, 0, 0])
  assert.deepEqual(inner.map(c => c.value), [0n, 0n, 5n])
  assert.equal(inner[1].data, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [BOARD, 7n] }))
})

test('the request delegatecalls Safe MultiSend v1.4.1 from the Safe with no value of its own', () => {
  const request = safeMultiSendRequest(SAFE, calls)
  assert.equal(request.from, SAFE)
  assert.equal(request.to, SAFE_MULTI_SEND_141)
  assert.equal(request.operation, 1)
  assert.equal(request.value, '0x0', 'inner calls carry the value; a delegatecall cannot')
})

test('only Rabby takes the Safe proposal path', () => {
  assert.equal(isRabbyWallet('io.rabby', null), true)
  assert.equal(isRabbyWallet('injected', { isRabby: true }), true)
  assert.equal(isRabbyWallet('injected', { isMetaMask: true }), false)
  assert.equal(isRabbyWallet('walletConnect', undefined), false)
})

function memoryStore(): SafeProposalStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, get: k => data.get(k) ?? null, set: (k, v) => { data.set(k, v) }, remove: k => { data.delete(k) } }
}

test('a queued proposal warns once, then lets a new proposal through', () => {
  const store = memoryStore()
  assert.equal(checkSafeProposal(store, 8453, SAFE, BOARD), 'proceed', 'nothing queued')
  writeSafeProposal(store, 8453, SAFE, BOARD, { at: 1, warned: false })
  assert.equal(checkSafeProposal(store, 8453, SAFE, BOARD, 2), 'warn')
  assert.equal(checkSafeProposal(store, 8453, SAFE, BOARD, 3), 'proceed', 'second press proposes again')
  assert.equal(readSafeProposal(store, 8453, SAFE, BOARD), null, 'record cleared for the new proposal')
})

test('proposal records are per chain, Safe and board, and tolerate unreadable storage', () => {
  const store = memoryStore()
  writeSafeProposal(store, 8453, SAFE, BOARD, { at: 1, warned: false })
  assert.equal(checkSafeProposal(store, 8453, SAFE, TOKEN), 'proceed')
  assert.equal(checkSafeProposal(store, 1, SAFE, BOARD), 'proceed')
  clearSafeProposal(store, 8453, SAFE, BOARD)
  assert.equal(store.data.size, 0)
  const broken: SafeProposalStore = { get: () => '{not json', set: () => { throw new Error('quota') }, remove: () => {} }
  assert.equal(checkSafeProposal(broken, 8453, SAFE, BOARD), 'proceed')
})

test('an old proposal no longer blocks a purchase (executed or rejected long ago)', () => {
  const store = memoryStore()
  writeSafeProposal(store, 8453, SAFE, BOARD, { at: 1_000, warned: false })
  assert.equal(checkSafeProposal(store, 8453, SAFE, BOARD, 1_000 + SAFE_PROPOSAL_TTL_MS), 'proceed')
  assert.equal(readSafeProposal(store, 8453, SAFE, BOARD), null)
})

test('a returned hash counts as executed only if the chain has the transaction', async () => {
  const { isOnChainTransaction } = await import('../lib/tx/onChain')
  const hash = `0x${'11'.repeat(32)}` as Hex
  let calls = 0
  const lagging = { getTransaction: async () => { calls++; if (calls < 3) throw new Error('not found'); return {} } }
  assert.equal(await isOnChainTransaction(lagging as never, hash, 4, 0), true, 'found after RPC lag')
  const proposal = { getTransaction: async () => { throw new Error('TransactionNotFoundError') } }
  assert.equal(await isOnChainTransaction(proposal as never, hash, 3, 0), false, 'a Safe proposal hash never appears')
})

test('a preauthorized Safe proposes the board call directly with its ETH value', () => {
  const call = { ...calls[0], value: 5n }
  assert.deepEqual(safeMultiSendRequest(SAFE, [call]), {
    from: SAFE,
    to: BOARD,
    data: encodeFunctionData({ abi: BOARD_ABI, functionName: 'createMarkee', args: ['hi', ''] }),
    value: '0x5',
  })
})
