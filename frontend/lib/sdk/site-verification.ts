import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request } from 'node:https';
import { kv } from '@vercel/kv';
import type { Placement } from '../../../packages/sdk/src/types';
import { SDKError } from './validation';
import { boardContext } from './snapshot';
import { publicIPv4 } from '../net/public-address';

export { publicIPv4 };

export function siteUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 2048) throw new SDKError('INVALID_SITE', 'Provide a public HTTPS site URL.');
  let url: URL;
  try { url = new URL(value.includes('://') ? value : `https://${value}`); } catch { throw new SDKError('INVALID_SITE', 'Invalid site URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || isIP(url.hostname) || url.hostname.startsWith('[') || !url.hostname.includes('.')) throw new SDKError('INVALID_SITE', 'Provide a public HTTPS hostname using the default port.');
  url.hash = ''; url.search = '';
  return url;
}
// Hosts where anyone can serve HTML they choose under a shared domain: request inspectors, echo and
// mock APIs, and raw-file CDNs. A marker on a page there proves nothing about who runs a site.
const SHARED_CONTENT_HOSTS = [
  'webhook.site', 'webhook.cool', 'typedwebhook.tools', 'requestbin.com', 'requestbin.net', 'pipedream.net',
  'beeceptor.com', 'mockbin.org', 'mockbin.io', 'httpbin.org', 'postb.in', 'hookbin.com', 'requestcatcher.com',
  'ptsv2.com', 'ptsv3.com', 'putsreq.com', 'mocky.io', 'run.mocky.io', 'requestinspector.com', 'webhookinbox.com',
  'oast.pro', 'oast.live', 'oast.site', 'oast.online', 'oast.fun', 'oast.me', 'burpcollaborator.net', 'interact.sh',
  'raw.githack.com', 'rawcdn.githack.com', 'cdpn.io', 'htmlpreview.github.io',
];
export function sharedContentHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return SHARED_CONTENT_HOSTS.some(h => host === h || host.endsWith(`.${h}`));
}
// Callers that run several checks on one page parse it once and pass the tree.
export type SiteDocument = DefaultTreeAdapterMap['document'];
const siteTree = (page: string | SiteDocument): SiteDocument => typeof page === 'string' ? parse(page) : page;
export function hasSiteMarker(page: string | SiteDocument, board: string): boolean {
  const visit = (node: DefaultTreeAdapterMap['node']): boolean => {
    if ('tagName' in node && !['script', 'style', 'template'].includes(node.tagName) && node.attrs.some(attr => attr.name === 'data-markee-address' && attr.value.toLowerCase() === board.toLowerCase())) return true;
    return 'childNodes' in node && node.childNodes.some(visit);
  };
  return visit(siteTree(page));
}
// True when the page's <body> has no rendered content: no text and no elements besides scripts and
// similar. That is a client-rendered app (an SPA, or a Next.js tree behind a mount guard or
// ssr:false), where the SDK's marker only appears after JavaScript runs, so the verifier never sees it.
const NON_CONTENT_TAGS = ['script', 'style', 'template', 'noscript', 'link', 'meta'];
// Empty elements that count as a mount point. Kept to the usual SPA roots on purpose: a root this
// misses only means the generic "marker not found" message, while a broader list would call a
// server-rendered page with an empty placeholder client-rendered.
const MOUNT_POINT_TAGS = ['div', 'span', 'main'];
export function rendersClientSide(page: string | SiteDocument): boolean {
  const find = (node: DefaultTreeAdapterMap['node'], tag: string): DefaultTreeAdapterMap['node'] | undefined => {
    if ('tagName' in node && node.tagName === tag) return node;
    if (!('childNodes' in node)) return undefined;
    for (const child of node.childNodes) { const hit = find(child, tag); if (hit) return hit; }
    return undefined;
  };
  const hasContent = (node: DefaultTreeAdapterMap['node']): boolean => {
    if (node.nodeName === '#text') return 'value' in node && node.value.trim().length > 0;
    if ('tagName' in node) {
      if (NON_CONTENT_TAGS.includes(node.tagName)) return false;
      // An element is content unless it is only an empty mount point such as <div id="root"></div>.
      return node.childNodes.length === 0 ? !MOUNT_POINT_TAGS.includes(node.tagName) : node.childNodes.some(hasContent);
    }
    return 'childNodes' in node && node.childNodes.some(hasContent);
  };
  const body = find(siteTree(page), 'body');
  return !!body && !hasContent(body);
}
export const CLIENT_RENDERED_MESSAGE = 'This page renders entirely in the browser, so its HTML has no content when fetched. Add the data-markee-address attribute to the server-rendered HTML (for example a hidden span in your root layout or index.html), then retry.';
export async function fetchSiteHtml(url: URL): Promise<string> {
  const records = await lookup(url.hostname, { all: true, family: 4 });
  if (!records.length || records.some(r => !publicIPv4(r.address))) throw new SDKError('INVALID_SITE', 'Site must resolve to public IPv4 addresses.');
  // Pin the vetted address for the connection. Never follow redirects or re-resolve DNS.
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET', family: 4, headers: { 'User-Agent': 'Markee-Verifier/2.0', Accept: 'text/html', 'Accept-Encoding': 'identity' }, lookup: (_host, options, cb) => {
      const pinned = { address: records[0].address, family: 4 };
      if (typeof options === 'object' && options.all) cb(null, [pinned]);
      else cb(null, pinned.address, pinned.family);
    }, signal: AbortSignal.timeout(10_000) }, res => {
      if (res.statusCode !== 200 || !res.headers['content-type']?.toLowerCase().includes('text/html')) { res.resume(); reject(new SDKError('SITE_UNREACHABLE', 'Use the final public HTML page URL (redirects are not followed).', 422)); return; }
      let size = 0; const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 1024 * 1024) res.destroy(new Error('Site HTML exceeds 1 MB')); else chunks.push(chunk); });
      res.on('error', reject); res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject); req.end();
  });
}
const MERGE = `local raw=redis.call('GET',KEYS[1]) or (KEYS[2] and redis.call('GET',KEYS[2])); local m=raw and cjson.decode(raw) or {}; local urls=m.verifiedUrls or {}; if m.verifiedUrl and #urls==0 then table.insert(urls,m.verifiedUrl) end; for _,u in ipairs(urls) do if u==ARGV[1] then return cjson.encode(urls) end end; if #urls>=100 then return redis.error_reply('Site limit reached') end; table.insert(urls,ARGV[1]); m.verifiedUrls=urls; m.verifiedUrl=urls[1]; m.status='verified'; redis.call('SET',KEYS[1],cjson.encode(m)); return '+'..cjson.encode(urls)`;
// Who attached a site, for tracing abuse later. Only new attachments log: the SDK re-registers its
// site on every page load.
export interface SiteRequestContext { userAgent?: string | null; country?: string | null }
type BoardPlacement = Extract<Placement, { kind: 'board' }>;
function verifiableSite(p: Placement, value: unknown): { board: BoardPlacement; url: URL } {
  if (p.kind !== 'board' || p.chainId !== 8453) throw new SDKError('UNSUPPORTED_SITE', 'Website verification currently supports Base boards.');
  const url = siteUrl(value);
  if (sharedContentHost(url.hostname)) throw new SDKError('INVALID_SITE', 'Anyone can publish pages on this host, so it cannot be a verified site.');
  return { board: p, url };
}
export async function verifySite(p: Placement, value: unknown, origin: string | null, context: SiteRequestContext = {}) {
  const { board, url } = verifiableSite(p, value);
  // Browsers always send Origin on this cross-origin POST, so the SDK is unaffected. A request without
  // one is a script, and it must not attach a site the board never ran.
  if (!origin || origin !== url.origin) throw new SDKError('SITE_ORIGIN_MISMATCH', 'The site must match the requesting app origin.', 403);
  return attachSite(board, url, { via: 'sdk', origin, ...context });
}
// Markee's own UI calls this from markee.xyz, so there is no site origin to match. The caller must
// have proven the board admin (Privy session or signature) before calling.
export async function verifySiteForBoardAdmin(p: Placement, value: unknown) {
  const { board, url } = verifiableSite(p, value);
  return attachSite(board, url, { via: 'board-admin' });
}
async function attachSite(p: BoardPlacement, url: URL, audit: { via: 'sdk' | 'board-admin'; origin?: string } & SiteRequestContext) {
  const { board, legacyBoard } = await boardContext(p.chainId, p.address);
  let html: string;
  try { html = await fetchSiteHtml(url); } catch (e) { if (e instanceof SDKError) throw e; throw new SDKError('SITE_UNREACHABLE', 'Could not read this public site.', 422); }
  const page = parse(html);
  if (!hasSiteMarker(page, p.address) && !hasSiteMarker(page, board)) {
    // `reason` is an additive optional field; older SDK clients ignore it and still get `message`.
    if (rendersClientSide(page)) return { verified: false, url: url.href, reason: 'client-rendered' as const, message: CLIENT_RENDERED_MESSAGE };
    return { verified: false, url: url.href, message: 'Publish a data-markee-address attribute containing this board address in the page HTML, then retry.' };
  }
  const result = await kv.eval(MERGE, [`oi:meta:${board.toLowerCase()}`, ...(legacyBoard ? [`oi:meta:${legacyBoard.toLowerCase()}`] : [])], [url.href]);
  await kv.set('sdk:snapshots:generation', randomUUID());
  await Promise.all(['cache:openinternet:leaderboards', 'cache:forsale:leaderboards', 'cache:streaming:leaderboards', 'cache:ecosystem:leaderboards', ...['openinternet', 'forsale', 'streaming'].map(platform => `sdk:snapshots:v1:listings:cache:${platform}:leaderboards`)].map(key => kv.del(key)));
  // The KV client parses a JSON reply itself; the '+' marking a new attachment keeps it a string.
  const added = typeof result === 'string' && result.startsWith('+');
  const verifiedUrls = (added ? JSON.parse((result as string).slice(1)) : typeof result === 'string' ? JSON.parse(result) : result) as string[];
  if (added) console.info('[sdk:sites/verify] attached', JSON.stringify({ board: board.toLowerCase(), url: url.href, via: audit.via, origin: audit.origin ?? null, userAgent: audit.userAgent?.slice(0, 300) ?? null, country: audit.country ?? null }));
  return { verified: true, url: url.href, verifiedUrls };
}
