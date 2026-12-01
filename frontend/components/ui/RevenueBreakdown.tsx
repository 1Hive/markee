'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BG2, BORDER, MONO, MUTED, TEXT } from '@/lib/design-tokens'

export interface RevenueSplit {
  revnetEth: number
  beneficiariesEth: number
  revnetUsd: number | null
  beneficiariesUsd: number | null
  totalUsd: number | null
}

// Parses the API's `revenue` object; null when absent so callers fall back to the old total.
export function readRevenueSplit(raw: unknown): RevenueSplit | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const revnetEth = parseFloat(String(r.revnetEth ?? ''))
  const beneficiariesEth = parseFloat(String(r.beneficiariesEth ?? ''))
  if (!Number.isFinite(revnetEth) || !Number.isFinite(beneficiariesEth)) return null
  return { revnetEth, beneficiariesEth, revnetUsd: num(r.revnetUsd), beneficiariesUsd: num(r.beneficiariesUsd), totalUsd: num(r.totalUsd) }
}

const eth = (v: number) => `${v.toLocaleString('en', { minimumFractionDigits: 4, maximumFractionDigits: 4 })} ETH`
const usd = (v: number | null) => (v === null ? '—' : `$${v.toLocaleString('en')}`)

function Row({ label, detail, ethValue, usdValue }: { label: string; detail: string; ethValue: number; usdValue: number | null }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'flex-start' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left' }}>
        <span style={{ fontFamily: MONO, fontSize: 13, color: TEXT }}>{label}</span>
        <span style={{ fontSize: 11.5, color: MUTED, lineHeight: 1.35 }}>{detail}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-end', flexShrink: 0 }}>
        <span style={{ fontFamily: MONO, fontSize: 13, color: TEXT, fontVariantNumeric: 'tabular-nums' }}>{eth(ethValue)}</span>
        <span style={{ fontFamily: MONO, fontSize: 12, color: '#1DB227', fontVariantNumeric: 'tabular-nums' }}>{usd(usdValue)}</span>
      </div>
    </div>
  )
}

// Wraps the revenue figure; hovering, focusing or tapping it shows where the money went.
export function RevenueBreakdown({ split, children }: { split: RevenueSplit; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc) }
  }, [open])

  return (
    <span
      ref={ref}
      tabIndex={0}
      aria-label="Show revenue breakdown"
      aria-expanded={open}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={() => setOpen(true)}
      style={{ position: 'relative', display: 'inline-flex', cursor: 'help', outline: 'none' }}
    >
      {children}
      {open && (
        <div
          role="tooltip"
          style={{
            position: 'absolute', top: 'calc(100% + 12px)', left: '50%', transform: 'translateX(-50%)', zIndex: 50,
            width: 'min(320px, calc(100vw - 32px))', background: BG2, border: `1px solid ${BORDER}`, borderRadius: 12,
            boxShadow: '0 16px 48px rgba(0,0,0,0.45)', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14,
            fontFamily: 'Manrope, system-ui, sans-serif', fontWeight: 400, letterSpacing: 0, lineHeight: 1.4, cursor: 'default',
          }}
        >
          <span style={{ fontFamily: MONO, fontSize: 11, color: MUTED, letterSpacing: 1.2, textTransform: 'uppercase', textAlign: 'left' }}>Revenue breakdown</span>
          <Row label="Markee Revnet" detail="Its share of every sign payment, plus direct payments" ethValue={split.revnetEth} usdValue={split.revnetUsd} />
          <Row label="Sign beneficiaries" detail="Paid out to the beneficiaries sign creators set" ethValue={split.beneficiariesEth} usdValue={split.beneficiariesUsd} />
          <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 12, display: 'flex', justifyContent: 'space-between', gap: 16 }}>
            <span style={{ fontFamily: MONO, fontSize: 13, color: TEXT }}>Total</span>
            <span style={{ fontFamily: MONO, fontSize: 13, color: TEXT, fontVariantNumeric: 'tabular-nums' }}>
              {eth(split.revnetEth + split.beneficiariesEth)} · {usd(split.totalUsd)}
            </span>
          </div>
        </div>
      )}
    </span>
  )
}
