import { NextRequest, NextResponse } from 'next/server'
import { isAddress } from 'viem'
import { verificationStatusFor } from '@/lib/leaderboards/verificationStatus'
import { readClientEvidenceForBoards } from '@/lib/sdk/client-observations'
import { underRateLimit, clientIp } from '@/lib/rate-limit'
import { readTopHistories } from '@/lib/leaderboard/topHistory'
import { readHistoricalBoardViews } from '@/lib/views/boards'

export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'no-store' }

// Link-only operator view. Return observations only for verified sites.
// Unmarked SDK API calls cannot distinguish an older SDK from a custom client.
export async function POST(request: NextRequest) {
  if (!await underRateLimit('boards:client-observations', clientIp(request), 20, 60)) {
    return NextResponse.json({ error: 'Rate limited' }, { status: 429, headers: { ...NO_STORE, 'Retry-After': '60' } })
  }
  const body = await request.json().catch(() => null)
  if (!Array.isArray(body?.addresses) || body.addresses.length > 200 || body.addresses.some((address: unknown) => typeof address !== 'string' || !isAddress(address))) {
    return NextResponse.json({ error: 'Expected up to 200 board addresses' }, { status: 400, headers: NO_STORE })
  }
  const tops: unknown = body.topMarkeeAddresses
  if (tops !== undefined && (!Array.isArray(tops) || tops.length !== body.addresses.length
    || tops.some(top => top !== null && (typeof top !== 'string' || !isAddress(top))))) {
    return NextResponse.json({ error: 'Expected one current message address or null per board' }, { status: 400, headers: NO_STORE })
  }

  const boards = new Map<string, { address: string; topMarkeeAddress: string | null }>()
  for (const [index, address] of (body.addresses as string[]).entries()) {
    const topMarkeeAddress = Array.isArray(tops) ? tops[index] as string | null : null
    const seen = boards.get(address.toLowerCase())
    // A repeated board must name the same current message, or one of them would be silently dropped.
    if (seen && seen.topMarkeeAddress?.toLowerCase() !== topMarkeeAddress?.toLowerCase()) {
      return NextResponse.json({ error: 'A repeated board address must have the same current message' }, { status: 400, headers: NO_STORE })
    }
    if (!seen) boards.set(address.toLowerCase(), { address, topMarkeeAddress })
  }
  const addresses = [...boards.keys()]
  try {
    // The audit passes the current message from its board listing. These counters are public.
    const [verification, views] = await Promise.all([
      verificationStatusFor(addresses),
      tops === undefined ? undefined : readTopHistories(addresses)
        .then(histories => readHistoricalBoardViews([...boards.values()], histories))
        .then(Object.fromEntries)
        .catch(error => {
          console.error('[boards/client-observations] view counts unavailable', error)
          return null
        }),
    ])
    const clientEvidence = await readClientEvidenceForBoards(Object.fromEntries(addresses.map(address => [address, verification[address]?.verifiedUrls ?? []])))
    return NextResponse.json({ verification, ...clientEvidence, ...(views === undefined ? {} : { views }) }, { headers: NO_STORE })
  } catch (error) {
    console.error('[boards/client-observations] read failed', error)
    return NextResponse.json({ error: 'Integration evidence unavailable' }, { status: 503, headers: NO_STORE })
  }
}
