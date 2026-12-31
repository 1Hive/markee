'use client'

import { approvalHash, hasRequestText, type ApprovalRequest, type ListedApprovalRequest } from './approval-message'

// The text of a wallet's own approval requests, kept in this browser by hash. The server returns request
// text only to the wallet itself (a Privy session or a signed read proof), so a buyer who sent a request
// from here, or typed its exact text again, can see it without signing. A stored entry counts only when
// it hashes to the request's hash, so it can't attach other text to a request.
const KEY = 'markee:approval-texts:v1'
const MAX_ENTRIES = 50

type Stored = Record<string, { message: string; name: string; at: number }>

function load(): Stored {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Stored } catch { return {} }
}

export function rememberRequestText(message: string, name: string): void {
  try {
    const stored = load()
    stored[approvalHash(message, name)] = { message, name, at: Date.now() }
    const kept = Object.entries(stored).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_ENTRIES)
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)))
  } catch { /* storage unavailable: the text is simply not remembered */ }
}

/** Fills in the text of listed requests this browser knows. Returned requests keep any text the server sent. */
export function withRememberedText(listed: ListedApprovalRequest[]): ListedApprovalRequest[] {
  if (typeof window === 'undefined') return listed
  const stored = load()
  return listed.map(request => {
    if (hasRequestText(request)) { rememberRequestText(request.message, request.name); return request }
    const entry = stored[request.hash]
    return entry && approvalHash(entry.message, entry.name) === request.hash ? ({ ...request, message: entry.message, name: entry.name } as ApprovalRequest) : request
  })
}
