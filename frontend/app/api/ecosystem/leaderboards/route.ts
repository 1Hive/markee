// app/api/ecosystem/leaderboards/route.ts
//
// Aggregates all platform leaderboards into a single unified list for public consumption (the
// marketplace). Each leaderboard has a `platform` field: 'website' | 'github' | 'superfluid'.
//
// Boards that need a verified integration and don't have one yet (see needsVerificationGate) are
// filtered out entirely here -- they only ever appear on their creator's own /account page until
// verified. /account fetches the underlying platform routes directly, not this one, so it still sees
// everything regardless of verification status.

import { NextResponse } from 'next/server'
import { formatEther } from 'viem'
import { imputeEffectiveRate } from '@/lib/strategy'
import { STREAMING_ENABLED } from '@/lib/contracts/addresses'
import { internalOrigin, internalHeaders } from '@/lib/internal-origin'
import { needsVerificationGate, isVerifiedLeaderboard } from '@/lib/leaderboards/verification'
import { cachedListing } from '@/lib/leaderboards/cached'
import { getEthPriceUsdWithin } from '@/lib/server/ethPrice'
import { originalAddress } from '@/lib/contracts/successorAliases'
import { isDisqualifiedBoard } from '@/lib/leaderboards/disqualified'
import { verificationStatusFor } from '@/lib/leaderboards/verificationStatus'
import { getRevnetInflow } from '@/lib/revenue/revnet'
import { beneficiaryPayoutsWei, platformRevenue } from '@/lib/revenue/platformRevenue'

export const dynamic = 'force-dynamic'

const CACHE_KEY = 'cache:ecosystem:leaderboards'

const NO_CACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' }

async function loadListing(request: Request) {
  try {
    const bust = new URL(request.url).searchParams.get('bust') === '1'

    const origin = internalOrigin()
    const bustParam = bust ? '?bust=1' : ''

    // Add bypass header so internal fetches work on protected preview deployments
    const headers = internalHeaders()

    // Price the totals server-side, in parallel with the listing fetches, so clients
    // get every metric in one response instead of waiting on a separate price call.
    // Never let slow price providers hold up the listing: without a price in time, USD totals are omitted.
    const ethPricePromise = getEthPriceUsdWithin()
    // Bendystraw, not RPC: cached for 10 minutes and never throws (null when it has never been read).
    const revnetPromise = getRevnetInflow()

    // Fetch all platform APIs in parallel
    const [oiRes, githubRes, sfRes, fsRes] = await Promise.all([
      fetch(`${origin}/api/openinternet/leaderboards${bustParam}`, { cache: 'no-store', headers }),
      fetch(`${origin}/api/github/leaderboards${bustParam}`, { cache: 'no-store', headers }),
      fetch(`${origin}/api/superfluid/leaderboards${bustParam}`, { cache: 'no-store', headers }),
      fetch(`${origin}/api/forsale/leaderboards${bustParam}`, { cache: 'no-store', headers }),
    ])

    const [oiData, githubData, sfData, fsData] = await Promise.all([
      oiRes.ok ? oiRes.json() : { leaderboards: [] },
      githubRes.ok ? githubRes.json() : { leaderboards: [] },
      sfRes.ok ? sfRes.json() : { leaderboards: [] },
      fsRes.ok ? fsRes.json() : { leaderboards: [] },
    ])

    // Streaming boards (vertical-agnostic) are already tagged with their platform + strategy by the
    // streaming API. Only fetched when the streaming factory is configured.
    const streamData = STREAMING_ENABLED
      ? await fetch(`${origin}/api/streaming/leaderboards${bustParam}`, { cache: 'no-store', headers })
          .then(r => r.ok ? r.json() : { leaderboards: [] })
          .catch(() => ({ leaderboards: [] }))
      : { leaderboards: [] }

    // Tag each with platform identifier
    const oiLeaderboards = (oiData.leaderboards ?? []).map((l: any) => ({
      ...l,
      platform: 'website',
    }))

    const githubLeaderboards = (githubData.leaderboards ?? []).map((l: any) => ({
      ...l,
      platform: 'github',
      status: undefined,
      verifiedUrl: undefined,
    }))

    // The SF migration leaderboard is a partner leaderboard (migrated from v0.1 TopDawg),
    // not a Superfluid project. Treat it as a verified website entry so it appears in
    // the Verified section alongside Cooperative, Gardens, and Clawchemy.
    const SF_MIGRATION = '0xaa37d049dfbfc07f9e8526a4a9bde418df9f1b79'
    const sfLeaderboards = (sfData.leaderboards ?? []).map((l: any) => {
      if (originalAddress(l) === SF_MIGRATION) {
        return {
          ...l,
          platform: 'website',
          status: 'verified',
          verifiedUrl: 'https://campaigns.superfluid.org',
          verifiedUrls: ['https://campaigns.superfluid.org'],
          logoUrl: l.logoUrl ?? '/partners/superfluid.png',
        }
      }
      return {
        ...l,
        platform: 'superfluid',
        status: undefined,
        verifiedUrl: undefined,
      }
    })

    const streamLeaderboards = (streamData.leaderboards ?? [])

    // Already fully tagged by /api/forsale/leaderboards (platform: 'website', verificationGated: true,
    // verifiedUrls + linkedFiles both populated) -- no per-entry re-tagging needed here.
    const forsaleLeaderboards = (fsData.leaderboards ?? [])

    // Every row carries a strategy (fixed-price unless the streaming API tagged it) and an
    // effectiveRateRaw (wei/sec) yardstick: streaming reads it on-chain, fixed-price imputes it from
    // cumulative funds so both strategies rank on one axis.
    const preFilterLeaderboards = [...oiLeaderboards, ...githubLeaderboards, ...sfLeaderboards, ...streamLeaderboards, ...forsaleLeaderboards]
      .map((l: any) => {
        const strategy = l.strategy === 'streaming' ? 'streaming' : 'fixed'
        const effectiveRateRaw = strategy === 'streaming'
          ? (l.effectiveRateRaw ?? '0')
          : imputeEffectiveRate(BigInt(l.totalFundsRaw ?? '0')).toString()
        return { ...l, strategy, effectiveRateRaw, disqualified: isDisqualifiedBoard(originalAddress(l)) }
      })

    // A board that needs a verified integration (see needsVerificationGate -- every streaming board,
    // plus any fixed-price board whose admin isn't the Coop migration multisig) and doesn't have one
    // yet lives only on its creator's /account page until they verify it, not on the public
    // marketplace. Same address-based lookup /account itself uses (a platform-specific listing route
    // can't reliably know about an integration made through a different route -- streaming boards in
    // particular aren't split by platform at all), so the two stay consistent with each other.
    // Looked up directly rather than through /api/account/verification-status, whose 200-address
    // cap (it's public and rate limited) would leave every gated board past 200 unverified.
    const gatedAddrs: string[] = [...new Set<string>(preFilterLeaderboards.filter(needsVerificationGate).map((l: any) => String(l.address).toLowerCase()))]
    const verificationMap: Record<string, { verifiedUrls: string[]; linkedFiles: { verified: boolean }[] }> = await verificationStatusFor(gatedAddrs)
    const leaderboards = preFilterLeaderboards.filter((l: any) =>
      !needsVerificationGate(l) || isVerifiedLeaderboard(l, verificationMap[l.address?.toLowerCase()]))

    // Sort descending by cumulative funds — fixed boards' lump-sum total, streaming boards' total
    // streamed-in (getLogs). One cumulative-$ axis across strategies.
    leaderboards.sort((a: any, b: any) => {
      const aTotal = BigInt(a.totalFundsRaw ?? '0')
      const bTotal = BigInt(b.totalFundsRaw ?? '0')
      return bTotal > aTotal ? 1 : bTotal < aTotal ? -1 : 0
    })

    // Compute aggregate total across all platforms, excluding disqualified boards
    const totalFundsWei = leaderboards.reduce(
      (sum: bigint, l: any) =>
        l.disqualified ? sum : sum + BigInt(l.totalFundsRaw ?? '0'),
      0n,
    )

    const totalPlatformFunds = formatEther(totalFundsWei)
    const ethPriceUsd = await ethPricePromise
    const totalPlatformFundsUsd = ethPriceUsd
      ? Math.round(parseFloat(totalPlatformFunds) * ethPriceUsd)
      : null

    // Revenue counts every sign, verified or not: an unverified sign's payments still reach its
    // beneficiary and the Revnet. Null when the Revnet total is unavailable; pages then fall back
    // to totalPlatformFunds.
    const revnet = await revnetPromise
    const revenue = revnet ? platformRevenue(revnet, beneficiaryPayoutsWei(preFilterLeaderboards), ethPriceUsd) : null

    const payload = {
      leaderboards,
      totalPlatformFunds,
      totalPlatformFundsUsd,
      revenue,
      ethPriceUsd,
      counts: {
        website: oiLeaderboards.length,
        github: githubLeaderboards.length,
        superfluid: sfLeaderboards.length,
        forsale: forsaleLeaderboards.length,
      },
    }

    return NextResponse.json(payload, { headers: NO_CACHE })
  } catch (err) {
    console.error('[ecosystem/leaderboards] error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// Use the same lease/fenced publication as platform listings. An older account
// request must not overwrite a forced refresh with its pre-verification result.
export async function GET(request: Request) {
  return cachedListing(request, CACHE_KEY, loadListing, NO_CACHE)
}
