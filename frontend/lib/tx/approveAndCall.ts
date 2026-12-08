import { erc20Abi, type Abi, type Address, type Hex } from 'viem'

export type ContractCall = {
  address: Address
  abi: Abi | readonly unknown[]
  functionName: string
  args?: readonly unknown[]
  value?: bigint
  chainId: number
}

export type ApproveAndCallParams = {
  account: Address
  token: Address
  spender: Address
  amount: bigint
  call: ContractCall
}

export type ApproveAndCallMode = 'direct' | 'batch' | 'sequential'

export type ApproveAndCallResult =
  | { kind: 'submitted'; hash: Hex; mode: ApproveAndCallMode }
  | { kind: 'proposed'; id: string }
  | { kind: 'aborted' }

export type CallsOutcome =
  | { status: 'success'; transactionHash: Hex }
  | { status: 'failure' }
  | { status: 'pending' }

export type ApproveAndCallDeps = {
  readAllowance: (owner: Address, token: Address, spender: Address) => Promise<bigint>
  supportsAtomicBatch: (account: Address, chainId: number) => Promise<boolean>
  write: (call: ContractCall) => Promise<Hex>
  waitForReceipt: (hash: Hex) => Promise<{ status: 'success' | 'reverted' }>
  sendCalls: (account: Address, chainId: number, calls: ContractCall[]) => Promise<string>
  waitForCalls: (id: string) => Promise<CallsOutcome>
  // Called with the path chosen, just before the wallet is prompted for it, so the UI shows the
  // steps the wallet will actually ask for. A refused batch reports 'sequential' afterwards.
  onMode?: (mode: ApproveAndCallMode) => void
  onApproving?: () => void
  onApproved?: () => void
  isActive?: () => boolean
}

export const BATCH_FAILED_MESSAGE = 'The batched transaction failed in your wallet. Nothing was paid. Please try again.'
export const BATCH_PROPOSED_NOTICE = 'Submitted to your wallet as one transaction. If you use a Safe, it runs once the other signers confirm and execute it there, and the sign updates after that.'

export function needsApproval(allowance: bigint, amount: bigint): boolean {
  return amount > 0n && allowance < amount
}

type AtomicCapability = { status?: unknown }
type LegacyAtomicCapability = { supported?: unknown }

// 'ready' means the wallet would first ask to upgrade an EOA to a smart account (EIP-7702), so only
// accounts that already batch atomically take the batch path.
export function supportsAtomicBatch(capabilities: unknown): boolean {
  if (!capabilities || typeof capabilities !== 'object') return false
  const { atomic, atomicBatch } = capabilities as { atomic?: AtomicCapability; atomicBatch?: LegacyAtomicCapability }
  if (atomic && atomic.status === 'supported') return true
  return atomicBatch?.supported === true
}

// Codes a wallet returns when it refuses wallet_sendCalls outright (unsupported method, EIP-5792
// capability errors, invalid params), so nothing was submitted and the two-step flow is safe to use
// instead. Matches the SDK's BATCH_UNSUPPORTED_CODES.
const BATCH_UNSUPPORTED_CODES = new Set([4200, -32601, -32602, 5700, 5710, 5740, 5760])

export function isBatchUnsupportedError(error: unknown): boolean {
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 8; e = (e as { cause?: unknown }).cause, depth++) {
    if (BATCH_UNSUPPORTED_CODES.has((e as { code?: unknown }).code as number)) return true
  }
  return false
}

// EIP-1193/EIP-5792 errors that mean the wallet refused or could not process the request, so nothing
// was signed: user rejection (4001, 5750), unauthorized (4100), disconnected (4900/4901), plus the
// unsupported-batch codes. Matches the SDK's NOT_SENT_CODES. Any other error stays ambiguous.
const NOT_SUBMITTED_CODES = new Set([4001, 5750, 4100, 4900, 4901])

export function isDefinitelyNotSubmitted(error: unknown): boolean {
  if (isBatchUnsupportedError(error)) return true
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 8; e = (e as { cause?: unknown }).cause, depth++) {
    if (NOT_SUBMITTED_CODES.has((e as { code?: unknown }).code as number)) return true
  }
  return false
}

// The path approveAndCall will take for this allowance and wallet, before anything is sent, so a
// multi-step flow can list its steps up front instead of adding one mid-flow.
export async function predictApproveMode(
  deps: Pick<ApproveAndCallDeps, 'readAllowance' | 'supportsAtomicBatch'>,
  account: Address, token: Address, spender: Address, amount: bigint, chainId: number,
): Promise<ApproveAndCallMode> {
  if (!needsApproval(await deps.readAllowance(account, token, spender), amount)) return 'direct'
  return (await deps.supportsAtomicBatch(account, chainId).catch(() => false)) ? 'batch' : 'sequential'
}

export function approveCall(token: Address, spender: Address, amount: bigint, chainId: number): ContractCall {
  return { address: token, abi: erc20Abi, functionName: 'approve', args: [spender, amount], chainId }
}

export async function approveAndCall(params: ApproveAndCallParams, deps: ApproveAndCallDeps): Promise<ApproveAndCallResult> {
  const { account, token, spender, amount, call } = params
  const active = deps.isActive ?? (() => true)

  const allowance = await deps.readAllowance(account, token, spender)
  if (!needsApproval(allowance, amount)) {
    deps.onMode?.('direct')
    return { kind: 'submitted', hash: await deps.write(call), mode: 'direct' }
  }

  const atomic = await deps.supportsAtomicBatch(account, call.chainId).catch(() => false)
  if (atomic) {
    deps.onMode?.('batch')
    const id = await deps.sendCalls(account, call.chainId, [approveCall(token, spender, amount, call.chainId), call])
      .catch((e: unknown) => { if (isBatchUnsupportedError(e)) return null; throw e })
    if (id !== null) {
      const outcome = await deps.waitForCalls(id)
      if (outcome.status === 'success') return { kind: 'submitted', hash: outcome.transactionHash, mode: 'batch' }
      if (outcome.status === 'failure') throw new Error(BATCH_FAILED_MESSAGE)
      return { kind: 'proposed', id }
    }
  }

  deps.onMode?.('sequential')
  deps.onApproving?.()
  const approveHash = await deps.write(approveCall(token, spender, amount, call.chainId))
  if (!active()) return { kind: 'aborted' }
  const receipt = await deps.waitForReceipt(approveHash)
  if (receipt.status !== 'success') throw new Error('The approval transaction reverted.')
  if (!active()) return { kind: 'aborted' }
  deps.onApproved?.()
  return { kind: 'submitted', hash: await deps.write(call), mode: 'sequential' }
}

export type BatchWithApprovalParams = ApproveAndCallParams & {
  // Calls that run before the approval and the action, in this order, in the same atomic batch. The
  // action may depend on them (e.g. a stream to the Markee `before` creates), so they cannot be sent
  // on their own: without atomic batching this path reports 'unsupported' and sends nothing.
  before: ContractCall[]
}

export type BatchWithApprovalResult =
  | { kind: 'submitted'; hash: Hex }
  | { kind: 'proposed'; id: string }
  | { kind: 'unsupported' }

export type BatchWithApprovalDeps = Pick<ApproveAndCallDeps, 'readAllowance' | 'supportsAtomicBatch' | 'sendCalls' | 'waitForCalls' | 'onMode'>

// One atomic wallet batch of `before`, the approval if the allowance falls short, and the action.
// Returns 'unsupported' (nothing sent) when the wallet cannot batch atomically or refuses
// wallet_sendCalls as unsupported, so the caller can fall back to its step-by-step flow.
export async function batchWithApproval(params: BatchWithApprovalParams, deps: BatchWithApprovalDeps): Promise<BatchWithApprovalResult> {
  const { account, token, spender, amount, call, before } = params
  const atomic = await deps.supportsAtomicBatch(account, call.chainId).catch(() => false)
  if (!atomic) return { kind: 'unsupported' }

  const allowance = await deps.readAllowance(account, token, spender)
  const calls = [...before, ...(needsApproval(allowance, amount) ? [approveCall(token, spender, amount, call.chainId)] : []), call]
  deps.onMode?.('batch')
  const id = await deps.sendCalls(account, call.chainId, calls)
    .catch((e: unknown) => { if (isBatchUnsupportedError(e)) return null; throw e })
  if (id === null) return { kind: 'unsupported' }
  const outcome = await deps.waitForCalls(id)
  if (outcome.status === 'success') return { kind: 'submitted', hash: outcome.transactionHash }
  if (outcome.status === 'failure') throw new Error(BATCH_FAILED_MESSAGE)
  return { kind: 'proposed', id }
}
