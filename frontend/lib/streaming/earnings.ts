export interface EarningBoard {
  boardAddress: string
  boardName: string
  /** What the board streams to the wallet right now, its legacy original included. */
  rateRaw: string
  /** Everything it has streamed to the wallet at `at`; null when the indexer couldn't be read. */
  earnedRaw: string | null
  isBeneficiary: boolean
}

export interface StreamingEarnings {
  ethxBalanceRaw: string
  /** Net change of the balance per second, across every Superfluid stream and pool of the wallet. */
  netRateRaw: string
  /** What the wallet's own outgoing streams drain that its other incoming streams don't cover. */
  outgoingRateRaw: string
  boards: EarningBoard[]
  /** Block timestamp (seconds) the amounts were read at. */
  at: number
}

export interface EarningsListingRow {
  address: string
  beneficiary?: string | null
  migratedFrom?: string | null
}

const RESERVE_SECONDS = 30n * 86_400n

// Converting everything would liquidate the wallet's own Rent bids, which are paid from the same
// ETHx balance, so 30 days of what they drain stays behind.
export function convertReserve(outgoingRate: bigint): bigint {
  return outgoingRate > 0n ? outgoingRate * RESERVE_SECONDS : 0n
}

export function convertibleBalance(balance: bigint, outgoingRate: bigint): bigint {
  const reserve = convertReserve(outgoingRate)
  return balance > reserve ? balance - reserve : 0n
}

// Streams can't move with a migrated board, so whatever its legacy original paid (and still pays)
// the wallet is counted on the successor's row.
export function earningBoards<T extends EarningsListingRow>(
  wallet: string,
  listing: readonly T[],
  rates: ReadonlyMap<string, bigint>,
  earned: ReadonlyMap<string, bigint> | null,
  nameOf: (board: T) => string,
): EarningBoard[] {
  const owner = wallet.toLowerCase()
  return listing
    .map(board => {
      const sources = [board.address, ...(board.migratedFrom ? [board.migratedFrom] : [])].map(a => a.toLowerCase())
      const sum = (amounts: ReadonlyMap<string, bigint>) => sources.reduce((total, a) => total + (amounts.get(a) ?? 0n), 0n)
      return {
        board,
        rate: sum(rates),
        earned: earned && sum(earned),
        isBeneficiary: board.beneficiary?.toLowerCase() === owner,
      }
    })
    .filter(b => b.isBeneficiary || b.rate > 0n || (b.earned ?? 0n) > 0n)
    .sort((a, b) => compare(b.rate, a.rate) || compare(b.earned ?? 0n, a.earned ?? 0n))
    .map(b => ({
      boardAddress: b.board.address,
      boardName: nameOf(b.board),
      rateRaw: b.rate.toString(),
      earnedRaw: b.earned === null ? null : b.earned.toString(),
      isBeneficiary: b.isBeneficiary,
    }))
}

function compare(a: bigint, b: bigint): number {
  return a > b ? 1 : a < b ? -1 : 0
}
