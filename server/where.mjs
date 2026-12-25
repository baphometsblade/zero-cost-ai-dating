/* ==========================================================================
   Zero Cost AI Dating — where companions are offered

   From 1 January 2027 New York (General Business Law article 48) and
   California (SB 1119) ask an AI companion to check people's ages in a way a
   tick box does not meet, free or paid. Colorado (HB 26-1263) asks for a
   commercially reasonable estimate of it from the same day, and nothing found
   says that a tick box is one. This app has no such check, so its
   companions are not offered there from that day. Take a state off the list
   when there is one.

   The place is Vercel's reading of the visitor's address. Vercel does not say
   that its place headers go on to a server outside it, so vercel.json reads
   them there and writes them into the address it asks for, as `country` and
   `region`. Either is believed here. It is looked at and never saved, though
   Supabase's own log of requests holds the address it was asked at. It can be
   wrong, and somebody set on it can get round it: this decides where the app is
   offered, not who is standing there. A request that does not say where it is
   from is let through, so check that GET /api/health says `place: true`.

   Ask before anything that chats, makes a photo or opens the checkout. Leave
   cancelling, deleting and Stripe's own messages open to everyone. Cancelling
   is on Stripe's billing page, which can also change a plan, so somebody there
   who already pays could still move to a bigger one.
   ========================================================================== */

/** The first moment the rules apply anywhere, a few hours early in the US. */
export const CLOSED_FROM = Date.UTC(2027, 0, 1);

const CLOSED_STATES = ['NY', 'CA', 'CO'];

/** What a request says of where it is from: every answer it gives, so that one added by hand cannot hide Vercel's. */
function said(request, header, name) {
  return [request.headers.get(header)].concat(new URL(request.url).searchParams.getAll(name)).filter(Boolean);
}

/**
 * @param {Request} request
 * @returns {boolean} whether it says what country it is from, and never which
 */
export function saysWhere(request) {
  return said(request, 'x-vercel-ip-country', 'country').length > 0;
}

/**
 * @param {Request} request
 * @param {number} [now] in milliseconds
 * @returns {boolean} whether companions are not offered where it comes from
 */
export function closedHere(request, now = Date.now()) {
  return now >= CLOSED_FROM && said(request, 'x-vercel-ip-country', 'country').includes('US') &&
    said(request, 'x-vercel-ip-country-region', 'region').some(function (state) { return CLOSED_STATES.includes(state); });
}

/**
 * @param {Request} request
 * @param {number} [now] in milliseconds
 * @returns {Response|null} what to answer with, or null to carry on
 */
export function refuseHere(request, now) {
  if (!closedHere(request, now)) return null;
  return new Response(JSON.stringify({
    error: 'where',
    message: 'Companions are not available in New York, California or Colorado for now. You can still cancel a plan or delete your chats.'
  }), {
    status: 451,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}
