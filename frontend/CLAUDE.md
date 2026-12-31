# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Read [../AGENTS.md](../AGENTS.md) first. Its SDK/API compatibility and release
policy applies to all frontend API routes and integration prompts.

## Commands

```bash
npm run dev       # Start development server
npm run build     # Production build
npm run start     # Start production server
npm run lint      # Run ESLint
```

Targeted tests are configured in package.json. Run the relevant suites and TypeScript checks before delivery.

## Deployment

- All deploys happen via GitHub push to Vercel — there is no local dev environment in active use
- Run relevant tests before deploying; verify the resulting deployment and logs as well.
- Backward compatible contract upgrades can be tested with candidate UI on staging before merging it. Follow the compatible-upgrade workflow in `../AGENTS.md`; ship any small production API compatibility fix independently, and merge the UI after user satisfaction.
- `vercel.json` lives inside `frontend/` (matches Vercel's configured Root Directory)

## Key Principles

- Legacy TopDawg strategy contracts use The Graph subgraph as the authoritative data source
- V1.0 LeaderboardFactory contracts use direct RPC via Alchemy — this is the target pattern going forward
- Both must be supported during the transition; prefer RPC for new work
- Minimal diffs over rewrites — make targeted changes to working code, never wholesale replacements
- Fire-and-forget fetches from Vercel serverless functions are unreliable — use cron jobs or await fetches before returning
- Never poll chain state from the browser on a timer. Repeating reads go through a server route wrapped in `cachedChainRead` (`lib/server/cachedChainRead.ts`), so every viewer shares one cached RPC read; see `/api/streaming/board`. One-off wagmi reads (page load, after a transaction) are fine
- Server code uses the server-only `ALCHEMY_BASE_URL`; `NEXT_PUBLIC_BASE_RPC_URL` is the domain-restricted browser key and only a server fallback
- Copy-pasting complete files can introduce invisible characters — incremental edits to existing files are safer

## Architecture

**Next.js 15 App Router** (React 19) frontend for the Markee protocol — a leaderboard of on-chain "markees" (smart contracts) ranked by total funds added.

### Routing

- `/` — Leaderboard home (client component)
- `/markee/[address]` — Individual markee detail
- `/ecosystem` + `/ecosystem/[partner]` — Partner showcase
- `/how-it-works`, `/owners` — Static pages
- `/api/reactions`, `/api/views`, `/api/moderation` — Internal REST endpoints backed by Vercel KV (Redis)
- `/api/cron/superfluid-points` — Hourly Vercel cron for Superfluid S5 rewards

### Data Flow

**Markee leaderboard data** has two sources depending on contract version:

- **Legacy TopDawg contracts**: The Graph subgraph via Apollo Client (`lib/apollo-client.ts`). Main query (`GetMarkees`) polls every 30 seconds with `network-only` fetch policy. Two environments: Studio (dev) and decentralized network (prod).
- **V1.0 LeaderboardFactory contracts**: Direct RPC via Alchemy using viem. This is the preferred pattern for new work.

Hooks for both live in `lib/contracts/` (e.g., `useFixedMarkees.ts`, `useLeaderboardDetail.ts`, `useStreamingMarkees.ts`).

**On-chain reads** use viem `createPublicClient` against Base (canonical chain). Cross-chain payment support exists for Optimism, Arbitrum, and Mainnet via RevNet project IDs (RevNet Project ID: 119).

**Reactions and view counts** are stored in Vercel KV and accessed through the `/api/` route handlers. Reactions are gated: users need ≥100 MARKEE tokens (ERC20 balance checked on-chain).

### Provider Stack

`app/layout.tsx` wraps the app in `Web3Provider` (`components/providers/`), which nests:
`ApolloProvider` → `WagmiProvider` → `QueryClientProvider` → `RainbowKitProvider` → `ModerationProvider`

Wagmi config is in `lib/config/wagmi.ts`. RainbowKit handles wallet connection UI.

### State Management

- **Server/blockchain data**: Apollo Client + TanStack Query v5
- **Wallet/chain state**: wagmi v2 + viem v2
- **Reactions/views**: Custom hooks (`hooks/useReactions.ts`, `hooks/useViews.ts`) that call the internal API routes
- **Moderation**: `ModerationProvider` in `components/moderation/`

## Contract Addresses (Base)

| Contract | Address |
|---|---|
| LeaderboardFactory (v1.0) | `0x9df259De9dF51143e27d062f3B84Ed8D9AaCc3aA` |
| LeaderboardFactory (v1.0, Superfluid) | `0x45ce642d1dc0638887e3312c95a66fa8fcbae09d` |
| LeaderboardFactory (v1.1, Superfluid) | `0x1e1b0c22e2c6c7b46abb0f25231c7eecd4f0a2d8` |
| LeaderboardFactory (v1.2, Open Internet) | `0x231C5d1374f1Ce0Cc0B9bc3Eda7E03785dD47fe5` |
| LeaderboardFactory (v1.2, GitHub) | `0x0A880A8C102D16325eaa6b426AD3acd48338B501` |
| LeaderboardFactory (v1.2, Superfluid) | `0x72AB2bf7A691Dc331bC0736050A02E7F3a82d352` |
| LeaderboardFactory (v1.3, Open Internet) | `0xFD488A0fE8D4Fa99B4A6016EA9C49a860A553F7c` |
| LeaderboardFactory (v1.3, GitHub) | `0xdF2A716452a3960619cDdDCDe4E10eACcFFDa0A2` |
| LeaderboardFactory (v1.3, Superfluid) | `0xC497187AAa35C26b0008B43C10A6F6300b7eBcad` |
| Legacy TopDawg | `0x7a6ce4d457ac1a31513bdeff924ff942150d293e` |

Contract addresses and ABIs are in `lib/contracts/addresses.ts` and `lib/contracts/abis.ts`.

## KV Key Patterns (Vercel KV / Redis)

| Key | Description | TTL |
|---|---|---|
| `github:user:{uid}` | GitHub OAuth token + user info | 1 year |
| `github:oauth:state:{state}` | CSRF state | 10 min |
| `github:markee:{address}` | Linked files array per leaderboard | 5 years |
| `github:synced:{address}` | Signature and time of the last successful README sync (cron) | none |
| `github:sync-failed:{address}` | A sync that failed for a lasting reason; the cron skips that board (before any chain read) until it expires. Saving the board's links or any successful sync clears it | 6 hours |
| `github:sync-moderation-wait:{address}` | The board's top message had no moderation verdict yet; the cron skips the board (before any chain read) until it expires. Saving the board's links or any successful sync clears it | 30 min |
| `github:file-sync:{address}` | Hash of each linked file's last sync (field = `f:{repo}/{path}`, value `{ok, at, error?, permanent?}`), shown per GitHub embed in the Manage drawer | none |
| `github:contract:{address}` | Reverse lookup address → `{owner, repo, githubUserId}` | 5 years |
| `views:github:{address}` | Cached traffic data | 1 hour |
| `moderation:membership:v1:8453:{board}:{markee}` | A confirmed leaderboard membership, shared by display moderation (SDK snapshots) so each poll doesn't re-read it from the chain. Only `true` is cached; scans always read at their pinned block | 5 min |
| `moderation:approval:boards:8453` | Set of boards whose admin switched on pre-approval (off by default). Every display surface, the scan, the queue and the buy modals read it | none |
| `moderation:approval:mode:8453:{board}` | `{ required, updatedAt, updatedBy }` behind the set above, kept so a replayed older signature is refused | none |
| `moderation:approval:request:8453:{board}:{requester}:{hash}` | One pre-approval request, keyed by the wallet that signed it and the hash of its exact message and name (`approvalHash`), with state `requested`, `approved` or `rejected` | 30 days while requested or once approved, 7 days once rejected |
| `moderation:approval:pending:8453:{board}` | Sorted set of `{requester}:{hash}` waiting for a moderator on the board | none |
| `moderation:approval:approved:8453:{board}` | Sorted set of approved hashes scored by expiry, used when a surface does not know a Markee's owner yet. Each new approval drops the expired ones | none |
| `moderation:approval:display:8453:{markee}` | The approved text a Markee shows on a board that requires approval: `{ board, message, name, hash, at }` | none |
| `moderation:approval:top:8453:{board}` | The last approved message that led the board, `{ markee, message, name, heldBy? }`. `heldBy` is the first-ranked Markee that has nothing approved and shows this message in its place | none |
| `moderation:approval:unapproved:8453:{board}` | Set of `8453:{markee}` whose published text is unapproved, merged into `flagged` in `GET /api/moderation` while the board requires approval | none |
| `moderation:approval:by:8453:{wallet}` | Sorted set of `{board}:{hash}` for the requests a wallet submitted | none |
| `moderation:approval:approved-by:8453:{board}:{hash}` | Sorted set of the wallets holding a live approval of that text, scored by expiry. The hash leaves `moderation:approval:approved` only when its last holder withdraws or is rejected | 30 days |
| `moderation:approval:lock:8453:mode:{board}` | Held while a board's approval mode is being saved, so a second toggle cannot interleave with the snapshot. The route answers 409 while it is held | 65 s |
| `moderation:approval:lock:8453:request:{board}:{wallet}` | Held while a wallet's request on a board is being stored, so concurrent submissions cannot leave the wallet with two current requests. The route answers 409 while it is held | 30 s |
| `moderation:approval:lock:8453:review:{board}:{wallet}:{hash}` | Held while a moderator's decision on a request is being stored, so an approval and a rejection cannot interleave. The route answers 409 while it is held | 30 s |
| `cache:superfluid:leaderboards` | Cached Superfluid leaderboard API response | 60 s |
| `cache:github:leaderboards` | Cached GitHub leaderboard API response | 60 s |
| `cache:revnet:inflow` | All-time ETH into the Markee Revnet (v5 + v6, all chains) from Bendystraw, for the revenue metric (`lib/revenue/revnet.ts`). Holds the last good value for 60 s after a failed read | 10 min |
| `cache:revnet:inflow:last` | Last good copy of the above, served when Bendystraw is down | none |
| `creator:sf:{address}` | Creator (msg.sender) of a Superfluid leaderboard, for display only and never for authorization | permanent |

## Integrations

- **Superfluid**: S5 rewards, cron job at `/api/cron/superfluid-points` runs hourly via Vercel cron
- **GitHub**: OAuth flow, file linking with address-specific delimiters (`<!-- MARKEE:START:0x... -->`), auto-writes top message to verified markdown files on purchase
- **The Graph**: Two environments — Studio (dev) and decentralized network (prod). Production uses decentralized network.

## Pages

- `/account` — "My Markees": shows all leaderboards the connected wallet currently administers across Superfluid and GitHub. Uses shared listing snapshots on normal loads; explicit post-mutation refreshes use `?bust=1`. Requires `mounted` state guard to prevent ConnectButton flash before wagmi rehydrates.

## Patterns

### Board ownership
The board's live on-chain `admin()` is its only owner. Creator Hub lists boards by `admin`, the Manage drawer re-reads `admin()` before showing controls, and moderation, unlink, metadata and featured-site checks go through `readBoardOwners` in `lib/moderation/server.ts`, which returns only the admin. Never authorize anything by the cached creator. Routes that attach a site or repo or unlink one go through `boardAdminDenial` in `lib/boards/admin-auth.ts`: the current admin proves itself with a Privy session for its wallet or a fresh signature (5-minute window), and contract admins such as multisigs sign through ERC-1271. Other owner routes use `authorizeWallet` from `lib/auth/wallet-session.ts` and then check `readBoardOwners`.

### Pre-approval (optional, per board)
A board's admin can require a moderator's approval before a message is paid for (Manage drawer, Message Approval). It is off unless the admin switches it on, and boards without it behave exactly as before. `POST /api/boards/approval` only accepts a board one of our factories deployed (`trustedBoards` in `lib/moderation/membership.ts`), because any contract can answer `admin()`.

- **Flow.** A buyer submits the message and name to `/api/moderation/requests` (signed by their wallet, free). A board owner or moderator approves or rejects it from the top of the moderation queue. The buy and edit modals let the buyer pay only for an approved exact message and name (`useApprovalGate`, reached through `useMessageModeration`'s `approval` option). In the For Rent modal the main button itself reads "Request approval" until the message is approved (`approvalStep`). An approval covers that wallet publishing that text on that board and lasts 30 days. A rejection lasts 7 days, and the same text cannot be sent again until it expires. A wallet has one current request for a new message per board, and one per live Markee it edits: sending another withdraws the waiting or approved-but-unpaid one (a rejection stays, to block its text). Editing an approved message in a buy modal (the pencil on the locked fields, `useApprovedEdit` in `components/modals/ApprovalUI.tsx`) sends the edit as that new request. `GET /api/moderation/requests` and the moderator queue return request text only to the wallet itself: a Privy session for it, or a signed read proof (`x-markee-read-*` headers, `walletReadMessage`, valid 12 hours, checked by `canReadAs` in `lib/moderation/read-access.ts`; contract wallets verify through ERC-1271). Clients send both through `useWalletReadAccess`. Anyone else gets hashes and states, and the browser fills in text it sent itself from `lib/moderation/request-text-store.ts` (checked against the hash). `/markee/{board}?buy=1` opens the board's buy modal, which is where /account sends Buy and Edit. A rejection shows its reason in the request modal, the Buyer Hub's Requests panel and Needs Attention, which lists it (and counts it in the account badge) until the buyer sends a new message or dismisses it; dismissals are kept per browser (`lib/moderation/dismissed-rejections.ts`). In the For Rent modal a draft that can be sent for approval comes before "Add funds", since requesting is free.
- **Display.** On such a board the text shown comes from what was approved, never straight from the contract. The contract only says which Markees exist and how they rank. `approvedDisplay` in `lib/moderation/approval.ts` is the one resolver: each Markee has an approved-text record, written when the mode is switched on (everything live then is taken as approved), when the wallet an approval was given to publishes that text, or when a moderator approves a published message from the queue. A record counts only on the board it was approved for. A Markee whose contract text differs from its record shows the record. A Markee with no record reads "Message not approved" in its own row (`standIn` or `APPROVAL_REQUIRED` on the verdict, `unapproved` on SDK entries). The resolver feeds `checkPublished` (markee.xyz, through `ModeratedContent`), SDK snapshots, and the listing routes (`hideFlaggedTops` in `cachedListing`, which also replaces a board-flagged top message with `Content unavailable` and sets `topMessageHidden`).
- **The board's sign.** When the first-ranked Markee has no record, the sign shows the board's last approved message (`moderation:approval:top`), so it never goes blank or shows unapproved text. That record is set when the mode is switched on, when an approved message is first seen published while the chain ranks its Markee first (one `getTopMarkees` read at that moment), and by the moderation scan, which reads the ranking from the chain. Listings and SDK snapshots can be a cached view of who leads, so they only read it and mark which Markee it stands in for (`heldBy`). A message a moderator has flagged never stands in (`approvedTopRecords`). Embeds and README syncs are the sign too: `moderateEmbed` shows the approved text or the stand-in, with or without automatic moderation. On markee.xyz, components that draw the sign pass `boardFallback` to `ModeratedContent` or call `useBoardSign`, and read the message from `GET /api/boards/approval`.
- **Sites that read the contract themselves.** They cannot be given other text, only told what to hide. The moderation scan lists Markees whose published text is unapproved, and `GET /api/moderation` adds them to `flagged`. This is the only part that waits for the scan (every 5 minutes).
- **SDK.** Snapshots carry an optional `requireApproval: true` and entries an optional `unapproved`. An unapproved first-ranked Markee keeps its own entry, hidden (`moderated: true`), and the stand-in travels as the snapshot's optional `lastApproved`, which `signContent` shows. A client that predates the field shows the hidden-message placeholder. The SDK modal shows a hint and has no request flow, but `prepare` (and card checkout, before payment) refuses a new message or edit on such a board unless this wallet holds a live approval of that exact message and name: `APPROVAL_REJECTED` (403, with the moderator's reason in the message) when that exact text was rejected, `APPROVAL_PENDING` (403) while it waits, `APPROVAL_REQUIRED` (403) when it was never requested, or `MODERATION_UNAVAILABLE` (503) when the check can't be read. Older SDKs show the error text.
- **Queue.** Approving a message published without a request writes its approved record only when the reviewer moderates that board. A reviewer with only the site scope approves it for markee.xyz alone. The daily digest counts requests the way the queue lists them (`pendingRequests` on boards that still require approval).
- **Tests.** `tests/moderation-approval.test.ts` covers the store, resolver, routes, embeds, listings and SDK snapshots. `tests/e2e/fork/approval-rent.spec.ts` and `approval.spec.ts` walk the flow in a browser on For Rent and For Sale boards, including text written straight to the contract.

### Migrated boards (v1.3 → v1.4, finished 2026-11-19)
Every legacy board has been copied to a successor (`lib/contracts/migration.ts`; rows carry `migratedFrom`). Listings and /account show successors only. Metrics keep the legacy data: lump-sum totals carry over on the copied Markees, but For Rent streams stay on the legacy board, so a successor's streamed totals add its original's (`withLegacyTotals`). A wallet's past payments are logged on legacy Markees, so /account maps them onto the copies (`markeeSuccessorOf`), and streams or deposits still open on a legacy board are offered only to stop or reclaim (`legacyStreams` in /api/streaming/deposit-manager). The exception is refunds: a stream still open on a legacy board earns refunds from that board's pool just like a current one, so the Buyer Hub's connect-refunds batch includes legacy pools. KV state was copied by the board-kv-migration route, which is no longer scheduled: the legacy factories are frozen and the migrators' operator is revoked, so no new migrations can finish. Run it by hand (`Authorization: Bearer <CRON_SECRET>`) only if a migration is found uncopied.

### Refund pool connection (For Rent)
A backer must be connected to the backed Markee's GDA refund pool, or refunds collect in the pool while the wallet pays the full rate. Backing or moving to an existing Markee connects in the stream batch (`buildOpenStreamOps`, `buildMoveStreamOps`). `createMarkeeAndStream` cannot, because the pool is created inside it, so it relies on Superfluid's autoconnect, which is skipped when the account opted out or is already connected to 4 ETHx pools. `useCreateStreamFlow` predicts that before the purchase (`autoconnectWillFail` in `lib/superfluid/refundPool.ts`), lists a Connect Refunds step, and after confirmation checks `isMemberConnected` and prompts `connectPool`. The purchase modals stay open until it connects, a Safe proposes it, or the buyer confirms a skip. The safety net is the Your Balance card on `/account` (both hubs), which connects every unconnected pool in one host batch (`unconnectedPool` from `/api/streaming/deposit-manager`), including pools for streams still open on legacy boards.

### Beneficiary earnings (For Rent)
A For Rent board streams the beneficiary's share as ETHx, into the same balance the wallet's own Rent bids stream out of. Both hubs on `/account` show one Your Balance card (`components/account/YourBalance.tsx`) for any wallet, admin or not, and the board page links its beneficiary there. The Buyer Hub follows it with Your Bids (`withBids`): bid figures, runway and the list of bids. It reads `/api/streaming/earnings`, which nets every Superfluid flow of the wallet on-chain, for the balance, Earning Now (board inflows), Paying Now and Net (`balanceFigures` in `lib/streaming/balance.ts`), and `/api/streaming/deposit-manager` for the bid figures, board deposits, legacy streams and unconnected refund pools. Withdraw unwraps ETHx to ETH with `downgradeToETH`. A migrated board's earning row includes its legacy original. Contracts that can't handle ETHx need a forwarder in between; `contracts/integrations/juicebox` has one for Juicebox v6 projects and Revnets.

### Leaderboard creator (Superfluid)
`creator` is display-only. The API finds it with `eth_getLogs` on the factory's creation events and `eth_getTransaction` for the `from` address, and caches it permanently in KV as `creator:sf:{address}` (the admin it was created with as `initial-admin:{prefix}:{address}`).

### Cache bust
Both leaderboard APIs (`/api/superfluid/leaderboards`, `/api/github/leaderboards`) support `?bust=1` to skip the 60-second KV cache and force a fresh RPC fetch. Use this after leaderboard creation or a successful mutation. Normal `/account` hydration and regular listing page loads must use cached responses. Distributed refresh leases coalesce simultaneous refresh requests.

### Wallet hydration flash
Client components that show different UI based on `isConnected` must use a `mounted` state to prevent a flash of the disconnected state on load:
```ts
const [mounted, setMounted] = useState(false)
useEffect(() => { setMounted(true) }, [])
// Gate wallet-dependent UI on `mounted && isConnected`
```

## Key Conventions

- Path alias `@/*` resolves to the repo root
- Tailwind uses a custom space-themed palette (`midnight-navy`, `deep-space`, `cosmic-indigo`, etc.) defined in `tailwind.config.ts`
- Fonts: Manrope (body) and JetBrains Mono (monospace), loaded via Next.js font system
- Skeleton loaders are used during all async data fetches
- `webpack` fallbacks in `next.config.js` disable `fs`, `net`, `tls` for browser compatibility with Web3 libs
