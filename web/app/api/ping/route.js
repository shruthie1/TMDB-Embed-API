// The player's link check (lib/player/linkCheck.js): answered by the web app
// itself, no VM and no upstream, never cached. No body: the status is the answer.
export const dynamic = 'force-dynamic';

const answer = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

export function GET() { return answer(); }
export function HEAD() { return answer(); }
