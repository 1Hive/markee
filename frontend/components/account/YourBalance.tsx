'use client'

// Your Balance: the wallet's ETHx, which For Rent boards stream rent into and the wallet's Rent bids
// stream out of. The same card on the Creator Hub and the Buyer Hub: what is coming in and going out,
// and inline Deposit / Withdraw. On the Buyer Hub it is followed by Your Bids: the bid figures, the
// runway, and a collapsed list of the bids.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSwitchChain } from 'wagmi'
import { type Address, type Hex } from 'viem'
import { ChevronDown } from 'lucide-react'
import useFlowingAmount from '@/hooks/useFlowingAmount'
import { formatLiveEth } from '@/hooks/useLiveBalance'
import { useIsWrongChain } from '@/hooks/useIsWrongChain'
import { useSponsoredWriteContract } from '@/hooks/useSponsoredWriteContract'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { StreamingLeaderboardABI } from '@/lib/contracts/abis'
import { CANONICAL_CHAIN, CANONICAL_CHAIN_ID } from '@/lib/contracts/addresses'
import { formatRunway } from '@/lib/superfluid/streaming'
import { balanceAt, balanceFigures, runwayOf, type BalanceSnapshot } from '@/lib/streaming/balance'
import type { StreamingEarnings } from '@/lib/streaming/earnings'
import { formatTransactionError, formatReceiptError } from '@/lib/transactionErrors'
import { AMBER, BG, BLUE, BORDER, CARD_BG, DANGER, GREEN, MONO, MUTED, PINK, PURPLE, SANS, TEXT, TEXT2 } from '@/lib/design-tokens'
import type { DepositManagerDeposit, DepositManagerStream } from '@/components/modals/DepositManagerModal'
import { InfoTip } from '@/components/modals/StreamUI'
import { ModeratedContent } from '@/components/moderation'
import { SortTh } from '@/components/account/BuyerHub'
import { PanelHead, SECONDS_PER_MONTH, SegToggle, WalletPending, fmtWeiUsd, isUserRejection } from '@/components/account/primitives'
import { PulseDot } from '@/components/account/CreatorHub'
import { BalanceAction } from '@/components/account/BalanceAction'
import { ConnectRefunds } from '@/components/account/ConnectRefunds'
import { LEGACY_STREAMS_NOTE, StopLegacyStream } from '@/components/account/StopLegacyStream'
import { useToast } from '@/components/account/Toast'

export { winningRate } from '@/lib/streaming/balance'

const label: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, fontWeight: 600, letterSpacing: 1.6, textTransform: 'uppercase', color: MUTED }
const TWELVE_MONTHS = SECONDS_PER_MONTH * 12n
const LOW_RUNWAY = 7n * 86_400n

export interface StreamSnapshot extends BalanceSnapshot {
  ethxBalanceRaw: string
  streams: DepositManagerStream[]
  /** Streams still open on migrated boards' legacy originals; offered only to stop. */
  legacyStreams?: DepositManagerStream[]
  deposits?: DepositManagerDeposit[]
  at: number
}

function ReclaimDeposit({ deposit, onDone }: { deposit: DepositManagerDeposit; onDone: () => void }) {
  const { switchChain } = useSwitchChain()
  const { writeContractAsync, isPending } = useSponsoredWriteContract()
  const [hash, setHash] = useState<Hex | undefined>()
  const { isLoading: confirming, isSuccess, isError: reverted, error: receiptError } = useTrackedReceipt({ hash, chainId: CANONICAL_CHAIN.id })
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()
  const reclaimable = BigInt(deposit.reclaimableRaw)
  const held = BigInt(deposit.depositRaw)
  const wrongChain = useIsWrongChain()

  useEffect(() => {
    if (!isSuccess) return
    toast(`Returned ${(Number(reclaimable) / 1e18).toFixed(6)} ETHx from ${deposit.boardName}`)
    onDone()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess])

  useEffect(() => {
    if (reverted && hash) setError(formatReceiptError(receiptError, 'YourBalance.ReclaimDeposit.receipt'))
  }, [reverted, hash, receiptError])

  const go = async () => {
    if (wrongChain) { switchChain({ chainId: CANONICAL_CHAIN.id }); return }
    setError(null)
    try {
      setHash(await writeContractAsync({ address: deposit.boardAddress as Address, abi: StreamingLeaderboardABI, functionName: 'withdrawDeposit', chainId: CANONICAL_CHAIN.id }))
    } catch (e) {
      if (!isUserRejection(e)) setError(formatTransactionError(e))
    }
  }

  const busy = isPending || confirming
  return (
    <div style={{ padding: '10px 18px', borderTop: `1px solid ${BORDER}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, color: TEXT, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{deposit.boardName}</div>
          <div style={{ fontFamily: MONO, fontSize: 11.5, color: MUTED }}>
            {(Number(held) / 1e18).toFixed(6)} ETHx held{reclaimable < held ? `, ${(Number(reclaimable) / 1e18).toFixed(6)} free` : ''}
          </div>
        </div>
        {busy ? <WalletPending label={isPending ? 'Confirm in wallet…' : 'Confirming…'} /> : (
          <button
            disabled={reclaimable === 0n}
            onClick={go}
            title={reclaimable === 0n ? 'A live stream on this board still needs all of it' : undefined}
            style={{ background: 'transparent', color: reclaimable === 0n ? MUTED : TEXT2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '0 14px', height: 34, fontSize: 12.5, fontWeight: 600, fontFamily: SANS, cursor: reclaimable === 0n ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }}
          >
            {wrongChain ? 'Switch to Base' : 'Reclaim'}
          </button>
        )}
      </div>
      {error && <div style={{ fontSize: 12, color: DANGER, marginTop: 6, textAlign: 'right' }}>{error}</div>}
    </div>
  )
}

export function useStreamSnapshot(activeAddress: string | undefined, refreshKey: number) {
  const [snapshot, setSnapshot] = useState<StreamSnapshot | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!activeAddress) return
    let cancelled = false
    setFailed(false)
    fetch(`/api/streaming/deposit-manager?wallet=${activeAddress}${refreshKey ? '&bust=1' : ''}`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { if (!cancelled) setSnapshot({ ...d, at: Date.now() }) })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [activeAddress, refreshKey])
  return { snapshot, failed }
}


// What For Rent boards stream to the wallet, read on-chain with every Superfluid flow of the wallet
// netted (/api/streaming/earnings). A refresh after a transaction asks for a fresh read.
function useStreamingEarnings(wallet: string | undefined, refreshKey: number) {
  const [loaded, setLoaded] = useState<{ wallet: string; earnings: StreamingEarnings } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!wallet) return
    let cancelled = false
    setFailed(false)
    fetch(`/api/streaming/earnings?wallet=${wallet}${refreshKey ? '&fresh=1' : ''}`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then((body: { data: StreamingEarnings; stale: boolean }) => {
        if (cancelled) return
        setFailed(body.stale)
        setLoaded({ wallet, earnings: body.data })
      })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [wallet, refreshKey])

  return { earnings: loaded && loaded.wallet === wallet ? loaded.earnings : null, failed }
}

function PerMonth({ rate, ethPrice, color, sign = '' }: { rate: bigint; ethPrice: number | null; color: string; sign?: string }) {
  return (
    <span style={{ fontSize: 15, fontWeight: 700, color, whiteSpace: 'nowrap' }}>
      {sign}{fmtWeiUsd(rate * SECONDS_PER_MONTH, ethPrice)}<span style={{ fontSize: 11.5, fontWeight: 500, color: MUTED }}>/mo</span>
    </span>
  )
}

// Deposit and Withdraw across the card. Once one is open the pair turns into tabs showing which is
// selected, and the other switches to it.
function ActionTabs({ mode, canWithdraw, onSelect }: { mode: 'deposit' | 'withdraw' | null; canWithdraw: boolean; onSelect: (m: 'deposit' | 'withdraw') => void }) {
  const item = (m: 'deposit' | 'withdraw', text: string) => {
    const on = mode === m
    const disabled = m === 'withdraw' && !canWithdraw
    const style: React.CSSProperties = mode === null
      ? (m === 'deposit'
        ? { background: PINK, color: BG, border: `1px solid ${PINK}` }
        : { background: 'transparent', color: TEXT, border: `1px solid ${BORDER}` })
      : on
        ? { background: 'rgba(248,151,254,0.14)', color: PINK, border: `1px solid ${PINK}` }
        : { background: 'transparent', color: MUTED, border: `1px solid ${BORDER}` }
    return (
      <button
        key={m}
        type="button"
        // Plain buttons until one is chosen, then a tab pair, so the form's own submit is the only Deposit or Withdraw button.
        role={mode === null ? undefined : 'tab'}
        aria-selected={mode === null ? undefined : on}
        disabled={disabled}
        onClick={() => { if (!on) onSelect(m) }}
        style={{ ...style, flex: 1, borderRadius: 8, height: 40, fontSize: 13.5, fontWeight: 700, fontFamily: SANS, cursor: disabled ? 'not-allowed' : on ? 'default' : 'pointer', opacity: disabled ? 0.4 : 1, whiteSpace: 'nowrap' }}
      >
        {text}
      </button>
    )
  }
  return (
    <div role={mode === null ? undefined : 'tablist'} aria-label="Deposit or withdraw" style={{ display: 'flex', gap: 8, marginTop: 16 }}>
      {item('deposit', 'Deposit')}
      {item('withdraw', 'Withdraw')}
    </div>
  )
}

function Stat({ title, info, children, flex = '1 1 120px' }: { title: string; info?: React.ReactNode; children: React.ReactNode; flex?: string }) {
  return (
    <div style={{ flex, minWidth: 0 }}>
      <div style={{ ...label, display: 'flex', alignItems: 'center' }}>{title}{info}</div>
      <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, minHeight: 22 }}>{children}</div>
    </div>
  )
}

const Skeleton = ({ w }: { w: number }) => <div className="skeleton" style={{ width: w, height: 18, background: 'rgba(138,143,191,0.08)', borderRadius: 6 }} />

// ── Markee list ──────────────────────────────────────────────────────────────
const rowStyle = (accent: string | null): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderTop: `1px solid ${BORDER}`,
  boxShadow: accent ? `inset 2px 0 0 ${accent}` : 'none',
})
const quiet: React.CSSProperties = { fontSize: 12.5, color: MUTED, whiteSpace: 'nowrap' }

const BID_COLS = 'minmax(0,1fr) 104px 104px'

function BidRow({ stream, ethPrice }: { stream: DepositManagerStream; ethPrice: number | null }) {
  const rate = BigInt(stream.rateRaw)
  const top = stream.topRateRaw != null ? BigInt(stream.topRateRaw) : null
  const status = stream.isTop ? 'Winning'
    : stream.unconnectedPool ? 'Refunds waiting to be claimed'
    : stream.rank > 0 ? `Outbid · #${stream.rank}` : 'Outbid'
  return (
    <div
      className="acct-row acct-row-click"
      onClick={() => { window.location.href = `/markee/${stream.boardAddress}` }}
      style={{ ...rowStyle(stream.isTop ? PINK : null), display: 'grid', gridTemplateColumns: BID_COLS, gap: 14, padding: '11px 18px' }}
    >
      <div style={{ minWidth: 0 }}>
        <ModeratedContent chainId={CANONICAL_CHAIN_ID} message={stream.message} markeeId={stream.markeeAddress} className="min-w-0">
          <span style={{ display: 'block', fontSize: 13.5, fontWeight: 600, color: !stream.message ? MUTED : stream.isTop ? TEXT : TEXT2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {stream.message || 'No message'}
          </span>
        </ModeratedContent>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, minWidth: 0 }}>
          <Link href={`/markee/${stream.boardAddress}`} onClick={e => e.stopPropagation()} title={stream.boardName} style={{ fontFamily: MONO, fontSize: 11.5, color: TEXT2, textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{stream.boardName}</Link>
          <span style={{ fontFamily: MONO, fontSize: 11, color: MUTED }}>·</span>
          <span style={{ fontFamily: MONO, fontSize: 11, whiteSpace: 'nowrap', color: stream.isTop ? PINK : stream.unconnectedPool ? AMBER : MUTED }}>{status}</span>
        </div>
      </div>
      <span style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center' }}>
        {stream.rateUnknown ? <span style={quiet}>-</span> : <PerMonth rate={rate} ethPrice={ethPrice} color={stream.isTop ? PINK : TEXT2} />}
      </span>
      <span style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center' }}>
        {top === null ? <span style={quiet}>-</span> : <PerMonth rate={top} ethPrice={ethPrice} color={stream.isTop ? PINK : TEXT} />}
      </span>
    </div>
  )
}

// ── Your Bids (Buyer Hub) ────────────────────────────────────────────────────
type BidSortKey = 'bid' | 'winning'
const chip = (color: string, tint: string): React.CSSProperties => ({ fontFamily: MONO, fontSize: 11, color, background: tint, borderRadius: 99, padding: '1px 8px' })

function YourBids({ streams, legacy, ethPrice, runway, low, runwayPct }: {
  streams: DepositManagerStream[]
  legacy: DepositManagerStream[]
  ethPrice: number | null
  /** Runs Out In, already worded; null while the balance loads. */
  runway: string | null
  low: boolean
  runwayPct: number
}) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<'all' | 'winning' | 'outbid'>('all')
  const [sort, setSort] = useState<{ k: BidSortKey; dir: 'asc' | 'desc' }>({ k: 'bid', dir: 'desc' })
  const onSort = (k: BidSortKey) => setSort(prev => ({ k, dir: prev.k === k && prev.dir === 'desc' ? 'asc' : 'desc' }))
  const winning = streams.filter(s => s.isTop).length
  const legacyWinning = legacy.filter(s => s.isTop).length
  const bidTotal = [...streams, ...legacy].reduce((s, x) => s + BigInt(x.rateRaw), 0n)
  const amount = (s: DepositManagerStream) => sort.k === 'bid' ? BigInt(s.rateRaw) : BigInt(s.topRateRaw ?? '0')
  const list = streams
    .filter(s => filter === 'all' || (filter === 'winning') === s.isTop)
    .sort((a, b) => {
      const d = amount(a) - amount(b)
      return (d === 0n ? 0 : d > 0n ? 1 : -1) * (sort.dir === 'asc' ? 1 : -1)
    })
  const old = (n: number) => n > 0 && <span style={{ fontSize: 11.5, fontWeight: 500, color: MUTED }}> + {n} old</span>
  return (
    <section aria-label="Your Bids" className="bal-card" style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, overflow: 'hidden' }}>
      <PanelHead label="Your Bids" />
      <div className="bal-bids">
        {[
          { l: 'Total Bids', v: <span style={{ fontFamily: MONO, fontSize: 15, fontWeight: 700, color: TEXT }}>{streams.length}{old(legacy.length)}</span> },
          { l: 'Winning Bids', v: <span style={{ fontFamily: MONO, fontSize: 15, fontWeight: 700, color: winning + legacyWinning > 0 ? PINK : TEXT }}>{winning}{old(legacyWinning)}</span> },
          { l: 'Active Bid Total', v: <PerMonth rate={bidTotal} ethPrice={ethPrice} color={TEXT} /> },
          { l: 'Runs Out In', v: runway === null ? <Skeleton w={110} /> : <span title={runway === '∞' ? 'Covered by earnings' : undefined} style={{ fontFamily: MONO, fontSize: 15, fontWeight: 700, color: low ? AMBER : TEXT, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{runway}</span> },
        ].map(c => (
          <div key={c.l} style={{ padding: '12px 18px' }}>
            <div style={label}>{c.l}</div>
            <div style={{ marginTop: 6, display: 'flex' }}>{c.v}</div>
          </div>
        ))}
      </div>
      <div style={{ height: 4, background: 'rgba(138,143,191,0.12)' }}>
        <div style={{ width: `${runwayPct}%`, height: '100%', background: low ? AMBER : `linear-gradient(90deg, ${PINK}, ${PURPLE})`, transition: 'width 400ms ease' }} />
      </div>
      {streams.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(v => !v)}
            style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', background: 'transparent', border: 'none', cursor: 'pointer', fontFamily: SANS, textAlign: 'left' }}
          >
            <span style={{ ...label, color: TEXT2 }}>{open ? 'Hide Bids' : 'Show Bids'}</span>
            <span style={chip(BLUE, 'rgba(124,156,255,0.12)')}>{streams.length} {streams.length === 1 ? 'bid' : 'bids'}</span>
            {winning > 0 && <span style={chip(PINK, 'rgba(248,151,254,0.12)')}>{winning} winning</span>}
            <span style={{ flex: 1 }} />
            <ChevronDown size={16} color={MUTED} style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 200ms ease' }} />
          </button>
          {open && (
            <>
              <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 18px 10px' }}>
                <SegToggle
                  label="Filter bids"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { k: 'all', l: 'All', n: streams.length },
                    { k: 'winning', l: 'Winning', n: winning },
                    { k: 'outbid', l: 'Outbid', n: streams.length - winning },
                  ]}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: BID_COLS, gap: 14, padding: '9px 18px', borderTop: `1px solid ${BORDER}`, alignItems: 'center' }}>
                <span style={label}>Message</span>
                <SortTh k="bid" label="Your Bid" sort={sort} onSort={onSort} />
                <SortTh k="winning" label="Winning Bid" sort={sort} onSort={onSort} />
              </div>
              {list.map(st => <BidRow key={`${st.boardAddress}-${st.markeeAddress}`} stream={st} ethPrice={ethPrice} />)}
              {list.length === 0 && <div style={{ ...quiet, padding: '14px 18px', borderTop: `1px solid ${BORDER}` }}>{filter === 'winning' ? 'None of your bids are winning right now.' : 'No outbid bids.'}</div>}
            </>
          )}
        </>
      )}
    </section>
  )
}

// ── Card ─────────────────────────────────────────────────────────────────────
export function YourBalance({ wallet, snapshot: data, failed: snapshotFailed, ethPrice, onRetry, onChanged, withBids = false }: {
  wallet: string | undefined
  snapshot: StreamSnapshot | null
  failed: boolean
  ethPrice: number | null
  onRetry: () => void
  onChanged: () => void
  /** Also render the Your Bids section after the card (Buyer Hub); it shares the card's balance and runway. */
  withBids?: boolean
}) {
  const [earningsKey, setEarningsKey] = useState(0)
  const { earnings, failed: earningsFailed } = useStreamingEarnings(wallet, earningsKey)
  const [mode, setMode] = useState<'deposit' | 'withdraw' | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const refresh = () => { setEarningsKey(k => k + 1); onChanged() }
  const retry = () => { setEarningsKey(k => k + 1); onRetry() }

  const figures = balanceFigures(earnings, data)
  const flowing = useFlowingAmount(figures?.balance ?? 0n, figures?.at ?? 0, figures?.netRate ?? 0n)
  const balance = flowing > 0n ? flowing : 0n
  const ticked = figures ? balanceAt(figures, Math.floor(now / 1000) - figures.at) : 0n

  const streams = data?.streams ?? []
  const legacy = data?.legacyStreams ?? []
  const winning = streams.filter(s => s.isTop).length
  const legacyWinning = legacy.filter(s => s.isTop).length
  const hasBids = streams.length + legacy.length > 0
  // Without the on-chain netting, an old-board stream whose rate couldn't be read drains it too.
  const rateUnknown = !earnings && legacy.some(s => s.rateUnknown)
  const runway = figures ? runwayOf(ticked, figures.netRate) : null
  const low = runway !== null && runway < LOW_RUNWAY
  const runwayPct = runway === null ? (figures && figures.payingRate > 0n ? 100 : 0) : Math.min(100, Number((runway * 10_000n) / TWELVE_MONTHS) / 100)

  // A deposit a live stream still needs in full can't be acted on; it shows up as that bid instead.
  const reclaimable = (data?.deposits ?? []).filter(d => BigInt(d.reclaimableRaw) > 0n)

  if (!figures && snapshotFailed && earningsFailed) {
    return (
      <section style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, overflow: 'hidden' }}>
        <PanelHead label="Your Balance" />
        <div style={{ padding: '16px 18px', display: 'flex', alignItems: 'center', gap: 12, fontSize: 13, color: DANGER }}>
          Could not load your balance.
          <button onClick={retry} style={{ background: 'transparent', color: TEXT2, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '0 12px', height: 32, fontSize: 12.5, fontWeight: 600, fontFamily: SANS, cursor: 'pointer' }}>Retry</button>
        </div>
      </section>
    )
  }

  const net = figures?.netRate ?? 0n
  return (
    <>
    <section aria-label="Your Balance" className="bal-card" style={{ background: CARD_BG, border: `1px solid ${BORDER}`, borderRadius: 14, overflow: 'hidden' }}>
      <PanelHead
        label="Your Balance"
        info={<InfoTip side="bottom" align="left" width="min(280px, 70vw)">The ETH you keep on Markee for payments. Deposit ETH to fund your Rent bids, and rent from Markees that pay this wallet arrives here too. Withdraw it back to ETH any time.</InfoTip>}
      />
      {data && <ConnectRefunds streams={[...streams, ...legacy]} onDone={refresh} />}
      <div style={{ padding: '16px 18px' }}>
        {earningsFailed && earnings && <div style={{ fontSize: 12, color: AMBER, marginBottom: 12 }}>Could not refresh. These amounts may be out of date.</div>}
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
          <Stat
            title="Balance"
            flex="1 1 200px"
            info={
              <InfoTip side="bottom" align="left" width="min(280px, 70vw)">
                Streaming payments on Markee are powered by{' '}
                <a href="https://superfluid.org" target="_blank" rel="noopener noreferrer" style={{ color: PINK }}>Superfluid</a>.
                {' '}This is your Super ETH (ETHx) balance, which pays for your Rent bids. Deposit wraps ETH into ETHx one to one, and Withdraw turns it back into ETH.
              </InfoTip>
            }
          >
            {figures
              ? <span style={{ fontFamily: MONO, fontSize: 22, fontWeight: 700, color: TEXT, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{formatLiveEth(balance, 10)} <span style={{ fontSize: 12, color: MUTED, fontWeight: 500 }}>ETHx</span></span>
              : <Skeleton w={150} />}
          </Stat>
          <Stat title="Earning Now">
            {!figures ? <Skeleton w={80} />
              : figures.earningRate === null ? <span style={quiet}>-</span>
              : <>{figures.earningRate > 0n && <PulseDot />}<PerMonth rate={figures.earningRate} ethPrice={ethPrice} color={figures.earningRate > 0n ? GREEN : TEXT2} /></>}
          </Stat>
          <Stat title="Paying Now">
            {figures ? <PerMonth rate={figures.payingRate} ethPrice={ethPrice} color={figures.payingRate > 0n ? PINK : TEXT2} /> : <Skeleton w={80} />}
          </Stat>
          <Stat title={net < 0n ? 'Net Paying' : 'Net Earning'}>
            {figures
              ? <PerMonth rate={net < 0n ? -net : net} ethPrice={ethPrice} color={net > 0n ? GREEN : net < 0n ? PINK : TEXT2} sign={net > 0n ? '+' : net < 0n ? '−' : ''} />
              : <Skeleton w={80} />}
          </Stat>
        </div>
        <ActionTabs mode={mode} canWithdraw={!!figures} onSelect={setMode} />
        {mode && (
          <BalanceAction
            key={mode}
            mode={mode}
            balance={ticked}
            netRate={net}
            hasWinningBids={winning + legacyWinning > 0}
            onCancel={() => setMode(null)}
            onDone={() => { setMode(null); refresh() }}
          />
        )}
      </div>

      {reclaimable.length > 0 && (
        <div style={{ borderTop: `1px solid ${BORDER}` }}>
          <div style={{ padding: '12px 18px 2px' }}>
            <div style={label}>Held by boards</div>
            <div style={{ fontSize: 12, color: TEXT2, marginTop: 4, lineHeight: 1.5 }}>Each stream leaves a small safety deposit on its board. What no live stream needs can come back to your wallet.</div>
          </div>
          {reclaimable.map(d => <ReclaimDeposit key={d.boardAddress} deposit={d} onDone={refresh} />)}
        </div>
      )}
      {legacy.length > 0 && (
        <div style={{ borderTop: `1px solid ${BORDER}` }}>
          <div style={{ padding: '12px 18px 2px' }}>
            <div style={label}>Streams on old boards</div>
            <div style={{ fontSize: 12, color: TEXT2, marginTop: 4, lineHeight: 1.5 }}>{LEGACY_STREAMS_NOTE}</div>
          </div>
          {legacy.map(st => <StopLegacyStream key={`${st.boardAddress}-${st.markeeAddress}`} stream={st} onDone={refresh} />)}
        </div>
      )}

    </section>
    {withBids && hasBids && (
      <YourBids
        streams={streams}
        legacy={legacy}
        ethPrice={ethPrice}
        runway={figures ? (runway !== null ? `${rateUnknown ? 'Under ' : ''}${formatRunway(runway)}` : figures.payingRate > 0n ? '∞' : 'Not streaming') : null}
        low={low}
        runwayPct={runwayPct}
      />
    )}
    </>
  )
}
