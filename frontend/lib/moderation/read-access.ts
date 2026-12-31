import 'server-only'
import { READ_ISSUED_HEADER, READ_PROOF_MAX_AGE_SECONDS, READ_SIGNATURE_HEADER, READ_WALLET_HEADER, walletReadMessage } from './approval-message'
import { getModerationClient } from './server'

export const readAccessDeps = {
  now: () => Math.floor(Date.now() / 1000),
  // The public client's verifyMessage also accepts contract wallets (ERC-1271 and ERC-6492).
  verify: (address: `0x${string}`, message: string, signature: `0x${string}`) => getModerationClient().verifyMessage({ address, message, signature }),
}

/**
 * Whether the caller may read `wallet`'s private moderation data (its own request text, or as a moderator
 * the text of the requests it reviews): a Privy session covering the wallet, or a signed read proof for it
 * no older than READ_PROOF_MAX_AGE_SECONDS. `sessionWallets` is passed in so routes keep their own deps.
 */
export async function canReadAs(request: Request, wallet: string, sessionWallets: (request: Request) => Promise<string[] | null>): Promise<boolean> {
  const target = wallet.toLowerCase()
  const proofWallet = request.headers.get(READ_WALLET_HEADER)?.toLowerCase()
  const issuedAt = Number(request.headers.get(READ_ISSUED_HEADER))
  const signature = request.headers.get(READ_SIGNATURE_HEADER)
  if (proofWallet === target && signature && /^0x[0-9a-fA-F]+$/.test(signature) && Number.isSafeInteger(issuedAt)) {
    const age = readAccessDeps.now() - issuedAt
    if (age >= -300 && age <= READ_PROOF_MAX_AGE_SECONDS) {
      const valid = await readAccessDeps.verify(target as `0x${string}`, walletReadMessage(target, issuedAt), signature as `0x${string}`).catch(() => false)
      if (valid) return true
    }
  }
  const wallets = await sessionWallets(request).catch(() => null)
  return !!wallets?.includes(target)
}
