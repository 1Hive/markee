import { kv } from '@vercel/kv'
import { softRecords } from './automatic'
import { approvalBoards, pendingRequests } from './approval'
import { listModeratedBoards, readItems, readAllFlagged } from './server'
import { canReadAs } from './read-access'
import { sessionWallets } from '../auth/wallet-session'

export const queueDeps = { listModeratedBoards, readItems, readAllFlagged, softRecords, approvalBoards, pendingRequests, pipeline: () => kv.pipeline(),
  canReadAs: (request: Request, wallet: string) => canReadAs(request, wallet, queueDeps.sessionWallets), sessionWallets }
