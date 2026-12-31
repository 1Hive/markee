import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createPublicClient, createWalletClient, encodeFunctionData, http, keccak256, parseAbi, parseEther, toHex, type Address, type Hex } from 'viem';
import { base } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/sdk/v1/[...path]/route';
import { MarkeeClient } from '../../packages/sdk/src/client';
import type { EIP1193Provider, Placement } from '../../packages/sdk/src/types';
import { boardContext, walletState } from '../lib/sdk/snapshot';
import { boardPolicyDeps } from '../lib/moderation/board-policy';
import { approvalChecks } from '../lib/sdk/transactions';

const url = process.env.MARKEE_SDK_FORK_RPC;
test('Base fork: new SDK batches creation, plain EOAs use two transactions, published clients retain old flow', { skip: !url, timeout: 300_000 }, async t => {
  t.mock.method(boardPolicyDeps, 'get', async () => null);
  // These boards don't require approval; the suite has no KV to read that from.
  t.mock.method(approvalChecks, 'requiresApproval', async () => false);
  const priorAuto = process.env.FLAG_AUTO_MODERATION;
  process.env.FLAG_AUTO_MODERATION = 'false';
  t.after(() => { if (priorAuto === undefined) delete process.env.FLAG_AUTO_MODERATION; else process.env.FLAG_AUTO_MODERATION = priorAuto; });
  assert.match(url!, /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/);
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: window.localStorage });
  t.after(() => previousStorage ? Object.defineProperty(globalThis, 'localStorage', previousStorage) : Reflect.deleteProperty(globalThis, 'localStorage'));
  t.after(() => previousWindow ? Object.defineProperty(globalThis, 'window', previousWindow) : Reflect.deleteProperty(globalThis, 'window'));
  process.env.MARKEE_RPC_8453 = url!;
  const publicClient = createPublicClient({ chain: base, transport: http(url!) });
  const rpc = async (method: string, params: unknown[] = []) => {
    const response = await fetch(url!, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const body = await response.json(); assert.equal(body.error, undefined, JSON.stringify(body.error)); return body.result;
  };
  assert.match(await rpc('web3_clientVersion'), /anvil/i);
  const board = '0x76E71a2659e814f164a05f8FBd9F9c577A7401ac' as Address;
  const beacon = '0x1359f5AaC7c9f939f5b418815Aa1cfbE66f86F1b' as Address;
  const admin = '0xAf4401E765dFf079aB6021BBb8d46E53E27613DB' as Address;
  const implementation = '0x1C4Eaf6615A984b63Dd1e7A3dB583A08D20024fA' as Address;
  const beaconABI = parseAbi(['function scheduleUpgrade(address)', 'function executeUpgrade()']);
  const placement: Placement = { kind: 'board', chainId: 8453, address: board };
  await rpc('anvil_impersonateAccount', [admin]); await rpc('anvil_setBalance', [admin, toHex(parseEther('10'))]);
  const sendAdmin = async (functionName: 'scheduleUpgrade' | 'executeUpgrade') => {
    const hash = await rpc('eth_sendTransaction', [{ from: admin, to: beacon, data: encodeFunctionData({ abi: beaconABI, functionName, ...(functionName === 'scheduleUpgrade' ? { args: [implementation] } : {}) } as never), gas: '0x1e8480' }]);
    assert.equal((await publicClient.waitForTransactionReceipt({ hash })).status, 'success');
  };
  // The pinned block ages, and batch verification refuses a block older than the preparation it settles,
  // so the fork's clock is first caught up with the wall clock.
  const behind = Math.max(0, Math.floor(Date.now() / 1000) - Number((await publicClient.getBlock()).timestamp));
  await sendAdmin('scheduleUpgrade'); await rpc('evm_increaseTime', [172801 + behind]); await rpc('evm_mine'); await sendAdmin('executeUpgrade');
  assert.equal((await boardContext(8453, board)).version, 'streaming-1.2.0');
  // The pinned fork block falls further behind wall-clock time every day. Batch verification rejects a
  // receipt whose block predates the review's issuedAt (Date.now()), so bring the chain up to now.
  const now = Math.floor(Date.now() / 1000);
  if ((await publicClient.getBlock()).timestamp < BigInt(now)) { await rpc('evm_setNextBlockTimestamp', [now]); await rpc('evm_mine'); }
  const apiFetch: typeof fetch = async (input, init) => {
    const request = new NextRequest(new Request(String(input), init));
    const path = new URL(String(input)).pathname.split('/api/sdk/v1/')[1].split('/');
    const context = { params: Promise.resolve({ path }) };
    return request.method === 'GET' ? GET(request, context) : POST(request, context);
  };
  const CandidateClient: typeof MarkeeClient = process.env.MARKEE_NEW_SDK_MODULE
    ? (await import(pathToFileURL(process.env.MARKEE_NEW_SDK_MODULE).href)).MarkeeClient : MarkeeClient;
  for (const atomic of [false, true]) {
    const eoa = privateKeyToAccount(keccak256(toHex(`SDK fork new path ${atomic}`)));
    const wallet = createWalletClient({ account: eoa, chain: base, transport: http(url!) });
    const account = atomic ? '0x000000000000000000000000000000000000ba7c' as Address : eoa.address;
    await rpc('anvil_setBalance', [account, toHex(parseEther('10'))]); await rpc('anvil_setBalance', [eoa.address, toHex(parseEther('10'))]);
    const fixture = JSON.parse(await readFile(new URL('./fixtures/sdk-batch-wallet.json', import.meta.url), 'utf8'));
    if (atomic) await rpc('anvil_setCode', [account, fixture.runtime]);
    let submissions = 0, batchHash: Hex | undefined;
    const provider: EIP1193Provider = { request: async ({ method, params }) => {
      if (method === 'eth_accounts') return [account];
      if (method === 'eth_chainId') return '0x2105';
      if (method === 'wallet_getCapabilities') return { '0x2105': { atomic: { status: atomic ? 'supported' : 'unsupported' } } };
      if (method === 'wallet_sendCalls') {
        submissions++;
        const calls = (params as [{ calls: { to: Address; data: Hex; value: Hex }[] }])[0].calls.map(call => ({ ...call, value: BigInt(call.value) }));
        batchHash = await wallet.sendTransaction({ to: account, data: encodeFunctionData({ abi: fixture.abi, functionName: 'execute', args: [calls] }), gas: 4000000n });
        assert.equal((await publicClient.waitForTransactionReceipt({ hash: batchHash })).status, 'success');
        await rpc('evm_mine'); return { id: '0x1234' };
      }
      if (method === 'wallet_getCallsStatus') return { id: '0x1234', chainId: '0x2105', status: 200, atomic: true, receipts: [{ transactionHash: batchHash, status: '0x1' }] };
      if (method === 'eth_sendTransaction') {
        submissions++;
        const tx = (params as [{ to: Address; data: Hex; value: Hex; gas: Hex }])[0];
        const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value), gas: BigInt(tx.gas) });
        assert.equal((await publicClient.waitForTransactionReceipt({ hash })).status, 'success');
        await rpc('evm_mine'); return hash;
      }
      throw Error(`unexpected wallet method ${method}`);
    } };
    const events: { type: string }[] = [];
    const sdk = new CandidateClient({ apiUrl: 'http://localhost/api/sdk/v1', fetch: apiFetch, wallet: { getProvider: async () => provider }, onEvent: event => events.push(event) });
    const snapshot = await sdk.snapshot(placement, account);
    assert.equal(snapshot.features?.createAndStream, true);
    const action = { kind: 'create-stream', message: `SDK atomic ${atomic}`, name: 'Fork', monthlyAmount: parseEther('0.001').toString() } as const;
    let review = await sdk.prepare(placement, action);
    assert.equal(review.prerequisites?.length, 1);
    const approvalOrPurchase = await sdk.verifyOperation(await sdk.submit(review));
    assert.equal(approvalOrPurchase?.status, 'confirmed');
    if (!atomic) {
      assert.equal(approvalOrPurchase?.stage, 'prerequisite'); assert.equal(events.some(event => event.type === 'confirmed'), false);
      review = await sdk.prepare(placement, action); assert.equal(review.prerequisites, undefined);
      assert.equal((await sdk.verifyOperation(await sdk.submit(review)))?.status, 'confirmed');
    }
    assert.equal(submissions, atomic ? 1 : 2);
    const state = await walletState(await boardContext(8453, board), account);
    assert.ok(BigInt(state.flowRate) > 0n); assert.equal(state.poolConnected, true);
    assert.equal(events.filter(event => event.type === 'confirmed').length, 1);
    console.log(`New SDK: ${atomic ? 'atomic wallet: 1 transaction' : 'plain EOA: 2 transactions'}, stream and refund pool verified`);
  }
  // Optional published-artifact matrix. Downloads are supplied externally, never substituted with source.
  const artifactRoot = process.env.MARKEE_PUBLISHED_SDK_DIR;
  if (!artifactRoot) { console.log('Published SDK matrix not supplied; set MARKEE_PUBLISHED_SDK_DIR to extracted npm packages.'); return; }
  // CI supplies the AGENTS.md baseline, the versions pinned by controlled integrations, and latest.
  const versions = process.env.MARKEE_PUBLISHED_SDK_VERSIONS?.split(',').map(v => v.trim()).filter(Boolean) ?? ['0.1.0-alpha.22', '0.1.0-beta.18'];
  for (const version of versions) {
    storage.clear(); // Each published integration has its own browser storage.
    const PublishedClient: typeof MarkeeClient = (await import(pathToFileURL(`${artifactRoot}/${version}/package/dist/index.js`).href)).MarkeeClient;
    const eoa = privateKeyToAccount(keccak256(toHex(`SDK published fork ${version}`)));
    await rpc('anvil_setBalance', [eoa.address, toHex(parseEther('10'))]);
    const wallet = createWalletClient({ account: eoa, chain: base, transport: http(url!) });
    let sends = 0;
    const provider = { request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      if (method === 'eth_accounts') return [eoa.address];
      if (method === 'eth_chainId') return '0x2105';
      if (method === 'eth_sendTransaction') {
        sends++; const tx = params![0] as { to: Address; data: Hex; value: Hex; gas: Hex };
        const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value), gas: BigInt(tx.gas) });
        assert.equal((await publicClient.waitForTransactionReceipt({ hash })).status, 'success'); await rpc('evm_mine'); return hash;
      }
      throw { code: 4200 };
    } };
    const events: { type: string }[] = [];
    const sdk = new PublishedClient({ apiUrl: 'http://localhost/api/sdk/v1', fetch: apiFetch, wallet: { getProvider: async () => provider }, onEvent: (event: { type: string }) => events.push(event) });
    const rent = await sdk.snapshot(placement, eoa.address); assert.equal(rent.strategy, 'rent');
    const sale: Placement = { kind: 'board', chainId: 8453, address: '0x2768BC6e90266248BD8bCF5401C36D8049CdF671' };
    assert.equal((await sdk.snapshot(sale, eoa.address)).strategy, 'sale');
    const review = await sdk.prepare(placement, { kind: 'create', message: `Published ${version}`, name: 'Legacy' });
    await assert.rejects(sdk.send({ ...review, expiresAt: Date.now() - 1 }), /expired/i);
    const hash = await sdk.send(review);
    const resumed = new PublishedClient({ apiUrl: 'http://localhost/api/sdk/v1', fetch: apiFetch, wallet: { getProvider: async () => provider }, onEvent: (event: { type: string }) => events.push(event) });
    assert.equal(resumed.pending(placement, eoa.address)?.hash, hash);
    const created = await resumed.verify(resumed.pending(placement, eoa.address)!);
    assert.equal(created.status, 'confirmed'); assert.ok(created.createdMarkee);
    const hasStepTwo = async (): Promise<boolean> => (await resumed.snapshot(placement, eoa.address)).warnings.some(w => w.startsWith('Step 2 of 2'));
    assert.equal(await hasStepTwo(), version === '0.1.0-beta.17', 'only beta.17 needs the post-creation instruction');
    const streamReview = await resumed.prepare(placement, { kind: 'stream', markee: created.createdMarkee, monthlyAmount: parseEther('0.001').toString() });
    assert.equal((await resumed.verify({ preparation: streamReview, hash: await resumed.send(streamReview) })).status, 'confirmed');
    assert.equal(await hasStepTwo(), false, 'starting the stream clears the instruction');
    const state = await walletState(await boardContext(8453, board), eoa.address);
    assert.equal(state.poolConnected, true); assert.ok(BigInt(state.flowRate) > 0n); assert.equal(sends, 2);
    console.log(`Published ${version}: sale/rent snapshots, expiry, verified creation, explicit stream, confirmed events: PASS`);
  }
});
