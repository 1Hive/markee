/**
 * Moderation Module
 * 
 * Import everything from this barrel:
 *   import { ModerationProvider, ModeratedContent, FlagButton, useModeration } from '@/components/moderation'
 */

export { ModerationProvider, useModeration } from './ModerationProvider'
export { ModeratedContent, ModeratedAuthor, useBoardSign } from './ModeratedContent'
export { FlagButton } from './FlagButton'
export { ModerationQueue, ModerationItemRow, ModerationToast, ApprovalRequestRow, LockedRequestsRow, queueEntries, queueEntryKey, type QueueEntry } from './ModerationQueue'
export { BoardModerators } from './BoardModerators'
export { BoardApprovalMode } from './BoardApprovalMode'
