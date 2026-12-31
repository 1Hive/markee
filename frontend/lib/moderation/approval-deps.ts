import { automaticDeps, checkDraft } from './automatic'
import { approvePublished, approvedTopRecords, pendingRequests, requestsBy, requiresApproval, reviewRequest, saveApprovalMode, submitRequest } from './approval'
import { boardModerationPolicy } from './board-policy'
import { sendNewItemNotifications } from './email'
import { trustedBoards } from './membership'
import { kv } from '@vercel/kv'
import { itemKey, listModeratedBoards, readBoardModerators, readBoardOwners, readItems } from './server'
import { sessionWallets } from '../auth/wallet-session'
import { notifyApprovalDecision } from '../notifications/buyer'
import { underRateLimit } from '../rate-limit'
import { canReadAs } from './read-access'

// The stored queue item keeps saying the text was published without approval until the scan sees it
// change, so a moderator's approval of that text settles it here.
async function settleQueueItem(markee: string): Promise<void> {
  const [item] = await readItems([markee])
  if (item?.approval === 'missing') await kv.set(itemKey(markee), { ...item, approval: 'approved' })
}

export const approvalRouteDeps = {
  requiresApproval, saveApprovalMode, submitRequest, reviewRequest, requestsBy, pendingRequests,
  trustedBoards, sessionWallets, readBoardOwners, readBoardModerators, listModeratedBoards, boardModerationPolicy, checkDraft,
  sendNewItemNotifications, notifyApprovalDecision, underRateLimit, approvePublished, approvedTopRecords,
  readPublished: (ids: string[]) => automaticDeps.read(ids),
  settleQueueItem,
  canReadAs: (request: Request, wallet: string) => canReadAs(request, wallet, approvalRouteDeps.sessionWallets),
}
