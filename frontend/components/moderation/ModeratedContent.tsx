'use client'

/**
 * ModeratedContent
 * 
 * Wraps any message content. If the markee is flagged, blurs the children
 * and shows an overlay. Users can optionally click through to reveal.
 * 
 * Usage:
 *   <ModeratedContent chainId={8453} markeeId="42">
 *     <p>{markee.message}</p>
 *   </ModeratedContent>
 * 
 */

import { usePublishedModeration } from '@/hooks/usePublishedModeration'
import { useBoardApproval } from '@/hooks/useBoardApproval'
import { cloneElement, isValidElement, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { useModeration } from '@/components/moderation/ModerationProvider'
import { MODERATION_DEFAULTS } from '@/lib/moderation/config'
import { authorName } from '@/lib/moderation/author-name'
import type { PublishedModeration } from '@/lib/moderation/automatic'

interface ModeratedContentProps {
  chainId: number | string
  message?: string
  markeeId: string
  children: ReactNode
  /** This markee's board admin -- lets that board's own admin see through the blur too, not just global admins */
  boardAdmin?: string | null
  /** Override default blur amount */
  blurAmount?: string
  /** Override default overlay text */
  overlayText?: string
  /** Override whether users can reveal content */
  allowReveal?: boolean
  /** Additional class names for the wrapper */
  className?: string
  /** Placeholder bars shown while the moderation check runs: 1 for single-line rows, 2 (default) for cards */
  placeholderLines?: 1 | 2
  /** Set where this Markee is displayed as the board's sign, so an unapproved leader shows the board's last approved message */
  boardFallback?: boolean
}

// Revealed flagged Markees, keyed by Markee, message, and checked name revision, shared so revealing a message also reveals its
// author label wherever both are shown.
let revealedKeys = new Set<string>()
const revealListeners = new Set<() => void>()
const subscribeRevealed = (listener: () => void) => { revealListeners.add(listener); return () => { revealListeners.delete(listener) } }
function setRevealed(key: string, shown: boolean) {
  revealedKeys = new Set(revealedKeys)
  if (shown) revealedKeys.add(key); else revealedKeys.delete(key)
  revealListeners.forEach(listener => listener())
}
function useRevealed(key: string) {
  return useSyncExternalStore(subscribeRevealed, () => revealedKeys.has(key), () => false)
}

/** The moderation verdict both a message and its author label follow: flagged by a moderator or automatically. */
function useMarkeeVerdict(chainId: number | string, markeeId: string, message?: string, name?: string) {
  const { isFlagged } = useModeration()
  const automatic = usePublishedModeration(chainId, markeeId, message, name)
  const manuallyFlagged = isFlagged(chainId, markeeId) || automatic.data?.siteState === 'manual-flagged'
  // An automatic flag is separate from the moderator's flag (the shield only toggles the latter), so it gets
  // its own label and reason; a moderator clears it with a false-positive approval in the queue.
  const autoFlagged = !manuallyFlagged && automatic.data?.siteState === 'soft-flagged'
  const revealKey = JSON.stringify([markeeId.toLowerCase(), message, automatic.data?.nameHash])
  return { automatic, autoFlagged, flagged: manuallyFlagged || autoFlagged, revealKey }
}

// On a board that requires approval the verdict can carry the approved text to show in place of what
// the contract holds. The text goes into the wrapped element so it keeps its styling.
function withText(children: ReactNode, text: ReactNode): ReactNode {
  return isValidElement(children) ? cloneElement(children as ReactElement<{ children?: ReactNode }>, undefined, text) : text
}

const unapprovedNote = () => <span style={{ opacity: 0.6, fontStyle: 'italic' }}>Message not approved</span>

// What a board that requires approval shows for this Markee: its own approved text, the board's last
// approved message where it appears as the board's sign, or a note that its message is not approved.
function useApprovalText(verdict: PublishedModeration | undefined, message: string | undefined, boardFallback: boolean) {
  const unapproved = !!verdict && (!!verdict.standIn || !!verdict.reasonCodes?.includes('APPROVAL_REQUIRED'))
  // Where the Markee is displayed as the board's sign, the board's last approved message is read
  // directly, so it shows without waiting for a surface that knows the ranking.
  const { lastApproved } = useBoardApproval(verdict?.board, boardFallback && unapproved)
  if (!verdict) return { text: null, unapproved: false, fallback: false }
  if (verdict.shown && (!verdict.standIn || boardFallback || message === verdict.shown.message)) return { text: verdict.shown, unapproved: false, fallback: false }
  // The approved message replaces the unapproved one, so the verdict on the unapproved text no longer applies.
  if (unapproved && boardFallback && lastApproved) return { text: lastApproved, unapproved: false, fallback: true }
  return { text: null, unapproved, fallback: false }
}

/**
 * For components that draw the board's sign with their own layout: the approved text to draw when the
 * Markee's own text is not the approved one, or null to draw the Markee's text inside ModeratedContent.
 * `standIn` is true when the text is the board's last approved message and not this Markee's own.
 */
export function useBoardSign(chainId: number | string, markeeId: string, message?: string): { message: string; name: string; standIn: boolean } | null {
  const { automatic } = useMarkeeVerdict(chainId, markeeId, message)
  const approval = useApprovalText(automatic.data, message, true)
  if (automatic.unavailable || !approval.text) return null
  return { message: approval.text.message, name: approval.text.name, standIn: approval.fallback || !!automatic.data?.standIn }
}

/** Message-shaped loading bars, shown instead of the message until its moderation check is done. */
export function MessageSkeleton({ lines = 2 }: { lines?: 1 | 2 }) {
  return (
    <span className="skeleton-lines" aria-hidden="true">
      <span className="skeleton skeleton-line" />
      {lines === 2 && <span className="skeleton skeleton-line skeleton-line--short" />}
    </span>
  )
}

export function ModeratedContent({
  chainId,
  markeeId,
  message,
  children,
  boardAdmin,
  blurAmount = MODERATION_DEFAULTS.blurAmount,
  overlayText = MODERATION_DEFAULTS.overlayText,
  allowReveal = MODERATION_DEFAULTS.allowReveal,
  className = '',
  placeholderLines = 2,
  boardFallback = false,
}: ModeratedContentProps) {
  const { canModerate } = useModeration()
  const { automatic, autoFlagged, flagged, revealKey } = useMarkeeVerdict(chainId, markeeId, message)
  const revealed = useRevealed(revealKey)
  const approval = useApprovalText(automatic.data, message, boardFallback)
  if (approval.text) children = withText(children, approval.text.message)
  if (approval.fallback && !automatic.unavailable) return <div className={`relative ${className}`}>{children}</div>
  if (approval.unapproved && !automatic.unavailable) return <div className={`relative ${className}`}>{withText(children, unapprovedNote())}</div>
  if (automatic.unavailable) return (
    <div role="status" aria-label="Loading message" className={className}>
      <MessageSkeleton lines={placeholderLines} />
    </div>
  )
  const isAdmin = canModerate(boardAdmin)

  // Admins/board moderators always see content (with a subtle indicator)
  // Non-flagged content passes through unchanged
  if (!flagged || isAdmin) {
    return (
      <div className={`relative ${className}`}>
        {children}
        {flagged && isAdmin && (
          <div
            className={`absolute top-1 right-1 text-[10px] text-white px-1.5 py-0.5 rounded font-medium ${autoFlagged ? 'bg-amber-600/80' : 'bg-red-500/80'}`}
            title={autoFlagged ? `Automatically flagged: ${automatic.data?.reason ?? 'matched an auto-moderation rule'}` : 'Flagged by a moderator'}
          >
            {autoFlagged ? 'Auto-flagged' : 'Flagged'}
          </div>
        )}
      </div>
    )
  }

  // Flagged content for regular users
  if (revealed) {
    return (
      <div className={`relative ${className}`}>
        {children}
        <button
          onClick={() => setRevealed(revealKey, false)}
          className="absolute top-1 right-1 text-[10px] text-[#8A8FBF] hover:text-[#B8B6D9] transition-colors"
        >
          Hide
        </button>
      </div>
    )
  }

  return (
    <div className={`relative ${className}`}>
      {/* Blurred content */}
      <div
        className="select-none pointer-events-none"
        style={{ filter: `blur(${blurAmount})` }}
        aria-hidden="true"
      >
        {children}
      </div>

      {/* Overlay */}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#060A2A]/60 rounded">
        <span className="text-sm text-[#8A8FBF] text-center px-4">
          {overlayText}
        </span>
        {allowReveal && (
          <button
            onClick={() => setRevealed(revealKey, true)}
            className="text-xs text-[#7C9CFF] hover:text-[#F897FE] underline transition-colors"
          >
            {MODERATION_DEFAULTS.revealText}
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * ModeratedAuthor
 *
 * Wraps a message's author label (display name, or wallet when there is no name). The display name is
 * judged with the message by the same rules, and a flagged Markee blurs both, as SDK signs hide both.
 * The board's moderators and global admins still see it; revealing the message reveals its author too.
 * Without `message` (a past name in a board's history) only a moderator's flag applies.
 *
 * Usage:
 *   <ModeratedAuthor chainId={8453} markeeId={markee.address} message={markee.message} name={markee.name}>{markee.name}</ModeratedAuthor>
 */
export function ModeratedAuthor({ chainId, markeeId, message, name, boardAdmin, blurAmount = MODERATION_DEFAULTS.blurAmount, boardFallback = false, children }: {
  chainId: number | string
  message?: string
  name?: string
  markeeId: string
  boardAdmin?: string | null
  blurAmount?: string
  boardFallback?: boolean
  children: ReactNode
}) {
  const { canModerate } = useModeration()
  const { automatic, flagged, revealKey } = useMarkeeVerdict(chainId, markeeId, message, name)
  const revealed = useRevealed(revealKey)
  const approval = useApprovalText(automatic.data, message, boardFallback)
  if (approval.text && name !== undefined) {
    const approvedName = authorName(approval.text.name)
    if (!approvedName) return null
    children = withText(children, approvedName)
    if (approval.fallback) return <>{children}</>
  }
  // Until a verdict is in, the label stays blurred like its message's placeholder.
  const pending = message !== undefined && automatic.unavailable
  // An unapproved name is free text nobody reviewed, so it is left out of the page entirely.
  if (approval.unapproved) return <span className="sr-only">{MODERATION_DEFAULTS.hiddenAuthorText}</span>
  if (canModerate(boardAdmin) || (!pending && (revealed || !flagged))) return <>{children}</>
  return (
    <span>
      <span className="select-none" style={{ filter: `blur(${blurAmount})` }} aria-hidden="true">{children}</span>
      <span className="sr-only">{MODERATION_DEFAULTS.hiddenAuthorText}</span>
    </span>
  )
}
