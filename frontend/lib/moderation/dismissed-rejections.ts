'use client'

import { useSyncExternalStore } from 'react'

// Rejections the buyer has acknowledged in this browser, by `{board}:{hash}`. A rejection expires after
// 7 days on the server, so entries are dropped once they are older than that.
const KEY = 'markee:dismissed-rejections:v1'
const KEEP_MS = 8 * 86_400_000
const listeners = new Set<() => void>()
let cache: Record<string, number> | null = null

function read(): Record<string, number> {
  if (cache) return cache
  try { cache = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number> } catch { cache = {} }
  return cache
}

export function dismissRejection(board: string, hash: string): void {
  const now = Date.now()
  const next = Object.fromEntries(Object.entries(read()).filter(([, at]) => now - at < KEEP_MS))
  next[`${board.toLowerCase()}:${hash}`] = now
  cache = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* kept for this page only */ }
  listeners.forEach(listener => listener())
}

const EMPTY: Record<string, number> = {}
export function useDismissedRejections(): Record<string, number> {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => (typeof window === 'undefined' ? EMPTY : read()),
    () => EMPTY,
  )
}
