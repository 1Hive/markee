import { keccak256, parseAbi, toBytes, type Address, type Hex, type PublicClient } from 'viem'

import { StreamingLeaderboardABI } from '@/lib/contracts/abis'
import { GDA_AGREEMENT_ID, STREAMING_BASE, SUPERFLUID_HOST_ABI } from '@/lib/superfluid/streaming'

export const GDA_FORWARDER = '0x6DA13Bde224A05a288748d857b9e7DDEffd1dE08' as Address
export const GDA_FORWARDER_ABI = parseAbi([
  'function isMemberConnected(address pool, address member) view returns (bool)',
  'function connectPool(address pool, bytes userData) returns (bool)',
  'function getNetFlow(address token, address account) view returns (int96)',
])

// Superfluid's GDA autoconnect (tryConnectPoolFor, which createMarkee calls for the creator) gives up
// when the account holds the opt-out role on the host's ACL or is already connected to this many
// pools of the token. Every connection counts, not only the automatic ones.
export const MAX_POOL_AUTO_CONNECT_SLOTS = 4
const POOL_SUBS_BITMAP_STATE_SLOT_ID = 1n
const POOL_CONNECT_EXCLUSIVE_ROLE = keccak256(toBytes('ACL_POOL_CONNECT_EXCLUSIVE_ROLE'))

const SUPER_TOKEN_STATE_ABI = parseAbi([
  'function getAgreementStateSlot(address agreementClass, address account, uint256 slotId, uint256 dataLength) view returns (bytes32[] slotData)',
])
const HOST_ACL_ABI = parseAbi(['function getSimpleACL() view returns (address)'])
const ACCESS_CONTROL_ABI = parseAbi(['function hasRole(bytes32 role, address account) view returns (bool)'])
const ZERO = '0x0000000000000000000000000000000000000000'

export const REFUND_PROPOSED_NOTICE = 'Proposed to your Safe. Refunds connect once enough signers sign and execute it.'
export const REFUND_SKIP_CONSEQUENCE = 'Without it, your refunds collect in the pool instead of reaching your wallet, so your wallet pays the full rate and can run out sooner. Nothing is lost: you can connect later from your account page.'

type Reader = Pick<PublicClient, 'readContract'>

export function usedConnectionSlots(bitmap: Hex | undefined): number {
  let bits = BigInt(bitmap ?? 0)
  let count = 0
  while (bits > 0n) { count += Number(bits & 1n); bits >>= 1n }
  return count
}

// Whether createMarkee's autoconnect will leave this account unconnected to its new Markee's pool.
// Null when the chain could not be read.
export async function autoconnectWillFail(client: Reader, account: Address): Promise<boolean | null> {
  try {
    const host = STREAMING_BASE.host as Address
    const [gda, acl] = await Promise.all([
      client.readContract({ address: host, abi: SUPERFLUID_HOST_ABI, functionName: 'getAgreementClass', args: [GDA_AGREEMENT_ID] }),
      client.readContract({ address: host, abi: HOST_ACL_ABI, functionName: 'getSimpleACL' }),
    ])
    const [slots, optedOut] = await Promise.all([
      client.readContract({ address: STREAMING_BASE.ethx as Address, abi: SUPER_TOKEN_STATE_ABI, functionName: 'getAgreementStateSlot', args: [gda as Address, account, POOL_SUBS_BITMAP_STATE_SLOT_ID, 1n] }),
      client.readContract({ address: acl as Address, abi: ACCESS_CONTROL_ABI, functionName: 'hasRole', args: [POOL_CONNECT_EXCLUSIVE_ROLE, account] }),
    ])
    return optedOut || usedConnectionSlots(slots[0]) >= MAX_POOL_AUTO_CONNECT_SLOTS
  } catch {
    return null
  }
}

export type RefundPoolStatus = { markee: Address; pool: Address; connected: boolean }

// The refund pool of the Markee this account streams to on the board, and whether the account is
// connected to it. Null when the account backs nothing there.
export async function refundPoolStatus(client: Reader, board: Address, account: Address): Promise<RefundPoolStatus | null> {
  const markee = await client.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'backerMarkee', args: [account] }) as Address
  if (!markee || markee === ZERO) return null
  const pool = await client.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'poolOf', args: [markee] }) as Address
  if (!pool || pool === ZERO) return null
  const connected = await client.readContract({ address: GDA_FORWARDER, abi: GDA_FORWARDER_ABI, functionName: 'isMemberConnected', args: [pool, account] })
  return { markee, pool, connected }
}
