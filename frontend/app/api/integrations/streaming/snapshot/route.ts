import { NextRequest, NextResponse } from 'next/server'
import { getAddress, isAddress, zeroAddress } from 'viem'
import {
  boardSnapshot,
  walletSnapshot,
  leaderboardSnapshot,
} from '@/lib/integrations/streamingSnapshot'
import { SnapshotUnavailable } from '@/lib/integrations/snapshotCache'
import { integrationStore } from '@/lib/integrations/store'
import { refreshAfterTransaction } from '@/lib/integrations/refresh'
import { snapshotMissBudget } from '@/lib/integrations/missBudget'

export const dynamic = 'force-dynamic'
export const maxDuration = 60
const headers = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const board = params.get('board')
  const wallet = params.get('wallet')
  if (
    (params.get('chainId') ?? '8453') !== '8453' ||
    !board ||
    !isAddress(board) ||
    getAddress(board) === zeroAddress ||
    (wallet != null && (!isAddress(wallet) || getAddress(wallet) === zeroAddress))
  ) {
    return NextResponse.json(
      { error: 'A valid Base board and optional wallet are required.' },
      { status: 400, headers },
    )
  }
  try {
    const budget = snapshotMissBudget(request)
    const boardResult = await boardSnapshot(getAddress(board), budget)
    const walletResult = wallet
      ? await walletSnapshot(boardResult, getAddress(wallet), budget)
      : null
    const leaderboard =
      params.get('leaderboard') === '1' ? await leaderboardSnapshot(boardResult, budget) : null
    return NextResponse.json(
      { version: 1, board: boardResult, wallet: walletResult, leaderboard },
      { headers },
    )
  } catch (error) {
    console.error('[integration snapshot] Request failed', {
      error: error instanceof Error ? error.name : 'unknown',
    })
    return NextResponse.json(
      { error: 'Snapshot temporarily unavailable.' },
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
    const { board, wallet, transactionHash } = await request.json()
    if (
      typeof board !== 'string' ||
      !isAddress(board) ||
      typeof wallet !== 'string' ||
      !isAddress(wallet) ||
      typeof transactionHash !== 'string' ||
      !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)
    ) {
      return NextResponse.json(
        { error: 'A board, wallet, and transaction hash are required.' },
        { status: 400, headers },
      )
    }
    const store = integrationStore()
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const key = `integrations:refresh:ratelimit:${ip}:${Math.floor(Date.now() / 60000)}`
    const count = await store.incr(key)
    if (count === 1) await store.expire(key, 120)
    if (count > 10)
      return NextResponse.json(
        { error: 'Too many refresh requests.' },
        { status: 429, headers: { ...headers, 'Retry-After': '60' } },
      )
    await refreshAfterTransaction(
      getAddress(board),
      getAddress(wallet),
      transactionHash as `0x${string}`,
    )
    return NextResponse.json({ ok: true }, { headers })
  } catch (error) {
    console.error('[integration snapshot] Receipt refresh failed', {
      error: error instanceof Error ? error.name : 'unknown',
    })
    return NextResponse.json(
      { error: 'The confirmed transaction could not be verified yet.' },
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
