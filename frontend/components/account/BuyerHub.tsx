'use client'

import { useMessageModeration } from '@/hooks/useMessageModeration'

// Buyer Hub: the Your Messages table (every message the wallet owns or has funded) and Best Buys.
// The balance card both hubs share lives in YourBalance.tsx.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSwitchChain } from 'wagmi'
import { useIsWrongChain } from '@/hooks/useIsWrongChain'
import { useSponsoredWriteContract } from '@/hooks/useSponsoredWriteContract'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { type Address, type Hex } from 'viem'
import { ChevronDown } from 'lucide-react'
import { StrategyBadge } from '@/components/StrategyBadge'
import { ownedMessageSpend } from '@/lib/account/spend'
import { ModeratedContent, FlagButton } from '@/components/moderation'
import { CANONICAL_CHAIN, CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { TopDawgPartnerStrategyABI } from '@/lib/contracts/abis'
import { formatTransactionError, formatReceiptError } from '@/lib/transactionErrors'
import { MONO, PINK, GREEN, BG, BG2, TEXT, TEXT2, MUTED, BORDER, SANS, DANGER, CARD_BG } from '@/lib/design-tokens'
import type { BestBuy, FundedMessage, MyMessage } from '@/components/account/types'
import { PanelHead, SECONDS_PER_MONTH, SegToggle, WalletPending, fmtCount, fmtWeiUsd, isUserRejection } from '@/components/account/primitives'
import { PlatformGlyph, messageShownOn } from '@/components/account/sites'
import { PulseDot } from '@/components/account/CreatorHub'
import { useToast } from '@/components/account/Toast'
import { formatDuration } from '@/components/board-detail/shared'

const label: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, fontWeight: 600, letterSpacing: 1.6, textTransform: 'uppercase', color: MUTED }
const inputStyle: React.CSSProperties = { width: '100%', boxSizing: 'border-box', background: BG, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '10px 12px', color: TEXT, fontSize: 13.5, outline: 'none', fontFamily: MONO }
const OVERTAKE_INCREMENT = 1_000_000_000_000_000n

// ── Your Messages ─────────────────────────────────────────────────────────────
// What it costs to take a board's top spot, as the marketplace's price button shows it: the top
// bid + 0.001 ETH on Sale boards, the top rate per month on Rent boards (null when unknown).
export function winPrice(m: MyMessage | FundedMessage, ethPrice: number | null): string | null {
  if (m.strategy === 'streaming') {
    const rate = BigInt((m as MyMessage).topRateRaw ?? '0')
    return rate > 0n ? `${fmtWeiUsd(rate * SECONDS_PER_MONTH, ethPrice)}/mo` : null
  }
  const top = 'topFunds' in m ? m.topFunds : BigInt(m.topFundsRaw)
  return fmtWeiUsd(top + OVERTAKE_INCREMENT, ethPrice)
}

export const MSG_COLS = 'minmax(0,1fr) 64px 96px 64px 104px'
type MsgSortKey = 'views' | 'bid' | 'cpm'

interface MsgRow {
  m: MyMessage | FundedMessage
  own: boolean
  bid: bigint
  spent: bigint | null
  top: bigint
  rate: bigint
  views: number
  // A Rent message nothing funds any more.
  inactive: boolean
}

function SortTh({ k, label: text, sort, onSort }: { k: MsgSortKey; label: string; sort: { k: MsgSortKey | null; dir: 'asc' | 'desc' }; onSort: (k: MsgSortKey) => void }) {
  const on = sort.k === k
  return (
    <button
      onClick={() => onSort(k)}
      aria-sort={on ? (sort.dir === 'desc' ? 'descending' : 'ascending') : 'none'}
      style={{ ...label, color: on ? TEXT : MUTED, background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, width: '100%' }}
    >
      {text}
      <ChevronDown size={10} style={{ opacity: on ? 1 : 0.35, transform: on && sort.dir === 'asc' ? 'rotate(180deg)' : 'none' }} />
    </button>
  )
}

// Inline message edit for fixed-price boards: the same updateMessage call EditMessageModal makes.
function InlineEdit({ m, onDone, onCancel }: { m: MyMessage; onDone: () => void; onCancel: () => void }) {
  const { switchChain } = useSwitchChain()
  const { writeContractAsync, isPending } = useSponsoredWriteContract()
  const [hash, setHash] = useState<Hex | undefined>()
  const { isLoading: confirming, isSuccess, isError: reverted, error: receiptError } = useTrackedReceipt({ marksListings: true, hash, chainId: CANONICAL_CHAIN.id })
  const [draft, setDraft] = useState(m.message)
  const messageModeration = useMessageModeration(draft.trim(), true, { checkWhileTyping: false, name: m.name, approval: { board: m.strategyId || undefined, markee: m.address, exactName: true, onUse: text => setDraft(text) } })
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()
  const wrongChain = useIsWrongChain()
  const ready = !!draft.trim() && draft.trim() !== m.message

  useEffect(() => {
    if (!isSuccess) return
    toast('Message updated')
    onDone()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess])

  useEffect(() => {
    if (reverted && hash) setError(formatReceiptError(receiptError, 'BuyerHub.InlineEdit.receipt'))
  }, [reverted, hash, receiptError])

  const save = async () => {
    if (!await messageModeration.guard(draft.trim())) return
    if (!ready) return
    if (wrongChain) { switchChain({ chainId: CANONICAL_CHAIN.id }); return }
    setError(null)
    try {
      setHash(await writeContractAsync({
        address: m.strategyId as Address, abi: TopDawgPartnerStrategyABI, functionName: 'updateMessage',
        args: [m.address as Address, draft.trim()], chainId: CANONICAL_CHAIN.id,
      }))
    } catch (e) {
      if (!isUserRejection(e)) setError(formatTransactionError(e))
    }
  }

  const busy = isPending || confirming
  return (
    <span style={{ display: 'block' }} onClick={e => e.stopPropagation()}>
      {messageModeration.ui}
      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          autoFocus
          disabled={busy}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') onCancel() }}
          style={{ ...inputStyle, padding: '6px 9px', fontSize: 13, fontFamily: SANS }}
        />
        {busy ? <WalletPending label={isPending ? 'Confirm in wallet…' : 'Saving…'} /> : (
          <>
            <button onClick={onCancel} style={{ background: 'transparent', border: 'none', color: TEXT2, fontSize: 12, fontWeight: 600, fontFamily: SANS, cursor: 'pointer', padding: '0 6px', height: 30 }}>Cancel</button>
            <button onClick={save} disabled={!ready} style={{ background: PINK, color: BG, border: 'none', borderRadius: 8, padding: '0 10px', height: 30, fontSize: 12, fontWeight: 700, fontFamily: SANS, cursor: ready ? 'pointer' : 'not-allowed', opacity: ready ? 1 : 0.4 }}>{wrongChain ? 'Switch' : 'Save'}</button>
          </>
        )}
      </span>
      {error && <span style={{ display: 'block', fontSize: 12, color: DANGER, marginTop: 6 }}>{error}</span>}
    </span>
  )
}

export function YourMessages({ bought, funded, loading, boardViews, ethPrice, onAddFunds, onChangeBid, onEditStreaming, onPriceButton, onEdited }: {
  bought: MyMessage[]
  funded: FundedMessage[]
  loading: boolean
  boardViews: Record<string, number>
  ethPrice: number | null
  onAddFunds: (m: MyMessage | FundedMessage, own: boolean) => void
  onChangeBid: (m: MyMessage) => void
  onEditStreaming: (m: MyMessage) => void
  onPriceButton: (m: MyMessage | FundedMessage) => void
  onEdited: () => void
}) {
  const [filter, setFilter] = useState<'all' | 'winning' | 'outbid'>('all')
  // Ticks the "Winning for …" durations along; they show minutes at the finest.
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000)
    return () => clearInterval(id)
  }, [])
  const [sort, setSort] = useState<{ k: MsgSortKey | null; dir: 'asc' | 'desc' }>({ k: null, dir: 'desc' })
  const [editing, setEditing] = useState<string | null>(null)

  const rows = useMemo<MsgRow[]>(() => {
    const own = new Set(bought.map(m => m.address.toLowerCase()))
    const views = (m: MyMessage | FundedMessage) => boardViews[m.strategyId.toLowerCase()] ?? 0
    return [
      ...bought.map(m => ({
        m, own: true, bid: m.totalFundsAdded, top: m.topFunds, rate: BigInt(m.flowRateRaw ?? '0'), views: views(m),
        inactive: m.strategy === 'streaming' && m.markeeRateRaw === '0',
        spent: ownedMessageSpend(m),
      })),
      ...funded.filter(m => !own.has(m.address.toLowerCase())).map(m => ({ m, own: false, bid: BigInt(m.totalContributed), spent: BigInt(m.totalContributed), top: BigInt(m.topFundsRaw), rate: BigInt(m.flowRateRaw ?? '0'), views: views(m), inactive: false })),
    ]
  }, [bought, funded, boardViews])

  const cpmOf = useCallback((r: MsgRow) => ethPrice && r.views && r.spent !== null && r.spent > 0n ? (Number(r.spent) / 1e18 * ethPrice) / r.views * 1000 : null, [ethPrice])
  const bidWei = (r: MsgRow) => r.m.strategy === 'streaming' ? r.rate * SECONDS_PER_MONTH : r.bid
  const winningN = rows.filter(r => r.m.isTop).length

  const list = useMemo(() => {
    const filtered = rows.filter(r => filter === 'all' || (filter === 'winning') === r.m.isTop)
    const val = (r: MsgRow) => sort.k === 'views' ? r.views : sort.k === 'bid' ? Number(bidWei(r)) : (cpmOf(r) ?? Infinity)
    const dir = sort.dir === 'desc' ? -1 : 1
    // Unfunded Rent messages always sit last, as on the board page.
    return [...filtered].sort((a, b) => Number(a.inactive) - Number(b.inactive)
      || (sort.k ? (val(a) - val(b)) * dir : Number(b.m.isTop) - Number(a.m.isTop)))
  // bidWei only reads row fields
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, filter, sort, cpmOf])

  const onSort = (k: MsgSortKey) => setSort(prev => ({ k, dir: prev.k === k && prev.dir === 'desc' ? 'asc' : 'desc' }))
  const actionBtn: React.CSSProperties = { width: 104, height: 32, padding: '0 8px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box', borderRadius: 8, cursor: 'pointer', fontFamily: SANS, whiteSpace: 'nowrap' }
  const ghostAction: React.CSSProperties = { ...actionBtn, background: 'transparent', color: TEXT, border: '1px solid rgba(237,238,255,0.45)' }
  const priceAction: React.CSSProperties = { ...actionBtn, background: PINK, color: BG, border: `1px solid ${PINK}`, fontFamily: MONO, fontWeight: 800, letterSpacing: -0.2 }

  return (
    <section style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, overflow: 'hidden' }}>
      <PanelHead label="Your Messages" n={loading ? undefined : rows.length}>
        <SegToggle
          label="Filter messages"
          value={filter}
          onChange={setFilter}
          options={[
            { k: 'all', l: 'All', n: rows.length },
            { k: 'winning', l: 'Winning', n: winningN },
            { k: 'outbid', l: 'Outbid', n: rows.length - winningN },
          ]}
        />
      </PanelHead>
      <div style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: 620 }}>
          <div style={{ display: 'grid', gridTemplateColumns: MSG_COLS, gap: 14, padding: '11px 18px', alignItems: 'center' }}>
            <span style={label}>Message</span>
            <SortTh k="views" label="Views" sort={sort} onSort={onSort} />
            <SortTh k="bid" label="Your bid" sort={sort} onSort={onSort} />
            <SortTh k="cpm" label="CPM" sort={sort} onSort={onSort} />
            <span />
          </div>
          {loading && [1, 2, 3, 4].map(i => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: MSG_COLS, gap: 14, padding: '16px 18px', borderTop: `1px solid ${BORDER}` }}>
              {[1, 2, 3, 4, 5].map(j => <div className="skeleton" key={j} style={{ height: 16, background: 'rgba(138,143,191,0.08)', borderRadius: 4 }} />)}
            </div>
          ))}
          {!loading && list.length === 0 && (
            <div style={{ padding: '22px 18px', borderTop: `1px solid ${BORDER}`, fontSize: 13, color: MUTED }}>
              {filter === 'winning' ? 'None of your messages are winning right now.' : filter === 'outbid' ? 'No outbid messages.' : 'No messages yet.'}
            </div>
          )}
          {!loading && list.map(r => {
            const { m } = r
            const rent = m.strategy === 'streaming'
            const cpm = cpmOf(r)
            const on = messageShownOn(m)
            const priceText = winPrice(m, ethPrice)
            return (
              <div
                key={m.address}
                className="acct-row acct-row-click"
                onClick={() => window.location.href = `/markee/${m.strategyId || m.address}`}
                style={{ display: 'grid', gridTemplateColumns: MSG_COLS, gap: 14, padding: '12px 18px', alignItems: 'center', borderTop: `1px solid ${BORDER}`, opacity: r.inactive ? 0.5 : 1 }}
              >
                <span style={{ minWidth: 0 }}>
                  {editing === m.address ? (
                    <InlineEdit m={m as MyMessage} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); onEdited() }} />
                  ) : (
                    <span style={{ position: 'relative', display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 }}>
                      <ModeratedContent chainId={CANONICAL_CHAIN_ID} message={m.message ?? ''} markeeId={m.address} boardAdmin={m.admin} className="min-w-0 flex-1">
                        <span style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', fontSize: 14, fontWeight: 600, color: !m.message ? MUTED : m.isTop ? TEXT : TEXT2, lineHeight: 1.4, wordBreak: 'break-word' }}>
                          {m.message || 'No message'}
                        </span>
                      </ModeratedContent>
                      {r.own ? (
                        <button
                          className="acct-hover"
                          onClick={e => { e.stopPropagation(); if (rent) onEditStreaming(m as MyMessage); else setEditing(m.address) }}
                          style={{ flexShrink: 0, background: BG2, color: TEXT2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '0 9px', height: 26, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: SANS }}
                        >
                          Edit
                        </button>
                      ) : (
                        <span onClick={e => e.stopPropagation()}><FlagButton chainId={CANONICAL_CHAIN_ID} markeeId={m.address} boardAdmin={m.admin} compact /></span>
                      )}
                    </span>
                  )}
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5, fontSize: 12, color: MUTED, minWidth: 0 }}>
                    <PlatformGlyph platform={m.platform} size={12} color={MUTED} />
                    {on
                      ? <span title={on} style={{ fontFamily: MONO, fontSize: 11.5, color: TEXT2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{on}</span>
                      : <span>Not on a site yet</span>}
                    <StrategyBadge strategy={m.strategy ?? 'fixed'} size="xs" />
                    {!r.own && <span style={{ fontFamily: MONO, fontSize: 10, letterSpacing: 0.8, textTransform: 'uppercase', color: MUTED, border: '1px solid rgba(138,143,191,0.35)', borderRadius: 99, padding: '1px 7px' }}>Funded</span>}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 4, fontSize: 12 }}>
                    {m.isTop ? (
                      <>
                        <PulseDot /><span style={{ color: GREEN, fontWeight: 600 }}>Winning</span>
                        {m.winningSince != null && <span style={{ color: MUTED, fontFamily: MONO, fontSize: 11.5 }}>for {formatDuration(now - m.winningSince)}</span>}
                      </>
                    ) : (
                      <>
                        <span style={{ width: 7, height: 7, borderRadius: 99, border: `1.5px solid ${MUTED}`, boxSizing: 'border-box', flexShrink: 0 }} />
                        <span style={{ color: MUTED }}>
                          {r.inactive ? 'Stopped' : m.rank ? `Outbid · #${m.rank}` : 'Outbid'}
                          {m.wonSeconds != null && (m.wonSeconds > 0 ? ` · Won for ${formatDuration(m.wonSeconds)} total` : ' · Never won')}
                        </span>
                      </>
                    )}
                  </span>
                </span>

                <span style={{ textAlign: 'right', fontFamily: MONO, fontSize: 12.5, color: r.views ? TEXT2 : MUTED }}>{r.views ? fmtCount(r.views) : '-'}</span>

                {rent ? (r.rate === 0n
                  ? <span style={{ textAlign: 'right', fontSize: 12, color: MUTED }}>Stream ended</span>
                  : <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                      {m.isTop && <PulseDot />}
                      <span style={{ fontSize: 14, fontWeight: 700, color: m.isTop ? GREEN : TEXT2, whiteSpace: 'nowrap' }}>
                        {fmtWeiUsd(r.rate * SECONDS_PER_MONTH, ethPrice)}<span style={{ fontSize: 11.5, fontWeight: 500, color: MUTED }}>/mo</span>
                      </span>
                    </span>)
                  : <span style={{ textAlign: 'right', fontSize: 14, fontWeight: 700, color: m.isTop ? TEXT : TEXT2, whiteSpace: 'nowrap' }}>{fmtWeiUsd(r.bid, ethPrice)}</span>}

                <span style={{ textAlign: 'right', fontFamily: MONO, fontSize: 12.5, color: cpm != null ? TEXT2 : MUTED }}>{cpm != null ? `$${cpm.toFixed(2)}` : '-'}</span>

                <span style={{ display: 'flex', justifyContent: 'flex-end' }} onClick={e => e.stopPropagation()}>
                  {r.inactive ? (
                    <button onClick={() => onAddFunds(m, r.own)} style={ghostAction}>Reactivate</button>
                  ) : m.isTop ? (
                    rent && r.own
                      ? <button onClick={() => onChangeBid(m as MyMessage)} style={ghostAction}>Change Bid</button>
                      : <button onClick={() => onAddFunds(m, r.own)} style={ghostAction}>Add Funds</button>
                  ) : priceText ? (
                    <button onClick={() => onPriceButton(m)} aria-label={`Bid ${priceText} to win`} style={priceAction}>{priceText}</button>
                  ) : (
                    <button onClick={() => onPriceButton(m)} style={ghostAction}>Bid to Win</button>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}

// Best Buys: the marketplace's five lowest-CPM Markees (see /api/marketplace/best-buys for how CPM
// and views are counted). Views are all-time totals until per-period view history exists.
export function BestBuys({ ethPrice }: { ethPrice: number | null }) {
  const [buys, setBuys] = useState<BestBuy[] | null>(null)
  useEffect(() => {
    let cancelled = false
    fetch('/api/marketplace/best-buys')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (!cancelled) setBuys(d?.buys ?? []) })
      .catch(() => { if (!cancelled) setBuys([]) })
    return () => { cancelled = true }
  }, [])
  if (!buys || buys.length === 0) return null

  const label: React.CSSProperties = { display: 'block', fontFamily: MONO, fontSize: 9.5, letterSpacing: 1.2, textTransform: 'uppercase', color: MUTED }
  return (
    <section style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, overflow: 'hidden', marginTop: 16 }}>
      <PanelHead label="Best Buys" sub="Lowest CPM Markees in the Marketplace.">
        <a href="/marketplace" style={{ fontSize: 13, fontWeight: 600, color: TEXT2, textDecoration: 'none' }}>View Marketplace →</a>
      </PanelHead>
      {buys.map((b, i) => {
        const rent = b.strategy === 'streaming'
        const cpm = Number(b.cpmWei) / 1e18
        return (
          <a key={b.address} href={`/markee/${b.address}`} className="acct-row acct-row-click" style={{ display: 'grid', gridTemplateColumns: '22px minmax(0,1fr) 72px 72px auto', gap: 14, alignItems: 'center', padding: '11px 18px', borderTop: i ? `1px solid ${BORDER}` : 'none', textDecoration: 'none', color: 'inherit' }}>
            <span style={{ fontFamily: MONO, fontSize: 12, color: MUTED }}>{i + 1}</span>
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <PlatformGlyph platform={b.platform} size={13} color={TEXT2} />
                <span style={{ fontFamily: MONO, fontSize: 13, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{b.name}</span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, fontSize: 12, color: MUTED }}>
                <StrategyBadge strategy={b.strategy} size="xs" />{fmtCount(b.views)} views
              </span>
            </span>
            <span style={{ textAlign: 'right' }}>
              <span style={label}>CPM</span>
              <span style={{ fontFamily: MONO, fontSize: 13, fontWeight: 700, color: GREEN }}>{ethPrice ? `$${(cpm * ethPrice).toFixed(2)}` : `${cpm.toFixed(5)} ETH`}</span>
            </span>
            <span style={{ textAlign: 'right' }}>
              <span style={label}>Price</span>
              <span style={{ fontSize: 13, fontWeight: 700, color: TEXT, whiteSpace: 'nowrap' }}>
                {fmtWeiUsd(BigInt(b.priceWei), ethPrice)}{rent && <span style={{ fontSize: 11, color: MUTED, fontWeight: 500 }}>/mo</span>}
              </span>
            </span>
            <span style={{ border: `1px solid ${BORDER}`, borderRadius: 8, padding: '6px 12px', fontSize: 12, fontWeight: 600, color: TEXT }}>Buy</span>
          </a>
        )
      })}
    </section>
  )
}
