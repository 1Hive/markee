'use client'

import type { Address } from 'viem'
import { useBytecode, useReadContract } from 'wagmi'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { mayBeSafeCode, SAFE_THRESHOLD_ABI } from '@/lib/tx/onChain'

// Whether the account is a Safe (see isSafeAccount). Only a Safe skips the native gas reserve.
export function useAccountIsSafe(address: Address | undefined, enabled = true): boolean {
  const { data: code } = useBytecode({ address, chainId: CANONICAL_CHAIN.id, query: { enabled: enabled && !!address } })
  const { data: threshold } = useReadContract({
    address, abi: SAFE_THRESHOLD_ABI, functionName: 'getThreshold', chainId: CANONICAL_CHAIN.id,
    query: { enabled: enabled && !!address && mayBeSafeCode(code), retry: false },
  })
  return mayBeSafeCode(code) && typeof threshold === 'bigint' && threshold > 0n
}
