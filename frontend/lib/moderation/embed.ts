import 'server-only'
import { approvedDisplay } from './approval'
import { autoEnabled, checkPublished, contentHash } from './automatic'
import { flagKey, readAllFlagged } from './server'
import { impersonatesWallet } from './author-name'

export const embedModerationDeps = { flags: readAllFlagged, checkPublished, approvedDisplay }
type EmbedText = { topMarkeeAddress: string | null; topMarkeeOwner?: string | null; message: string; name: string; flagged: boolean }
// The embed is the board's sign: on a board that requires approval it shows the approved text, and
// the board's last approved message when its first-ranked Markee has nothing approved.
const approved = <T extends EmbedText>(payload: T, text: { message: string; name: string }, standIn?: boolean): T =>
  ({ ...payload, message: text.message, name: text.name, ...(standIn ? { topMarkeeOwner: null } : {}) })

/** `boardAddress` is the board the top Markee was read from, needed to apply approval when automatic moderation is off. */
export async function moderateEmbed<T extends EmbedText>(payload: T, boardAddress?: string) {
  if (!payload.topMarkeeAddress) return payload
  try {
    const { board } = await embedModerationDeps.flags()
    if (board.includes(flagKey(payload.topMarkeeAddress))) return { ...payload, flagged: true, message: '', name: '' }
    if (autoEnabled()) {
      const [verdict] = await embedModerationDeps.checkPublished([payload.topMarkeeAddress])
      if (!verdict || verdict.state === 'unavailable' || verdict.contentHash !== contentHash(payload.message) || (verdict.nameHash !== undefined && verdict.nameHash !== contentHash(payload.name))) throw new Error('No current moderation verdict')
      if (verdict.state !== 'visible') return { ...payload, flagged: true, message: '', name: '' }
      if (verdict.shown) payload = approved(payload, verdict.shown, verdict.standIn)
    } else if (boardAddress) {
      const top = payload.topMarkeeAddress
      const display = (await embedModerationDeps.approvedDisplay([{ markee: top, board: boardAddress, message: payload.message, name: payload.name, owner: payload.topMarkeeOwner?.toLowerCase(), isTop: true }])).get(top.toLowerCase())
      if (display?.status === 'none') return { ...payload, flagged: true, message: '', name: '' }
      if (display?.status === 'substituted') payload = approved(payload, display, display.standIn)
    }
    // A name that could pass as another wallet is withheld; the embed shows the owner instead, if it shows one.
    // Without a known owner (an older cached payload), any address in the name is withheld.
    if (payload.name && impersonatesWallet(payload.name, payload.topMarkeeOwner)) return { ...payload, name: '', nameWithheld: true }
    return payload
  } catch {
    // Keep the legacy hidden-content field true; unavailable is never a passing verdict.
    return { ...payload, flagged: true, message: '', name: '', moderationUnavailable: true }
  }
}
