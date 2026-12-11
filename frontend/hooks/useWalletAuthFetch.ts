'use client'

import { useCallback, useRef } from 'react'
import { useIdentityToken, usePrivy } from '@privy-io/react-auth'
import { useSignMessage } from 'wagmi'
import { ID_TOKEN_HEADER, SESSION_REQUIRED } from '@/lib/auth/wallet-session-protocol'

export type WalletAuthRequest = {
  method: string
  address: string
  body: Record<string, unknown>
  message: () => string
}

/** Headers that prove a Privy session covering `address`, or null when there is none to present. */
export function useWalletSessionHeaders() {
  const { authenticated, user, getAccessToken } = usePrivy()
  const { identityToken } = useIdentityToken()
  const identityTokenRef = useRef(identityToken)
  identityTokenRef.current = identityToken

  return useCallback(async (address: string): Promise<Record<string, string> | null> => {
    const linked = authenticated && !!user?.linkedAccounts.some(account =>
      account.type === 'wallet' && account.address.toLowerCase() === address.toLowerCase())
    if (!linked) return null
    const accessToken = await getAccessToken().catch(() => null)
    const identityToken = identityTokenRef.current
    if (!accessToken && !identityToken) return null
    return {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(identityToken ? { [ID_TOKEN_HEADER]: identityToken } : {}),
    }
  }, [authenticated, user, getAccessToken])
}

/**
 * Sends an account action authorized by the Privy session when `address` is a wallet linked to it,
 * and by a wallet signature over `message()` otherwise or when the server declines the session.
 */
export function useWalletAuthFetch() {
  const sessionHeaders = useWalletSessionHeaders()
  const { signMessageAsync } = useSignMessage()

  return useCallback(async (url: string, { method, address, body, message }: WalletAuthRequest): Promise<Response> => {
    const send = (headers: Record<string, string>, extra: Record<string, unknown> = {}) => fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ ...body, ...extra }),
    })
    const session = await sessionHeaders(address)
    if (session) {
      const res = await send(session)
      const declined = res.status === 401 && (await res.clone().json().catch(() => null))?.code === SESSION_REQUIRED
      if (!declined) return res
    }
    return send({}, { signature: await signMessageAsync({ message: message() }) })
  }, [sessionHeaders, signMessageAsync])
}
