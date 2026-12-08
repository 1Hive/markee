import type { EIP1193Provider, PreparedAction } from './types.js';

// Base deployment of Safe MultiSend v1.4.1. A plain CALL to this contract reverts.
const BASE_MULTI_SEND = '0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526';

export function canCheckRabbySafe(provider: EIP1193Provider, preparation: PreparedAction): boolean {
  return preparation.action.kind === 'create-stream' && preparation.transaction.chainId === 8453
    && (provider as EIP1193Provider & { isRabby?: boolean }).isRabby === true;
}

export async function isRabbySafe(provider: EIP1193Provider, preparation: PreparedAction): Promise<boolean> {
  if (!canCheckRabbySafe(provider, preparation)) return false;
  // The wallet must already be on Base. getThreshold() returns no data for an EOA.
  const threshold = await provider.request({ method: 'eth_call', params: [
    { to: preparation.transaction.from, data: '0xe75235b8' }, 'latest',
  ] });
  return typeof threshold === 'string' && /^0x[\da-f]{64}$/i.test(threshold) && BigInt(threshold) > 0n;
}

function word(value: bigint): string {
  return value.toString(16).padStart(64, '0');
}

export function safeMultiSendRequest(preparation: PreparedAction) {
  if (!preparation.prerequisites?.length) {
    const { from, to, data, value } = preparation.transaction;
    return { from, to, data, value };
  }
  const packed = [...(preparation.prerequisites ?? []), preparation.transaction].map(call =>
    '00' + call.to.slice(2) + word(BigInt(call.value)) + word(BigInt((call.data.length - 2) / 2)) + call.data.slice(2),
  ).join('');
  return {
    from: preparation.transaction.from,
    to: BASE_MULTI_SEND,
    data: '0x8d80ff0a' + word(32n) + word(BigInt(packed.length / 2)) + packed.padEnd(Math.ceil(packed.length / 64) * 64, '0'),
    value: '0x0',
    // Rabby uses this field when constructing the Safe transaction.
    operation: 1,
  };
}
