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

### Migrated boards (v1.3 → v1.4, finished 2026-11-19)
Every legacy board has been copied to a successor (`lib/contracts/migration.ts`; rows carry `migratedFrom`). Listings and /account show successors only. Metrics keep the legacy data: lump-sum totals carry over on the copied Markees, but For Rent streams stay on the legacy board, so a successor's streamed totals add its original's (`withLegacyTotals`). A wallet's past payments are logged on legacy Markees, so /account maps them onto the copies (`markeeSuccessorOf`), and streams or deposits still open on a legacy board are offered only to stop or reclaim (`legacyStreams` in /api/streaming/deposit-manager). The exception is refunds: a stream still open on a legacy board earns refunds from that board's pool just like a current one, so the Buyer Hub's connect-refunds batch includes legacy pools. KV state was copied by the board-kv-migration route, which is no longer scheduled: the legacy factories are frozen and the migrators' operator is revoked, so no new migrations can finish. Run it by hand (`Authorization: Bearer <CRON_SECRET>`) only if a migration is found uncopied.

### Refund pool connection (For Rent)
A backer must be connected to the backed Markee's GDA refund pool, or refunds collect in the pool while the wallet pays the full rate. Backing or moving to an existing Markee connects in the stream batch (`buildOpenStreamOps`, `buildMoveStreamOps`). `createMarkeeAndStream` cannot, because the pool is created inside it, so it relies on Superfluid's autoconnect, which is skipped when the account opted out or is already connected to 4 ETHx pools. `useCreateStreamFlow` predicts that before the purchase (`autoconnectWillFail` in `lib/superfluid/refundPool.ts`), lists a Connect Refunds step, and after confirmation checks `isMemberConnected` and prompts `connectPool`. The purchase modals stay open until it connects, a Safe proposes it, or the buyer confirms a skip. The safety net is the Buyer Hub's Stream Balance card on `/account`, which connects every unconnected pool in one host batch (`unconnectedPool` from `/api/streaming/deposit-manager`), including pools for streams still open on legacy boards.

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
