// How many views a board has, the same everywhere (dashboard, create-flow totals, Best Buys).
//
// Views are counted per message: the board page and embeds report the top message's address. Older
// boards were counted under the board's own address. So a board's views are the sum of its board key
// and its current top message's key. (Views a message earned while it was #1 stay with that message,
// so a board's count does not include messages that were on top before.)
//
// The home page's network total is a separate counter (views:network:total) bumped on every counted
// view, so it already includes everything.

import { kv } from '@vercel/kv'
import { viewAddresses, type CampaignTopSpan } from '@/lib/campaigns/1hive'

export const viewsKey = (address: string) => `views:total:${address.toLowerCase()}`

export interface ViewedBoard { address: string; topMarkeeAddress?: string | null }

export function boardViewKeys(board: ViewedBoard): string[] {
  return [...new Set([board.address, board.topMarkeeAddress].filter((a): a is string => !!a).map(viewsKey))]
}

// board address (lowercase) -> views, in one KV read.
export async function readBoardViews(boards: ViewedBoard[]): Promise<Map<string, number>> {
  const keys = [...new Set(boards.flatMap(boardViewKeys))]
  if (keys.length === 0) return new Map()
  const counts = await kv.mget<(number | null)[]>(...keys)
  const byKey = new Map(keys.map((k, i) => [k, Number(counts[i] ?? 0)]))
  return new Map(boards.map(b => [b.address.toLowerCase(), boardViewKeys(b).reduce((sum, k) => sum + (byKey.get(k) ?? 0), 0)]))
}

export type BoardViewBreakdown = { total: number; currentMessage: number | null }

type TopHistories = ReadonlyMap<string, readonly CampaignTopSpan[]>

/** Campaign-style counts include the board and every known current or past #1 message. */
export async function readHistoricalBoardViews(
  boards: readonly ViewedBoard[],
  histories: TopHistories,
  readCounts: (keys: string[]) => Promise<(number | string | null)[]> = keys => kv.mget<(number | string | null)[]>(...keys),
): Promise<Map<string, BoardViewBreakdown>> {
  const boardsWithKeys = boards.map(board => ({
    board,
    keys: viewAddresses(board, histories.get(board.address.toLowerCase())).map(viewsKey),
  }))
  const keys = [...new Set(boardsWithKeys.flatMap(row => row.keys))]
  const counts = new Map<string, number>()
  for (let i = 0; i < keys.length; i += 300) {
    const batch = keys.slice(i, i + 300)
    const values = await readCounts(batch)
    batch.forEach((key, index) => counts.set(key, Number(values[index]) || 0))
  }

  return new Map(boardsWithKeys.map(({ board, keys }) => [
    board.address.toLowerCase(),
    {
      total: keys.reduce((sum, key) => sum + (counts.get(key) ?? 0), 0),
      currentMessage: board.topMarkeeAddress ? counts.get(viewsKey(board.topMarkeeAddress)) ?? 0 : null,
    },
  ]))
}
