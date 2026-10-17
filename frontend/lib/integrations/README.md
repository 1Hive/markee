# Integration snapshots

Next.js route handlers read shared snapshots from the existing Markee Redis/KV
database. A request that owns a `SET NX EX` lease refreshes the snapshot and awaits
publication before returning. Other requests receive the last successful snapshot,
or HTTP 503 with `Retry-After: 2` during the first fill. No background process,
server timer, local-file persistence, or detached promise is required.

## Routes

- `GET /api/integrations/streaming/snapshot?chainId=8453&board=0x...`
- Add `wallet=0x...` for ETH/ETHx balances, net flow, active and owned message,
  stream deposit, pending settlement, and the estimated MARKEE reward.
- Add `leaderboard=1` for message rows and ranking. Enumeration is bounded to
  500 messages; responses explicitly report truncation and incomplete ownership.
- `GET /api/integrations/gardens?chainId=100&community=0x...` returns the Gardens
  integration, community revenue, and sign data. Other supported production chains
  are 1, 10, 137, 8453, 42161, and 42220; revenue is read on canonical Base.
- `POST /api/integrations/streaming/snapshot` accepts
  `{ board, wallet, transactionHash }` after a successful Base transaction. It
  verifies the sender (or Safe execution event), target, and successful receipt,
  then invalidates dependent snapshots and revokes older refresh leases. Receipt
  consumption and invalidation are atomic; replaying a receipt does not flush
  freshly rebuilt caches. There is no public `bust` switch.
- `POST /api/integrations/gardens` accepts
  `{ chainId, community, transactionHash }` after a revenue claim. It requires a
  successful transaction to the configured router with a matching `RevenueSwept`
  event, so cached community funds are refreshed after the keeper's payout.

All routes are read-only apart from database updates. They never sign or send
transactions. Browser GET/POST access uses public CORS without credentials.

## Freshness and failures

| Data                           | Fresh for  | Additional stale allowance |
| ------------------------------ | ---------- | -------------------------- |
| Board and leaderboard          | 30 seconds | 5 minutes                  |
| Wallet                         | 20 seconds | 60 seconds                 |
| Gardens community              | 20 seconds | 5 minutes                  |
| Factory membership             | 5 minutes  | None                       |
| Owner catalog                  | 60 seconds | 60 seconds                 |
| Superfluid agreement addresses | 5 minutes  | 5 minutes                  |

Snapshots contain `updatedAt`, `freshUntil`, `staleUntil`, `stale`, and
`refreshing`. On-chain data includes a source block and timestamp. Integer amounts
are decimal strings. `pendingMarkee: null` means the mint preview failed; it is
never silently converted to zero. Unknown balances never replace last-good data.

Refresh locks last 65 seconds and publication is fenced by the lease token. A
failed refresh enters a 15-second shared cooldown. Cache hits do not spend the
per-IP refresh budget. KV failure returns 503 rather than falling through to
uncoordinated RPC calls. RPC calls have bounded timeouts and disabled transport
retries. Refresh work is awaited within the handler's 60-second duration.

Wallet net flow combines CFA and GDA, so consumers can project an ETHx balance
from its sample timestamp without polling RPC every second. Cached estimates are
for display. Transaction permissions, exact amounts, and simulations must be
checked against fresh chain state before signing.

## Configuration and rollout

Markee reuses `KV_REST_API_URL` / `KV_REST_API_TOKEN`, or
`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`. The new storage adapter uses
`@upstash/redis` while keeping existing KV keys and other endpoints compatible.

Configure `NEXT_PUBLIC_STREAMING_FACTORY` for the canonical Base factory and
`ALCHEMY_BASE_URL` (or `NEXT_PUBLIC_BASE_RPC_URL`) for Base RPC. The Gardens router
defaults to the current deployment at
`0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30`; override it with
`GARDENS_MARKEE_ROUTER_BASE` when changing deployments. Arbitrary caller-supplied
routers and unregistered boards are not accepted.

Deploy Markee first, then set Gardens' public
`NEXT_PUBLIC_MARKEE_API_BASE_URL=https://www.markee.xyz` and rebuild Gardens. The
Gardens branch uses the API for Base display snapshots when this variable is set;
testnets retain their existing reads. There is no automatic RPC fallback when an
enabled API fails. Gnosis bridge quoting and execution remain separate live paths.

Run `npm run test:snapshots` and `npm run typecheck` from `frontend/`. The tests
cover independent cache readers, concurrency, stale fallback, lease expiry,
cooldowns, real route/Redis-client/viem encoding with simulated upstreams, and zero
RPC calls for warm board, wallet, leaderboard, and Gardens community requests.
