/* ==========================================================================
   Zero Cost AI Dating — where companions are offered

   From 1 January 2027 New York (General Business Law article 48) and
   California (SB 1119) ask an AI companion to check people's ages in a way a
   tick box does not meet, free or paid. This app has no such check, so its
   companions are not offered there from that day. Take a state off the list
   when there is one.

   The place is Vercel's reading of the visitor's address, sent with every
   request it passes on. It is looked at and never kept. It can be wrong, and
   somebody set on it can get round it: this decides where the app is offered,
   not who is standing there. A request that does not say where it is from is
   let through, so check that the headers arrive wherever this is deployed.

   Ask before anything that chats, makes a photo or opens the checkout. Leave
   cancelling, deleting and Stripe's own messages open to everyone. Cancelling
   is on Stripe's billing page, which can also change a plan, so somebody there
   who already pays could still move to a bigger one.
   ========================================================================== */

/** The first moment the rules apply anywhere, a few hours early in the US. */
export const CLOSED_FROM = Date.UTC(2027, 0, 1);

const CLOSED_STATES = ['NY', 'CA'];

/**
 * @param {Headers} headers a request's
 * @param {number} [now] in milliseconds
 * @returns {boolean} whether companions are not offered where it comes from
 */
export function closedHere(headers, now = Date.now()) {
  return now >= CLOSED_FROM && headers.get('x-vercel-ip-country') === 'US' &&
    CLOSED_STATES.includes(headers.get('x-vercel-ip-country-region'));
}

/**
 * @param {Request} request
 * @param {number} [now] in milliseconds
 * @returns {Response|null} what to answer with, or null to carry on
 */
export function refuseHere(request, now) {
  if (!closedHere(request.headers, now)) return null;
  return new Response(JSON.stringify({
    error: 'where',
    message: 'Companions are not available in New York or California for now. You can still cancel a plan or delete your chats.'
  }), {
    status: 451,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}
