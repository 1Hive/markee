import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodePacked, parseAbi, toEventSelector, zeroAddress, type Hex } from 'viem';
import { boardABI } from '../lib/sdk/abi';
import { verifiedSafeStream } from '../lib/sdk/safe-stream-execution';

const safe = '0x1111111111111111111111111111111111111111' as const;
const board = '0x2222222222222222222222222222222222222222' as const;
const markee = '0x3333333333333333333333333333333333333333' as const;
const flowRate = 1000n;
const tx = { chainId: 8453, from: safe, to: board, value: '0x0', data: encodeFunctionData({ abi: boardABI, functionName: 'createMarkeeAndStream', args: ['Hello', 'Name', flowRate] }) } as never;

const execABI = parseAbi(['function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)']);
const execInput = (to: `0x${string}`, data: Hex, operation: number) => encodeFunctionData({ abi: execABI, functionName: 'execTransaction', args: [to, 0n, data, operation, 0n, 0n, 0n, zeroAddress, zeroAddress, '0x'] });
const multiSend = parseAbi(['function multiSend(bytes transactions) payable']);
const packed = encodePacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [0, board, 0n, BigInt(((tx as { data: Hex }).data.length - 2) / 2), (tx as { data: Hex }).data]);

const flowABI = parseAbi(['event BackerUpdated(address indexed backer,address indexed markee,uint256 flowRate,uint256 newAggregate)']);
const created = { address: board, topics: encodeEventTopics({ abi: boardABI, eventName: 'MarkeeCreated', args: { markeeAddress: markee, owner: safe } }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'string' }, { type: 'string' }], ['Hello', 'Name']) };
const backed = { address: board, topics: encodeEventTopics({ abi: flowABI, eventName: 'BackerUpdated', args: { backer: safe, markee } }) as [Hex, ...Hex[]],
  data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [flowRate, flowRate]) };
const selector = toEventSelector('ExecutionSuccess(bytes32,uint256)');
const txHash = `0x${'ab'.repeat(32)}` as Hex;
// v1.4.x indexes txHash; v1.3.0 (and SafeL2 v1.3.0) leaves it in data.
const success141 = { address: safe, topics: [selector, txHash] as [Hex, ...Hex[]], data: encodeAbiParameters([{ type: 'uint256' }], [0n]) };
const success130 = { address: safe, topics: [selector] as [Hex, ...Hex[]], data: encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [txHash, 0n]) };

test('Safe executions are recognised for v1.4.x and v1.3.0 ExecutionSuccess logs', () => {
  const direct = { to: safe, input: execInput(board, (tx as { data: Hex }).data, 0) };
  assert.equal(verifiedSafeStream(tx, direct, [success141, created, backed]), markee);
  assert.equal(verifiedSafeStream(tx, direct, [success130, created, backed]), markee);
  assert.equal(verifiedSafeStream(tx, direct, [created, backed]), undefined);
  assert.equal(verifiedSafeStream(tx, direct, [{ ...success130, address: board }, created, backed]), undefined);
});

test('v1.3.0 MultiSendCallOnly batches are accepted, unknown batch targets are not', () => {
  const batched = (target: `0x${string}`) => ({ to: safe, input: execInput(target, encodeFunctionData({ abi: multiSend, functionName: 'multiSend', args: [packed] }), 1) });
  assert.equal(verifiedSafeStream(tx, batched('0x40A2aCCbd92BCA938b02010E17A5b8929b49130D'), [success130, created, backed]), markee);
  assert.equal(verifiedSafeStream(tx, batched('0x4444444444444444444444444444444444444444'), [success130, created, backed]), undefined);
});
