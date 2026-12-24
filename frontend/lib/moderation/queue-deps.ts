import { kv } from '@vercel/kv'
import { softRecords } from './automatic'
import { approvalBoards, pendingRequests } from './approval'
import { listModeratedBoards, readItems, readAllFlagged } from './server'

export const queueDeps = { listModeratedBoards, readItems, readAllFlagged, softRecords, approvalBoards, pendingRequests, pipeline: () => kv.pipeline() }
