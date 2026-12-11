import { automaticDeps, checkDraft } from './automatic'
import { approvePublished, approvedTopRecords, pendingRequests, requestsBy, requiresApproval, reviewRequest, saveApprovalMode, submitRequest } from './approval'
import { boardModerationPolicy } from './board-policy'
import { sendNewItemNotifications } from './email'
import { listModeratedBoards, readBoardModerators, readBoardOwners } from './server'
import { notifyApprovalDecision } from '../notifications/buyer'
import { underRateLimit } from '../rate-limit'

export const approvalRouteDeps = {
  requiresApproval, saveApprovalMode, submitRequest, reviewRequest, requestsBy, pendingRequests,
  readBoardOwners, readBoardModerators, listModeratedBoards, boardModerationPolicy, checkDraft,
  sendNewItemNotifications, notifyApprovalDecision, underRateLimit, approvePublished, approvedTopRecords,
  readPublished: (ids: string[]) => automaticDeps.read(ids),
}
