'use client'

// Inline Deposit / Withdraw for the Your Balance card: wraps wallet ETH into ETHx or unwraps it back,
// with 25/50/75/100% shortcuts and a slider beside the typed amount.

import { useEffect, useState } from 'react'
import { useAccount, useBalance, useSwitchChain } from 'wagmi'
import { formatEther, type Address, type Hex } from 'viem'
import { useIsWrongChain } from '@/hooks/useIsWrongChain'
import { useSponsoredWriteContract } from '@/hooks/useSponsoredWriteContract'
import { useTrackedReceipt } from '@/hooks/useTrackedReceipt'
import { CANONICAL_CHAIN } from '@/lib/contracts/addresses'
import { ETHX_WRAP_ABI, STREAMING_BASE, formatRunway } from '@/lib/superfluid/streaming'
import { maxDeposit, maxWithdraw, percentOf, presetAmount, runwayOf } from '@/lib/streaming/balance'
import { parseEthInput, sanitizeDecimalInput } from '@/components/modals/StreamUI'
import { formatTransactionError, formatReceiptError } from '@/lib/transactionErrors'
import { AMBER, BG, BORDER, DANGER, MONO, MUTED, PINK, SANS, TEXT, TEXT2 } from '@/lib/design-tokens'
import { WalletPending, isUserRejection } from '@/components/account/primitives'
import { useToast } from '@/components/account/Toast'

const PRESETS = [25, 50, 75, 100]
const LOW_RUNWAY = 7n * 86_400n
// Below this a withdrawal all but ends the winning bids, so it takes a second click.
const CONFIRM_RUNWAY = 3_600n
const inputStyle: React.CSSProperties = { width: '100%', boxSizing: 'border-box', background: BG, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '10px 12px', color: TEXT, fontSize: 13.5, outline: 'none', fontFamily: MONO }

const toInput = (wei: bigint) => (wei > 0n ? formatEther(wei) : '')

export function BalanceAction({ mode, balance, netRate, hasWinningBids, onDone, onCancel }: {
  mode: 'deposit' | 'withdraw'
  /** The live ETHx balance. */
  balance: bigint
  /** Signed change of the balance per second. */
  netRate: bigint
  hasWinningBids: boolean
  onDone: () => void
  onCancel: () => void
}) {
  const { address } = useAccount()
  const { switchChain } = useSwitchChain()
  const { data: walletBalance } = useBalance({ address: address as Address | undefined, chainId: CANONICAL_CHAIN.id })
  const { writeContractAsync, isPending } = useSponsoredWriteContract()
  const [hash, setHash] = useState<Hex | undefined>()
  const { isLoading: confirming, isSuccess, isError: reverted, error: receiptError } = useTrackedReceipt({ hash, chainId: CANONICAL_CHAIN.id })
  const [amount, setAmount] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [armed, setArmed] = useState(false)
  const toast = useToast()
  const wrongChain = useIsWrongChain()

  const max = mode === 'deposit' ? maxDeposit(walletBalance?.value ?? 0n) : maxWithdraw(balance, netRate)
  const wei = parseEthInput(amount)
  // A withdrawal is held to Max: past it, a shrinking balance can be short by the time it lands.
  const tooMuch = mode === 'withdraw' ? wei > max : !!walletBalance && wei > walletBalance.value
  const bad = wei <= 0n || tooMuch
  const pct = percentOf(wei, max)
  const left = balance > wei ? balance - wei : 0n
  // Only a withdrawal shortens the runway, and only bids that are winning draw on it.
  const runwayLeft = mode === 'withdraw' && hasWinningBids && wei > 0n && !tooMuch ? runwayOf(left, netRate) : null
  const needsConfirm = runwayLeft !== null && runwayLeft < CONFIRM_RUNWAY

  useEffect(() => {
    if (!isSuccess) return
    toast(`${mode === 'deposit' ? 'Deposited' : 'Withdrew'} ${amount} ETH`)
    onDone()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess])

  // A reverted tx otherwise just re-enables the button with no error.
  useEffect(() => {
    if (reverted && hash) setError(formatReceiptError(receiptError, 'YourBalance.BalanceAction.receipt'))
  }, [reverted, hash, receiptError])

  const go = async () => {
    if (bad) return
    if (wrongChain) { switchChain({ chainId: CANONICAL_CHAIN.id }); return }
    if (needsConfirm && !armed) { setArmed(true); return }
    setError(null)
    try {
      setHash(mode === 'deposit'
        ? await writeContractAsync({ address: STREAMING_BASE.ethx as Address, abi: ETHX_WRAP_ABI, functionName: 'upgradeByETH', value: wei, chainId: CANONICAL_CHAIN.id })
        : await writeContractAsync({ address: STREAMING_BASE.ethx as Address, abi: ETHX_WRAP_ABI, functionName: 'downgradeToETH', args: [wei], chainId: CANONICAL_CHAIN.id }))
    } catch (e) {
      if (!isUserRejection(e)) setError(formatTransactionError(e))
    }
  }

  const setPct = (p: number) => { setAmount(toInput(presetAmount(max, p))); setError(null); setArmed(false) }
  const busy = isPending || confirming
  return (
    <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Three columns on a wide card (amount, share, action), stacked on a narrow one. */}
      <div className="bal-form">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <span style={{ position: 'relative' }}>
            <input
              autoFocus
              inputMode="decimal"
              disabled={busy}
              value={amount}
              onChange={e => { const v = sanitizeDecimalInput(e.target.value); if (v === null) return; setAmount(v); setError(null); setArmed(false) }}
              onKeyDown={e => { if (e.key === 'Enter' && !bad) go(); if (e.key === 'Escape') onCancel() }}
              placeholder={mode === 'deposit' ? 'Amount to deposit' : `Up to ${(Number(balance) / 1e18).toFixed(6)}`}
              style={{ ...inputStyle, paddingRight: 48, borderColor: amount && tooMuch ? 'rgba(255,138,155,0.5)' : BORDER }}
            />
            <span style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', fontFamily: MONO, fontSize: 11, color: MUTED }}>ETH</span>
          </span>
          <div style={{ fontFamily: MONO, fontSize: 11, color: MUTED }}>
            {mode === 'deposit'
              ? <>Wallet: {walletBalance ? (Number(walletBalance.value) / 1e18).toFixed(6) : '-'} ETH</>
              : <>Balance: {(Number(balance) / 1e18).toFixed(6)} ETHx</>}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, paddingTop: 4 }}>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={pct}
            disabled={busy || max === 0n}
            onChange={e => setPct(Number(e.target.value))}
            aria-label={`Share of your ${mode === 'deposit' ? 'wallet ETH' : 'ETHx balance'}`}
            style={{ width: '100%', margin: '6px 0', accentColor: PINK, cursor: max === 0n ? 'not-allowed' : 'pointer' }}
          />
          <div style={{ display: 'flex', gap: 6 }}>
            {PRESETS.map(p => {
              const on = max > 0n && wei > 0n && wei === presetAmount(max, p)
              return (
                <button
                  key={p}
                  type="button"
                  disabled={busy || max === 0n}
                  onClick={() => setPct(p)}
                  style={{ background: on ? 'rgba(248,151,254,0.14)' : 'transparent', color: on ? PINK : TEXT2, border: `1px solid ${on ? PINK : BORDER}`, flex: 1, borderRadius: 99, padding: '0 10px', height: 26, fontFamily: MONO, fontSize: 11.5, fontWeight: 600, cursor: busy || max === 0n ? 'not-allowed' : 'pointer', opacity: max === 0n ? 0.4 : 1 }}
                >
                  {p === 100 ? 'Max' : `${p}%`}
                </button>
              )
            })}
          </div>
        </div>
        {busy ? <WalletPending label={isPending ? 'Confirm in wallet…' : 'Confirming…'} /> : (
          <div className="bal-form-actions" style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end' }}>
            <button onClick={onCancel} style={{ background: 'transparent', border: 'none', color: TEXT2, fontSize: 13, fontWeight: 600, fontFamily: SANS, cursor: 'pointer', padding: '0 6px', height: 38 }}>Cancel</button>
            <button
              disabled={bad}
              onClick={go}
              style={{ background: armed ? 'transparent' : PINK, color: armed ? DANGER : BG, border: armed ? `1px solid ${DANGER}` : 'none', borderRadius: 8, padding: '0 16px', height: 38, fontSize: 13, fontWeight: 700, fontFamily: SANS, cursor: bad ? 'not-allowed' : 'pointer', opacity: bad ? 0.4 : 1 }}
            >
              {wrongChain ? 'Switch to Base' : mode === 'deposit' ? 'Deposit' : armed ? 'Withdraw anyway' : 'Withdraw'}
            </button>
          </div>
        )}
      </div>
      {runwayLeft !== null && runwayLeft < LOW_RUNWAY && (
        <div style={{ fontSize: 12, color: AMBER, textAlign: 'right' }}>
          {left === 0n ? 'Your winning bids stop as soon as the balance is empty.' : `Leaves ${formatRunway(runwayLeft)} before your winning bids stop.`}
        </div>
      )}
      {amount && tooMuch && <div style={{ fontSize: 12, color: DANGER, textAlign: 'right' }}>{mode === 'withdraw' ? (wei > balance ? 'More than your ETHx balance.' : 'More than you can withdraw right now. Use Max.') : 'More than the ETH in your wallet.'}</div>}
      {error && <div style={{ fontSize: 12, color: DANGER, textAlign: 'right' }}>{error}</div>}
    </div>
  )
}
