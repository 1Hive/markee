import type { Hex, PublicClient } from 'viem'

export function hasAccountBytecode(code: Hex | undefined): boolean {
  return !!code && code !== '0x'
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
