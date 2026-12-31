import type { ModerationSeverity } from '../moderation/severity';
import { checkDraft, autoEnabled, automaticDeps } from '../moderation/automatic';
import { requestFor } from '../moderation/approval';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { decodeEventLog, encodeAbiParameters, encodeFunctionData, formatEther, parseAbiItem, toHex, zeroAddress, type Address, type Hex } from 'viem';
import type { Action, Placement, PreparedAction, TransactionResult } from '../../../packages/sdk/src/types';
import { boardABI, gdaABI, messageABI, poolABI, tokenABI } from './abi';
import { getEnvPublicClient, resolveClientChain } from './chains';
import { boardContext, read, resolvePlacement, streamContext, type BoardContext } from './snapshot';
import { currentSdkMarkee } from './migration';
import { assertTextLength, SDKError, wei } from './validation';
import { invalidateVerifiedDisplay } from './cached-display';
import { buildMarkeeOpenStreamOperations, CFA_V1_FORWARDER_ADDRESS, cfaV1ForwarderABI, getMarkeeAutoFunding, getMarkeeStreamAmounts, getMarkeeWithdrawableDeposit, superfluidHostABI } from './gardens/streaming';
import { CFA_FLOW_OPERATOR_ABI, buildCreateStreamAuthorizationOps } from '../superfluid/streaming';
import { quoteReward } from './reward-quote';
import { verifiedSafeStream } from './safe-stream-execution';
import { isSafeAccount } from '../tx/onChain';

const devSecret = randomBytes(32).toString('hex');
function secret() {
  const configured = process.env.MARKEE_SDK_SIGNING_SECRET;
  if (process.env.NODE_ENV === 'production' && (!configured || configured.length < 32)) throw new SDKError('NOT_CONFIGURED', 'Transaction verification is not configured.', 503);
  return configured || devSecret;
}
type Envelope = Omit<PreparedAction, 'id' | 'review'> & { token: Address | null; board: Address; issuedAt: number };
/** Optional display data; a missing getter cannot block payment preparation. */
export async function paymentRoutingForReview(c: BoardContext): Promise<PreparedAction['review']['paymentRouting']> {
  const [beneficiaryBps, terminal] = await Promise.all([
    c.r<bigint>('percentToBeneficiary').catch(() => undefined),
    c.revnetEnabled ? c.r<Address>('revNetTerminal').catch(() => undefined) : Promise.resolve(undefined),
  ]);
  if (beneficiaryBps === undefined || beneficiaryBps < 0n || beneficiaryBps > 10_000n) return undefined;
  return { beneficiary: c.beneficiary, beneficiaryBps: Number(beneficiaryBps),
    ...(c.revnetEnabled && terminal && terminal !== zeroAddress ? { revnetTerminal: terminal, revnetBps: 10_000 - Number(beneficiaryBps) } : {}) };
}
export function signEnvelope(value: Envelope): string {
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${payload}.${createHmac('sha256', secret()).update(payload).digest('base64url')}`;
}
export function verifyEnvelope(id: string): Envelope {
  if (id.length > 32_000) throw new SDKError('INVALID_PREPARATION', 'Invalid transaction preparation.');
  const [payload, signature, extra] = id.split('.');
  const expected = createHmac('sha256', secret()).update(payload || '').digest();
  const supplied = Buffer.from(signature || '', 'base64url');
  if (extra || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new SDKError('INVALID_PREPARATION', 'Transaction preparation was changed.');
  const value = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Envelope;
  // The review expiry gates submission in the SDK. A submitted wallet batch can execute much
  // later, so its signed envelope must remain usable for read-only receipt verification.
  if (!Number.isFinite(value.issuedAt) || value.issuedAt <= 0 || value.issuedAt > Date.now() + 300_000) throw new SDKError('INVALID_PREPARATION', 'Invalid transaction preparation.');
  return value;
}

const LEGACY_EXIT_ACTIONS = new Set<Action['kind']>(['stop', 'withdraw-buffer', 'settle', 'claim-refund', 'connect-refund']);
type Stream = Awaited<ReturnType<typeof streamContext>>;
function canExit(action: Action, s: Stream) {
  if (action.kind === 'stop') return s.rate > 0n;
  if (action.kind === 'withdraw-buffer') return getMarkeeWithdrawableDeposit(s.deposit, s.rate) > 0n;
  if (action.kind === 'settle') return s.pendingSettlement > 0n;
  return 'markee' in action && s.backed.toLowerCase() === action.markee.toLowerCase();
}

/** Exits target the migrated streaming board still holding the backer's stream; new activity targets its successor. */
async function routeExit(c: BoardContext, account: Address, action: Action): Promise<{ c: BoardContext; action: Action; stream?: Stream }> {
  if (c.strategy !== 'rent' || !LEGACY_EXIT_ACTIONS.has(action.kind)) return { c, action };
  const stream = await streamContext(c, account);
  if (!c.legacyBoard || canExit(action, stream)) return { c, action, stream };
  const legacy = await boardContext(c.chainId, c.legacyBoard, true, false);
  const legacyStream = await streamContext(legacy, account);
  const legacyAction = 'markee' in action && legacyStream.backed !== zeroAddress
    && (await currentSdkMarkee(c.chainId, legacyStream.backed)).toLowerCase() === action.markee.toLowerCase()
    ? { ...action, markee: legacyStream.backed } : action;
  return canExit(legacyAction, legacyStream) ? { c: legacy, action: legacyAction, stream: legacyStream } : { c, action, stream };
}

// The review's moderation warning judges the text the action publishes: a new Markee's message and name,
// an edited message with the name it keeps, or a new name alone.
export function draftModeration(action: Action, severity: ModerationSeverity, currentName: string) {
  if (!autoEnabled()) return undefined;
  if (action.kind === 'create' || action.kind === 'create-stream') return checkDraft(action.message, severity, action.name);
  if (action.kind === 'edit-message') return checkDraft(action.message, severity, currentName);
  if (action.kind === 'edit-name') return checkDraft('', severity, action.name);
  return undefined;
}

// Reads the board setting through automaticDeps, the seam the snapshot and draft checks use too.
export const approvalChecks = { requiresApproval: (board: string) => automaticDeps.requiresApproval(board), requestFor };

// On a board whose owner requires approval, a new message or an edit is prepared only for the exact
// message and name a moderator approved for this wallet, so nobody pays for text that stays hidden. This
// also covers card checkout, which prepares through here. Older SDKs show the error text before any
// wallet prompt; a read failure refuses rather than letting an unchecked message through.
export async function assertApprovedText(c: BoardContext, account: Address, action: Action): Promise<void> {
  if (action.kind !== 'create' && action.kind !== 'create-stream' && action.kind !== 'edit-message' && action.kind !== 'edit-name') return;
  if (c.chainId !== 8453) return;
  const unavailable = () => new SDKError('MODERATION_UNAVAILABLE', 'Could not check this Markee’s message approval. Try again.', 503);
  let required: boolean;
  try { required = await approvalChecks.requiresApproval(c.board); } catch { throw unavailable(); }
  if (!required) return;
  let message: string, name: string;
  if (action.kind === 'create' || action.kind === 'create-stream') {
    message = action.message; name = action.name ?? '';
  } else {
    try {
      [message, name] = await Promise.all([
        action.kind === 'edit-message' ? action.message : read<string>(c.client, action.markee, messageABI, 'message'),
        action.kind === 'edit-name' ? action.name : read<string>(c.client, action.markee, messageABI, 'name'),
      ]);
    } catch { throw unavailable(); }
  }
  let request: Awaited<ReturnType<typeof approvalChecks.requestFor>>;
  try { request = await approvalChecks.requestFor(c.board, account, message, name); } catch { throw unavailable(); }
  if (request?.state === 'approved') return;
  // `account` is not authenticated here, but the request is found only by its exact message and name,
  // which stay private to the requester and the board's moderators, so the reason goes to whoever typed them.
  if (request?.state === 'rejected') {
    throw new SDKError('APPROVAL_REJECTED', `A moderator rejected this message${request.reason ? `: “${request.reason}”` : '.'} Change it and request approval again at markee.xyz.`, 403);
  }
  if (request?.state === 'requested') throw new SDKError('APPROVAL_PENDING', 'This message is waiting for a moderator’s approval. You can buy it once it is approved.', 403);
  throw new SDKError('APPROVAL_REQUIRED', 'This Markee approves messages before they are bought. Request approval for this exact message and name at markee.xyz first.', 403);
}

export async function prepare(p: Placement, account: Address, requested: Action, severity: ModerationSeverity = 'standard', clientMarker?: string | null): Promise<PreparedAction> {
  const resolved = await resolvePlacement(p);
  if (!resolved.board) throw new SDKError('INACTIVE_COMMUNITY', 'Activate the community Markee first.', 409);
  const current = await boardContext(resolved.chainId, resolved.board, p.kind !== 'board');
  const followed = 'markee' in requested ? { ...requested, markee: await currentSdkMarkee(current.chainId, requested.markee) } : requested;
  const { c, action, stream } = await routeExit(current, account, followed);
  let gasReserveCheck: Promise<boolean> | undefined;
  // Only a Safe skips the reserve: its executor pays gas. Read on the payment chain; any error retains it.
  const needsGasReserve = () => gasReserveCheck ??= isSafeAccount(c.client, account).then(safe => !safe, () => true);
  let to = c.board;
  let data: Hex;
  let value = 0n;
  let monthlyRewardAmount = 0n;
  let streamDetails: PreparedAction['review']['streamDetails'];
  const prerequisites: PreparedAction['transaction'][] = [];
  const lines: string[] = [];
  let title: string = action.kind;
  let reward = 'This action does not issue MARKEE.';
  // The Markee's current display name, read for an edit-message review.
  let currentName = '';
  if ('markee' in action) {
    if (!await c.r<boolean>('isMarkeeOnLeaderboard', [action.markee])) throw new SDKError('UNKNOWN_MARKEE', 'This message does not belong to the board.');
    const strategy = await read<Address>(c.client, action.markee, messageABI, 'pricingStrategy');
    if (strategy.toLowerCase() !== c.board.toLowerCase()) throw new SDKError('MIGRATED_MARKEE', 'This message has moved to another strategy.', 409);
  }
  await assertApprovedText(c, account, action);
  const saleReward = c.revnetEnabled ? 'Any MARKEE issued goes to the paying wallet. The transaction receipt shows the final amount.' : 'This board does not issue MARKEE.';
  if (action.kind === 'create-stream') {
    if (c.strategy !== 'rent' || c.version !== 'streaming-1.2.0') throw new SDKError('UNSUPPORTED_ACTION', 'This board does not support atomic creation and streaming.', 422);
    assertTextLength(action.message, c.maxMessageBytes); assertTextLength(action.name, c.maxNameBytes);
    const monthly = wei(action.monthlyAmount);
    if (monthly < c.minimum) throw new SDKError('BELOW_MINIMUM', `Minimum monthly rate is ${formatEther(c.minimum)} ETH.`);
    const { ratePerSecond } = getMarkeeStreamAmounts(monthly, 0n);
    if (ratePerSecond >= 2n ** 95n) throw new SDKError('INVALID_RATE', 'Stream rate is out of range.');
    const s = await streamContext(c, account);
    if (s.rate > 0n) throw new SDKError('ACTIVE_STREAM', 'Stop your current board stream before creating and streaming to a new message.', 409);
    const [nativeBalance, allowance, rights, reserveGas] = await Promise.all([
      c.client.getBalance({ address: account }),
      read<bigint>(c.client, s.ethx, tokenABI, 'allowance', [account, c.board]),
      read<[number, bigint]>(c.client, CFA_V1_FORWARDER_ADDRESS, CFA_FLOW_OPERATOR_ABI, 'getFlowOperatorPermissions', [s.ethx, account, c.board]),
      needsGasReserve(),
    ]);
    const funding = getMarkeeAutoFunding({ ethxAvailableBalance: s.available, existingDeposit: s.deposit, nativeBalance, ratePerSecond, needsGasReserve: reserveGas });
    if (funding.insufficientEth) throw new SDKError('INSUFFICIENT_FUNDS', reserveGas ? 'Not enough ETH/ETHx to fund both stream buffers and gas.' : 'Not enough ETH/ETHx to fund both stream buffers.');
    const approvals = buildCreateStreamAuthorizationOps({ token: s.ethx, board: c.board, cfaAgreement: s.cfa, rate: ratePerSecond,
      permissions: rights[0], flowAllowance: rights[1], approvalAmount: allowance < funding.depositTopUp ? funding.depositTopUp : 0n });
    if (approvals.length) prerequisites.push({ from: account, to: s.host, chainId: c.chainId,
      data: encodeFunctionData({ abi: superfluidHostABI, functionName: 'batchCall', args: [approvals] }), value: '0x0', gas: '0x0' });
    value = funding.wrapValue;
    data = encodeFunctionData({ abi: boardABI, functionName: 'createMarkeeAndStream', args: [action.message, action.name, ratePerSecond] });
    monthlyRewardAmount = ratePerSecond * 2628000n;
    streamDetails = { effectiveMonthlyWei: monthlyRewardAmount.toString(), bufferTopUpWei: funding.depositTopUp.toString() };
    title = 'Create your Markee and start streaming';
    lines.push(`Message: ${action.message}`, `Name: ${action.name}`, `${formatEther(monthlyRewardAmount)} ETH per month`,
      `Wrap ${formatEther(value)} ETH into ETHx.`, `Add ${formatEther(funding.depositTopUp)} ETHx to the refundable board buffer.`,
      'Creation and streaming succeed together or both revert. Refund pool connection respects your Superfluid autoconnect settings.',
      ...(prerequisites.length ? ['Supported wallets combine the required approvals and purchase. Other wallets confirm each approval first; review again after each approval to continue.'] : []));
    reward = c.revnetEnabled ? 'MARKEE is earned from rent actually spent while your message holds the spot.' : 'RevNet is disabled; settlement pays native ETH instead of MARKEE.';
  } else if (action.kind === 'create') {
    assertTextLength(action.message, c.maxMessageBytes); assertTextLength(action.name, c.maxNameBytes);
    value = c.strategy === 'sale' ? wei(action.amount ?? '0', true) : 0n;
    if (c.strategy === 'sale' && value < c.minimum) throw new SDKError('BELOW_MINIMUM', `Minimum payment is ${formatEther(c.minimum)} ETH.`);
    data = encodeFunctionData({ abi: boardABI, functionName: 'createMarkee', args: [action.message, action.name] });
    title = c.strategy === 'sale' ? 'Create a new Markee message' : 'Create your rental message';
    lines.push(`Message: ${action.message}`, `Name: ${action.name}`, 'Your connected wallet owns the new message.');
    reward = c.strategy === 'sale'
      ? `The paying wallet owns the new message. The sign displays it while it leads the leaderboard. ${saleReward}`
      : 'Creation does not start a stream or issue MARKEE. Select a monthly rate after confirmation.';
  } else if (action.kind === 'fund') {
    if (c.strategy !== 'sale') throw new SDKError('WRONG_STRATEGY', 'Use a stream to back a rental message.');
    value = wei(action.amount);
    data = encodeFunctionData({ abi: boardABI, functionName: 'addFunds', args: [action.markee] });
    title = 'Fund this Markee'; lines.push('Funding keeps the current message owner.'); reward = saleReward;
  } else if (action.kind === 'edit-message' || action.kind === 'edit-name') {
    const [owner, name] = await Promise.all([
      read<Address>(c.client, action.markee, messageABI, 'owner'),
      // The kept display name is judged with the edited message. The review warning is informational
      // (published checks enforce), so a failed read only omits the name from it.
      action.kind === 'edit-message' && autoEnabled() ? read<string>(c.client, action.markee, messageABI, 'name').catch(() => '') : '',
    ]);
    currentName = name;
    if (owner.toLowerCase() !== account.toLowerCase()) throw new SDKError('NOT_OWNER', 'Only this message’s owner can edit it.', 403);
    const text = action.kind === 'edit-message' ? action.message : action.name;
    assertTextLength(text, action.kind === 'edit-message' ? c.maxMessageBytes : c.maxNameBytes);
    data = encodeFunctionData({ abi: boardABI, functionName: action.kind === 'edit-message' ? 'updateMessage' : 'updateName', args: [action.markee, text] });
    title = action.kind === 'edit-message' ? 'Update your message' : 'Update your name'; lines.push(text);
  } else {
    if (c.strategy !== 'rent') throw new SDKError('WRONG_STRATEGY', 'This action requires a rental board.');
    const s = stream ?? await streamContext(c, account);
    if (action.kind === 'stream') {
      const monthly = wei(action.monthlyAmount);
      if (monthly < c.minimum) throw new SDKError('BELOW_MINIMUM', `Minimum monthly rate is ${formatEther(c.minimum)} ETH.`);
      const { ratePerSecond } = getMarkeeStreamAmounts(monthly, 0n);
      monthlyRewardAmount = ratePerSecond * 2628000n;
      if (ratePerSecond >= 2n ** 95n) throw new SDKError('INVALID_RATE', 'Stream rate is out of range.');
      const [nativeBalance, reserveGas] = await Promise.all([c.client.getBalance({ address: account }), needsGasReserve()]);
      const funding = getMarkeeAutoFunding({ ethxAvailableBalance: s.available, existingDeposit: s.deposit, nativeBalance, ratePerSecond, needsGasReserve: reserveGas });
      streamDetails = { effectiveMonthlyWei: monthlyRewardAmount.toString(), bufferTopUpWei: funding.depositTopUp.toString() };
      if (funding.insufficientEth) throw new SDKError('INSUFFICIENT_FUNDS', reserveGas ? 'Not enough ETH/ETHx to fund both stream buffers and gas.' : 'Not enough ETH/ETHx to fund both stream buffers.');
      const [pool, allowance] = await Promise.all([c.r<Address>('poolOf', [action.markee]), read<bigint>(c.client, s.ethx, tokenABI, 'allowance', [account, c.board])]);
      const ops = buildMarkeeOpenStreamOperations({ backer: account, board: c.board, markee: action.markee,
        ethx: s.ethx, cfaAgreement: s.cfa, gdaAgreement: s.gda, pool, ratePerSecond,
        buffer: funding.depositTopUp, wrapValue: funding.wrapValue, existingMarkee: s.backed,
        existingRatePerSecond: s.rate, approvalAmount: allowance < funding.depositTopUp ? funding.depositTopUp : 0n });
      to = s.host; value = funding.wrapValue;
      data = encodeFunctionData({ abi: superfluidHostABI, functionName: 'batchCall', args: [ops] });
      title = s.rate > 0n ? 'Update your rental stream' : 'Start your rental stream';
      lines.push(`${formatEther(ratePerSecond * 2628000n)} ETH per month`, `Wrap ${formatEther(value)} ETH into ETHx.`, `Add ${formatEther(funding.depositTopUp)} ETHx to the refundable board buffer.`, 'The refund pool is connected in the same transaction.', 'Streams continue until stopped or liquidated; adding funds is not a fixed rental duration.');
      reward = c.revnetEnabled ? 'MARKEE is earned from rent actually spent while your message holds the spot. Claim it through settlement; wrapping ETH does not issue rewards.' : 'RevNet is disabled; settlement pays native ETH instead of MARKEE.';
    } else if (action.kind === 'stop') {
      if (s.rate <= 0n) throw new SDKError('NO_STREAM', 'There is no active stream to stop.');
      to = CFA_V1_FORWARDER_ADDRESS;
      data = encodeFunctionData({ abi: cfaV1ForwarderABI, functionName: 'setFlowrate', args: [s.ethx, c.board, 0n] });
      title = 'Stop your rental stream'; lines.push('Your remaining ETHx stays in your wallet. Withdraw the board buffer separately.');
    } else if (action.kind === 'wrap') {
      to = s.ethx; value = wei(action.amount);
      data = encodeFunctionData({ abi: tokenABI, functionName: 'upgradeByETHTo', args: [account] });
      title = 'Add ETHx to your wallet'; lines.push('ETHx can fund all of your active ETHx streams.');
    } else if (action.kind === 'unwrap') {
      const amount = wei(action.amount);
      if (amount > s.available) throw new SDKError('INSUFFICIENT_ETHX', 'Amount exceeds your available ETHx.');
      to = s.ethx; data = encodeFunctionData({ abi: tokenABI, functionName: 'downgradeToETH', args: [amount] });
      title = 'Withdraw ETHx as ETH'; lines.push(`Receive ${formatEther(amount)} ETH.`, 'Withdrawing reduces the runway of every active ETHx stream.');
    } else if (action.kind === 'withdraw-buffer') {
      const amount = getMarkeeWithdrawableDeposit(s.deposit, s.rate);
      if (amount <= 0n) throw new SDKError('NO_WITHDRAWABLE_BUFFER', 'No excess board buffer is available.');
      data = encodeFunctionData({ abi: boardABI, functionName: 'withdrawDeposit' });
      title = 'Recover your board buffer'; lines.push(`Return approximately ${formatEther(amount)} ETHx to your wallet.`);
    } else if (action.kind === 'settle') {
      if (s.pendingSettlement <= 0n) throw new SDKError('NOTHING_TO_SETTLE', 'No rent is ready to settle yet.');
      data = encodeFunctionData({ abi: boardABI, functionName: 'settle', args: [[account]] });
      title = c.revnetEnabled ? 'Claim your MARKEE rewards' : 'Settle your rent';
      lines.push(`${formatEther(s.pendingSettlement)} ETH of accrued rent before fees.`);
      reward = c.revnetEnabled ? 'The contract delivers MARKEE to your wallet. If the RevNet payment is deferred, your claim stays available.' : 'RevNet is disabled; the contract pays native ETH to your wallet.';
    } else if (action.kind === 'claim-refund' || action.kind === 'connect-refund') {
      const pool = await c.r<Address>('poolOf', [action.markee]);
      if (pool === zeroAddress) throw new SDKError('NO_POOL', 'No refund pool exists for this message.');
      if (action.kind === 'claim-refund') {
        to = pool; data = encodeFunctionData({ abi: poolABI, functionName: 'claimAll', args: [account] }); title = 'Collect your accrued pool refund';
      } else {
        to = s.host;
        const call = encodeFunctionData({ abi: gdaABI, functionName: 'connectPool', args: [pool, '0x'] });
        data = encodeFunctionData({ abi: superfluidHostABI, functionName: 'batchCall', args: [[{ operationType: 201, target: s.gda, data: encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], [call, '0x']) }]] });
        title = 'Connect your refund pool';
      }
    } else if (action.kind === 'claim-top') {
      data = encodeFunctionData({ abi: boardABI, functionName: 'claimTop', args: [action.markee] }); title = 'Refresh the leading Markee';
    } else throw new SDKError('INVALID_ACTION', 'Unsupported action.');
  }
  // eth_estimateGas executes the exact call from the user, catching ownership, minimum,
  // buffer and leaderboard races before the wallet prompts. No backend key signs it.
  // Reject an unaffordable value before RPC estimation can turn it into a generic provider error.
  const balance = await c.client.getBalance({ address: account });
  if (balance < value) throw new SDKError('INSUFFICIENT_FUNDS', 'Not enough ETH for this payment. Lower the amount or add ETH to your wallet.');
  // Simulate dependent approvals and the purchase in the same state, without signing or
  // overriding allowances. Estimating only the final call would revert before approvals exist.
  let estimated: bigint;
  let prerequisiteGas = 0n;
  if (prerequisites.length) {
    let simulation;
    try { simulation = await c.client.simulateCalls({ account, calls: [...prerequisites.map(tx => ({ to: tx.to, data: tx.data, value: 0n })), { to, data, value }] }); }
    catch { throw new SDKError('SIMULATION_UNAVAILABLE', 'Unable to simulate creation and its approvals. Try again before submitting.', 503); }
    if (simulation.results.length !== prerequisites.length + 1) throw new SDKError('SIMULATION_UNAVAILABLE', 'Incomplete transaction simulation.', 503);
    for (const result of simulation.results) if (result.status === 'failure') throw new SDKError('SIMULATION_FAILED', 'Creation or an approval would revert. Check your balance and board state.', 409);
    prerequisites.forEach((tx, i) => { const gas = (simulation.results[i].gasUsed * 125n + 99n) / 100n; tx.gas = toHex(gas); prerequisiteGas += gas; });
    estimated = simulation.results[prerequisites.length].gasUsed;
  } else estimated = await c.client.estimateGas({ account, to, data, value });
  const gasPrice = await c.client.getGasPrice();
  const gas = (estimated * 125n + 99n) / 100n;
  const cost = (gas + prerequisiteGas) * gasPrice;
  if (balance < value + cost && await needsGasReserve()) {
    const payment = value > 0n ? ` The transaction also sends ${formatEther(value)} ETH.` : '';
    throw new SDKError('INSUFFICIENT_GAS',
      `You have ${formatEther(balance)} native ETH. Estimated gas is ${formatEther(cost)} ETH.${payment} You need ${formatEther(value + cost - balance)} more ETH.`);
  }
  let estimatedTokens: string | undefined;
  if (c.revnetEnabled && ((c.strategy === 'sale' && (action.kind === 'create' || action.kind === 'fund')) || action.kind === 'stream' || action.kind === 'create-stream')) {
    // A quote is informative only. RPC/provider outages must not block a valid payment.
    try { estimatedTokens = (await quoteReward(c, action.kind === 'stream' || action.kind === 'create-stream' ? monthlyRewardAmount : value, account))?.toString(); }
    catch { /* The review retains its qualitative reward description. */ }
  }
  const transaction = { from: account, to, data, chainId: c.chainId, value: toHex(value), gas: toHex(gas) };
  const expiresAt = Date.now() + 5 * 60_000;
  const plan = prerequisites.length ? { prerequisites } : {};
  const id = signEnvelope({ ...plan, transaction, placement: p, action: requested, expiresAt, token: c.token, board: c.board, issuedAt: Date.now() });
  lines.push(`Native ETH sent: ${formatEther(value)} ETH`, `Network: ${resolveClientChain(c.chainId).name}`, `Recipient: ${to}`);
  if (c.strategy === 'rent' && clientMarker === 'markee-sdk@0.1.0-beta.17' && (action.kind === 'create' || action.kind === 'stream')) {
    const gasSummary = `You have ${formatEther(balance)} native ETH. Estimated gas for this step is ${formatEther(cost)} ETH.`;
    if (action.kind === 'create') {
      title = 'Step 1 of 2 — Create your message';
      // Beta.17 renders reward in its creation callout and hides review.lines for a zero-value create.
      reward = `After your message is created, click Review Payment again and confirm in your wallet to start your monthly bid. ${gasSummary}`;
    } else {
      lines.push(gasSummary);
    }
  }
  // Routing is display-only and optional. The signed payment is unchanged.
  let paymentRouting: PreparedAction['review']['paymentRouting'];
  if (action.kind === 'stream' || action.kind === 'create-stream' || action.kind === 'fund' || action.kind === 'create' && value > 0n) {
    paymentRouting = await paymentRoutingForReview(c);
  }
  const moderation = draftModeration(action, severity, currentName);
  return { ...plan, id, expiresAt, placement: p, action: requested, transaction, review: { ...(moderation ? { moderation } : {}), title, lines, estimatedGasCost: cost.toString(), reward, ...(estimatedTokens !== undefined ? { estimatedTokens } : {}), ...(paymentRouting ? { paymentRouting } : {}), ...(streamDetails ? { streamDetails } : {}) } };
}

type CallTrace = { type?: string; from?: string; to?: string; input?: string; value?: string; error?: string; calls?: CallTrace[] };
export function batchTraceMatches(tx: PreparedAction['transaction'], trace: CallTrace | null | undefined, allowReverted = false): boolean {
  let remaining = 4096;
  const matches = (call: CallTrace): boolean => {
    if (--remaining < 0 || (call.error && !allowReverted)) return false;
    if (call.type === 'CALL' && call.from?.toLowerCase() === tx.from.toLowerCase()
      && call.to?.toLowerCase() === tx.to.toLowerCase() && call.input?.toLowerCase() === tx.data.toLowerCase()) {
      try { if (BigInt(call.value ?? '0x0') === BigInt(tx.value)) return true; } catch { /* Invalid trace value. */ }
    }
    return Array.isArray(call.calls) && call.calls.some(matches);
  };
  return !!trace && matches(trace);
}

export async function verifyTransaction(id: string, hash: Hex, mode: 'direct' | 'batch' = 'direct', step?: number): Promise<TransactionResult> {
  const prepared = verifyEnvelope(id);
  if (step !== undefined && (mode !== 'direct' || !Number.isInteger(step) || step < 0 || !prepared.prerequisites?.[step])) throw new SDKError('INVALID_STEP', 'Invalid approval step.');
  const tx = step === undefined ? prepared.transaction : prepared.prerequisites![step];
  const client = getEnvPublicClient(tx.chainId);
  const explorerUrl = `${resolveClientChain(tx.chainId).blockExplorers!.default.url}/tx/${hash}`;
  const pending: TransactionResult = { status: 'pending', hash, explorerUrl };
  let actual;
  try { actual = await client.getTransaction({ hash }); }
  catch (error) { if ((error as Error).name === 'TransactionNotFoundError') return pending; throw error; }
  // A batch's outer transaction is sent by a wallet or bundler; its trace checks the reviewed call below.
  if (mode === 'direct' && (actual.from.toLowerCase() !== tx.from.toLowerCase() || actual.to?.toLowerCase() !== tx.to.toLowerCase() || actual.input.toLowerCase() !== tx.data.toLowerCase() || actual.value !== BigInt(tx.value))) throw new SDKError('TRANSACTION_MISMATCH', 'This transaction does not match the reviewed action.', 409);
  let receipt;
  try { receipt = await client.getTransactionReceipt({ hash }); }
  catch (error) { if ((error as Error).name === 'TransactionReceiptNotFoundError') return pending; throw error; }
  if ((await client.getBlockNumber({ cacheTime: 0 })) - receipt.blockNumber < 1n) return pending;
  if (mode === 'batch') {
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    if (block.timestamp < BigInt(Math.floor(prepared.issuedAt / 1000))) throw new SDKError('TRANSACTION_MISMATCH', 'This wallet batch predates the reviewed action.', 409);
  }
  const result: TransactionResult = { status: receipt.status === 'success' ? 'confirmed' : 'reverted', hash, explorerUrl };
  if (mode === 'batch') {
    if (result.status === 'confirmed' && prepared.action.kind === 'create-stream') {
      const createdMarkee = verifiedSafeStream(tx, actual, receipt.logs);
      if (createdMarkee) {
        await invalidateVerifiedDisplay(tx.chainId, hash);
        return { ...result, createdMarkee };
      }
    }
    let trace: CallTrace;
    try {
      trace = await (client.request as unknown as (args: { method: string; params: unknown[] }) => Promise<CallTrace>)({ method: 'debug_traceTransaction', params: [hash, { tracer: 'callTracer' }] });
    } catch { throw new SDKError('BATCH_VERIFICATION_UNAVAILABLE', 'Unable to verify this wallet batch yet. Check its status later; do not send another payment.', 503); }
    const executed = batchTraceMatches(tx, trace);
    if (!executed && !batchTraceMatches(tx, trace, true)) throw new SDKError('TRANSACTION_MISMATCH', 'This wallet batch did not execute the reviewed action.', 409);
    // A smart wallet can catch a failed inner call, leaving the outer receipt successful.
    if (!executed) result.status = 'reverted';
  }
  if (step !== undefined) return { ...result, stage: 'prerequisite' };
  if (result.status === 'reverted') return result;
  if (mode === 'batch') {
    // A bundler transaction can include unrelated user operations. Its aggregate logs cannot
    // safely attribute token rewards or a created message to this one reviewed call.
    await invalidateVerifiedDisplay(tx.chainId, hash);
    return result;
  }
  let tokens = 0n;
  let settled = false;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() === prepared.board.toLowerCase()) {
      try {
        const event = decodeEventLog({ abi: boardABI, ...log });
        if (event.eventName === 'MarkeeCreated' && event.args.owner.toLowerCase() === tx.from.toLowerCase()) result.createdMarkee = event.args.markeeAddress;
        if (event.eventName === 'Settled' && event.args.backer.toLowerCase() === tx.from.toLowerCase()) settled = true;
      } catch { /* Other board events are irrelevant to this result. */ }
    }
    if (prepared.token && log.address.toLowerCase() === prepared.token.toLowerCase()) {
      try {
        const event = decodeEventLog({ abi: tokenABI, ...log });
        if (event.eventName === 'Transfer' && event.args.to.toLowerCase() === tx.from.toLowerCase()) tokens += event.args.value;
      } catch { /* Ignore non-Transfer token events. */ }
    }
  }
  if (prepared.token) result.tokensReceived = tokens.toString();
  if (prepared.action.kind === 'settle') result.settlement = settled ? 'paid' : 'deferred';
  await invalidateVerifiedDisplay(tx.chainId, hash);
  return result;
}

const safeExecutionSuccess = parseAbiItem('event ExecutionSuccess(bytes32 indexed txHash,uint256 payment)');

export async function findSafeExecution(id: string, before?: number) {
  const prepared = verifyEnvelope(id);
  if (prepared.transaction.chainId !== 8453) throw new SDKError('INVALID_PREPARATION', 'Safe recovery is available on Base.');
  const client = getEnvPublicClient(8453);
  const latest = await client.getBlock();
  const age = latest.timestamp - BigInt(Math.floor(prepared.issuedAt / 1000));
  // Base uses two-second block intervals. Include a margin around the review boundary.
  const lookback = (age > 0n ? age / 2n : 0n) + 16n;
  const floor = latest.number > lookback ? latest.number - lookback : 0n;
  const to = before === undefined || BigInt(before) > latest.number ? latest.number : BigInt(before);
  const recentFrom = latest.number - floor > 499n ? latest.number - 499n : floor;
  const older = before !== undefined && to < recentFrom && to >= floor;
  const from = older && to - floor > 499n ? to - 499n : floor;
  const filter = { address: prepared.transaction.from, event: safeExecutionSuccess };
  const [recent, history] = await Promise.all([
    client.getLogs({ ...filter, fromBlock: recentFrom, toBlock: latest.number }),
    older ? client.getLogs({ ...filter, fromBlock: from, toBlock: to }) : [],
  ]);
  const logs = [...history, ...recent];
  const hashes = new Set(logs.slice().reverse().flatMap(log => log.transactionHash ? [log.transactionHash] : []));
  for (const hash of hashes) {
    try {
      const result = await verifyTransaction(id, hash, 'batch');
      if (result.status !== 'reverted') return { result };
    } catch (error) {
      if (!(error instanceof SDKError) || (error.code !== 'TRANSACTION_MISMATCH' && error.code !== 'BATCH_VERIFICATION_UNAVAILABLE')) throw error;
    }
  }
  const next = older ? from : recentFrom;
  return { result: null, ...(next > floor ? { before: Number(next - 1n) } : {}) };
}
