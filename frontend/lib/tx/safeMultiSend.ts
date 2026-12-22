import { concat, encodeFunctionData, encodePacked, numberToHex, parseAbi, size, type Abi, type Address, type Hex } from 'viem'
import type { ContractCall } from '@/lib/tx/approveAndCall'

// Safe's canonical MultiSend v1.4.1 (code hash checked against @safe-global/safe-deployments on Base).
// It reverts unless it is delegatecalled, so a wallet that drops the `operation` field sends a plain
// call that reverts as a whole instead of running the calls from MultiSend's own address.
export const SAFE_MULTI_SEND_141 = '0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526' as Address
export const SAFE_OPERATION_DELEGATECALL = 1

const MULTI_SEND_ABI = parseAbi(['function multiSend(bytes transactions) payable'])

export const SAFE_PROPOSED_NOTICE = 'Proposed to your Safe as one transaction. Your message goes live with its stream once enough signers sign and execute it in the Safe queue.'
export const SAFE_PROPOSAL_QUEUED_MESSAGE = 'This purchase is already waiting in your Safe queue. Sign and execute it there. If you rejected it, press the button again to propose a new one.'

// multiSend calldata for `calls`, each packed as operation (0 = call) | to | value | data length | data.
// The Safe runs MultiSend's code in its own context, so every inner call is sent by the Safe, in order,
// and one failing call reverts them all.
export function encodeSafeMultiSend(calls: ContractCall[]): Hex {
  const packed = concat(calls.map(call => {
    const data = encodeFunctionData({ abi: call.abi as Abi, functionName: call.functionName, args: call.args as unknown[] | undefined })
    return encodePacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [0, call.address, call.value ?? 0n, BigInt(size(data)), data])
  }))
  return encodeFunctionData({ abi: MULTI_SEND_ABI, functionName: 'multiSend', args: [packed] })
}

// A single request goes directly to its target. Several calls are batched in a MultiSend delegatecall.
// `operation` is not standard: Rabby reads it for Safe accounts (v0.94.17+, RabbyHub/Rabby#4286).
// The outer value is 0: a delegatecall cannot carry ETH, so each inner call's value is paid from the
// Safe's own balance as MultiSend runs. The Safe must therefore hold that ETH when the proposal is
// executed; if it does not, the whole transaction reverts and nothing is created or sent.
export function safeMultiSendRequest(safe: Address, calls: ContractCall[]) {
  if (calls.length === 1) {
    const [call] = calls
    return {
      from: safe,
      to: call.address,
      data: encodeFunctionData({ abi: call.abi as Abi, functionName: call.functionName, args: call.args as unknown[] | undefined }),
      value: numberToHex(call.value ?? 0n),
    }
  }
  return {
    from: safe,
    to: SAFE_MULTI_SEND_141,
    data: encodeSafeMultiSend(calls),
    value: numberToHex(0),
    operation: SAFE_OPERATION_DELEGATECALL,
  }
}

// Shown only while a Safe connected through Rabby reviews a MultiSend batch. Rabby's preview simulates
// the batch as a plain call to MultiSend, which reverts by design ("MultiSend should only be called via
// delegatecall"); the Safe executes it as a delegatecall, so the transaction itself succeeds.
// Keep in sync with RABBY_MULTISEND_PREVIEW_NOTE in packages/sdk/src/modal.ts (the SDK cannot import it).
export const RABBY_MULTISEND_PREVIEW_NOTE = 'Rabby\'s preview may say "Simulation failed: MultiSend should only be called via delegatecall". That is expected: Rabby previews this batch as a plain call, and your Safe runs it as a delegatecall, as Safe batches always do. You can sign it.'

// Rabby only: other wallets may drop `operation`, and a plain call to MultiSend would fail after the
// signers had signed it.
export function isRabbyWallet(connectorId: string | undefined, provider: unknown): boolean {
  if (connectorId === 'io.rabby') return true
  return !!provider && typeof provider === 'object' && (provider as { isRabby?: unknown }).isRabby === true
}

// A queued proposal per account and board. Rabby returns the Safe's own transaction hash, which never
// appears on chain, so the proposal cannot be tracked here. The record only warns before a second
// proposal: the batch is atomic, and once one has opened the stream any other reverts whole (a
// sender cannot open a second stream to the same board), so a duplicate cannot pay twice.
export interface SafeProposalStore {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

type SafeProposal = { at: number; warned: boolean }

// A proposal older than this no longer warns: by then it has almost certainly been executed or
// rejected, and an executed purchase whose stream was later stopped must not block a new one.
export const SAFE_PROPOSAL_TTL_MS = 3 * 24 * 60 * 60 * 1000

const proposalKey = (chainId: number, safe: Address, board: Address) =>
  `markee:safe-proposal:v1:${chainId}:${safe.toLowerCase()}:${board.toLowerCase()}`

export function readSafeProposal(store: SafeProposalStore, chainId: number, safe: Address, board: Address): SafeProposal | null {
  try {
    const raw = JSON.parse(store.get(proposalKey(chainId, safe, board)) || 'null') as SafeProposal | null
    return raw && typeof raw.at === 'number' ? { at: raw.at, warned: raw.warned === true } : null
  } catch { return null }
}

export function writeSafeProposal(store: SafeProposalStore, chainId: number, safe: Address, board: Address, proposal: SafeProposal) {
  try { store.set(proposalKey(chainId, safe, board), JSON.stringify(proposal)) } catch { /* the warning is best-effort */ }
}

export function clearSafeProposal(store: SafeProposalStore, chainId: number, safe: Address, board: Address) {
  try { store.remove(proposalKey(chainId, safe, board)) } catch { /* nothing to clear */ }
}

// 'warn' the first time a recent queued proposal is found (and marks it warned), 'proceed' otherwise.
export function checkSafeProposal(
  store: SafeProposalStore, chainId: number, safe: Address, board: Address, now = Date.now(),
): 'warn' | 'proceed' {
  const prior = readSafeProposal(store, chainId, safe, board)
  if (!prior) return 'proceed'
  if (!prior.warned && now - prior.at < SAFE_PROPOSAL_TTL_MS) {
    writeSafeProposal(store, chainId, safe, board, { ...prior, warned: true })
    return 'warn'
  }
  clearSafeProposal(store, chainId, safe, board)
  return 'proceed'
}

export const browserSafeProposalStore: SafeProposalStore = {
  get: key => window.localStorage.getItem(key),
  set: (key, value) => window.localStorage.setItem(key, value),
  remove: key => window.localStorage.removeItem(key),
}
