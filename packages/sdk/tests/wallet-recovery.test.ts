import assert from 'node:assert/strict';
import test from 'node:test';
import { MarkeeClient } from '../src/client';
import type { Address, EIP1193Provider, PreparedAction } from '../src/types';

const account = '0x1111111111111111111111111111111111111111' as Address;
const board = '0x2222222222222222222222222222222222222222' as Address;
const hash = `0x${'a'.repeat(64)}` as const;
const apiUrl = 'https://www.markee.xyz/api/sdk/v1';
const prep = (): PreparedAction => ({ id: 'signed-review', expiresAt: Date.now() + 100_000,
  placement: { kind: 'board', chainId: 8453, address: board }, action: { kind: 'fund', markee: board, amount: '1' },
  transaction: { from: account, to: board, chainId: 8453, data: '0x1234', value: '0x1', gas: '0x10000' },
  review: { title: 'Fund', lines: [], estimatedGasCost: '1', reward: '' } });

function browser(t: test.TestContext) {
  const values = new Map<string, string>();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } } });
  t.after(() => prior ? Object.defineProperty(globalThis, 'window', prior) : Reflect.deleteProperty(globalThis, 'window'));
  return values;
}

test('direct wallet intent survives an ambiguous send and reload without a second payment', async t => {
  const values = browser(t);
  let sends = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_sendTransaction') { sends++; assert.ok([...values.keys()].some(key => key.includes('wallet-recovery'))); throw Error('RPC disconnected'); }
    throw Error(method);
  } };
  const options = { wallet: { getProvider: async () => provider } };
  await assert.rejects(new MarkeeClient(options).send(prep()), /RPC disconnected/);
  const resumed = new MarkeeClient(options);
  assert.equal(resumed.pendingOperation(prep().placement, account)?.preparation.id, 'signed-review');
  await assert.rejects(resumed.send(prep()), /still pending/);
  assert.equal(sends, 1);
});

test('an ambiguous direct send can attach a wallet hash and confirm without resubmitting', async t => {
  browser(t);
  let sends = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_sendTransaction') { sends++; throw Error('response lost'); }
    throw Error(method);
  } };
  const options = { wallet: { getProvider: async () => provider }, fetch: async (_url: unknown, init?: RequestInit) => {
    assert.deepEqual(JSON.parse(String(init?.body)), { id: 'signed-review', hash });
    return Response.json({ status: 'confirmed', hash, explorerUrl: 'https://basescan.org/tx/' + hash });
  } };
  await assert.rejects(new MarkeeClient(options).send(prep()), /response lost/);
  const resumed = new MarkeeClient(options);
  const operation = resumed.pendingOperation(prep().placement, account)!;
  assert.ok('phase' in operation && operation.phase === 'submitting');
  assert.equal((await resumed.recoverOperation(operation as Extract<typeof operation, { phase: 'submitting' }>, hash))?.status, 'confirmed');
  assert.equal(resumed.pendingOperation(prep().placement, account), undefined);
  assert.equal(sends, 1);
});

test('explicit rejection clears the intent; unavailable storage stops before the wallet prompt', async t => {
  browser(t);
  let sends = 0;
  let reject = true;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_sendTransaction') { sends++; if (reject) throw { code: 4001, message: 'Rejected' }; return hash; }
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider } });
  await assert.rejects(client.send(prep()), { code: 4001 });
  assert.equal(client.pendingOperation(prep().placement, account), undefined);
  reject = false;
  assert.equal(await client.send(prep()), hash);
  assert.equal(sends, 2);
  (globalThis.window as unknown as { localStorage: { setItem(): void } }).localStorage.setItem = () => { throw Error('disabled'); };
  const other = new MarkeeClient({ wallet: { getProvider: async () => provider } });
  await assert.rejects(other.send({ ...prep(), placement: { kind: 'board', chainId: 8453, address: account } }), /storage is unavailable/);
  assert.equal(sends, 2);
});

test('an accepted direct hash survives reload and a confirmed review cannot be sent twice', async t => {
  browser(t);
  let sends = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_sendTransaction') { sends++; return hash; }
    throw Error(method);
  } };
  const options = { wallet: { getProvider: async () => provider }, fetch: async () => Response.json({ status: 'confirmed', hash, explorerUrl: 'https://basescan.org/tx/' + hash }) };
  await new MarkeeClient(options).send(prep());
  const resumed = new MarkeeClient(options);
  const pending = resumed.pendingOperation(prep().placement, account)!;
  assert.ok('hash' in pending);
  assert.equal((await resumed.verifyOperation(pending))?.status, 'confirmed');
  assert.equal(resumed.pendingOperation(prep().placement, account), undefined);
  await assert.rejects(resumed.send(prep()), /already confirmed/);
  assert.equal(sends, 1);
});

test('atomic EIP-5792 batch survives reload and confirms only after API verification', async t => {
  browser(t);
  const methods: string[] = [];
  const events: string[] = [];
  let status = 100;
  const provider: EIP1193Provider = { async request({ method, params }) {
    methods.push(method);
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') return { '0x2105': { atomic: { status: 'supported' } } };
    if (method === 'wallet_sendCalls') {
      const call = (params as [{ atomicRequired: boolean; calls: { to: Address; data: string; value: string }[] }])[0];
      assert.equal(call.atomicRequired, true);
      assert.deepEqual(call.calls, [{ to: board, data: '0x1234', value: '0x1' }]);
      return { id: '0x1234' };
    }
    if (method === 'wallet_getCallsStatus') return { id: '0x1234', chainId: '0x2105', status, atomic: true, receipts: status === 200 ? [{ transactionHash: hash, status: '0x1' }] : undefined };
    throw Error(method);
  } };
  const options = { wallet: { getProvider: async () => provider }, onEvent: (event: { type: string }) => events.push(event.type),
    fetch: async (_url: unknown, init?: RequestInit) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { id: 'signed-review', hash, mode: 'batch' });
      return Response.json({ status: 'confirmed', hash, explorerUrl: 'https://basescan.org/tx/' + hash });
    } };
  const client = new MarkeeClient(options);
  const submitted = await client.submit(prep());
  assert.ok('batchId' in submitted);
  const resumed = new MarkeeClient(options);
  const pending = resumed.pendingOperation(prep().placement, account)!;
  assert.ok('batchId' in pending);
  assert.equal(await resumed.verifyOperation(pending), null);
  await assert.rejects(resumed.submit(prep()), /already have been accepted/);
  status = 200;
  assert.equal((await resumed.verifyOperation(pending))?.status, 'confirmed');
  assert.equal(resumed.pendingOperation(prep().placement, account), undefined);
  await assert.rejects(resumed.submit(prep()), /already confirmed/);
  assert.deepEqual(events, ['confirmed']);
  assert.equal(methods.includes('eth_sendTransaction'), false);
});

test('unknown batch status and malformed recovery data block retries', async t => {
  const values = browser(t);
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') return { atomic: { status: 'supported' } };
    if (method === 'wallet_sendCalls') return { id: '0x1234' };
    if (method === 'wallet_getCallsStatus') return { status: 600, atomic: false, receipts: [] };
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider } });
  const operation = await client.submit(prep());
  await assert.rejects(client.verifyOperation(operation), /already have been accepted/);
  await assert.rejects(client.submit(prep()), /already have been accepted/);
  values.set(`markee:sdk:v2:wallet-recovery:${apiUrl}`, '{bad');
  assert.throws(() => new MarkeeClient().pendingOperation(prep().placement, account), /already have been accepted/);
});

test('an unreadable legacy v1 payment record blocks new wallet requests', async t => {
  const values = browser(t);
  values.set(`markee:sdk:v1:pending:${apiUrl}`, '{bad');
  const client = new MarkeeClient();
  assert.throws(() => client.pendingOperation(prep().placement, account), /already have been accepted/);
  await assert.rejects(client.submit(prep()), /already have been accepted/);
});

test('a traced on-chain batch revert releases recovery; unsupported batching falls back once', async t => {
  browser(t);
  let batchStatus = 500;
  let unsupported = false;
  let directSends = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') return { atomic: { status: 'supported' } };
    if (method === 'wallet_sendCalls') { if (unsupported) throw { code: -32601 }; return { id: '0x1234' }; }
    if (method === 'wallet_getCallsStatus') return { id: '0x1234', chainId: '0x2105', status: batchStatus, atomic: true,
      receipts: [{ transactionHash: hash, status: '0x1' }] };
    if (method === 'eth_sendTransaction') { directSends++; return hash; }
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider }, fetch: async () => Response.json({ status: 'reverted', hash, explorerUrl: 'https://basescan.org/tx/' + hash }) });
  const batch = await client.submit(prep());
  assert.equal((await client.verifyOperation(batch))?.status, 'reverted');
  assert.equal(client.pendingOperation(prep().placement, account), undefined);
  batchStatus = 200;
  const caughtFailure = await client.submit(prep());
  assert.equal((await client.verifyOperation(caughtFailure))?.status, 'reverted', 'the API trace outranks a wallet success claim');
  unsupported = true; batchStatus = 100;
  const direct = await client.submit(prep());
  assert.ok('hash' in direct);
  assert.equal(directSends, 1);
});

test('atomic-ready or absent wallet capabilities keep the direct transaction path', async t => {
  browser(t);
  let capability: unknown = { atomic: { status: 'ready' } };
  let batches = 0, direct = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') return capability;
    if (method === 'wallet_sendCalls') { batches++; return { id: '0x1234' }; }
    if (method === 'eth_sendTransaction') { direct++; return hash; }
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider }, fetch: async () => Response.json({ status: 'reverted', hash, explorerUrl: 'https://basescan.org/tx/' + hash }) });
  const first = await client.submit(prep());
  assert.ok('hash' in first);
  await client.verifyOperation(first);
  capability = {};
  const second = await client.submit(prep());
  assert.ok('hash' in second);
  assert.equal(batches, 0);
  assert.equal(direct, 2);
});

test('wallet discovery allows only one submission prompt at a time', async t => {
  browser(t);
  let release!: () => void;
  let reached!: () => void;
  const capabilities = new Promise<void>(resolve => { release = resolve; });
  const discovering = new Promise<void>(resolve => { reached = resolve; });
  let batches = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') { reached(); await capabilities; return { atomic: { status: 'supported' } }; }
    if (method === 'wallet_sendCalls') { batches++; return { id: '0x1234' }; }
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider } });
  const first = client.submit(prep());
  await discovering;
  await assert.rejects(client.submit(prep()), /already in progress/);
  await assert.rejects(client.send(prep()), /already in progress/);
  release();
  assert.ok('batchId' in await first);
  assert.equal(batches, 1);
});

test('provider errors that mean nothing was signed clear the intent; ambiguous ones keep it', async t => {
  browser(t);
  let error: unknown = { code: 4900, message: 'Disconnected' };
  let sends = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_sendTransaction') { sends++; throw error; }
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider } });
  for (const code of [4900, 4901, 4100, 4200, -32601, -32602]) {
    error = { code, message: 'refused' };
    await assert.rejects(client.send(prep()), { code });
    assert.equal(client.pendingOperation(prep().placement, account), undefined, `code ${code} should release the placement`);
  }
  error = { code: -32603, message: 'Internal error' };
  await assert.rejects(client.send(prep()), { code: -32603 });
  assert.ok(client.pendingOperation(prep().placement, account), 'an internal error may follow a broadcast, so it stays blocked');
  assert.equal(sends, 7);
});

test('a wallet batch the wallet reports as not included on-chain (4xx) releases the placement', async t => {
  browser(t);
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') return { '0x2105': { atomic: { status: 'supported' } } };
    if (method === 'wallet_sendCalls') return { id: '0xabcd' };
    if (method === 'wallet_getCallsStatus') return { id: '0xabcd', chainId: '0x2105', status: 400, atomic: true };
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider } });
  const submitted = await client.submit(prep());
  assert.ok('batchId' in submitted);
  await assert.rejects(client.verifyOperation(submitted), { code: 'BATCH_FAILED' });
  assert.equal(client.pendingOperation(prep().placement, account), undefined);
});

test('a partially executed or unknown batch status still blocks', async t => {
  browser(t);
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') return { '0x2105': { atomic: { status: 'supported' } } };
    if (method === 'wallet_sendCalls') return { id: '0xabcd' };
    if (method === 'wallet_getCallsStatus') return { id: '0xabcd', chainId: '0x2105', status: 600, atomic: true };
    throw Error(method);
  } };
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider } });
  const submitted = await client.submit(prep());
  await assert.rejects(client.verifyOperation(submitted), { code: 'BATCH_UNVERIFIED' });
  assert.ok(client.pendingOperation(prep().placement, account));
});

test('combined purchase batches authorization first; unsupported wallets persist and verify only the authorization', async t => {
  browser(t);
  let atomic = true;
  let batch: { calls: unknown[] } | undefined, sent: unknown;
  const preparation = prep();
  preparation.action = { kind: 'create-stream', message: 'Atomic', name: '', monthlyAmount: '1000' };
  preparation.prerequisites = [{ ...preparation.transaction, data: '0xaaaa', value: '0x0' }];
  const provider: EIP1193Provider = { async request({ method, params }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') return { '0x2105': { atomic: { status: atomic ? 'supported' : 'unsupported' } } };
    if (method === 'wallet_sendCalls') { batch = (params as [{ calls: unknown[] }])[0]; throw { code: 4200 }; }
    if (method === 'eth_sendTransaction') { sent = (params as unknown[])[0]; return hash; }
    throw Error(method);
  } };
  const events: unknown[] = [];
  const options = { wallet: { getProvider: async () => provider }, onEvent: (event: unknown) => events.push(event), fetch: async (_url: unknown, init?: RequestInit) => {
    assert.deepEqual(JSON.parse(String(init?.body)), { id: preparation.id, hash, step: 0 });
    return Response.json({ status: 'confirmed', hash, explorerUrl: '', stage: 'prerequisite' });
  } };
  const pending = await new MarkeeClient(options).submit(preparation);
  assert.deepEqual(batch!.calls, [...preparation.prerequisites, preparation.transaction].map(({ to, data, value }) => ({ to, data, value })));
  assert.equal((sent as { data: string }).data, '0xaaaa');
  assert.equal('step' in pending && pending.step, 0);
  const resumed = new MarkeeClient(options);
  await resumed.verifyOperation(resumed.pendingOperation(preparation.placement, account)!);
  assert.equal(events.some(event => (event as { type: string }).type === 'confirmed'), false, 'approval is never a confirmed purchase');
  assert.equal(resumed.pendingOperation(preparation.placement, account), undefined);
  await assert.rejects(resumed.submit(preparation), { code: 'ALREADY_CONFIRMED' });
});

test('lost approval response retains its step through manual recovery and never resends', async t => {
  browser(t);
  const preparation = prep(); preparation.prerequisites = [{ ...preparation.transaction, data: '0xaaaa', value: '0x0' }];
  let sends = 0;
  const provider: EIP1193Provider = { async request({ method }) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_sendTransaction') { sends++; throw Error('response lost'); }
    throw Error(method);
  } };
  const options = { wallet: { getProvider: async () => provider }, fetch: async (_url: unknown, init?: RequestInit) => {
    assert.equal(JSON.parse(String(init?.body)).step, 0);
    return Response.json({ status: 'confirmed', hash, explorerUrl: '', stage: 'prerequisite' });
  } };
  await assert.rejects(new MarkeeClient(options).send(preparation), /response lost/);
  const resumed = new MarkeeClient(options);
  const operation = resumed.pendingOperation(preparation.placement, account)!;
  assert.ok('phase' in operation && operation.phase === 'submitting');
  await resumed.recoverOperation(operation, hash);
  assert.equal(sends, 1);
});

test('Rabby Safe proposes approval and creation as one delegatecall and recovers by execution hash', async t => {
  browser(t);
  const preparation = prep();
  preparation.action = { kind: 'create-stream', message: 'Atomic', name: '', monthlyAmount: '1000' };
  const host = '0x3333333333333333333333333333333333333333' as Address;
  preparation.prerequisites = [{ ...preparation.transaction, to: host, data: '0xaaaa', value: '0x0' }];
  const word = (n: number) => n.toString(16).padStart(64, '0');
  const packed = '00' + host.slice(2) + word(0) + word(2) + 'aaaa'
    + '00' + board.slice(2) + word(1) + word(2) + '1234';
  let sends = 0;
  const provider = { isRabby: true, async request({ method, params }: Parameters<EIP1193Provider['request']>[0]) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') throw { code: -32601 };
    if (method === 'eth_call') return '0x' + word(1);
    if (method === 'eth_sendTransaction') {
      sends++;
      assert.deepEqual(params, [{ from: account, to: '0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526',
        operation: 1, value: '0x0', data: '0x8d80ff0a' + word(32) + word(174) + packed.padEnd(384, '0') }]);
      return '0x' + 'b'.repeat(130);
    }
    throw Error(method);
  } };
  const options = { wallet: { getProvider: async () => provider }, fetch: async (_url: unknown, init?: RequestInit) => {
    assert.deepEqual(JSON.parse(String(init?.body)), { id: preparation.id, hash, mode: 'batch' });
    return Response.json({ status: 'confirmed', hash, explorerUrl: '' });
  } };
  const client = new MarkeeClient(options);
  assert.equal(await client.streamConfirmation(preparation), 'safe');
  await client.submit(preparation);
  const resumed = new MarkeeClient(options);
  const pending = resumed.pendingOperation(preparation.placement, account);
  assert.ok(pending && 'phase' in pending && pending.safeProposal && pending.mode === 'batch');
  await assert.rejects(resumed.submit(preparation), { code: 'PENDING_TRANSACTION' });
  assert.equal((await resumed.recoverOperation(pending, hash))?.status, 'confirmed');
  assert.equal(sends, 1);
});

test('Rabby EOA sends approval and creation as separate, explicitly submitted transactions', async t => {
  browser(t);
  const preparation = prep();
  preparation.action = { kind: 'create-stream', message: 'Two steps', name: '', monthlyAmount: '1000' };
  const approval = { ...preparation.transaction, data: '0xaaaa' as const, value: '0x0' as const };
  preparation.prerequisites = [approval];
  const sent: unknown[] = [];
  const purchaseHash = `0x${'b'.repeat(64)}`;
  const provider = { isRabby: true, async request({ method, params }: Parameters<EIP1193Provider['request']>[0]) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') throw { code: -32601 };
    if (method === 'eth_call') return '0x';
    if (method === 'eth_sendTransaction') {
      sent.push((params as unknown[])[0]);
      return sent.length === 1 ? hash : purchaseHash;
    }
    throw Error(method);
  } };
  const events: string[] = [];
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider }, onEvent: event => events.push(event.type),
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return Response.json({ status: 'confirmed', hash: body.hash, explorerUrl: '', ...(body.step === 0 ? { stage: 'prerequisite' } : {}) });
    } });
  assert.equal(await client.streamConfirmation(preparation), 'direct');
  await client.verifyOperation(await client.submit(preparation));
  assert.equal(sent.length, 1);
  assert.deepEqual(events, ['submitted']);
  const purchase = { ...preparation, id: 'fresh-review', prerequisites: undefined };
  await client.verifyOperation(await client.submit(purchase));
  const { chainId: _chain, ...approvalTx } = approval;
  const { chainId: _purchaseChain, ...purchaseTx } = preparation.transaction;
  assert.deepEqual(sent, [approvalTx, purchaseTx]);
  assert.deepEqual(events, ['submitted', 'submitted', 'confirmed']);
});

test('a preauthorized Safe sends a direct proposal and can start over during verification', async t => {
  browser(t);
  const preparation = prep();
  preparation.action = { kind: 'create-stream', message: 'Direct Safe proposal', name: '', monthlyAmount: '1000' };
  const tx = preparation.transaction;
  let sends = 0;
  const provider = { isRabby: true, async request({ method, params }: Parameters<EIP1193Provider['request']>[0]) {
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') throw { code: -32601 };
    if (method === 'eth_call') return '0x' + '1'.padStart(64, '0');
    if (method === 'eth_sendTransaction') {
      sends++;
      assert.deepEqual(params, [{ from: tx.from, to: tx.to, data: tx.data, value: tx.value }]);
      return '0x' + 'b'.repeat(130);
    }
    throw Error(method);
  } };
  let finishVerification!: (response: Response) => void;
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider },
    fetch: async () => new Promise(resolve => { finishVerification = resolve; }) });
  const pending = await client.submit(preparation);
  assert.ok('phase' in pending && pending.safeProposal && pending.mode === 'batch');
  assert.equal(sends, 1);
  const verification = client.recoverOperation(pending, hash);
  client.abandonSafeProposal(pending);
  assert.equal(client.pendingOperation(preparation.placement, account), undefined);
  finishVerification(Response.json({ status: 'confirmed', hash }));
  assert.equal(await verification, null);
  assert.equal(client.pendingOperation(preparation.placement, account), undefined);
  const next = await client.submit({ ...preparation, id: 'new-review' });
  assert.equal(next.preparation.id, 'new-review');
  assert.equal(sends, 2);
  assert.ok('phase' in next && next.safeProposal);
  const manual = client.recoverOperation(next, hash, false);
  finishVerification(Response.json({ status: 'pending', hash }));
  assert.equal((await manual)?.status, 'pending');
  assert.deepEqual(client.pendingOperation(preparation.placement, account), next, 'checking an unconfirmed hash leaves the saved proposal unchanged');
  const automatic = client.verifySafeProposal(next);
  finishVerification(Response.json({ result: { status: 'confirmed', hash } }));
  assert.equal((await automatic)?.hash, hash);
  assert.equal(client.pendingOperation(preparation.placement, account), undefined);
});

test('Safe Wallet receives both calls and its repeated execution receipts are verified once', async t => {
  browser(t);
  const preparation = prep();
  const walletAccount = '0xC6e1D15eD32A1a8629aa4F7De2E77b09A57089CE' as Address;
  preparation.transaction.from = walletAccount.toLowerCase() as Address;
  preparation.action = { kind: 'create-stream', message: 'WalletConnect Safe', name: '', monthlyAmount: '1000' };
  preparation.prerequisites = [{ ...preparation.transaction, data: '0xaaaa', value: '0x0' }];
  const provider: EIP1193Provider = { async request({ method, params }) {
    if (method === 'eth_accounts') return [walletAccount];
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'wallet_getCapabilities') {
      assert.deepEqual(params, [walletAccount, ['0x2105']]);
      return { '0x2105': { atomic: { status: 'supported' } } };
    }
    if (method === 'wallet_sendCalls') {
      assert.deepEqual(params, [{ version: '2.0.0', chainId: '0x2105', from: walletAccount, atomicRequired: true,
        calls: [...preparation.prerequisites!, preparation.transaction].map(({ to, data, value }) => ({ to, data, value })) }]);
      return { id: '0x1234' };
    }
    if (method === 'wallet_getCallsStatus') {
      return { id: '0x1234', chainId: '0x2105', status: 200, atomic: true,
        receipts: [{ transactionHash: hash, status: '0x1' }, { transactionHash: hash.toUpperCase().replace('0X', '0x'), status: '0x1' }] };
    }
    throw Error(method);
  } };
  let verified = 0;
  const client = new MarkeeClient({ wallet: { getProvider: async () => provider }, fetch: async (_url, init) => {
    verified++;
    assert.deepEqual(JSON.parse(String(init?.body)), { id: preparation.id, hash, mode: 'batch' });
    return Response.json({ status: 'confirmed', hash, explorerUrl: '' });
  } });
  assert.equal(await client.streamConfirmation(preparation), 'batch');
  assert.equal((await client.verifyOperation(await client.submit(preparation)))?.status, 'confirmed');
  assert.equal(verified, 1);
});
