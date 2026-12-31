import type { ModerationSeverity } from '../moderation/severity';
import { automaticDeps, autoEnabled, checkDraft, evaluateObservedBatch, unapprovedVerdict } from '../moderation/automatic';
import { impersonatesWallet } from '../moderation/author-name';
import { flagKey } from '../moderation/server';
import { getAddress, parseAbi, parseAbiItem, zeroAddress, type Abi, type Address, type PublicClient } from 'viem';
import type { CommunityState, Entry, Placement, Snapshot, WalletState } from '../../../packages/sdk/src/types';
import { MARKEE_TOKEN, V14_FACTORIES } from '../contracts/addresses';
import { boardABI, cfaABI, gdaABI, messageABI, poolABI, tokenABI } from './abi';
import { getEnvPublicClient, registryCommunityABI } from './chains';
import { markeeAdapter } from './gardens/revenue';
import { platformCommunity } from './platforms';
import { CFA_AGREEMENT_ID, GDA_AGREEMENT_ID, getMarkeeEthxAddress, getMarkeeWithdrawableDeposit, superfluidHostABI } from './gardens/streaming';
import { SDKError } from './validation';
import { strategyForBoardVersion, type Strategy } from '../strategy';
import { readPresentationData } from './presentation-data';
import { displayCache, displayCacheConfigured, displayKey, stableDisplayKey } from './cached-display';
import { SnapshotUnavailable } from './snapshot-cache';
import { currentSdkBoard, currentSdkMarkee } from './migration';
import { isPlaceholderMarkee } from '../leaderboards/placeholder';

const SDK_STRATEGY: Record<Strategy, 'sale' | 'rent'> = { fixed: 'sale', streaming: 'rent' };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const read = <T>(client: PublicClient, addr: Address, abi: Abi, functionName: string, args: readonly unknown[] = [], blockNumber?: bigint) =>
  client.readContract({ address: addr, abi, functionName, args, blockNumber }) as Promise<T>;
export const snapshotReaders = { presentation: readPresentationData };

export async function communityPermissions(chainId: number, community: Address, account: Address) {
  const client = getEnvPublicClient(chainId);
  const council = await read<Address>(client, community, registryCommunityABI, 'councilSafe');
  const owner = council !== zeroAddress && (same(account, council) || await read<boolean>(client, council, parseAbi(['function isOwner(address) view returns (bool)']), 'isOwner', [account]));
  const { GET } = await import('./gardens/activate');
  const response = await GET(new Request(`http://markee.local/?account=${account}`));
  if (!response.ok) throw new SDKError('PERMISSIONS_UNAVAILABLE', 'Community permissions are temporarily unavailable.', 503);
  const keeper = await response.json();
  return { canActivate: owner || keeper.isKeeper === true, canClaim: owner, councilSafe: council === zeroAddress ? null : council };
}

export async function resolvePlacement(p: Placement, account?: Address) {
  let community: CommunityState | undefined;
  if (p.kind === 'board') return { board: p.address, chainId: p.chainId, community };
  if (p.kind === 'platform-community') {
    community = await platformCommunity(p, account);
    return { board: community.integration.leaderboardAddress, chainId: community.markeeChainId, community };
  }
  community = await markeeAdapter.getCommunityIntegration(p.chainId, p.community);
  if (account) {
    community.permissions = await communityPermissions(p.chainId, p.community, account);
  }
  return { board: community.integration.leaderboardAddress, chainId: community.markeeChainId, community };
}

export async function boardContext(chainId: number, requestedBoard: Address, trustedCommunity = false, followMigration = true) {
  // Resolved inside the snapshot loader, so an RPC outage falls back to the retained snapshot saved
  // under the requested address. A migration that finishes during an outage keeps showing that
  // board's last pre-migration snapshot until RPC recovers.
  const board = followMigration ? await currentSdkBoard(chainId, requestedBoard) : requestedBoard;
  const legacyBoard = same(board, requestedBoard) ? null : requestedBoard;
  const client = getEnvPublicClient(chainId);
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const r = <T>(fn: string, args: readonly unknown[] = []) => read<T>(client, board, boardABI, fn, args, blockNumber);
  const [version, factory] = await Promise.all([r<string>('VERSION'), r<Address>('factory')]);
  const boardStrategy = strategyForBoardVersion(version);
  const strategy: 'sale' | 'rent' | null = boardStrategy ? SDK_STRATEGY[boardStrategy] : null;
  if (!strategy) throw new SDKError('UNSUPPORTED_BOARD', 'This SDK supports Markee v1.3/v1.4 For Sale and streaming v1 boards.', 422);
  const factories = [chainId === 8453 ? '0x861D9897eC47421aAFB6321Ee219E88ab485121f' : '',
    chainId === 8453 ? '0x37f420fdE5c98e611EB7cb9b74ef579D84697039' : '',
    process.env[`MARKEE_SDK_FACTORIES_${chainId}`] || '',
    process.env[chainId === 8453 ? 'MARKEE_STREAMING_LEADERBOARD_FACTORY_ADDRESS_BASE' : 'MARKEE_STREAMING_LEADERBOARD_FACTORY_ADDRESS_SEPOLIA'] || '',
    chainId === 8453 ? process.env.NEXT_PUBLIC_STREAMING_FACTORY || '' : '',
    ...(chainId === 8453 ? Object.values(V14_FACTORIES) : []),
  ].flatMap(s => s.split(',')).filter(Boolean);
  const roots = ['0x2768BC6e90266248BD8bCF5401C36D8049CdF671', '0x0590b56430426A38D0fA065b839c10D542E75CCD'];
  const trustedRoot = chainId === 8453 && roots.some(a => same(a, requestedBoard));
  if (!trustedCommunity && !trustedRoot) {
    if (!factories.some(a => same(a.trim(), factory))) throw new SDKError('UNTRUSTED_FACTORY', 'This board factory has not been enabled by Markee.', 422);
    if (!await read<boolean>(client, factory, parseAbi(['function isFactoryLeaderboard(address) view returns (bool)']), 'isFactoryLeaderboard', [board], blockNumber)) throw new SDKError('INVALID_BOARD', 'The factory does not recognize this board.', 422);
  }
  const [name, minimum, maxMessage, maxName, revnetEnabled, count, ranked, beneficiary] = await Promise.all([
    r<string>('leaderboardName'), r<bigint>(strategy === 'rent' ? 'minimumMonthlyRate' : 'minimumPrice'),
    r<bigint>('maxMessageLength'), r<bigint>('maxNameLength'), r<boolean>('revNetEnabled'),
    r<bigint>('markeeCount'), r<[Address[], bigint[]]>('getTopMarkees', [20n]), r<Address>('beneficiaryAddress'),
  ]);
  const top = strategy === 'rent' ? await r<Address>('topMarkee') : ranked[0][0] || zeroAddress;
  const token = chainId === 8453 ? MARKEE_TOKEN : process.env.MARKEE_SDK_TOKEN_SEPOLIA as Address | undefined;
  return { client, blockNumber, version, r, chainId, board, legacyBoard, strategy, beneficiary, name, minimum, maxMessageBytes: Number(maxMessage), maxNameBytes: Number(maxName), revnetEnabled, count: Number(count), ranked, top, token: token || null };
}
export type BoardContext = Awaited<ReturnType<typeof boardContext>>;

export async function streamContext(c: BoardContext, account: Address) {
  const [ethx, host] = await Promise.all([c.r<Address>('ETHX'), c.r<Address>('HOST')]);
  if (!same(ethx, getMarkeeEthxAddress(c.chainId) || zeroAddress)) throw new SDKError('UNSUPPORTED_TOKEN', 'Unexpected streaming token.', 422);
  const [cfa, gda] = await Promise.all([CFA_AGREEMENT_ID, GDA_AGREEMENT_ID].map(id => read<Address>(c.client, host, superfluidHostABI, 'getAgreementClass', [id], c.blockNumber)));
  const [realtime, flow, backed, deposit, pendingSettlement, cfaNet, gdaNet] = await Promise.all([
    read<readonly [bigint, bigint, bigint, bigint]>(c.client, ethx, tokenABI, 'realtimeBalanceOfNow', [account], c.blockNumber),
    read<readonly [bigint, bigint, bigint, bigint]>(c.client, cfa, cfaABI, 'getFlow', [ethx, account, c.board], c.blockNumber),
    c.r<Address>('backerMarkee', [account]), c.r<bigint>('backerDeposit', [account]), c.r<bigint>('pendingSettlement', [account]),
    read<bigint>(c.client, cfa, cfaABI, 'getNetFlow', [ethx, account], c.blockNumber),
    read<bigint>(c.client, gda, gdaABI, 'getNetFlow', [ethx, account], c.blockNumber),
  ]);
  const pool = backed !== zeroAddress ? await c.r<Address>('poolOf', [backed]) : zeroAddress;
  const [refundRate, poolConnected, poolClaimable] = pool === zeroAddress ? [0n, false, [0n, 0n] as const] : await Promise.all([
    read<bigint>(c.client, pool, poolABI, 'getMemberFlowRate', [account], c.blockNumber),
    read<boolean>(c.client, gda, gdaABI, 'isMemberConnected', [pool, account], c.blockNumber),
    read<readonly [bigint, bigint]>(c.client, pool, poolABI, 'getClaimableNow', [account], c.blockNumber),
  ]);
  return { ethx, host, cfa, gda, available: realtime[0], observedAt: Number(realtime[3]), rate: flow[1], backed, deposit, pendingSettlement, netFlow: cfaNet + gdaNet, pool, refundRate, poolConnected, poolClaimable: poolClaimable[0] };
}

export async function walletState(c: BoardContext, account: Address): Promise<WalletState> {
  const [eth, markee, s] = await Promise.all([
    c.client.getBalance({ address: account, blockNumber: c.blockNumber }),
    c.token ? read<bigint>(c.client, c.token, tokenABI, 'balanceOf', [account], c.blockNumber) : null,
    c.strategy === 'rent' ? streamContext(c, account) : null,
  ]);
  return { address: account, eth: eth.toString(), markee: markee?.toString() ?? null,
    ethx: (s?.available ?? 0n).toString(), backedMarkee: s && s.backed !== zeroAddress ? s.backed : null,
    flowRate: (s?.rate ?? 0n).toString(), deposit: (s?.deposit ?? 0n).toString(),
    withdrawableDeposit: s ? getMarkeeWithdrawableDeposit(s.deposit, s.rate).toString() : '0',
    pendingSettlement: (s?.pendingSettlement ?? 0n).toString(), refundRate: (s?.refundRate ?? 0n).toString(),
    pool: s && s.pool !== zeroAddress ? s.pool : null, poolConnected: s?.poolConnected ?? false,
    poolClaimable: (s?.poolClaimable ?? 0n).toString(), netFlowRate: (s?.netFlow ?? 0n).toString(),
    runwaySeconds: s && s.netFlow < 0n ? ((s.available > 0n ? s.available : 0n) / -s.netFlow).toString() : null,
    observedAt: s?.observedAt ?? Math.floor(Date.now() / 1000),
  };
}

export const hasStreamState = (w: WalletState) =>
  BigInt(w.flowRate) > 0n || BigInt(w.deposit) > 0n || BigInt(w.pendingSettlement) > 0n || BigInt(w.poolClaimable) > 0n;

/** Open streams and deposits stay on a migrated streaming board until the backer exits it. */
export async function walletStateWithLegacyStream(c: BoardContext, account: Address): Promise<WalletState> {
  const wallet = await walletState(c, account);
  if (!c.legacyBoard || c.strategy !== 'rent' || hasStreamState(wallet)) return wallet;
  const legacyBoard = c.legacyBoard;
  const legacy = await walletState({ ...c, board: legacyBoard, legacyBoard: null,
    r: <T>(fn: string, args: readonly unknown[] = []) => read<T>(c.client, legacyBoard, boardABI, fn, args, c.blockNumber) }, account);
  if (!hasStreamState(legacy)) return wallet;
  return { ...legacy, backedMarkee: legacy.backedMarkee && await currentSdkMarkee(c.chainId, legacy.backedMarkee) };
}

// The first page is the top 20 by rank, so a single Markee left off it may be the board's empty seed,
// which the snapshot never lists. Read that one Markee rather than assume: pre-v1.2 boards have no
// seed, and a seed that was written on or funded is a real entry.
async function onlyPlaceholderLeftOff(c: BoardContext, firstPage: readonly Address[]): Promise<boolean> {
  if (c.count - firstPage.length !== 1) return false;
  const shown = new Set(firstPage.map(a => getAddress(a)));
  const all = await c.r<Address[]>('getMarkees', [0n, BigInt(c.count)]);
  const leftOff = all.map(a => getAddress(a)).filter(a => !shown.has(a));
  if (leftOff.length !== 1) return false;
  const [message, totalFunds, rate] = await Promise.all([
    read<string>(c.client, leftOff[0], messageABI, 'message', [], c.blockNumber),
    read<bigint>(c.client, leftOff[0], messageABI, 'totalFundsAdded', [], c.blockNumber),
    c.strategy === 'rent' ? c.r<bigint>('aggregateRate', [leftOff[0]]) : 0n,
  ]);
  return isPlaceholderMarkee({ message, totalFunds, rate });
}

async function loadSnapshot(p: Placement, account?: Address, offset?: number): Promise<Snapshot> {
  const resolved = await resolvePlacement(p);
  const warnings: string[] = [];
  if (!resolved.board) return { apiVersion: 1, placement: p, board: null, chainId: resolved.chainId, strategy: p.kind === 'platform-community' && p.platformId === 'revnet' ? 'sale' : 'rent', name: 'Community Markee', minimum: '0', maxMessageBytes: 0, maxNameBytes: 0, revnetEnabled: false, token: null, entries: [], nextOffset: null, count: 0, top: null, rankedTop: null, wallet: null, community: resolved.community, warnings, blockNumber: '0' };
  const c = await boardContext(resolved.chainId, getAddress(resolved.board), p.kind !== 'board');
  const [addresses, wallet] = await Promise.all([
    offset !== undefined ? c.r<Address[]>('getMarkees', [BigInt(offset), 20n]) : c.ranked[0],
    account ? walletStateWithLegacyStream(c, account) : null,
  ]);
  // Include the enforced winner and the wallet's backed message even outside this page.
  const all = [...new Set([...addresses, c.top, wallet?.backedMarkee].filter((a): a is Address => !!a && a !== zeroAddress).map(a => getAddress(a)))];
  let flags: string[] | null = null;
  let views: (number | null)[] = [];
  let metadata: Snapshot['metadata'] = null;
  try {
    const result = await snapshotReaders.presentation(c.board, all, c.legacyBoard);
    flags = result.flags;
    views = result.views;
    const raw = result.metadata;
    const safeUrl = (value: unknown) => typeof value === 'string' && /^https?:\/\//.test(value) ? value : null;
    metadata = { siteUrl: safeUrl(raw?.siteUrl), logoUrl: safeUrl(raw?.logoUrl), verifiedUrls: [...(raw?.verifiedUrls || []), ...(raw?.verifiedUrl ? [raw.verifiedUrl] : [])].map(safeUrl).filter((url): url is string => url !== null) };
  } catch { warnings.push('Views and moderation are temporarily unavailable.'); }
  const readEntries = await Promise.all(all.map(async (addr, i): Promise<Entry> => {
    const [owner, message, name, totalFunds, aggregateRate, legacyFloor, score] = await Promise.all([
      read<Address>(c.client, addr, messageABI, 'owner', [], c.blockNumber), read<string>(c.client, addr, messageABI, 'message', [], c.blockNumber),
      read<string>(c.client, addr, messageABI, 'name', [], c.blockNumber), read<bigint>(c.client, addr, messageABI, 'totalFundsAdded', [], c.blockNumber),
      c.strategy === 'rent' ? c.r<bigint>('aggregateRate', [addr]) : 0n, c.strategy === 'rent' ? c.r<bigint>('currentLegacyFloor', [addr]) : 0n,
      c.strategy === 'rent' ? c.r<bigint>('effectiveRate', [addr]) : 0n,
    ]);
    return { address: addr, owner, message, name, score: (c.strategy === 'rent' ? score : totalFunds).toString(), totalFunds: totalFunds.toString(), aggregateRate: aggregateRate.toString(), legacyFloor: legacyFloor.toString(), moderated: flags === null ? null : flags.some(k => k.toLowerCase() === `${c.chainId}:${addr.toLowerCase()}`), views: flags === null ? null : views[i] ?? 0 };
  }));
  const placeholders = new Set(readEntries.filter(entry => isPlaceholderMarkee({ message: entry.message, totalFunds: BigInt(entry.totalFunds), rate: BigInt(entry.aggregateRate) })).map(entry => entry.address));
  const entries = readEntries.filter(entry => !placeholders.has(entry.address));
  const firstPageNext = offset === undefined && c.count > addresses.length && !(await onlyPlaceholderLeftOff(c, addresses)) ? 0 : null;
  return { apiVersion: 1, features: { createAndStream: c.strategy === 'rent' && c.version === 'streaming-1.2.0' }, placement: p, board: c.board, beneficiary: c.beneficiary, chainId: c.chainId, strategy: c.strategy, name: c.name, minimum: c.minimum.toString(), maxMessageBytes: c.maxMessageBytes, maxNameBytes: c.maxNameBytes, revnetEnabled: c.revnetEnabled, token: c.token, entries, count: c.count, nextOffset: offset === undefined ? firstPageNext : offset + addresses.length < c.count ? offset + addresses.length : null, top: c.top === zeroAddress ? null : c.top, rankedTop: c.ranked[0][0] || null, wallet, community: resolved.community, warnings, blockNumber: c.blockNumber.toString(), metadata };
}

export async function snapshot(p: Placement, account?: Address, offset?: number, severity: ModerationSeverity = 'standard'): Promise<Snapshot> {
  let result: Snapshot;
  let platformFresh = false;
  if (displayCacheConfigured()) {
    const cache = displayCache();
    let cached;
    try {
      cached = await cache.read(displayKey(p, account, offset), () => loadSnapshot(p, account, offset), !!account);
    } catch (error) {
      // Account-scoped board requests can use the accountless public page.
      if (!(error instanceof SnapshotUnavailable) || p.kind !== 'board' || !account) throw error;
      cached = await cache.retained(stableDisplayKey(p, offset));
      if (!cached) throw error;
    }
    result = { ...cached.data, freshness: { updatedAt: cached.updatedAt, freshUntil: cached.freshUntil, staleUntil: cached.staleUntil, stale: cached.stale, refreshing: cached.refreshing } };
    if (cached.retained) {
      // Retained chain data is display-only. Never expose an old balance or
      // wallet-derived action state as current. Ordinary stale responses inside
      // the short cache window keep their normal freshness metadata instead.
      result = { ...result, wallet: null, warnings: [...result.warnings,
        `Showing saved board data from ${new Date(cached.updatedAt).toISOString()}. Wallet balances and ranking may have changed. Payments require live chain access.`] };
      // Community permissions must be refreshed even for a stale display.
      if (p.kind === 'board') return withholdImpersonatingNames(await applyRetainedModeration(result, severity));
    }
  } else {
    if (process.env.NODE_ENV === 'production') throw new SDKError('NOT_CONFIGURED', 'Snapshot storage is not configured.', 503);
    result = await loadSnapshot(p, account, offset);
    // loadSnapshot already read the platform integration and permissions for this account.
    platformFresh = p.kind === 'platform-community';
  }
  // Permissions are never cached with display data. Preparation separately
  // resolves current routing; a display cache is never an authorization source.
  if (p.kind === 'gardens-community' && account) {
    const permissions = await communityPermissions(p.chainId, p.community, account);
    if (result.community) result = { ...result, community: { ...result.community, permissions } };
  } else if (p.kind === 'platform-community' && !platformFresh) {
    // Platform board existence and admin handoff must be current: always re-read
    // the integration, and reload uncached if the board changed since caching.
    const current = await platformCommunity(p, account);
    if ((current.integration.leaderboardAddress ?? null)?.toLowerCase() !== (result.board ?? null)?.toLowerCase()) {
      result = await loadSnapshot(p, account, offset);
    } else {
      result = { ...result, community: current };
    }
  }
  return withholdImpersonatingNames(await applySnapshotModeration(result, severity));
}

// Beta.17 puts snapshot notices directly below its receipt banner, before the bid form.
export async function withBeta17BidStep(data: Snapshot, client: string | null): Promise<Snapshot> {
  const wallet = data.wallet;
  if (client !== 'markee-sdk@0.1.0-beta.17' || data.strategy !== 'rent' || !data.board ||
      !wallet || wallet.flowRate !== '0' || data.freshness?.stale) return data;

  let hasMessage = data.entries.some(entry => same(entry.owner, wallet.address));
  // A new zero-bid message can be off the ranked page. Check recent creations at the same
  // block as the wallet snapshot so the post-confirmation screen still gets its instruction.
  if (!hasMessage && data.nextOffset !== null) {
    const block = BigInt(data.blockNumber);
    const logs = await getEnvPublicClient(data.chainId).getLogs({
      address: data.board,
      event: parseAbiItem('event MarkeeCreated(address indexed markeeAddress, address indexed owner, string message, string name)'),
      args: { owner: wallet.address }, fromBlock: block > 99n ? block - 99n : 0n, toBlock: block,
    }).catch(() => []);
    hasMessage = logs.length > 0;
  }
  if (!hasMessage) return data;
  return { ...data, warnings: [
    'Step 2 of 2 — Start your monthly bid. Your message is on the board. Click Review Payment, then confirm in your wallet to start streaming.',
    ...data.warnings,
  ] };
}

// A display name that could pass as another wallet (an ENS name, or an address that is not the owner's)
// is withheld after moderation has judged it; clients show the owner, as for an unnamed Markee.
export function withholdImpersonatingNames(result: Snapshot): Snapshot {
  const withheld = (entry: Entry) => !!entry.name && impersonatesWallet(entry.name, entry.owner);
  if (!result.entries.some(withheld)) return result;
  return { ...result, entries: result.entries.map(entry => withheld(entry) ? { ...entry, name: '', nameWithheld: true } : entry) };
}

// On a board that requires approval the entry text comes from what a moderator approved, never
// straight from the contract.
function approvedEntries(result: Snapshot) {
  if (result.chainId !== 8453 || !result.board) return Promise.resolve(new Map() as Awaited<ReturnType<typeof automaticDeps.approvedDisplay>>);
  return automaticDeps.approvedDisplay(result.entries.map(entry => ({ markee: entry.address, board: result.board!, message: entry.message, name: entry.name ?? '', owner: entry.owner?.toLowerCase(), isTop: entry.address.toLowerCase() === result.top?.toLowerCase() })));
}

// The first-ranked Markee has nothing approved: its own entry stays hidden and unapproved, and the
// board's last approved leading message travels beside the entries for the sign to show.
function lastApprovedOf(approved: Awaited<ReturnType<typeof approvedEntries>>): Snapshot['lastApproved'] {
  for (const display of approved.values()) if (display.status === 'substituted' && display.standIn) return { message: display.message, name: display.name };
}

// Additive and optional: a client that does not know the field behaves as before, and a failed read
// omits it. `approvalUnknown` says the read failed, so the approval check still runs: a board must never be
// taken as not requiring approval because its setting could not be read.
const approvalUnknown = new WeakSet<Snapshot>();
async function withApprovalFlag(result: Snapshot): Promise<Snapshot> {
  if (result.chainId !== 8453 || !result.board) return result;
  const required = await automaticDeps.requiresApproval(result.board).catch(() => null);
  if (required === null) { const unknown = { ...result }; approvalUnknown.add(unknown); return unknown; }
  return required ? { ...result, requireApproval: true } : result;
}

async function applyRetainedModeration(result: Snapshot, severity: ModerationSeverity): Promise<Snapshot> {
  const enabled = autoEnabled() && result.chainId === 8453;
  result = await withApprovalFlag({ ...result, autoModerationEnabled: enabled });
  try {
    const flags = await automaticDeps.flags();
    const boardFlags = new Set(flags.board);
    const approved = await approvedEntries(result);
    const lastApproved = lastApprovedOf(approved);
    result = { ...result, ...(lastApproved ? { lastApproved } : {}), entries: result.entries.map(original => {
      const display = approved.get(original.address.toLowerCase());
      const own = display?.status === 'substituted' && !display.standIn;
      const unapproved = !!display && display.status !== 'approved' && !own;
      const entry = { ...(own ? { ...original, message: display.message, name: display.name } : original), ...(unapproved ? { unapproved: true } : {}) };
      const manuallyFlagged = boardFlags.has(flagKey(entry.address)) || unapproved;
      const verdict = enabled ? checkDraft(entry.message, severity, entry.name ?? '') : null;
      const unavailable = verdict?.state === 'unavailable';
      return { ...entry, moderated: manuallyFlagged ? true : unavailable ? null : verdict?.state === 'soft-flagged',
        moderation: manuallyFlagged ? { state: 'manual-flagged' as const, contentHash: verdict?.contentHash || '', policyVersion: verdict?.policyVersion || '' }
          : unavailable ? { state: 'unavailable' as const, contentHash: verdict.contentHash, policyVersion: verdict.policyVersion }
            : verdict?.state === 'soft-flagged' ? { state: 'soft-flagged' as const, contentHash: verdict.contentHash, policyVersion: verdict.policyVersion, reason: verdict.reason, reasonCodes: verdict.reasonCodes }
              : entry.moderation };
    }) };
  } catch {
    // Discard old moderation detail as well as hiding the message: retained
    // verdicts cannot stand in for current manual flags.
    result = { ...result, entries: result.entries.map(entry => ({ ...entry, moderated: null, moderation: undefined })),
      warnings: [...result.warnings, 'Moderation check unavailable'] };
  }
  return result;
}

export async function applySnapshotModeration(result: Snapshot, severity: ModerationSeverity = 'standard'): Promise<Snapshot> {
  result = await withApprovalFlag({ ...result, autoModerationEnabled: autoEnabled() && result.chainId === 8453 });
  if (autoEnabled() && result.chainId === 8453 && result.board) {
    try {
      const flags = await automaticDeps.flags();
      const moderation = await evaluateObservedBatch(result.entries.map(entry => ({ markee: entry.address, message: entry.message, name: entry.name ?? '', board: result.board!, owner: entry.owner?.toLowerCase(), isTop: entry.address.toLowerCase() === result.top?.toLowerCase() })), flags, severity);
      const lastApproved = moderation.find(verdict => verdict.standIn && verdict.shown)?.shown;
      result = { ...result, ...(lastApproved ? { lastApproved } : {}), entries: result.entries.map((original, i) => {
        const { shown, ...verdict } = moderation[i].standIn ? unapprovedVerdict(moderation[i]) : moderation[i];
        const unapproved = verdict.reasonCodes?.includes('APPROVAL_REQUIRED');
        const entry = { ...(shown ? { ...original, message: shown.message, name: shown.name } : original), ...(unapproved ? { unapproved: true } : {}) };
        return { ...entry, moderation: verdict, moderated: verdict.state === 'unavailable' ? null : verdict.state !== 'visible' };
      }) };
    } catch (error) {
      console.error('SDK_SNAPSHOT_MODERATION_FAILED', {
        name: error instanceof Error ? error.name : typeof error,
        code: typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined,
        status: typeof error === 'object' && error !== null && 'status' in error ? String(error.status) : undefined,
      });
      result = { ...result, entries: result.entries.map(entry => ({ ...entry, moderated: null })), warnings: [...result.warnings, 'Moderation check unavailable'] };
    }
  } else if (result.requireApproval || approvalUnknown.has(result)) {
    // Approval still decides the text when automatic moderation is switched off, and is checked when the
    // board's setting could not be read (approvedEntries reads the set of boards itself).
    try {
      const approved = await approvedEntries(result);
      const lastApproved = lastApprovedOf(approved);
      result = { ...result, ...(lastApproved ? { lastApproved } : {}), entries: result.entries.map(entry => {
        const display = approved.get(entry.address.toLowerCase());
        if (!display || display.status === 'approved') return entry;
        return display.status === 'substituted' && !display.standIn ? { ...entry, message: display.message, name: display.name } : { ...entry, moderated: true, unapproved: true };
      }) };
    } catch {
      result = { ...result, entries: result.entries.map(entry => ({ ...entry, moderated: null })), warnings: [...result.warnings, 'Moderation check unavailable'] };
    }
  }
  return result;
}
