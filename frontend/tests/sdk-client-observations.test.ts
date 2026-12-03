import assert from 'node:assert/strict';
import test from 'node:test';
import { clientLabel, clearClientObservationsForTests, observationDeps, observeSdkClient, originHost, sdkVersionsForVerifiedUrls, unmarkedApiCallsForVerifiedUrls } from '../lib/sdk/client-observations';

const board = '0x1111111111111111111111111111111111111111';

test('SDK attribution accepts only a bounded version marker and a bare origin', () => {
  assert.equal(clientLabel('markee-sdk@0.1.0-beta.17'), 'markee-sdk@0.1.0-beta.17');
  assert.equal(clientLabel(null), 'unattributed');
  assert.equal(clientLabel('custom-client'), 'unattributed');
  assert.equal(clientLabel('markee-sdk@0.1.0\nspoof'), 'unattributed');
  assert.equal(originHost('https://Example.org'), 'example.org');
  assert.equal(originHost('https://example.org/private-path'), 'unknown-origin');
  assert.equal(originHost(null), 'unknown-origin');
});

test('board observations deduplicate, store no wallet or path, and never block snapshots', async t => {
  clearClientObservationsForTests();
  let now = 1_000_000;
  const writes: Array<[string, string, number]> = [];
  t.mock.method(observationDeps, 'now', () => now);
  t.mock.method(observationDeps, 'write', async (key: string, field: string, timestamp: number) => { writes.push([key, field, timestamp]); return 1; });
  await observeSdkClient(board, null, 'https://example.org');
  await observeSdkClient(board, null, 'https://example.org');
  assert.deepEqual(writes, [[`sdk:client-observations:v1:8453:${board}`, 'unattributed|example.org', now]]);
  now += 30 * 60_000;
  await observeSdkClient(board, null, 'https://example.org');
  await observeSdkClient(null, null, null);
  assert.equal(writes.length, 2);
  t.mock.method(observationDeps, 'recordVersion', async () => { throw new Error('Redis unavailable'); });
  await observeSdkClient(board, 'markee-sdk@0.1.0-beta.17', 'https://example.org');
});

test('marked version changes and rollbacks reach the same per-host Redis record', async t => {
  clearClientObservationsForTests();
  const writes: Array<[string, string, string, number]> = [];
  const versions = ['0.1.0-beta.17', '0.1.0-beta.18', '0.1.0-beta.17'];
  const start = 1_000_000;
  let now = start;
  t.mock.method(observationDeps, 'now', () => now++);
  t.mock.method(observationDeps, 'recordVersion', async (...args: [string, string, string, number]) => { writes.push(args); return 1; });
  for (const version of versions) await observeSdkClient(board, `markee-sdk@${version}`, 'https://www.example.org');
  assert.deepEqual(writes, versions.map((version, i) => [
    `sdk:client-versions:v1:8453:${board}`, 'example.org', `markee-sdk@${version}`, start + i,
  ]));
});

test('latest version snapshots override old observations without hiding legacy hosts', () => {
  const legacy = {
    'markee-sdk@0.1.0-beta.18|example.org': 1000,
    'markee-sdk@0.1.0-beta.18|another.org': 900,
  };
  const latest = {
    'example.org': 'markee-sdk@0.1.0-beta.17|1100',
    'unverified.org': 'markee-sdk@0.1.0-beta.19|1200',
    'another.org': 'invalid|1200',
  };
  assert.deepEqual(sdkVersionsForVerifiedUrls(legacy, ['https://www.example.org/sign', 'https://another.org'], latest), {
    'example.org': { version: '0.1.0-beta.17', lastSeen: 1100 },
    'another.org': { version: '0.1.0-beta.18', lastSeen: 900 },
  });
});

test('integration evidence reports only marked SDK versions for verified hosts', () => {
  const evidence = sdkVersionsForVerifiedUrls({
    'unattributed|example.org': 2000,
    'markee-sdk@0.1.0-beta.17|www.example.org': 3000,
    'markee-sdk@0.1.0-beta.16|example.org': 1000,
    'markee-sdk@0.1.0-beta.17|unverified.org': 4000,
    'custom-client|example.org': 5000,
  }, ['https://example.org/message']);
  assert.deepEqual(evidence, { 'example.org': { version: '0.1.0-beta.17', lastSeen: 3000 } });
  assert.deepEqual(sdkVersionsForVerifiedUrls({ 'unattributed|example.org': 2000 }, ['https://example.org']), {});
});

test('unmarked SDK API calls are reported only for verified hosts without claiming package usage', () => {
  const fields = {
    'unattributed|www.example.org': 3000,
    'unattributed|example.org': 2000,
    'unattributed|unverified.org': 4000,
    'markee-sdk@0.1.0-beta.17|example.org': 5000,
    'unattributed|unknown-origin': 6000,
  };
  assert.deepEqual(unmarkedApiCallsForVerifiedUrls(fields, ['https://example.org/message']), {
    'example.org': { lastSeen: 3000 },
  });
  assert.deepEqual(unmarkedApiCallsForVerifiedUrls(fields, []), {});
});

test('a repeated version from the same host skips Redis until the window passes', async t => {
  clearClientObservationsForTests();
  let now = 2_000_000;
  const writes: unknown[] = [];
  t.mock.method(observationDeps, 'now', () => now);
  t.mock.method(observationDeps, 'recordVersion', async (...args: unknown[]) => { writes.push(args); return 1; });
  const marker = 'markee-sdk@0.1.0-beta.18';
  await observeSdkClient(board, marker, 'https://example.org');
  await observeSdkClient(board, marker, 'https://example.org');
  assert.equal(writes.length, 1, 'repeat within the window: no Redis call');
  await observeSdkClient(board, marker, 'https://other.example');
  assert.equal(writes.length, 2, 'another host is recorded');
  now += 30 * 60_000;
  await observeSdkClient(board, marker, 'https://example.org');
  assert.equal(writes.length, 3, 'refreshed after the window');
  t.mock.method(observationDeps, 'recordVersion', async () => { throw new Error('Redis unavailable'); });
  await observeSdkClient(board, 'markee-sdk@0.1.0-beta.19', 'https://example.org');
  t.mock.method(observationDeps, 'recordVersion', async (...args: unknown[]) => { writes.push(args); return 1; });
  await observeSdkClient(board, 'markee-sdk@0.1.0-beta.19', 'https://example.org');
  assert.equal(writes.length, 4, 'a failed write is retried on the next request');
});
