// Preview-only: makes sample photos so they can be looked at. Never merged.
'use strict';
const { portraitPrompt, scenePrompt } = require('../server/prompts.js');
const { sceneById } = require('../server/shots.js');
const GW = 'https://ai-gateway.vercel.sh/v1';

function json(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

async function gw(token, path, body) {
  const t0 = Date.now();
  const res = await fetch(GW + path, {
    method: body ? 'POST' : 'GET',
    headers: Object.assign({ authorization: 'Bearer ' + token }, body ? { 'content-type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { data = { raw: text.slice(0, 500) }; }
  return { status: res.status, ms: Date.now() - t0, data };
}

exports.GET = async function (request) {
  if (process.env.VERCEL_ENV === 'production') return json({ error: 'not here' }, 404);
  const url = new URL(request.url, 'https://x');
  const q = (k, d) => url.searchParams.get(k) || d;
  const token = request.headers.get('x-vercel-oidc-token') || process.env.VERCEL_OIDC_TOKEN;
  if (!token) return json({ error: 'no oidc token' }, 500);
  const op = q('op', 'credits');
  const credits = await gw(token, '/credits');
  if (op === 'credits') return json({ env: process.env.VERCEL_ENV, credits });

  // Free credit only: anything over the monthly $5 means credits were bought.
  const balance = Number(credits.data && credits.data.balance);
  if (credits.status !== 200 || !(balance <= 5)) return json({ error: 'credit check failed', credits }, 402);

  const who = q('who', 'maya-okonkwo');
  const model = q('model', 'bfl/flux-2-klein-4b');
  const edit = q('edit', model);
  const size = q('size', '768x1024');
  const out = { who, model, edit, size, before: credits.data, images: [] };
  const first = await gw(token, '/images/generations', { model, prompt: portraitPrompt(who), size, n: 1, response_format: 'b64_json' });
  const ref = first.data && first.data.data && first.data.data[0] && first.data.data[0].b64_json;
  out.images.push({ id: 'portrait', status: first.status, ms: first.ms, b64: ref || null, error: ref ? undefined : first.data });
  if (ref) {
    for (const id of q('scenes', '').split(',').filter(Boolean)) {
      const scene = sceneById(id);
      if (!scene) continue;
      const r = await gw(token, '/images/edits', {
        model: edit, prompt: scenePrompt(who, scene), size, n: 1, response_format: 'b64_json',
        images: [{ image_url: 'data:image/' + (ref.startsWith('/9j/') ? 'jpeg' : 'png') + ';base64,' + ref }]
      });
      const b64 = r.data && r.data.data && r.data.data[0] && r.data.data[0].b64_json;
      out.images.push({ id, status: r.status, ms: r.ms, b64: b64 || null, error: b64 ? undefined : r.data });
    }
  }
  out.after = (await gw(token, '/credits')).data;
  return json(out);
};
