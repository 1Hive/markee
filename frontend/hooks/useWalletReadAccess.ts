'use client'

import { useCallback } from 'react'
import { useSignMessage } from 'wagmi'
import { useWalletSessionHeaders } from '@/hooks/useWalletAuthFetch'
import { READ_ISSUED_HEADER, READ_PROOF_MAX_AGE_SECONDS, READ_SIGNATURE_HEADER, READ_WALLET_HEADER, walletReadMessage } from '@/lib/moderation/approval-message'

const proofKey = (wallet: string) => `markee:read-proof:v1:${wallet.toLowerCase()}`
type Proof = { issuedAt: number; signature: string }

function storedProof(wallet: string): Proof | null {
  try {
    const proof = JSON.parse(localStorage.getItem(proofKey(wallet)) ?? 'null') as Proof | null
    // Renewed a little before the server stops accepting it.
    return proof && Math.floor(Date.now() / 1000) - proof.issuedAt < READ_PROOF_MAX_AGE_SECONDS - 600 ? proof : null
  } catch { return null }
}

/**
 * Headers that let a wallet read its own private moderation data: its Privy session when it has one, plus
 * a signed read proof once the wallet has signed one (`prove`). The proof only grants reads and lasts
 * READ_PROOF_MAX_AGE_SECONDS, so a wallet without a session signs at most once in that time.
 */
export function useWalletReadAccess() {
  const sessionHeaders = useWalletSessionHeaders()
  const { signMessageAsync } = useSignMessage()

  const headersFor = useCallback(async (wallet: string): Promise<Record<string, string>> => {
    const proof = typeof window === 'undefined' ? null : storedProof(wallet)
    const session = await sessionHeaders(wallet)
    return {
      ...(session ?? {}),
      ...(proof ? { [READ_WALLET_HEADER]: wallet.toLowerCase(), [READ_ISSUED_HEADER]: String(proof.issuedAt), [READ_SIGNATURE_HEADER]: proof.signature } : {}),
    }
  }, [sessionHeaders])

  const prove = useCallback(async (wallet: string): Promise<boolean> => {
    const issuedAt = Math.floor(Date.now() / 1000)
    try {
      const signature = await signMessageAsync({ message: walletReadMessage(wallet, issuedAt) })
      localStorage.setItem(proofKey(wallet), JSON.stringify({ issuedAt, signature } satisfies Proof))
      return true
    } catch { return false }
  }, [signMessageAsync])

  return { headersFor, prove }
}
