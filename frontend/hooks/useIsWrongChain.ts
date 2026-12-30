'use client'

import { useAccount } from 'wagmi'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'

// Reads chainId because wagmi leaves useAccount().chain undefined on networks missing from its config.
export function useIsWrongChain(): boolean {
  const { chainId } = useAccount()
  return chainId !== undefined && chainId !== CANONICAL_CHAIN.id
}
