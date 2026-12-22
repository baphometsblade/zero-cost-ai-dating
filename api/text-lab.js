// Preview-only: checks which chat models the gateway's free credit answers. Never merged.
'use strict';
const GW = 'https://ai-gateway.vercel.sh/v1';
function json(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
exports.GET = async function (request) {
  if (process.env.VERCEL_ENV === 'production') return json({ error: 'not here' }, 404);
  const url = new URL(request.url, 'https://x');
  const token = request.headers.get('x-vercel-oidc-token') || process.env.VERCEL_OIDC_TOKEN;
  if (!token) return json({ error: 'no oidc token' }, 500);
  const credits = await (await fetch(GW + '/credits', { headers: { authorization: 'Bearer ' + token } })).json().catch(() => null);
  if (credits && Number(credits.balance) > 5) return json({ error: 'paid credit present, not testing', credits }, 402);
  const out = [];
  const models = (url.searchParams.get('models') || 'google/gemini-2.5-flash-lite').split(',').slice(0, 6);
  for (const model of models) {
    const t0 = Date.now();
    const res = await fetch(GW + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 200, messages: [
        { role: 'system', content: 'You are Maya, a warm, dry-witted trail runner. You are an AI companion. Reply in one or two short sentences.' },
        { role: 'user', content: 'Hey, how was your morning run?' }] })
    });
    const text = await res.text();
    out.push({ model, status: res.status, ms: Date.now() - t0, body: text.slice(0, 900) });
  }
  return json({ credits, out });
};
