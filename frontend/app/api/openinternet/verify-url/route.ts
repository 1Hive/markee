// POST /api/openinternet/verify-url
//   { address, url, owner, signature, timestamp }
//   Markee's own verification UI. Only the board admin can attach a site, proven by a Privy session
//   for the admin wallet or by a signature over siteVerifyMessage(8453, address, url, timestamp),
//   good for 5 minutes.
import { NextRequest, NextResponse } from 'next/server';
import { base } from 'viem/chains';
import { verifySiteForBoardAdmin } from '@/lib/sdk/site-verification';
import { address, object, SDKError } from '@/lib/sdk/validation';
import { rateLimit } from '@/lib/sdk/http';
import { readLimitedJsonBody } from '@/lib/sdk/gardens/body';
import { boardAdminDenial } from '@/lib/boards/admin-auth';
import { siteVerifyMessage } from '@/lib/openinternet/verify-site';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export async function POST(req: NextRequest) {
  try {
    await rateLimit(req);
    const body = object(await readLimitedJsonBody(req, 4096));
    const board = address(body.address);
    if (typeof body.url !== 'string') throw new SDKError('INVALID_SITE', 'Provide a public HTTPS site URL.');
    const url = body.url;
    const denial = await boardAdminDenial(req, board, body, timestamp => siteVerifyMessage(base.id, board, url, timestamp), 'verify sites for it');
    if (denial) return NextResponse.json({ verified: false, error: denial.error, ...(denial.code && { code: denial.code }) }, { status: denial.status });
    const result = await verifySiteForBoardAdmin({ kind: 'board', chainId: base.id, address: board }, url);
    return NextResponse.json({ ...result, ...(!result.verified && { error: result.message }) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof SDKError ? error.message : 'Site verification unavailable.' }, { status: error instanceof SDKError ? error.status : 503 });
  }
}
