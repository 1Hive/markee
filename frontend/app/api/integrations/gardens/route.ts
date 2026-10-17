import { NextRequest, NextResponse } from 'next/server'
import { getAddress, isAddress, zeroAddress } from 'viem'
import { gardensSnapshot } from '@/lib/integrations/gardensSnapshot'
import { SnapshotUnavailable } from '@/lib/integrations/snapshotCache'
import { snapshotMissBudget } from '@/lib/integrations/missBudget'
import { integrationStore } from '@/lib/integrations/store'
import { refreshGardensAfterClaim } from '@/lib/integrations/refresh'

export const dynamic = 'force-dynamic'
export const maxDuration = 60
const chains = new Set([1, 10, 100, 137, 8453, 42161, 42220])
const headers = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }

export async function GET(request: NextRequest) {
  const chainId = Number(request.nextUrl.searchParams.get('chainId'))
  const community = request.nextUrl.searchParams.get('community')
  if (
    !chains.has(chainId) ||
    !community ||
    !isAddress(community) ||
    getAddress(community) === zeroAddress
  ) {
    return NextResponse.json(
      { error: 'A supported chain and valid community are required.' },
      { status: 400, headers },
    )
  }
  try {
    const snapshot = await gardensSnapshot(
      chainId,
      getAddress(community),
      snapshotMissBudget(request),
    )
    return NextResponse.json(
      {
        ...snapshot.data,
        snapshot: {
          updatedAt: snapshot.updatedAt,
          freshUntil: snapshot.freshUntil,
          staleUntil: snapshot.staleUntil,
          stale: snapshot.stale,
          refreshing: snapshot.refreshing,
        },
      },
      { headers },
    )
  } catch (error) {
    console.error('[Gardens snapshot] Request failed', {
      error: error instanceof Error ? error.name : 'unknown',
    })
    return NextResponse.json(
      { error: 'Community snapshot temporarily unavailable.' },
      {
        status: 503,
        headers: {
          ...headers,
          'Retry-After': String(error instanceof SnapshotUnavailable ? error.retryAfter : 15),
        },
      },
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    const { chainId, community, transactionHash } = await request.json()
    if (
      !chains.has(chainId) ||
      typeof community !== 'string' ||
      !isAddress(community) ||
      typeof transactionHash !== 'string' ||
      !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)
    ) {
      return NextResponse.json(
        { error: 'A community and claim transaction hash are required.' },
        { status: 400, headers },
      )
    }
    const store = integrationStore()
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const key = `integrations:gardens-refresh:${ip}:${Math.floor(Date.now() / 60000)}`
    const count = await store.incr(key)
    if (count === 1) await store.expire(key, 120)
    if (count > 10)
      return NextResponse.json(
        { error: 'Too many refresh requests.' },
        { status: 429, headers: { ...headers, 'Retry-After': '60' } },
      )
    await refreshGardensAfterClaim(chainId, getAddress(community), transactionHash as `0x${string}`)
    return NextResponse.json({ ok: true }, { headers })
  } catch (error) {
    console.error('[Gardens snapshot] Claim refresh failed', {
      error: error instanceof Error ? error.name : 'unknown',
    })
    return NextResponse.json(
      { error: 'The revenue claim receipt could not be verified.' },
      { status: 409, headers },
    )
  }
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...headers,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  })
}
