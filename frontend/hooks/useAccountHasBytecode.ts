'use client'

import type { Address } from 'viem'
import { useBytecode } from 'wagmi'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { hasAccountBytecode } from '@/lib/tx/onChain'

export function useAccountHasBytecode(address: Address | undefined, enabled = true): boolean {
  const { data } = useBytecode({ address, chainId: CANONICAL_CHAIN.id, query: { enabled: enabled && !!address } })
  return hasAccountBytecode(data)
}
