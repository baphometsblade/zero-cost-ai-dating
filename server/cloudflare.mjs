/* ==========================================================================
   Zero Cost AI Dating — making a photo with Cloudflare Workers AI

   One call to one model, over plain HTTP. The model takes words and, for every
   photo after a companion's first portrait, that portrait as a picture.

   Cloudflare gives every account 10,000 "neurons" a day free and refuses the
   call once they are gone, so a free account cannot run up a bill. The prices
   below are its published ones for this model, worked out before a call so the
   ledger can say no first:

     21.48 neurons for each megapixel of reference picture
     104.20 neurons for each megapixel of the photo that comes back, and for
     one megapixel at the least, so a small photo costs what a big one does

   https://developers.cloudflare.com/workers-ai/platform/pricing/
   ========================================================================== */

export const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const API = 'https://api.cloudflare.com/client/v4/accounts/';

const MEGAPIXEL = 1024 * 1024;
const NEURONS_IN = 21.48;
const NEURONS_OUT = 104.20;
/** The model takes no reference picture larger than this each way. */
const REFERENCE = 512;
const DOLLARS_PER_NEURON = 0.011 / 1000;

/** Cloudflare's own codes for "today's free allowance is gone" and "try later". */
const USED_UP = 3036;
const TOO_BUSY = 3040;

const TIMEOUT_MS = 55000;

/** What went wrong, in a word the caller can act on: 'off', 'used-up', 'busy' or 'failed'. */
export class PhotoError extends Error {
  constructor(why, detail) {
    super(detail || why);
    this.name = 'PhotoError';
    this.why = why;
  }
}

/**
 * @param {{width: number, height: number, references?: number}} size
 * @returns {number} neurons one photo uses, rounded up
 */
export function neuronsFor(size) {
  const out = Math.max(1, size.width * size.height / MEGAPIXEL);
  const taken = (size.references || 0) * REFERENCE * REFERENCE / MEGAPIXEL;
  return Math.ceil(out * NEURONS_OUT + taken * NEURONS_IN);
}

/**
 * What those neurons would cost past the free allowance, in millionths of a
 * dollar so the ledger can add whole numbers up.
 * @param {number} neurons
 * @returns {number}
 */
export function microDollars(neurons) {
  return Math.round(neurons * DOLLARS_PER_NEURON * 1e6);
}

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 'image/jpeg' or 'image/png' from the first bytes, or '' for anything else. */
export function typeOf(bytes) {
  const starts = function (mark) { return mark.every(function (byte, i) { return bytes[i] === byte; }); };
  return starts(JPEG) ? 'image/jpeg' : (starts(PNG) ? 'image/png' : '');
}

/** Bytes from base64, or none at all from anything that is not. */
function decode(text) {
  try {
    return Uint8Array.from(atob(text), function (c) { return c.charCodeAt(0); });
  } catch (err) {
    return new Uint8Array(0);
  }
}

/**
 * @param {{account?: string, token?: string, fetch?: Function}} options
 * @returns {{ready: boolean, make: Function}}
 */
export function createMaker(options) {
  const account = String(options.account || '').trim();
  const token = String(options.token || '').trim();
  const send = options.fetch || fetch;
  // An account id is 32 hex digits. Anything else would be put into a URL.
  const ready = /^[0-9a-f]{32}$/i.test(account) && token !== '';

  /**
   * @param {{prompt: string, width: number, height: number, seed?: number, reference?: Uint8Array}} ask
   * @returns {Promise<{bytes: Uint8Array, type: string}>}
   */
  async function make(ask) {
    if (!ready) throw new PhotoError('off', 'No Cloudflare token or account id is set');
    const form = new FormData();
    form.append('prompt', ask.prompt);
    form.append('width', String(ask.width));
    form.append('height', String(ask.height));
    if (ask.seed !== undefined) form.append('seed', String(ask.seed));
    if (ask.reference) {
      form.append('input_image_0', new Blob([ask.reference], { type: typeOf(ask.reference) }), 'reference');
    }

    let res;
    let body;
    try {
      res = await send(API + account + '/ai/run/' + MODEL, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      body = await res.json();
    } catch (err) {
      throw new PhotoError('failed', 'Cloudflare could not be reached: ' + err.name);
    }

    const codes = (Array.isArray(body && body.errors) ? body.errors : []).map(function (e) { return e && e.code; });
    if (codes.includes(USED_UP)) throw new PhotoError('used-up', 'The free allowance is used up for today');
    if (codes.includes(TOO_BUSY) || res.status === 429) throw new PhotoError('busy', 'Cloudflare is busy');
    // The status and codes only: an error's text can repeat what was sent.
    if (!res.ok) throw new PhotoError('failed', 'Cloudflare answered ' + res.status + ' ' + codes.join(','));

    const image = body && body.result && body.result.image;
    const bytes = decode(typeof image === 'string' ? image : '');
    const type = typeOf(bytes);
    if (!type) throw new PhotoError('failed', 'Cloudflare sent back something that is not a photo');
    return { bytes, type };
  }

  return { ready, make };
}
