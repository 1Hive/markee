import { decodeEventLog, decodeFunctionData, parseAbi, toEventSelector, type Address, type Hex } from 'viem';
import type { PreparedAction } from '../../../packages/sdk/src/types';
import { SAFE_MULTI_SEND_141 } from '../tx/safeMultiSend';
import { boardABI } from './abi';

const safeABI = parseAbi([
  'function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)',
]);
// Safe v1.4.x indexes txHash and v1.3.0 does not, so match the shared topic instead of decoding
// (viem decodes with the first overload only and would reject a v1.3.0 log).
const EXECUTION_SUCCESS = toEventSelector('ExecutionSuccess(bytes32,uint256)');
const multiSendABI = parseAbi(['function multiSend(bytes transactions) payable']);
const flowABI = parseAbi(['event BackerUpdated(address indexed backer,address indexed markee,uint256 flowRate,uint256 newAggregate)']);
// MultiSendCallOnly deployments a Safe app may batch through on Base (@safe-global/safe-deployments):
// v1.3.0 canonical and eip155, v1.4.1, v1.5.0. Call-only: inner delegatecalls revert.
const multiSendCallOnly = new Set([
  '0x40a2accbd92bca938b02010e17a5b8929b49130d',
  '0xa1dabef33b3b82c7814b6d82a79e50f4ac44102b',
  '0x9641d764fc13c8b624c04430c7356c1c7c8102e2',
  '0xa83c336b20401af773b6219ba5027174338d1836',
]);

type ReceiptLog = { address: Address; data: Hex; topics: [] | [Hex, ...Hex[]] };
type SafeExecution = { to: Address | null; input: Hex };

function containsCall(packed: Hex, tx: PreparedAction['transaction']) {
  const data = packed.slice(2).toLowerCase();
  let found = false;
  for (let offset = 0; offset < data.length;) {
    // operation (1 byte), destination (20), native value (32), length (32), calldata.
    const start = offset + 170;
    if (start > data.length || data.slice(offset, offset + 2) !== '00') return false;
    const length = BigInt(`0x${data.slice(offset + 106, start)}`);
    if (length > BigInt((data.length - start) / 2)) return false;
    const end = start + Number(length) * 2;
    if (`0x${data.slice(offset + 2, offset + 42)}` === tx.to.toLowerCase()
      && BigInt(`0x${data.slice(offset + 42, offset + 106)}`) === BigInt(tx.value)
      && `0x${data.slice(start, end)}` === tx.data.toLowerCase()) found = true;
    offset = end;
  }
  return found;
}

/** Recover a Base Safe stream from committed calldata and matching board events. */
export function verifiedSafeStream(
  tx: PreparedAction['transaction'], actual: SafeExecution, logs: readonly ReceiptLog[],
): Address | undefined {
  const safe = tx.from.toLowerCase();
  if (tx.chainId !== 8453 || actual.to?.toLowerCase() !== safe) return;
  try {
    const expected = decodeFunctionData({ abi: boardABI, data: tx.data });
    if (expected.functionName !== 'createMarkeeAndStream') return;
    const [message, name, flowRate] = expected.args;
    const { args: [target, value, data, operation] } = decodeFunctionData({ abi: safeABI, data: actual.input });
    if (operation === 0) {
      if (target.toLowerCase() !== tx.to.toLowerCase() || value !== BigInt(tx.value) || data.toLowerCase() !== tx.data.toLowerCase()) return;
    } else {
      const multisend = target.toLowerCase();
      if (operation !== 1 || value !== 0n || (multisend !== SAFE_MULTI_SEND_141.toLowerCase() && !multiSendCallOnly.has(multisend))) return;
      const { args: [packed] } = decodeFunctionData({ abi: multiSendABI, data });
      if (!containsCall(packed, tx)) return;
    }
    const succeeded = logs.some(log => log.address.toLowerCase() === safe && log.topics[0]?.toLowerCase() === EXECUTION_SUCCESS);
    if (!succeeded) return;
    let created: Address | undefined;
    let flow: Address | undefined;
    for (const log of logs) {
      if (log.address.toLowerCase() !== tx.to.toLowerCase()) continue;
      try {
        const event = decodeEventLog({ abi: [...boardABI, ...flowABI], ...log });
        if (event.eventName === 'MarkeeCreated' && event.args.owner.toLowerCase() === safe
          && event.args.message === message && event.args.name === name) created = event.args.markeeAddress;
        if (event.eventName === 'BackerUpdated' && event.args.backer.toLowerCase() === safe
          && event.args.flowRate === flowRate) flow = event.args.markee;
      } catch { /* Unrelated board event. */ }
    }
    if (created && created === flow) return created;
  } catch { /* A different transaction shape must go through regular trace verification. */ }
}
