'use client'

import { useRouter } from 'next/navigation'
import { authorName } from '@/lib/moderation/author-name'
import Link from 'next/link'
import { useReadContract } from 'wagmi'
import { formatEther } from 'viem'
import { Eye } from 'lucide-react'
import type { Markee } from '@/types'
import { CANONICAL_CHAIN_ID, CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { TopDawgPartnerStrategyABI } from '@/lib/contracts/abis'
import { ModeratedContent, FlagButton } from '@/components/moderation'

interface Partner {
  slug: string
  name: string
  description: string
  logo: string
  fundingSplit: string
  strategyAddress: string
  percentToBeneficiary: number
  isCooperative?: boolean
}

interface PartnerMarkeeCardProps {
  partner: Partner
  winningMarkee?: Markee
  totalFunds: bigint
  markeeCount?: bigint
  chainId?: number
  onBuyMessage?: () => void
  totalViews?: number
}

function formatViewCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toString()
}

export function PartnerMarkeeCard({ 
  partner, 
  winningMarkee, 
  totalFunds,
  markeeCount,
  chainId,
  onBuyMessage,
  totalViews,
}: PartnerMarkeeCardProps) {
  const router = useRouter()

  const { data: minimumPrice } = useReadContract({
    address: partner.strategyAddress as `0x${string}`,
    abi: TopDawgPartnerStrategyABI,
    functionName: 'minimumPrice',
    chainId: CANONICAL_CHAIN.id,
  })

  const minIncrement = BigInt('1000000000000000') // 0.001 ETH
  const minPrice = (minimumPrice as bigint) ?? minIncrement
  const winningAuthor = winningMarkee ? authorName(winningMarkee.name, winningMarkee.owner) : ''
  const rawBuyPrice = (winningMarkee?.totalFundsAdded ?? BigInt(0)) + minIncrement
  const buyPrice = rawBuyPrice > minPrice ? rawBuyPrice : minPrice
  const buyPriceFormatted = Number(formatEther(buyPrice)).toFixed(3)

  const handleCardClick = () => {
    router.push(`/ecosystem/${partner.slug}`)
  }

  const handleBuyClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    onBuyMessage?.()
  }

  return (
    <div
      onClick={handleCardClick}
      className="bg-[#0A0F3D] rounded-lg p-6 border border-[#8A8FBF]/20 hover:border-[#F897FE] transition-colors cursor-pointer"
    >
      {/* Partner Header */}
      <div className="flex items-center gap-3 mb-3">
        <img src={partner.logo} alt={partner.name} className="h-12 w-12 object-contain" />
        <div className="flex-1">
          <h3 className="font-bold text-[#EDEEFF] text-lg">{partner.name}</h3>
        </div>
      </div>

      {/* Description */}
      <p className="text-[#8A8FBF] text-sm mb-4">{partner.description}</p>

      {/* Winning Message Section */}
      {winningMarkee ? (
        <ModeratedContent boardFallback chainId={CANONICAL_CHAIN_ID} message={winningMarkee.message ?? ''} markeeId={winningMarkee.address}>
          <Link 
            href={`/markee/${winningMarkee.address}`} 
            onClick={(e) => e.stopPropagation()}
            className="block"
          >
            <div className="bg-[#060A2A] rounded-lg p-4 mb-4 border border-[#8A8FBF]/20 hover:border-[#7C9CFF]/50 transition-colors flex flex-col min-h-[120px]">
              <div className="flex flex-col h-full flex-1">
                <p className="text-[#EDEEFF] font-mono text-sm break-words mb-2">
                  {winningMarkee.message}
                </p>
                {winningAuthor && (
                  <p className="text-[#8A8FBF] text-xs text-right mt-auto">- {winningAuthor}</p>
                )}
              </div>
            </div>
          </Link>
        </ModeratedContent>
      ) : (
        <div className="bg-[#060A2A] rounded-lg p-4 mb-4 border border-[#8A8FBF]/20 text-center">
          <div className="text-4xl mb-2">🪧</div>
          <p className="text-[#8A8FBF] text-sm">Be the first to buy a message</p>
        </div>
      )}

      {/* Stats */}
      <div className="flex items-center justify-between text-xs mb-4">
        <div className="flex items-center gap-2">
          <span className="text-[#7C9CFF] font-medium">
            {Number(formatEther(totalFunds)).toFixed(3)} total ETH raised.
          </span>
          {winningMarkee && (
            <FlagButton chainId={CANONICAL_CHAIN_ID} markeeId={winningMarkee.address} compact />
          )}
        </div>
        <div className="flex items-center gap-3 text-[#8A8FBF]">
          {totalViews !== undefined && (
            <span className="flex items-center gap-1">
              <Eye size={12} className="opacity-60" />
              <span>{formatViewCount(totalViews)}</span>
            </span>
          )}
          {markeeCount !== undefined && (
            <span>
              {markeeCount.toString()} {Number(markeeCount) === 1 ? 'message' : 'messages'}
            </span>
          )}
        </div>
      </div>

      {/* CTA */}
      <button
        onClick={handleBuyClick}
        className="w-full bg-[#F897FE] text-[#060A2A] px-4 py-2 rounded-lg font-semibold text-center hover:bg-[#7C9CFF] transition-colors text-sm"
      >
        {buyPriceFormatted} ETH to change
      </button>
    </div>
  )
}
