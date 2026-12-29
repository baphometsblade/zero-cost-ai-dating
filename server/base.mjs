/* ==========================================================================
   Zero Cost AI Dating — who is asking, what they are on, what they have used

   The part of the server everything else stands on. It holds the database key
   and is the only file that does. Written against nothing but fetch, Request,
   Response and Web Crypto, so it runs the same on Supabase's Edge Functions
   (where it is deployed) and in Node (where it is tested).

   Every read and write is one of the functions in supabase/migrations, called
   by name. There is no query built here, so there is no query to build wrongly.
   ========================================================================== */

const encoder = new TextEncoder();

/** @returns {Promise<string>} SHA-256 of some text, in hex */
export async function sha256(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(String(text))));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

/** Random letters and digits, none of them easy to mistake for another. */
export function randomCode(length) {
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      // Past the last whole multiple, a remainder would favour the early letters.
      if (b < 256 - (256 % LETTERS.length) && out.length < length) out += LETTERS[b % LETTERS.length];
    }
  }
  return out;
}

/** A database that takes a call and never answers is as good as down. */
const TIMEOUT_MS = 10000;

/** Call the database's functions by name. */
export function makeDb({ url, key, fetch: get = fetch }) {
  const headers = { apikey: key, 'content-type': 'application/json' };
  // The older kind of key is a JWT and is wanted in both places. The new kind
  // is refused in the second.
  if (/^eyJ/.test(key)) headers.authorization = 'Bearer ' + key;
  return {
    async rpc(name, args) {
      const res = await get(url + '/rest/v1/rpc/' + name, { method: 'POST', headers, body: JSON.stringify(args || {}), signal: AbortSignal.timeout(TIMEOUT_MS) });
      const text = await res.text();
      if (!res.ok) throw new Error('db ' + name + ' answered ' + res.status + ': ' + text.slice(0, 300));
      return text ? JSON.parse(text) : null;
    }
  };
}

/** One private bucket, by path. */
export function makeStore({ url, key, bucket, fetch: get = fetch }) {
  const headers = { apikey: key };
  if (/^eyJ/.test(key)) headers.authorization = 'Bearer ' + key;
  const root = url + '/storage/v1/object/';
  const at = function (path) { return root + bucket + '/' + path.split('/').map(encodeURIComponent).join('/'); };
  /** The names in one folder. */
  async function list(folder) {
    const res = await get(root + 'list/' + bucket, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ prefix: folder, limit: 1000 }), signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!res.ok) throw new Error('store list answered ' + res.status);
    return (await res.json()).map(function (f) { return f.name; });
  }
  return {
    ready: Boolean(url && key),
    list,
    async has(path) {
      const cut = path.lastIndexOf('/');
      return (await list(path.slice(0, cut))).includes(path.slice(cut + 1));
    },
    async get(path) {
      const res = await get(at(path), { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) throw new Error('store get answered ' + res.status);
      return { bytes: new Uint8Array(await res.arrayBuffer()), type: res.headers.get('content-type') || 'application/octet-stream' };
    },
    async put(path, bytes, type) {
      const res = await get(at(path), { method: 'POST', headers: { ...headers, 'content-type': type, 'x-upsert': 'true' }, body: bytes, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error('store put answered ' + res.status);
    }
  };
}

/** The visitor's token from the Authorization header, or null. */
export function tokenOf(request) {
  const m = /^Bearer ([A-Za-z0-9]{40})$/.exec(request.headers.get('authorization') || '');
  return m ? m[1] : null;
}

/** Whether somebody who said they are under 18 may still say it was a slip: outright once, and a word that only hints at it every time. */
export function mayCorrect(who) { return !(who.ageSure && who.ageCleared); }

/**
 * One IPv6 connection is given at least a /64 to itself and can use a new
 * address in it for every request, so only that part of one is counted.
 */
function home(address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1];
  if (!/^[0-9a-f:]+$/i.test(address) || !address.includes(':')) return address.slice(0, 100);
  const [front, back] = address.toLowerCase().split('::');
  const groups = front ? front.split(':') : [];
  if (back !== undefined) {
    const rest = back ? back.split(':') : [];
    while (groups.length + rest.length < 8) groups.push('0');
    groups.push(...rest);
  }
  return groups.slice(0, 4).map(function (g) { return g.replace(/^0+(?=.)/, ''); }).join(':') + '::/64';
}

/**
 * The addresses a request came through. The first is the visitor as the host
 * reports them, which somebody calling this server directly can make up; the
 * second is who actually connected, which they cannot. Both are counted.
 */
export function addressesOf(request) {
  const first = home((request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-forwarded-for') || '').split(',')[0].trim());
  const near = home((request.headers.get('cf-connecting-ip') || '').trim());
  return { visitor: first || near || 'unknown', near: near || first || 'unknown' };
}

/**
 * @param {{db: {rpc: Function}}} deps
 */
export function makeBase({ db }) {
  /**
   * Count one act by a visitor's address, against a cap for them and a wider
   * one for whoever connected. See share_ok() in the migration.
   */
  async function addressOk(request, what, cap, nearCap) {
    const { visitor, near } = addressesOf(request);
    const day = new Date().toISOString().slice(0, 10);
    // Salted with the day, so the same address is a different row tomorrow and
    // the table never becomes a list of who came back.
    const mark = function (kind, address) { return sha256(kind + ':' + day + ':' + address); };
    return db.rpc('share_ok', {
      // Together with who connected, so that an address somebody makes up is
      // never counted against the visitor who really has it.
      p_visitor: await mark('v', near + ' ' + visitor),
      p_near: near === visitor ? null : await mark('n', near),
      p_what: what, p_cap: cap, p_near_cap: nearCap
    });
  }

  /**
   * Count one act by one visitor at their address, against a cap for them
   * alone: nobody else's acts use any of it up, whoever connected, and a
   * visitor who starts again as somebody new starts a new count (which is
   * itself capped by address, at 'start').
   */
  async function visitorOk(request, personId, what, cap) {
    const { visitor, near } = addressesOf(request);
    const day = new Date().toISOString().slice(0, 10);
    return db.rpc('share_ok', {
      p_visitor: await sha256('p:' + day + ':' + near + ' ' + visitor + ' ' + personId),
      p_near: null, p_what: what, p_cap: cap, p_near_cap: cap
    });
  }

  return {
    addressOk,
    visitorOk,

    /**
     * Who is asking: { id, plan, until, account, owner, … }, or null when there
     * is no token or it is not one of ours. Throws when the database cannot
     * say, so that nobody is ever treated as being on a plan by accident, or as
     * a stranger because of a hiccup.
     */
    async whoIs(request) {
      const token = tokenOf(request);
      return token ? db.rpc('who_is', { p_token_hash: await sha256(token) }) : null;
    },

    /** Check the caps and record a use, in one step. See spend() in the migration. */
    async spend({ id, kind, units = 1, cost = 0, personCap = null, siteCap = null, per = 'day' }) {
      return db.rpc('spend', { p_person: id, p_kind: kind, p_units: units, p_cost: cost, p_person_cap: personCap, p_site_cap: siteCap, p_per: per });
    },
    /** Give a use back, once. `keepCost` when the work was paid for all the same. */
    async refund(entryId, { keepCost = false } = {}) {
      return db.rpc('refund', { p_entry: entryId, p_keep_cost: keepCost });
    },
    /** Replace a guessed cost with the real one. */
    async settle(entryId, cost) {
      return db.rpc('settle', { p_entry: entryId, p_cost: cost });
    },
    async usedToday({ id, kind, per = 'day' }) {
      return db.rpc('used_today', { p_person: id, p_kind: kind, p_per: per });
    },
    /** What one person has cost since they arrived: { chat: { units, cost }, photo: … } */
    async costTotals(id) {
      return db.rpc('cost_totals', { p_person: id });
    },
    /**
     * For a payment webhook, and nothing a visitor can call.
     * @param {string} id
     * @param {string} plan 'free', 'plus' or 'action'
     * @param {number|null} until when it ends, in seconds since 1970; null ends it now
     * @param {string|null} [customer] the payment service's own id for them
     * @param {{cancelled?: boolean|null, owing?: boolean, charging?: boolean, event?: string|null}} [more]
     *   whether it will not renew (null when nobody said), whether a payment is
     *   overdue, whether anything can still be charged for, which can be so with
     *   no plan left, and the message's own id, which is then applied once
     * @returns {Promise<boolean>} false when there is no such person any more
     */
    async setPlan(id, plan, until, customer = null, { cancelled = null, owing = false, charging = plan !== 'free' && !cancelled, event = null } = {}) {
      return db.rpc('set_plan', {
        p_person: id, p_plan: plan, p_until: until === null ? null : new Date(until * 1000).toISOString(),
        p_source: 'stripe', p_event: event, p_customer: customer, p_cancelled: cancelled, p_owing: owing, p_charging: charging
      });
    },
    /** The payment service's id for them, or null if they have never asked to pay. */
    async customer(id) {
      return db.rpc('customer_of', { p_person: id });
    },
    /** Keep one made for them. Whichever they had first stays, and is what comes back. */
    async setCustomer(id, customer) {
      return db.rpc('set_customer', { p_person: id, p_customer: customer });
    }
  };
}
