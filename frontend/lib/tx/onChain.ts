import { parseAbi, type Address, type Hex, type PublicClient } from 'viem'

export const SAFE_THRESHOLD_ABI = parseAbi(['function getThreshold() view returns (uint256)'])

export function hasAccountBytecode(code: Hex | undefined): boolean {
  return !!code && code !== '0x'
}

// EIP-7702 delegation designator (0xef0100 + address): an EOA running a contract's code. It still
// pays its own gas, so it is treated as an EOA, never as a Safe.
export function isDelegatedEoaCode(code: Hex | undefined): boolean {
  return !!code && code.toLowerCase().startsWith('0xef0100')
}

// Whether the account's code can be a Safe, worth asking getThreshold().
export function mayBeSafeCode(code: Hex | undefined): boolean {
  return hasAccountBytecode(code) && !isDelegatedEoaCode(code)
}

// A Safe's transactions are paid for by the owner who executes them, so the Safe's own ETH needs no
// gas reserve. Other smart accounts (ERC-4337 without a paymaster, 7702-delegated EOAs) pay gas from
// their balance and keep the reserve. Any read error counts as "not a Safe", which keeps the reserve.
export async function isSafeAccount(
  client: Pick<PublicClient, 'getCode' | 'readContract'>, address: Address,
): Promise<boolean> {
  const code = await client.getCode({ address }).catch(() => undefined)
  if (!mayBeSafeCode(code)) return false
  return client.readContract({ address, abi: SAFE_THRESHOLD_ABI, functionName: 'getThreshold' })
    .then(threshold => (threshold as bigint) > 0n, () => false)
}

// Whether `hash` is a transaction the chain knows about. A Safe connected through Rabby returns the
// Safe's own transaction hash for a proposal, which never appears on chain, but a threshold-1 Safe
// may execute at once and return the real hash. A few one-off lookups (not a timer) tell them apart;
// RPC lag right after broadcast is why there is more than one.
export async function isOnChainTransaction(
  client: Pick<PublicClient, 'getTransaction'>, hash: Hex, attempts = 4, delayMs = 1500,
): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise<void>(r => setTimeout(r, delayMs))
    try {
      if (await client.getTransaction({ hash })) return true
    } catch { /* not found (yet) */ }
  }
  return false
}
