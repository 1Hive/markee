import { erc20Abi, type Address } from 'viem'
import { internalHeaders, internalOrigin } from '@/lib/internal-origin'
import { boardLabel, type LabelledBoard } from '@/lib/leaderboards/label'
import { createStreamingClient } from '@/lib/streaming/client'
import { earningBoards, outgoingRate, type EarningsListingRow, type StreamingEarnings } from '@/lib/streaming/earnings'
import { fetchReceivedFromBoards } from '@/lib/streaming/subgraph'
import { GDA_FORWARDER, GDA_FORWARDER_ABI } from '@/lib/superfluid/refundPool'
import { CFA_FORWARDER_ABI, STREAMING_BASE } from '@/lib/superfluid/streaming'

const ETHX = STREAMING_BASE.ethx as Address
const CFA_FORWARDER = STREAMING_BASE.cfaForwarder as Address
const MULTICALL_BATCH_BYTES = 8_192

export type ListedBoard = EarningsListingRow & LabelledBoard

async function fetchListing(): Promise<ListedBoard[]> {
  const res = await fetch(`${internalOrigin()}/api/streaming/leaderboards`, { cache: 'no-store', headers: internalHeaders() })
  if (!res.ok) throw new Error(`streaming listing HTTP ${res.status}`)
  return (await res.json() as { leaderboards?: ListedBoard[] }).leaderboards ?? []
}

export const earningsDeps = {
  listing: fetchListing,
  client: createStreamingClient,
  received: fetchReceivedFromBoards,
}

export async function loadStreamingEarnings(wallet: Address): Promise<StreamingEarnings> {
  const client = earningsDeps.client()
  const listing = await earningsDeps.listing()
  const payers = listing.flatMap(b => [b.address, ...(b.migratedFrom ? [b.migratedFrom] : [])]) as Address[]

  const [block, balance, cfaNet, gdaNet, flowRates] = await Promise.all([
    client.getBlock(),
    client.readContract({ address: ETHX, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] }),
    client.readContract({ address: CFA_FORWARDER, abi: CFA_FORWARDER_ABI, functionName: 'getAccountFlowrate', args: [ETHX, wallet] }),
    client.readContract({ address: GDA_FORWARDER, abi: GDA_FORWARDER_ABI, functionName: 'getNetFlow', args: [ETHX, wallet] }),
    client.multicall({
      allowFailure: false,
      batchSize: MULTICALL_BATCH_BYTES,
      contracts: payers.map(board => ({ address: CFA_FORWARDER, abi: CFA_FORWARDER_ABI, functionName: 'getFlowrate' as const, args: [ETHX, board, wallet] as const })),
    }),
  ])

  const rates = new Map(payers.map((board, i) => [board.toLowerCase(), flowRates[i]]))
  const earned = await earningsDeps.received(wallet, payers, ETHX, block.timestamp).catch(e => {
    console.warn('[streaming/earnings] indexer read failed', e)
    return null
  })
  const boardInflow = flowRates.reduce((total, rate) => total + rate, 0n)

  return {
    ethxBalanceRaw: balance.toString(),
    netRateRaw: (cfaNet + gdaNet).toString(),
    outgoingRateRaw: outgoingRate({ cfaNet, gdaNet, boardInflow }).toString(),
    boards: earningBoards(wallet, listing, rates, earned, b => boardLabel(b, 'Streaming board')),
    at: Number(block.timestamp),
  }
}
