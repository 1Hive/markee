// GET /api/streaming/earnings?wallet=0x...[&fresh=1]
// What For Rent boards stream to a wallet as their beneficiary: its ETHx balance, the live rates and
// each board's all-time total. ?fresh=1 is for the refresh after a conversion.
import { NextRequest, NextResponse } from 'next/server'
import { isAddress, type Address } from 'viem'
import { cachedChainRead } from '@/lib/server/cachedChainRead'
import { loadStreamingEarnings } from '@/lib/streaming/loadEarnings'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const wallet = new URL(request.url).searchParams.get('wallet')?.toLowerCase().trim()
  if (!wallet || !isAddress(wallet)) {
    return NextResponse.json({ error: 'Valid wallet address is required' }, { status: 400 })
  }
  return cachedChainRead(request, {
    scope: 'streaming-earnings',
    key: wallet,
    load: () => loadStreamingEarnings(wallet as Address),
    maxPerMinute: 30,
  })
}
