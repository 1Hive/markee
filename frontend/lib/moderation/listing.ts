import 'server-only'
import { approvalBoards, approvedRecords, approvedTopRecords, holdTop, type ApprovedDisplay, type ApprovedTop } from './approval'
import { authorName } from './author-name'
import { HIDDEN_TOP_MESSAGE } from './config'
import { flagKey, readFlagged } from './server'

export { HIDDEN_TOP_MESSAGE }

export const listingModerationDeps = {
  // Board flags hide a message on every site, and pre-approval enforcement writes them too.
  // Automatic flags and markee.xyz's own site flags can still be shown on some surfaces, so
  // clients keep applying those themselves.
  hiddenKeys: async (): Promise<Set<string>> => new Set(await readFlagged('board')),
  approvalBoards,
  approvedRecords,
  approvedTopRecords,
  holdTop,
}

type Row = { address?: unknown; topMarkeeAddress?: unknown; topMessage?: unknown; topMessageOwner?: unknown; topMessageHidden?: boolean; topMessageMarkee?: string }
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object'

/**
 * Keeps hidden text out of the listing APIs. A board-flagged top message is replaced by a fixed
 * placeholder, so `topMessage` stays the activity signal listings filter on, and the row is marked
 * `topMessageHidden`. On a board that requires approval the top message is the text approved for
 * that Markee, or the board's last approved leading message when that Markee has nothing approved.
 * When moderation state cannot be read, every top message is hidden.
 */
export async function hideFlaggedTops<T extends Record<string, unknown>>(payload: T): Promise<T> {
  const nested = (entry: unknown) => (isRow(entry) ? (entry as { leaderboard?: unknown }).leaderboard : null)
  const rows = [
    ...(Array.isArray(payload.leaderboards) ? payload.leaderboards : []),
    ...(Array.isArray(payload.boostedLeaderboards) ? payload.boostedLeaderboards.map(nested) : []),
  ].filter(isRow).filter(row => typeof row.topMarkeeAddress === 'string' && !!row.topMessage)
  if (rows.length === 0) return payload

  const state = await (async () => {
    const [hidden, boards] = await Promise.all([listingModerationDeps.hiddenKeys(), listingModerationDeps.approvalBoards()])
    const gatedRows = rows.filter(row => typeof row.address === 'string' && boards.has(row.address.toLowerCase()))
    const gated = [...new Set(gatedRows.map(row => (row.topMarkeeAddress as string).toLowerCase()))]
    const gatedBoards = [...new Set(gatedRows.map(row => (row.address as string).toLowerCase()))]
    const [records, leaders] = await Promise.all([listingModerationDeps.approvedRecords(gated), listingModerationDeps.approvedTopRecords(gatedBoards)])
    const approved = new Map(gated.map((markee, i) => [markee, records[i]] as [string, ApprovedDisplay | null]))
    const leading = new Map(gatedBoards.map((board, i) => [board, leaders[i]] as [string, ApprovedTop | null]))
    await Promise.all(gatedRows.map(row => {
      const markee = (row.topMarkeeAddress as string).toLowerCase(), leader = leading.get((row.address as string).toLowerCase())
      return !approved.get(markee) && leader ? listingModerationDeps.holdTop(row.address as string, markee, leader) : null
    }))
    return { hidden, approved, leading }
  })().catch(error => {
    console.error('[moderation/listing] moderation state unavailable, hiding every top message', error)
    return null
  })

  const withheld = <R extends Row>(row: R): R => ({ ...row, topMessage: HIDDEN_TOP_MESSAGE, topMessageOwner: null, topMessageHidden: true })
  const mask = <R extends Row>(row: R): R => {
    if (typeof row.topMarkeeAddress !== 'string' || !row.topMessage) return row
    const markee = row.topMarkeeAddress.toLowerCase()
    if (state === null || state.hidden.has(flagKey(markee))) return withheld(row)
    if (!state.approved.has(markee)) return row
    const board = (row.address as string).toLowerCase()
    const record = state.approved.get(markee)?.board === board ? state.approved.get(markee) : null
    if (!record) {
      // The first-ranked Markee has nothing approved: the board keeps its last approved message.
      const leader = state.leading.get(board)
      return leader ? { ...row, topMessage: leader.message, topMessageOwner: authorName(leader.name) || null, topMessageMarkee: leader.markee } : withheld(row)
    }
    // The approval covers the message and the name together, so a name changed on its own is not shown either.
    // `topMessageOwner` is already the shown name (authorName), null when there is none or it is withheld.
    const shownName = typeof row.topMessageOwner === 'string' ? row.topMessageOwner : ''
    const sameName = shownName === record.name || (!shownName && !authorName(record.name))
    return record.message === row.topMessage && sameName ? row : { ...row, topMessage: record.message, topMessageOwner: authorName(record.name) || null }
  }
  const masked = new Map<unknown, Row>(rows.map(row => [row, mask(row)]))
  const shown = (row: Row) => masked.get(row) ?? row
  const changed = rows.filter(row => shown(row) !== row)
  const featured = payload.featuredMessage as { message?: unknown; markee?: unknown } | null | undefined
  const featuredMarkee = typeof featured?.markee === 'string' ? featured.markee.toLowerCase() : null
  const featuredChanged = !!featured && changed.some(row => featuredMarkee
    ? (row.topMarkeeAddress as string).toLowerCase() === featuredMarkee
    // A stored payload may not name the featured Markee. Matching its text instead can only hide more.
    : row.topMessage === featured.message)
  return {
    ...payload,
    ...(Array.isArray(payload.leaderboards) ? { leaderboards: payload.leaderboards.map(row => isRow(row) ? shown(row) : row) } : {}),
    ...(Array.isArray(payload.boostedLeaderboards) ? {
      boostedLeaderboards: payload.boostedLeaderboards.map(entry => {
        const inner = nested(entry)
        return isRow(inner) ? { ...(entry as object), leaderboard: shown(inner) } : entry
      }),
    } : {}),
    ...(featuredChanged ? { featuredMessage: null } : {}),
  }
}
