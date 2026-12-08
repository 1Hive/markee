import { kv } from '@vercel/kv';
import type { Address } from 'viem';
import { normalizeHost } from '@/lib/views/host';

const WINDOW_MS = 30 * 60_000;
const RETENTION_SECONDS = 90 * 86400;
const FIELD_LIMIT = 32;
const recent = new Map<string, number>();
// Last version each host reported to this instance, so a repeat skips the Redis round-trip but a
// change or rollback (a different label) still reaches Redis at once.
const recentVersions = new Map<string, { label: string; at: number }>();

const observationsKey = (board: string) => `sdk:client-observations:v1:8453:${board.toLowerCase()}`;
const versionsKey = (board: string) => `sdk:client-versions:v1:8453:${board.toLowerCase()}`;

export type SdkVersionObservation = { version: string; lastSeen: number };

// An old SDK and a custom client are both unattributed. The marker is useful
// for integration diagnostics, but a custom caller can claim any version.
export function clientLabel(value: string | null): string {
  return value && /^markee-sdk@\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(value) && value.length <= 64
    ? value : 'unattributed';
}

export function originHost(value: string | null): string {
  if (!value || value.length > 300) return 'unknown-origin';
  try {
    const url = new URL(value);
    if (url.origin.toLowerCase() !== value.toLowerCase() || !['https:', 'http:'].includes(url.protocol) || !url.hostname) return 'unknown-origin';
    return url.host.toLowerCase();
  } catch { return 'unknown-origin'; }
}

export const observationDeps = {
  now: () => Date.now(),
  // Compare in Redis so different API instances agree on changes, including rollbacks.
  // Repeat requests for the same version only refresh the last-seen timestamp periodically.
  // A changed label is always written, even when another instance's clock ran ahead; it then keeps
  // that later stamp so last-seen times never move backwards.
  recordVersion: (key: string, host: string, label: string, timestamp: number) => kv.eval(
    `local previous = redis.call('HGET', KEYS[1], ARGV[1])
     local at = ARGV[3]
     if previous then
       local separator = string.find(previous, '|', 1, true)
       if separator then
         local stamp = tonumber(string.sub(previous, separator + 1))
         local now = tonumber(ARGV[3])
         if stamp and string.sub(previous, 1, separator - 1) == ARGV[2] and stamp + tonumber(ARGV[6]) > now then
           return 0
         end
         if stamp and stamp > now then at = string.sub(previous, separator + 1) end
       end
     elseif redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[4]) then
       return 0
     end
     redis.call('HSET', KEYS[1], ARGV[1], ARGV[2] .. '|' .. at)
     redis.call('EXPIRE', KEYS[1], ARGV[5])
     return 1`,
    [key], [host, label, String(timestamp), String(FIELD_LIMIT), String(RETENTION_SECONDS), String(WINDOW_MS)]),
  write: (key: string, field: string, timestamp: number) => kv.eval(
    `if redis.call('HEXISTS',KEYS[1],ARGV[1]) == 1 or redis.call('HLEN',KEYS[1]) < tonumber(ARGV[3]) then
       redis.call('HSET',KEYS[1],ARGV[1],ARGV[2]); redis.call('EXPIRE',KEYS[1],ARGV[4]); return 1
     end; return 0`,
    [key], [field, String(timestamp), String(FIELD_LIMIT), String(RETENTION_SECONDS)]),
};

/** Best-effort, bounded board-level observations. No wallet, IP, or page path is stored. */
export async function observeSdkClient(board: Address | null, marker: string | null, origin: string | null): Promise<void> {
  if (!board || !/^0x[0-9a-f]{40}$/i.test(board)) return;
  const label = clientLabel(marker);
  const originName = originHost(origin);
  const now = observationDeps.now();
  if (label !== 'unattributed' && originName !== 'unknown-origin') {
    const host = normalizeHost(originName);
    if (host) {
      const key = versionsKey(board);
      const memoryKey = `${key}:${host}`;
      const last = recentVersions.get(memoryKey);
      if (last && last.label === label && last.at <= now && last.at + WINDOW_MS > now) return;
      if (recentVersions.size > 10_000) recentVersions.clear();
      recentVersions.set(memoryKey, { label, at: now });
      try { await observationDeps.recordVersion(key, host, label, now); }
      catch { recentVersions.delete(memoryKey); /* Diagnostics must never block a snapshot. */ }
    }
    return;
  }

  const key = observationsKey(board);
  const field = `${label}|${originName}`;
  const memoryKey = `${key}:${field}`;
  const last = recent.get(memoryKey);
  if (last !== undefined && last + WINDOW_MS > now) return;
  if (recent.size > 10_000) recent.clear();
  recent.set(memoryKey, now);
  try { await observationDeps.write(key, field, now); }
  catch { recent.delete(memoryKey); /* Diagnostics must never block a snapshot. */ }
}

export function clearClientObservationsForTests() { recent.clear(); recentVersions.clear(); }

/** Positive, self-reported SDK evidence for verified website hosts only. */
export function sdkVersionsForVerifiedUrls(
  fields: Record<string, string | number> | null,
  verifiedUrls: string[],
  latest: Record<string, string> | null = null,
): Record<string, SdkVersionObservation> {
  const verifiedHosts = new Set(verifiedUrls.map(normalizeHost).filter((host): host is string => !!host));
  const result = new Map<string, SdkVersionObservation>();
  const add = (host: string | null, label: string, lastSeen: number) => {
    if (!host || !verifiedHosts.has(host) || label === 'unattributed' || clientLabel(label) !== label || !Number.isFinite(lastSeen) || lastSeen <= 0) return;
    if ((result.get(host)?.lastSeen ?? 0) <= lastSeen) {
      result.set(host, { version: label.slice('markee-sdk@'.length), lastSeen });
    }
  };
  for (const [field, rawTime] of Object.entries(fields ?? {})) {
    const separator = field.indexOf('|');
    if (separator < 0) continue;
    add(normalizeHost(field.slice(separator + 1)), field.slice(0, separator), Number(rawTime));
  }
  for (const [host, value] of Object.entries(latest ?? {})) {
    if (typeof value !== 'string') continue;
    const separator = value.indexOf('|');
    if (separator > 0) add(host, value.slice(0, separator), Number(value.slice(separator + 1)));
  }
  return Object.fromEntries(result);
}

/** Unmarked snapshot requests prove SDK API use, not use of the npm package. */
export function unmarkedApiCallsForVerifiedUrls(
  fields: Record<string, string | number> | null,
  verifiedUrls: string[],
): Record<string, { lastSeen: number }> {
  const verifiedHosts = new Set(verifiedUrls.map(normalizeHost).filter((host): host is string => !!host));
  const result: Record<string, { lastSeen: number }> = {};
  for (const [field, rawTime] of Object.entries(fields ?? {})) {
    if (!field.startsWith('unattributed|')) continue;
    const host = normalizeHost(field.slice('unattributed|'.length));
    const lastSeen = Number(rawTime);
    if (!host || !verifiedHosts.has(host) || !Number.isFinite(lastSeen) || lastSeen <= 0) continue;
    if (!result[host] || result[host].lastSeen < lastSeen) result[host] = { lastSeen };
  }
  return result;
}

export async function readClientEvidenceForBoards(verifiedUrlsByBoard: Record<string, string[]>) {
  const boards = Object.keys(verifiedUrlsByBoard).filter(board => verifiedUrlsByBoard[board].length > 0);
  const sdk: Record<string, Record<string, SdkVersionObservation>> = {};
  const apiObserved: Record<string, Record<string, { lastSeen: number }>> = {};
  for (let i = 0; i < boards.length; i += 50) {
    const chunk = boards.slice(i, i + 50);
    const pipeline = kv.pipeline();
    for (const board of chunk) pipeline.hgetall(observationsKey(board)).hgetall(versionsKey(board));
    const fields = await pipeline.exec<(Record<string, string> | null)[]>();
    chunk.forEach((board, j) => {
      const legacy = fields[j * 2];
      sdk[board] = sdkVersionsForVerifiedUrls(legacy, verifiedUrlsByBoard[board], fields[j * 2 + 1]);
      apiObserved[board] = unmarkedApiCallsForVerifiedUrls(legacy, verifiedUrlsByBoard[board]);
    });
  }
  return { sdk, apiObserved };
}
