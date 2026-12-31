import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeAbiParameters, decodeFunctionData, parseAbi, zeroAddress } from 'viem';
import { getEnvPublicClient } from '../lib/sdk/chains';
import { migrationDeps, clearMigrationMemoryForTests } from '../lib/sdk/migration';
import { approvalChecks, prepare, verifyEnvelope, verifyTransaction } from '../lib/sdk/transactions';
import { boardABI } from '../lib/sdk/abi';
import { superfluidHostABI } from '../lib/sdk/gardens/streaming';
import { parseAction } from '../lib/sdk/validation';

const account = '0x1111111111111111111111111111111111111111' as const;
const board = '0x2222222222222222222222222222222222222222' as const;
const host = '0x3333333333333333333333333333333333333333' as const;
const ethx = '0x46fd5cfB4c12D87acD3a13e92BAa53240C661D93' as const;
const placement = { kind: 'board', chainId: 8453, address: board } as const;
const action = { kind: 'create-stream', message: 'Atomic rental', name: 'Test', monthlyAmount: '1000000000000000' } as const;

test('combined creation binds one Superfluid authorization and the purchase, simulates them in order, and preserves existing rights', async t => {
  const client = getEnvPublicClient(8453);
  clearMigrationMemoryForTests();
  t.mock.method(migrationDeps, 'boardSuccessor', async () => null);
  t.mock.method(approvalChecks, 'requiresApproval', async () => false);
  process.env.MARKEE_SDK_FACTORIES_8453 = host;
  t.after(() => { delete process.env.MARKEE_SDK_FACTORIES_8453; clearMigrationMemoryForTests(); });
  let version = 'streaming-1.2.0', permissions = 2, flowAllowance = 0n, allowance = 0n, active = false, simulationFails = false;
  let balance = 10n ** 18n;
  let ethxBalance = 10n ** 17n;
  let accountCode: `0x${string}` | undefined;
  let safeThreshold: bigint | undefined = 1n;
  t.mock.method(client, 'getBlockNumber', async () => 10n);
  t.mock.method(client, 'getBalance', async () => balance);
  t.mock.method(client, 'getCode', async () => accountCode);
  t.mock.method(client, 'getGasPrice', async () => 1n);
  t.mock.method(client, 'estimateGas', async () => 300000n);
  t.mock.method(client, 'readContract', async ({ functionName, address }: { functionName: string; address: string }) => {
    if (functionName === 'getThreshold') {
      if (address !== account || !accountCode || accountCode === '0x' || accountCode.startsWith('0xef0100')) throw Error('no getThreshold');
      if (safeThreshold === undefined) throw Error('not a Safe');
      return safeThreshold;
    }
    const reads: Record<string, unknown> = { VERSION: version, factory: host, isFactoryLeaderboard: true, leaderboardName: 'Rental', minimumMonthlyRate: 1n,
      maxMessageLength: 160n, maxNameLength: 32n, revNetEnabled: false, markeeCount: 0n, getTopMarkees: [[], []], beneficiaryAddress: host, topMarkee: zeroAddress,
      ETHX: ethx, HOST: host, getAgreementClass: host, getFlow: [0n, active ? 1n : 0n, 0n, 0n], backerDeposit: 0n, backerMarkee: zeroAddress, pendingSettlement: 0n,
      getNetFlow: 0n, realtimeBalanceOfNow: [ethxBalance, 0n, 0n, 0n], allowance, getFlowOperatorPermissions: [permissions, flowAllowance], percentToBeneficiary: 6200n };
    if (!(functionName in reads)) throw Error(`unexpected ${functionName}`);
    return reads[functionName];
  });
  let simulated: { calls: { to: string; data: `0x${string}`; value: bigint }[] } | undefined;
  t.mock.method(client, 'simulateCalls', async (args: typeof simulated) => {
    simulated = args;
    return { results: args!.calls.map(() => ({ status: simulationFails ? 'failure' : 'success', gasUsed: 100000n })) };
  });
  assert.deepEqual(parseAction(action), action);
  const prepared = await prepare(placement, account, action);
  assert.equal(prepared.prerequisites?.length, 1);
  assert.equal(simulated?.calls.length, 2);
  const auth = decodeFunctionData({ abi: superfluidHostABI, data: prepared.prerequisites![0].data });
  assert.equal(auth.functionName, 'batchCall');
  if (auth.functionName !== 'batchCall') throw Error('unexpected call');
  const ops = auth.args![0];
  assert.deepEqual(ops.map(op => op.operationType), [201, 1]);
  const [permission] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], ops[0].data);
  const decoded = decodeFunctionData({ abi: parseAbi(['function updateFlowOperatorPermissions(address,address,uint8,int96,bytes) returns (bytes)']), data: permission });
  assert.equal(decoded.args![2], 3, 'keep UPDATE and add CREATE, never silently revoke rights');
  const purchase = decodeFunctionData({ abi: boardABI, data: prepared.transaction.data });
  assert.equal(purchase.functionName, 'createMarkeeAndStream');
  assert.equal(verifyEnvelope(prepared.id).prerequisites?.[0].data, prepared.prerequisites![0].data);
  // A prerequisite can never be verified as a purchase, nor can arbitrary step indices select calldata.
  const hash = `0x${'a'.repeat(64)}` as const;
  t.mock.method(client, 'getTransaction', async () => ({ from: account, to: host, input: prepared.prerequisites![0].data, value: 0n }));
  t.mock.method(client, 'getTransactionReceipt', async () => ({ status: 'success', blockNumber: 8n, logs: [] }));
  assert.equal((await verifyTransaction(prepared.id, hash, 'direct', 0)).stage, 'prerequisite');
  await assert.rejects(verifyTransaction(prepared.id, hash), { code: 'TRANSACTION_MISMATCH' });
  for (const step of [-1, 1, 0.5, NaN]) await assert.rejects(verifyTransaction(prepared.id, hash, 'direct', step), { code: 'INVALID_STEP' });
  await assert.rejects(verifyTransaction(prepared.id, hash, 'batch', 0), { code: 'INVALID_STEP' });
  simulationFails = true;
  await assert.rejects(prepare(placement, account, action), { code: 'SIMULATION_FAILED' });
  simulationFails = false; permissions = 7; flowAllowance = 10n ** 15n; allowance = 10n ** 18n;
  assert.equal((await prepare(placement, account, action)).prerequisites, undefined);
  active = true;
  await assert.rejects(prepare(placement, account, action), { code: 'ACTIVE_STREAM' });
  active = false; version = 'streaming-1.1.0';
  await assert.rejects(prepare(placement, account, action), { code: 'UNSUPPORTED_ACTION' });
  const legacy = await prepare(placement, account, { kind: 'create', message: 'Old create', name: '' });
  assert.equal(decodeFunctionData({ abi: boardABI, data: legacy.transaction.data }).functionName, 'createMarkee');
  assert.equal(legacy.transaction.value, '0x0');

  const legacyCreate = { kind: 'create', message: 'Old create', name: '' } as const;
  const beta17 = await prepare(placement, account, legacyCreate, 'standard', 'markee-sdk@0.1.0-beta.17');
  assert.equal(legacy.review.title, 'Create your rental message');
  assert.equal(beta17.review.title, 'Step 1 of 2 — Create your message');
  assert.match(beta17.review.reward, /After your message is created, click Review Payment again/);
  assert.match(beta17.review.reward, /You have 1 native ETH\. Estimated gas for this step is 0\.000000000000375 ETH\./);
  assert.deepEqual(beta17.transaction, legacy.transaction);
  balance = 0n;
  accountCode = '0x';
  await assert.rejects(prepare(placement, account, legacyCreate), {
    code: 'INSUFFICIENT_GAS',
    message: 'You have 0 native ETH. Estimated gas is 0.000000000000375 ETH. You need 0.000000000000375 more ETH.',
  });
  balance = 200000n;
  await assert.rejects(prepare(placement, account, { kind: 'wrap', amount: '100000' }), {
    code: 'INSUFFICIENT_GAS',
    message: 'You have 0.0000000000002 native ETH. Estimated gas is 0.000000000000375 ETH. The transaction also sends 0.0000000000001 ETH. You need 0.000000000000275 more ETH.',
  });
  balance = 0n;
  accountCode = '0x6000';
  assert.equal((await prepare(placement, account, legacyCreate)).transaction.value, '0x0');
  // Smart accounts that are not Safes, and EIP-7702 delegated EOAs, pay their own gas.
  safeThreshold = undefined;
  await assert.rejects(prepare(placement, account, legacyCreate), { code: 'INSUFFICIENT_GAS' });
  safeThreshold = 1n;
  accountCode = `0xef0100${host.slice(2)}`;
  await assert.rejects(prepare(placement, account, legacyCreate), { code: 'INSUFFICIENT_GAS' });
  accountCode = '0x6000';
  await assert.rejects(prepare(placement, account, { kind: 'wrap', amount: '1' }), { code: 'INSUFFICIENT_FUNDS' });

  version = 'streaming-1.2.0';
  assert.equal((await prepare(placement, account, action)).transaction.value, '0x0');
  ethxBalance = 0n;
  await assert.rejects(prepare(placement, account, action), { code: 'INSUFFICIENT_FUNDS', message: 'Not enough ETH/ETHx to fund both stream buffers.' });
  balance = 20_000_000_000_000n;
  assert.equal(BigInt((await prepare(placement, account, action)).transaction.value), balance);
});
