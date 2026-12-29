/* ==========================================================================
   Zero Cost AI Dating — utilities and the overlay layer
   Small, dependency-free helpers used by every page: DOM building, formatting,
   geo math, the deterministic SVG avatar generator, plus toasts and modals.
   Nothing here touches the network or storage.
   Exposes: ZC.util, ZC.ui.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  /* ------------------------------------------------------------------------
     1. DOM helpers
     ------------------------------------------------------------------------ */

  /**
   * querySelector shorthand.
   * @param {string} sel CSS selector
   * @param {ParentNode} [root=document] search root
   * @returns {Element|null}
   */
  function $(sel, root) {
    return (root || document).querySelector(sel);
  }

  /**
   * querySelectorAll shorthand, returned as a real array.
   * @param {string} sel CSS selector
   * @param {ParentNode} [root=document] search root
   * @returns {Element[]}
   */
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  const DOM_PROP_KEYS = { class: 1, className: 1, text: 1, html: 1, attrs: 1, on: 1, style: 1, dataset: 1 };

  /**
   * Build an element.
   * Supported props: `class` (string|string[]), `text` (safe text content),
   * `attrs` ({name: value}), `on` ({event: handler}), `style` ({prop: value},
   * applied via CSSOM so the shipped CSP stays happy), `dataset` ({key: value}).
   * Any other scalar prop is set as an attribute, so el('input', {type:'email'})
   * does the obvious thing.
   *
   * There is deliberately no `html` prop. There used to be one — `node.innerHTML
   * = String(p.html)`, documented as "TRUSTED markup only" — and nothing in this
   * repository ever passed it. That is the worst shape a sink can have: the one
   * line in the project that can inject markup, sitting in the helper every page
   * builds every node with, kept alive by a comment asking future readers to be
   * careful. A rule nobody can break is better than a rule everybody is asked to
   * remember, so the line is gone and tests/injection.test.js fails the build if
   * it or any relative comes back. `html` stays in DOM_PROP_KEYS below so that
   * passing it is inert rather than becoming a stray attribute.
   * @param {string} tag tag name
   * @param {Object} [props={}] see above
   * @param {(Node|string|number|Array)} [children=[]] appended in order
   * @returns {HTMLElement}
   */
  function el(tag, props, children) {
    const node = document.createElement(tag);
    const p = props || {};

    if (p.class) node.className = Array.isArray(p.class) ? p.class.filter(Boolean).join(' ') : String(p.class);
    if (p.className) node.className = String(p.className);
    if (p.text !== undefined && p.text !== null) node.textContent = String(p.text);

    if (p.attrs) {
      Object.keys(p.attrs).forEach(function (name) {
        const value = p.attrs[name];
        if (value === null || value === undefined || value === false) return;
        node.setAttribute(name, value === true ? '' : String(value));
      });
    }

    if (p.style) {
      Object.keys(p.style).forEach(function (prop) {
        const value = p.style[prop];
        if (value === null || value === undefined) return;
        node.style.setProperty(prop, String(value));
      });
    }

    if (p.dataset) {
      Object.keys(p.dataset).forEach(function (key) {
        const value = p.dataset[key];
        if (value === null || value === undefined) return;
        node.dataset[key] = String(value);
      });
    }

    if (p.on) {
      Object.keys(p.on).forEach(function (evt) {
        if (typeof p.on[evt] === 'function') node.addEventListener(evt, p.on[evt]);
      });
    }

    // Leftover scalar props become plain attributes.
    Object.keys(p).forEach(function (key) {
      if (DOM_PROP_KEYS[key]) return;
      const value = p[key];
      const t = typeof value;
      if (t !== 'string' && t !== 'number' && t !== 'boolean') return;
      if (value === false) return;
      node.setAttribute(key, value === true ? '' : String(value));
    });

    appendChildren(node, children);
    return node;
  }

  /**
   * Append children, flattening arrays and turning primitives into text nodes.
   * @param {Node} parent target node
   * @param {*} children node, string, number or (nested) array of those
   * @returns {Node} the parent
   */
  function appendChildren(parent, children) {
    if (children === null || children === undefined || children === false) return parent;
    if (Array.isArray(children)) {
      children.forEach(function (child) { appendChildren(parent, child); });
      return parent;
    }
    if (children instanceof Node) {
      parent.appendChild(children);
      return parent;
    }
    parent.appendChild(document.createTextNode(String(children)));
    return parent;
  }

  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  /**
   * Escape a string for safe inclusion in markup. Prefer `text:`/textContent;
   * this exists for the rare case where a string is composed into trusted HTML.
   * @param {*} str value to escape
   * @returns {string}
   */
  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str).replace(/[&<>"']/g, function (ch) {
      return HTML_ESCAPES[ch];
    });
  }

  // The helpers that keep text written in either direction from turning the
  // rest of a line around (withoutDirectionControls, isolate, visibleText and
  // the composer's isolate-aware editing) are in text-direction.js, which only
  // the demo's pages load: no companion page calls any of them.

  /* ------------------------------------------------------------------------
     2. Numbers, timing and ids
     ------------------------------------------------------------------------ */

  /**
   * Constrain a number to a range. Non-numeric input yields `lo`.
   * @param {number} n value
   * @param {number} lo lower bound
   * @param {number} hi upper bound
   * @returns {number}
   */
  function clamp(n, lo, hi) {
    const value = Number(n);
    if (!isFinite(value)) return lo;
    return value < lo ? lo : value > hi ? hi : value;
  }

  /**
   * Delay a call until `ms` have passed without another call.
   * The returned function exposes `.cancel()`.
   * @param {Function} fn function to debounce
   * @param {number} ms quiet period in milliseconds
   * @returns {Function}
   */
  function debounce(fn, ms) {
    let timer = null;
    function debounced() {
      const args = arguments;
      const self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(self, args);
      }, ms);
    }
    debounced.cancel = function () {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    return debounced;
  }

  /**
   * Run at most once per `ms`, leading edge, with a trailing call for the last
   * invocation that arrived during the cooldown.
   * @param {Function} fn function to throttle
   * @param {number} ms cooldown in milliseconds
   * @returns {Function}
   */
  function throttle(fn, ms) {
    let last = 0;
    let timer = null;
    let pending = null;
    function invoke(self, args) {
      last = Date.now();
      fn.apply(self, args);
    }
    function throttled() {
      const args = arguments;
      const self = this;
      const elapsed = Date.now() - last;
      if (elapsed >= ms) {
        if (timer) { clearTimeout(timer); timer = null; }
        invoke(self, args);
        return;
      }
      pending = { self: self, args: args };
      if (timer) return;
      timer = setTimeout(function () {
        timer = null;
        if (pending) {
          const call = pending;
          pending = null;
          invoke(call.self, call.args);
        }
      }, ms - elapsed);
    }
    throttled.cancel = function () {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    };
    return throttled;
  }

  const UID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

  /**
   * A random 20-character id (crypto-backed where available).
   * @returns {string}
   */
  function uid() {
    let out = '';
    let i;
    const c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.getRandomValues === 'function') {
      const bytes = new Uint8Array(20);
      c.getRandomValues(bytes);
      for (i = 0; i < 20; i += 1) out += UID_ALPHABET[bytes[i] % UID_ALPHABET.length];
      return out;
    }
    for (i = 0; i < 20; i += 1) out += UID_ALPHABET[Math.floor(Math.random() * UID_ALPHABET.length)];
    return out;
  }

  /**
   * Sleep for `ms` milliseconds.
   * @param {number} ms delay
   * @returns {Promise<void>}
   */
  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, Number(ms) || 0)); });
  }

  /* ------------------------------------------------------------------------
     3. Dates
     ------------------------------------------------------------------------ */

  const PLAIN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  /**
   * Coerce anything date-ish (Date, ISO string, epoch ms, Firestore Timestamp)
   * into a Date, or null when it cannot be parsed.
   * @param {*} value date-like value
   * @returns {Date|null}
   */
  function toDate(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value === 'object' && typeof value.toDate === 'function') {
      try {
        const converted = value.toDate();
        return converted instanceof Date && !isNaN(converted.getTime()) ? converted : null;
      } catch (err) {
        return null;
      }
    }
    if (typeof value === 'number') {
      const fromNumber = new Date(value);
      return isNaN(fromNumber.getTime()) ? null : fromNumber;
    }
    const str = String(value);
    const plain = PLAIN_DATE_RE.exec(str);
    // Bare YYYY-MM-DD is parsed as UTC by the spec; treat it as a local calendar day.
    // The parts go in through setFullYear, not the Date constructor, which
    // reads a year from 0 to 99 as 1900 to 1999. A birthdate typed with a
    // two-digit year comes out of the date box as 0008-06-15, and the
    // constructor made that 15 June 1908: an age of 118, which the profile
    // saved and published. setFullYear takes the year as written and rolls
    // an impossible month or day over the same way the constructor does.
    if (plain) {
      const local = new Date(2000, 0, 1);
      local.setFullYear(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3]));
      return isNaN(local.getTime()) ? null : local;
    }
    const parsed = new Date(str);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  /**
   * Today's local calendar day as 'YYYY-MM-DD' — the key daily usage resets on.
   * @param {*} [dateLike] optional date to key instead of now
   * @returns {string}
   */
  function todayKey(dateLike) {
    const d = dateLike ? toDate(dateLike) || new Date() : new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /**
   * Whole years between a birthdate and today.
   * @param {string} iso 'YYYY-MM-DD' (other date-like values also accepted)
   * @returns {number|null} age in years, or null when unparseable/absurd
   */
  function ageFromBirthdate(iso) {
    const born = toDate(iso);
    if (!born) return null;
    const now = new Date();
    let age = now.getFullYear() - born.getFullYear();
    const monthDelta = now.getMonth() - born.getMonth();
    if (monthDelta < 0 || (monthDelta === 0 && now.getDate() < born.getDate())) age -= 1;
    return age >= 0 && age <= 130 ? age : null;
  }

  const MINUTE = 60000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  /**
   * Compact relative time: 'just now', '4m', '3h', '2d', then '5 Mar'.
   * @param {*} dateLike date-like value
   * @returns {string} empty string when unparseable
   */
  function timeAgo(dateLike) {
    const d = toDate(dateLike);
    if (!d) return '';
    const diff = Date.now() - d.getTime();
    if (diff < 45000) return 'just now';
    if (diff < HOUR) return Math.max(1, Math.round(diff / MINUTE)) + 'm';
    if (diff < DAY) return Math.max(1, Math.floor(diff / HOUR)) + 'h';
    if (diff < 7 * DAY) return Math.max(1, Math.floor(diff / DAY)) + 'd';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  /**
   * Locale date, e.g. '5 Mar 2026'.
   * @param {*} dateLike date-like value
   * @returns {string}
   */
  function fmtDate(dateLike) {
    const d = toDate(dateLike);
    if (!d) return '';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  /**
   * Locale clock time, e.g. '9:04 PM'.
   * @param {*} dateLike date-like value
   * @returns {string}
   */
  function fmtTime(dateLike) {
    const d = toDate(dateLike);
    if (!d) return '';
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  /* ------------------------------------------------------------------------
     4. Geo + hashing
     ------------------------------------------------------------------------ */

  const EARTH_RADIUS_KM = 6371;

  function toRad(deg) {
    return (deg * Math.PI) / 180;
  }

  /**
   * Great-circle distance between two {lat, lng} points.
   * @param {{lat:number,lng:number}} a first point
   * @param {{lat:number,lng:number}} b second point
   * @returns {number|null} kilometres, or null when either point is missing
   */
  function haversineKm(a, b) {
    if (!a || !b) return null;
    const lat1 = Number(a.lat);
    const lng1 = Number(a.lng);
    const lat2 = Number(b.lat);
    const lng2 = Number(b.lng);
    if (!isFinite(lat1) || !isFinite(lng1) || !isFinite(lat2) || !isFinite(lng2)) return null;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /**
   * Stable 32-bit unsigned hash (FNV-1a). Used for avatars and any place that
   * needs "random but the same every time".
   * @param {*} str value to hash
   * @returns {number} 0..4294967295
   */
  function hashString(str) {
    const s = String(str === null || str === undefined ? '' : str);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /* ------------------------------------------------------------------------
     5. Avatars
     ------------------------------------------------------------------------ */

  /**
   * Up to two uppercase initials from a name. Code-point aware so emoji and
   * non-Latin names do not get sliced in half.
   * @param {string} name display name
   * @returns {string} e.g. 'AR', or '?' when nothing usable
   */
  function initials(name) {
    const words = String(name === null || name === undefined ? '' : name)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!words.length) return '?';
    const first = Array.from(words[0])[0] || '';
    const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] || '') : '';
    const out = (first + last).toUpperCase();
    return out || '?';
  }

  function escapeXml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Deterministic 400x400 gradient avatar as an SVG data URI. The same seed
   * always produces the same picture — this is how the app ships "photos"
   * without Cloud Storage. URI-encoded (never base64) so non-Latin initials work.
   * @param {string} seedString stable seed, usually a uid
   * @param {string} [name] name the initials are drawn from
   * @returns {string} data:image/svg+xml,... URI
   */
  function avatarDataUri(seedString, name) {
    const h = hashString(seedString);
    const hueA = h % 360;
    const hueB = (hueA + 35 + ((h >>> 9) % 90)) % 360;
    const sat = 58 + ((h >>> 17) % 22);
    const lightA = 46 + ((h >>> 23) % 12);
    const lightB = 30 + ((h >>> 5) % 14);
    const text = escapeXml(initials(name || seedString));
    const gradId = 'g' + h.toString(36);

    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">' +
      '<defs><linearGradient id="' + gradId + '" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="hsl(' + hueA + ',' + sat + '%,' + lightA + '%)"/>' +
      '<stop offset="1" stop-color="hsl(' + hueB + ',' + sat + '%,' + lightB + '%)"/>' +
      '</linearGradient></defs>' +
      '<rect width="400" height="400" fill="url(#' + gradId + ')"/>' +
      '<circle cx="320" cy="86" r="150" fill="#ffffff" opacity="0.10"/>' +
      '<circle cx="70" cy="350" r="120" fill="#000000" opacity="0.08"/>' +
      '<text x="200" y="200" text-anchor="middle" dominant-baseline="central" ' +
      'font-family="ui-sans-serif, -apple-system, Segoe UI, Roboto, sans-serif" ' +
      'font-size="150" font-weight="600" fill="#ffffff" fill-opacity="0.94">' + text + '</text>' +
      '</svg>';

    return 'data:image/svg+xml,' + encodeURIComponent(svg);
  }

  /**
   * The demo profiles that ship an illustrated portrait in img/people/, drawn
   * by scripts/build-portraits.js from seed/portraits.json. Every one is a
   * fictional person and an illustration, never a photo. demo-you is left out
   * on purpose: it is the visitor's own profile, and keeps its monogram until
   * they link a photo of their own. tests/portraits.test.js holds this list,
   * the table and the files on disk to each other.
   */
  const PORTRAIT_UIDS = Object.freeze([
    'adaeze-nwosu', 'amara-osei', 'bea-ferreira', 'bram-de-vries', 'camille-rousseau',
    'devin-alvarez', 'diego-salcedo', 'elliot-vance', 'fatima-bennani', 'gil-abernathy',
    'grace-tanaka-boyd', 'hana-bergstrom', 'isaiah-brooks', 'jonah-kimball', 'kofi-mensah',
    'lucia-moreno', 'marcus-deleon', 'maya-okonkwo', 'nadia-haddad', 'noor-rahimi',
    'oliver-nakamura', 'priya-raghunathan', 'rin-matsuda', 'sam-whitfield', 'simone-beaulieu',
    'solveig-ramirez', 'terrence-wu', 'tess-kowalczyk', 'theo-lindqvist', 'wren-alsop',
    'yuki-sorensen'
  ]);

  /**
   * Each portrait's version: a short hash of the file's bytes, keyed by its
   * name without `.svg`. vercel.json lets the browser keep a picture whose
   * address carries `?v=` for a year without asking again, so a portrait
   * redrawn under the same name has to be asked for at a new address, or a
   * visitor who saw the old one keeps that face for a year.
   * scripts/build-companions.js writes this table from the files, and
   * `npm run check:companions` fails when it is out of date.
   */
  // portrait versions: written by scripts/build-companions.js
  const PORTRAIT_VERSIONS = Object.freeze({
    'adaeze-nwosu-card': '839705a4',
    'adaeze-nwosu-cut': 'dd823cce',
    'adaeze-nwosu': '3785e436',
    'amara-osei-card': 'c3b825b9',
    'amara-osei-cut': 'd84f8797',
    'amara-osei': 'eb9c691a',
    'bea-ferreira-card': '6b74c226',
    'bea-ferreira-cut': '6a0d7f0b',
    'bea-ferreira': '4a1aabbe',
    'bram-de-vries-card': 'f9feb6e7',
    'bram-de-vries-cut': '91c7ba8a',
    'bram-de-vries': 'c467e98c',
    'camille-rousseau-card': '1dc0e66e',
    'camille-rousseau-cut': 'a66cec2a',
    'camille-rousseau': 'eed11b5b',
    'devin-alvarez-card': 'bcbfed03',
    'devin-alvarez-cut': '4e3f422e',
    'devin-alvarez': 'f58fe3d3',
    'diego-salcedo-card': '93212904',
    'diego-salcedo-cut': 'ccc1f63c',
    'diego-salcedo': 'ea8d4021',
    'elliot-vance-card': 'b92f78af',
    'elliot-vance-cut': '312e5567',
    'elliot-vance': 'b8aa74ba',
    'fatima-bennani-card': 'e928d0ac',
    'fatima-bennani-cut': 'f14b37dd',
    'fatima-bennani': '977cc79f',
    'gil-abernathy-card': '0ccd42b8',
    'gil-abernathy-cut': '3dfcf5e6',
    'gil-abernathy': '0ee50d85',
    'grace-tanaka-boyd-card': '4ac78e5b',
    'grace-tanaka-boyd-cut': '509ed7e7',
    'grace-tanaka-boyd': 'd4e80f35',
    'hana-bergstrom-card': '4b676926',
    'hana-bergstrom-cut': 'f5a542df',
    'hana-bergstrom': '01b20016',
    'isaiah-brooks-card': 'ff139746',
    'isaiah-brooks-cut': '643395a8',
    'isaiah-brooks': '98135dfb',
    'jonah-kimball-card': '31c94459',
    'jonah-kimball-cut': '5eb5e85e',
    'jonah-kimball': '7b60033d',
    'kofi-mensah-card': 'eb691494',
    'kofi-mensah-cut': 'ffc4c287',
    'kofi-mensah': '2ea1e385',
    'lucia-moreno-card': 'df2b7978',
    'lucia-moreno-cut': '48b20968',
    'lucia-moreno': 'd78be523',
    'marcus-deleon-card': 'e89087fc',
    'marcus-deleon-cut': 'e67da9b1',
    'marcus-deleon': '1bdcedeb',
    'maya-okonkwo-card': 'd8357447',
    'maya-okonkwo-cut': '07fb0481',
    'maya-okonkwo': 'f840da5f',
    'nadia-haddad-card': 'b0b51bb8',
    'nadia-haddad-cut': '4cc56d09',
    'nadia-haddad': '070925b6',
    'noor-rahimi-card': '1326e1ae',
    'noor-rahimi-cut': '8f6e7c0e',
    'noor-rahimi': 'f244e682',
    'oliver-nakamura-card': '5d8b8793',
    'oliver-nakamura-cut': '136c1791',
    'oliver-nakamura': '7782bb2d',
    'priya-raghunathan-card': '1530a5cd',
    'priya-raghunathan-cut': 'a5df3dd9',
    'priya-raghunathan': 'fdc1c48c',
    'rin-matsuda-card': 'f7edf496',
    'rin-matsuda-cut': 'd81130f9',
    'rin-matsuda': '9cf02d8a',
    'sam-whitfield-card': '942b924f',
    'sam-whitfield-cut': '5f3cdbe7',
    'sam-whitfield': 'b04163f0',
    'simone-beaulieu-card': '507a0ca3',
    'simone-beaulieu-cut': '99810445',
    'simone-beaulieu': 'c1388361',
    'solveig-ramirez-card': '4f442bdb',
    'solveig-ramirez-cut': 'a3d99671',
    'solveig-ramirez': '27614128',
    'terrence-wu-card': 'bbdb9edb',
    'terrence-wu-cut': 'ed046b41',
    'terrence-wu': '493f5ccd',
    'tess-kowalczyk-card': 'dec336ff',
    'tess-kowalczyk-cut': '167887d8',
    'tess-kowalczyk': 'ada4f2c6',
    'theo-lindqvist-card': '7f05aec2',
    'theo-lindqvist-cut': 'e59710a6',
    'theo-lindqvist': 'fe416e37',
    'wren-alsop-card': '948e70a5',
    'wren-alsop-cut': 'cd0fd1bc',
    'wren-alsop': '6f5c4982',
    'yuki-sorensen-card': '0f740c24',
    'yuki-sorensen-cut': 'c3c1f7e7',
    'yuki-sorensen': '0c377c93'
  });
  // /portrait versions

  /**
   * The bundled portrait for a demo profile, or null when it has none. The
   * path is relative, so it resolves under a subpath deployment too, and it
   * carries the file's version (PORTRAIT_VERSIONS above).
   * @param {string} uid profile id
   * @param {string} [shape] 'card' for the tall swipe-card picture, 'cut' for
   *   the one with nothing behind them; anything else for the square one round
   *   avatars use
   * @returns {string|null} e.g. 'img/people/maya-okonkwo.svg?v=1a2b3c4d'
   */
  function portraitOf(uid, shape) {
    if (typeof uid !== 'string' || PORTRAIT_UIDS.indexOf(uid) === -1) return null;
    const file = uid + (shape === 'card' || shape === 'cut' ? '-' + shape : '');
    const v = Object.prototype.hasOwnProperty.call(PORTRAIT_VERSIONS, file) ? '?v=' + PORTRAIT_VERSIONS[file] : '';
    return 'img/people/' + file + '.svg' + v;
  }

  // Photo links that have failed to load on this page (see photoFallback).
  const unloadedPhotos = Object.create(null);

  /**
   * The image to show for a profile: their first https photo, unless it has
   * failed to load on this page, else the bundled portrait a demo profile
   * ships with, else a generated avatar. Accepts a whole UserDoc or a bare
   * `profile` object. An <img> drawn with it takes photoFallback(profile,
   * shape) as its `error` listener.
   * @param {Object} profile UserDoc or UserDoc.profile
   * @param {string} [shape] 'card' on the swipe card, whose text covers the
   *   lower part of the picture; a linked photo is the same either way
   * @returns {string} image URL, relative path or data URI
   */
  function photoOf(profile, shape) {
    if (!profile) return avatarDataUri('anonymous', '');
    const inner = (profile.profile && typeof profile.profile === 'object') ? profile.profile : profile;
    const photos = Array.isArray(inner.photos) ? inner.photos : [];
    for (let i = 0; i < photos.length; i += 1) {
      const url = typeof photos[i] === 'string' ? photos[i].trim() : '';
      // https only — http images would be blocked and are a privacy leak anyway.
      if (/^https:\/\//i.test(url)) return unloadedPhotos[url] ? standInOf(profile, shape) : url;
    }
    return standInOf(profile, shape);
  }

  /**
   * What a profile is drawn with when it links no photo, or one that does not
   * load: the bundled portrait a demo profile ships with, else a generated
   * avatar.
   * @param {Object} profile UserDoc or UserDoc.profile
   * @param {string} [shape] as photoOf takes it
   * @returns {string} relative path or data URI
   */
  function standInOf(profile, shape) {
    if (!profile) return avatarDataUri('anonymous', '');
    const inner = (profile.profile && typeof profile.profile === 'object') ? profile.profile : profile;
    const portrait = portraitOf(profile.uid || inner.uid, shape);
    if (portrait) return portrait;
    const seed = profile.uid || inner.uid || profile.displayName || 'zc';
    return avatarDataUri(seed, profile.displayName || inner.displayName || '');
  }

  /**
   * The `error` listener for an <img> drawn with photoOf(profile, shape): it
   * puts the profile's stand-in in the photo's place, and photoOf gives the
   * stand-in for that link from then on, until the page is loaded again. The
   * profile editor's preview, which is "what people swipe on", already fell
   * back so (setImage and brokenPhotos in profile.js), and Add photo says "If
   * the preview shows your avatar instead, the link did not load". It acts
   * only on an <img> broken as it runs (complete, with no natural width): the
   * conversation header keeps one <img> from one conversation to the next,
   * and an error for the last link that had not yet been fired when the next
   * link was set would otherwise mark that link failed, still loading or
   * already drawn, and put its stand-in up until the page is loaded again.
   * Everywhere
   * else the link was drawn as it was: measured in demo mode with a photo link
   * the host answered 404 for, the deck's card drew Chromium's broken-image
   * icon in its corner over an empty picture, 382x478 at 1280x800 and 356x494
   * at 390x844, and so did the match burst, the new-matches strip, who liked
   * you, the conversation rows and header and a match's full card, at both
   * sizes. And remembered, because a page draws the same link again: with
   * only the listener, every message sent in an open conversation set its
   * header back to the dead link and asked the host for it once more, and
   * the header had no picture loaded for a frame before the stand-in came
   * back, at both sizes. A stand-in that does not load either is left as it
   * is.
   * @param {Object} profile UserDoc or UserDoc.profile
   * @param {string} [shape] as photoOf takes it
   * @returns {function(Event): void}
   */
  function photoFallback(profile, shape) {
    return function (event) {
      const img = event && event.currentTarget;
      if (!img || img.complete === false || img.naturalWidth > 0) return;
      const src = img.getAttribute('src') || '';
      const back = standInOf(profile, shape);
      if (src === back) return;
      unloadedPhotos[src] = true;
      img.setAttribute('src', back);
    };
  }

  /* ------------------------------------------------------------------------
     6. URL
     ------------------------------------------------------------------------ */

  /**
   * Read a query-string parameter from the current URL.
   * @param {string} name parameter name
   * @param {string} [search] optional search string to read instead
   * @returns {string|null}
   */
  function qs(name, search) {
    try {
      return new URLSearchParams(search === undefined ? window.location.search : search).get(name);
    } catch (err) {
      return null;
    }
  }

  ZC.util = {
    $: $,
    $$: $$,
    el: el,
    append: appendChildren,
    escapeHtml: escapeHtml,
    clamp: clamp,
    debounce: debounce,
    throttle: throttle,
    uid: uid,
    sleep: sleep,
    toDate: toDate,
    todayKey: todayKey,
    ageFromBirthdate: ageFromBirthdate,
    timeAgo: timeAgo,
    fmtDate: fmtDate,
    fmtTime: fmtTime,
    haversineKm: haversineKm,
    hashString: hashString,
    initials: initials,
    avatarDataUri: avatarDataUri,
    portraitOf: portraitOf,
    photoOf: photoOf,
    photoFallback: photoFallback,
    qs: qs
  };

  /* ========================================================================
     7. ZC.ui — toasts
     ======================================================================== */

  const TOAST_KINDS = { info: 1, success: 1, warn: 1, error: 1 };

  /**
   * Create (once) and return the live region every toast is appended to.
   * @returns {HTMLElement} the .toast-host element
   */
  function mountToastHost() {
    let host = document.querySelector('.toast-host');
    if (host) return host;
    host = el('div', {
      class: 'toast-host',
      attrs: { role: 'region', 'aria-live': 'polite', 'aria-label': 'Notifications' }
    });
    (document.body || document.documentElement).appendChild(host);
    return host;
  }

  /**
   * Show a transient message. Click dismisses it early.
   * @param {string} message text to show (inserted as text, never markup)
   * @param {'info'|'success'|'warn'|'error'} [kind='info'] visual tone
   * @param {number} [ms=3200] lifetime in milliseconds
   * @returns {Function} dismiss the toast immediately
   */
  function toast(message, kind, ms) {
    const tone = TOAST_KINDS[kind] ? kind : 'info';
    const life = typeof ms === 'number' && isFinite(ms) ? ms : 3200;
    const host = mountToastHost();
    const node = el('div', {
      class: 'toast toast-' + tone,
      text: message === null || message === undefined ? '' : String(message),
      attrs: { role: tone === 'error' ? 'alert' : 'status' }
    });
    host.appendChild(node);

    let done = false;
    function dismiss() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Fade out via CSSOM (inline style attributes are forbidden by the CSP,
      // but setting properties from script is fine).
      node.style.setProperty('opacity', '0');
      node.style.setProperty('transform', 'translateY(8px)');
      setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 220);
    }

    const timer = setTimeout(dismiss, Math.max(600, life));
    node.addEventListener('click', dismiss);
    return dismiss;
  }

  /* ------------------------------------------------------------------------
     8. ZC.ui — modals (focus-trapped, Escape/backdrop dismissable)
     ------------------------------------------------------------------------ */

  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  let openModals = 0;
  let savedOverflow = '';
  // The answer of the dialog that is open, while one is (see modal).
  let showing = null;

  // When the last two presses on the page were let up, or went down while one
  // is still held, and where on the screen they went down and were let up (a
  // press still held counts as let up where it went down), heard on the
  // document before anything inside it hears them (see leftOverPresses). The
  // unit tests load this file in Node, where there is no document to hear.
  let lastPress = null;
  let pressBefore = null;
  // How far on the screen a finger can slide and still tap (see
  // leftOverPresses), and where each finger or pen on the page went down, by
  // its pointerId, until it lifts or is cancelled.
  const TAP_SLOP_PX = 15;
  const pointersDown = new Map();
  if (typeof document !== 'undefined') {
    document.addEventListener('mousedown', function (event) {
      pressBefore = lastPress;
      lastPress = {
        event: event, at: event.timeStamp,
        x: event.screenX, y: event.screenY, upX: event.screenX, upY: event.screenY
      };
    }, true);
    // A press held down is timed from its release, when its click opens what
    // it opens, and one that slid while it was held is placed where it was let
    // up as well as where it went down (see leftOverPresses).
    document.addEventListener('mouseup', function (event) {
      if (!lastPress || event.timeStamp <= lastPress.at) return;
      lastPress.at = event.timeStamp;
      lastPress.upX = event.screenX;
      lastPress.upY = event.screenY;
    }, true);
    // A finger's drag of the card sends pointer events and no mousedown or
    // mouseup, so a finger or a pen that lifts more than 15px from where it
    // went down is a press of its own, timed from when it lifted and placed
    // where it went down and where it lifted. A tap, inside the 15px, is left
    // to its own mousedown and mouseup, and the mouse to its own (see
    // leftOverPresses).
    document.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse') return;
      pointersDown.set(event.pointerId, { x: event.screenX, y: event.screenY });
    }, true);
    document.addEventListener('pointercancel', function (event) {
      pointersDown.delete(event.pointerId);
    }, true);
    document.addEventListener('pointerup', function (event) {
      const down = pointersDown.get(event.pointerId);
      pointersDown.delete(event.pointerId);
      if (!down || event.pointerType === 'mouse') return;
      if (Math.hypot(event.screenX - down.x, event.screenY - down.y) <= TAP_SLOP_PX) return;
      pressBefore = lastPress;
      lastPress = {
        event: event, at: event.timeStamp,
        x: down.x, y: down.y, upX: event.screenX, upY: event.screenY
      };
    }, true);
  }

  // How soon after the press before it was let up, in milliseconds, and how
  // near on the screen (screenX and screenY) to where that one went down or
  // was let up, a press can come and still be the rest of a run.
  const RUN_MS = 500;
  const RUN_PX = 48;

  /**
   * Tell the presses of a run that began before a dialog opened from the press
   * that begins a click in it (see modal, where a double-click went on into
   * the dialog its first click opened). A press is the rest of such a run when
   * the browser counts it on from the press before it (`detail` above 1), and
   * also when it comes within half a second after the press before it was let
   * up, if a press of the run has been let go here already or if it lands
   * within 48px on the screen of where that one went down or was let up.
   *
   * The count alone missed some. Chromium counts quick taps on one spot 1, 2,
   * 3 and then 1 again: measured with taps 60, 150, 250 and 350 ms apart (with
   * 450 ms between them, every tap counted 1). So at 390x844 with touch on,
   * the fourth of four taps 100 ms apart on an offer's "Block and unmatch"
   * pressed the "Block and unmatch" of the confirmation that the first had
   * opened, and the person was blocked and unmatched with no second decision,
   * in demo mode and in firebase mode, where users/{uid}.blocked held them and
   * their match was gone. The fourth on the Cancel of the first of two offers
   * turned the second down, and the fourth beside the first closed the second.
   * On the settings page Retract, and on the plans page Switch to Premium and
   * Switch back to Free, were each answered yes by the fourth tap, with the
   * opener scrolled under the confirmation's own button. The same counts sent
   * with the mouse, 1, 2, 3 and 1, blocked at 390x844 and at 1280x800.
   *
   * Nor does the count reach as far as a finger's second tap. Chromium counts
   * a second tap 1 when it lands more than 20px from the first, however soon:
   * 100 and 250 ms after it, it was counted 2 at 20px and 1 at 21px. So at
   * 390x844 with touch on, the second of two taps 100 ms apart, 21, 25, 30 or
   * 45px along an offer's "Block and unmatch", blocked and unmatched the
   * person, and at 21 and 30px it did in firebase mode too; 25px along the
   * Cancel of the first of two offers, or 25px off beside it, it turned the
   * second down or closed it; and 21px off, it answered Retract, Switch to
   * Premium and Switch back to Free yes. Two presses with the mouse, counted
   * 1 and 1, the second 21 or 30px off, did the same at 390x844 and at
   * 1280x800.
   *
   * The time alone let go too many. With every press within half a second of
   * the one before it let go, the browser suite's presses on another of a
   * dialog's buttons, made as soon as it had finished sliding in, were let go
   * too: at 390x844, 05 could not get to its first check, and 03 stopped part
   * way through. So a press counted 1 that lands more than 48px from where
   * the one before it went down and from where it was let up, with no press
   * of the run let go here, is taken for one aimed at what it lands on. 48px
   * is past the farthest second tap measured to answer, 45px along an offer's
   * "Block and unmatch", and more than twice Chromium's 20px; a second tap
   * 49px along it still blocked. The suite's quick presses that landed 21 to
   * 39px from the press before, on a full card's Close, an offer's "Block and
   * unmatch" and a confirmation's Cancel or "Block and unmatch", now wait out
   * the half second first (h.waitOutRun in e2e/harness.js). The nearest of
   * the others landed 56px away, a confirmation's Unmatch from the Unmatch
   * of the conversation's menu that opened it, at 390x844, and it waits now
   * too: on a loaded machine Playwright pressed the menu while it was still
   * drawn on its first frame, 16px below where it settles, 40px from the
   * confirmation's Unmatch, and the confirmation let that press go and
   * stayed up (03-matches.e2e.js). Half a second is longer than Chromium
   * ran taps on for.
   *
   * Where a press lands is read on the screen (screenX and screenY), not in
   * the page (clientX and clientY), which can move under the finger between
   * two taps. At 390x844 with touch on, while a liked card flew out of the
   * deck, the page was laid out 1102px by 2385px wide and tall, with the part
   * on the screen in its middle, and the match burst across all of it: a tap
   * on "Keep swiping" 21, 30 or 45px from where ♥ had been tapped came 827 to
   * 836px from it in the page, and closed the burst.
   *
   * The half second is counted from when the press before was let up, which
   * is when its click opens what it opens. It was counted from when that
   * press went down, so a first press held 450 or 700 ms on an offer's "Block
   * and unmatch", then a second, counted 1, on the same spot 100 ms after it
   * was let up, pressed the "Block and unmatch" of the confirmation the first
   * had opened, and the person was blocked and unmatched with no second
   * decision, at 390x844 and at 1280x800. With the first held 700 ms, the
   * same two presses on the Cancel or the × of the first of two offers turned
   * the second offer down at both sizes; on Switch to Premium at 1280x800,
   * and on Retract and Switch back to Free at 390x844, they answered it yes;
   * and on ♥ the second closed the match burst at 1280x800 and took the focus
   * out of it at 390x844. A finger's press comes with its release, when it
   * lifts, however long it was held, so taps were timed from there already.
   *
   * Where the press before was let up counts as well as where it went down.
   * Only where it went down was counted, so a first press held 700 ms on an
   * offer's "Block and unmatch" that slid 60px along the button, and was let
   * up still on it, then a second, counted 1, where the first was let up,
   * 100 ms after, pressed the "Block and unmatch" of the confirmation the
   * first had opened, and the person was blocked and unmatched with no second
   * decision, at 390x844 and at 1280x800, in demo mode and in firebase mode.
   * The first held 100 ms and slid 60px, or held 450 ms and slid 50px, did
   * the same. And with a liker on top of the deck, a drag of the card 180px
   * to the right with the mouse raised the match burst 6 to 12 ms after it
   * was let up, and a press counted 1 where it was let up, 100 ms after,
   * closed the burst at 390x844 and took the focus out of it at 1280x800.
   *
   * A finger's drag is a press as well. On a plain page at 390x844 with
   * touch on, a finger that slid up to 15px was a tap, whose mousedown,
   * mouseup and click came together where it lifted, right after its
   * pointerup; one that slid 16px or more along a button was cancelled
   * (pointercancel), with no click; and on a box that takes no scroll
   * (touch-action: none, as the deck's card has), it lifted with a pointerup
   * and no mouse events at all. So while a press was heard by its mousedown
   * and mouseup alone, a finger's swipe of the card was no press: with a
   * liker on top, a swipe 150px to the right raised the burst, and a tap
   * where the finger lifted, 192 to 341 ms after, opened the conversation
   * from the opener it landed on, at 390x844 with touch on; lifted on "Open
   * the conversation", a tap 187 ms after opened it too, and lifted on "Keep
   * swiping", one 191 ms after closed the burst. Now a finger or a pen that
   * lifts more than 15px from where it went down is a press of its own,
   * placed where it went down and where it lifted, and timed from the lift.
   * A tap is left to its own mousedown and mouseup: with every lift taken
   * for a press, a tap's own pointerup was the press before its mousedown,
   * and a tap on "Keep swiping" after the half second was let go too. A pen
   * driven through CDP (Input.dispatchMouseEvent with pointerType pen) sent
   * its mousedown and mouseup as the mouse does, after slides of 0 to 150px,
   * so for such a pen the pointerup says again where and when the same press
   * was let up.
   *
   * One is made for each dialog as it opens, and every press and every click
   * in it are put to it: press() says whether a press is let go, and click()
   * whether a click is stopped, which it is when it is counted above 1, or when
   * the press it ends was let go. Once a press has begun a click in the dialog,
   * nothing is. A click made with Enter or Space carries `detail` 0 and comes
   * with no press, so it is not stopped either. A screen reader's comes with
   * one: Chromium 158's accessibility default action focused the button, then
   * sent a mousedown counted 0 and a click counted 1, both at its middle. So
   * it answers once it comes half a second after the press before it was let
   * up, or more than 48px from where that one went down and where it was let
   * up while no press of the run has been let go here, and within that it is
   * let go as a click is, with the focus left on the button it activated.
   * @returns {{press: function(MouseEvent): boolean, click: function(MouseEvent): boolean}}
   */
  function leftOverPresses() {
    // Whether a press has begun a click here, after which nothing is let go,
    // and whether a press of the run has been let go here.
    let begun = false;
    let letGoHere = false;
    // The press last put to press(), and what it was told, so that every
    // listener that asks about one press is told the same.
    let asked = null;
    let answer = false;
    // Whether the press that the next click ends was let go.
    let clickLetGo = false;
    return {
      press: function (event) {
        if (event === asked) return answer;
        asked = event;
        answer = false;
        if (!begun) {
          const before = lastPress && lastPress.event === event ? pressBefore : lastPress;
          const soon = !!before && event.timeStamp - before.at < RUN_MS;
          const near = !!before &&
            (Math.hypot(event.screenX - before.x, event.screenY - before.y) <= RUN_PX ||
              Math.hypot(event.screenX - before.upX, event.screenY - before.upY) <= RUN_PX);
          answer = event.detail > 1 || (soon && (letGoHere || near));
          if (answer) letGoHere = true;
          else begun = true;
        }
        clickLetGo = answer;
        return answer;
      },
      click: function (event) {
        const stop = !begun && (event.detail > 1 || (clickLetGo && event.detail > 0));
        clickLetGo = false;
        return stop;
      }
    };
  }

  function lockScroll() {
    openModals += 1;
    if (openModals === 1 && document.body) {
      savedOverflow = document.body.style.getPropertyValue('overflow');
      document.body.style.setProperty('overflow', 'hidden');
    }
  }

  function unlockScroll() {
    openModals = Math.max(0, openModals - 1);
    if (openModals === 0 && document.body) {
      if (savedOverflow) document.body.style.setProperty('overflow', savedOverflow);
      else document.body.style.removeProperty('overflow');
    }
  }

  /**
   * Turn a body option into nodes. Strings become paragraphs of plain text, so
   * user-authored copy can never smuggle markup in.
   * @param {string|Node} body modal body
   * @returns {Node[]}
   */
  function bodyNodes(body) {
    if (body === null || body === undefined || body === '') return [];
    if (body instanceof Node) return [body];
    if (Array.isArray(body)) {
      return body.reduce(function (acc, part) { return acc.concat(bodyNodes(part)); }, []);
    }
    return String(body).split('\n').filter(function (line) {
      return line.trim() !== '';
    }).map(function (line) {
      return el('p', { text: line });
    });
  }

  /**
   * Open a modal dialog and resolve with the id of the action the user chose,
   * or null when they dismissed it (Escape, backdrop, close button).
   * Traps focus while open and restores focus to the opener on close. Only
   * one is ever open: one asked for meanwhile opens when it has closed.
   * @param {Object} options dialog options
   * @param {string} [options.title] heading text
   * @param {string|Node} [options.body] body content (strings are inserted as text)
   * @param {Array<{id:string,label:string,variant?:string}>} [options.actions] footer buttons
   * @param {boolean} [options.dismissible=true] allow Escape / backdrop / close button
   * @param {boolean} [options.freshEnter=false] answer only a fresh press of
   *   Enter, not the repeats of one held down (see the keydown listener)
   * @param {boolean} [options.fromTop=false] open at its first line, for one
   *   that has something to read before its first field
   * @returns {Promise<string|null>}
   */
  function modal(options) {
    // One at a time: a dialog asked for while another is open waits for that
    // one to close, and opens on whatever the focus went back to. Two open at
    // once fought over the focus. Each one's trap (enforceFocus) pulled it
    // into its own dialog, which fired the other's, until the page threw
    // "Maximum call stack size exceeded", twice as the second opened and twice
    // more at the next press. Measured on the matches page in demo mode, with
    // a report held at the store and let go while the conversation's menu, its
    // Report dialog or the profile card was open: the offer to block opened
    // over it.
    if (showing) return showing.then(function () { return modal(options); });
    const opts = options || {};
    const dismissible = opts.dismissible !== false;
    const freshEnter = opts.freshEnter === true;
    const actions = Array.isArray(opts.actions) && opts.actions.length
      ? opts.actions
      : [{ id: 'ok', label: 'OK', variant: 'primary' }];

    showing = new Promise(function (resolve) {
      const opener = document.activeElement;
      const titleId = 'zc-modal-' + uid();
      let settled = false;

      const dialog = el('div', {
        class: 'modal',
        attrs: { role: 'dialog', 'aria-modal': 'true', tabindex: '-1' }
      });
      if (opts.title) dialog.setAttribute('aria-labelledby', titleId);

      // Head: title + close affordance.
      const head = el('div', { class: 'modal-head' }, [
        el('h2', { class: 'modal-title', text: opts.title || '', attrs: { id: titleId } })
      ]);
      if (dismissible) {
        head.appendChild(el('button', {
          class: 'modal-close',
          attrs: { type: 'button', 'aria-label': 'Close' },
          text: '×',
          on: { click: function () { close(null); } }
        }));
      }
      dialog.appendChild(head);

      // Body.
      const bodyEl = el('div', { class: 'modal-body' }, bodyNodes(opts.body));
      dialog.appendChild(bodyEl);

      // Footer actions.
      const foot = el('div', { class: 'modal-foot' });
      actions.forEach(function (action) {
        foot.appendChild(el('button', {
          class: 'btn btn-' + (action.variant || 'secondary'),
          attrs: { type: 'button' },
          text: action.label === undefined ? action.id : action.label,
          on: { click: function () { close(action.id); } }
        }));
      });
      dialog.appendChild(foot);

      const backdrop = el('div', { class: 'modal-backdrop' }, [dialog]);

      // Which presses here are the rest of a run begun before this dialog
      // opened, and answer nothing (see below).
      const leftOver = leftOverPresses();

      // Backdrop click (but not a click that started inside the dialog). The
      // press itself moves no focus. A press on something that cannot take the
      // focus leaves it on <body>, and the browser does that after this
      // listener has run: after close() has given the focus back to the
      // opener, and after a dialog that waited for this one (see showing) has
      // opened and put the focus in itself. Measured on the matches page, with
      // two offers to block taking their turns: a press beside the first
      // opened the second with the focus on <body>, where Escape did nothing,
      // since a key pressed there never reaches the listener below, until a
      // Tab brought the focus back into the dialog. With nothing waiting, the
      // opener lost the focus that close() had given back to it.
      backdrop.addEventListener('mousedown', function (event) {
        if (!dismissible) return;
        if (event.target !== backdrop) return;
        event.preventDefault();
        // Only the first press of a double-click closes it. A dialog that
        // opens as this one closes opens where it was, laid out alike, so the
        // second press landed on that one's backdrop and closed it too,
        // before anybody had read it: measured on the matches page, with two
        // offers to block taking their turns, a double-click beside the first
        // at 390x844 and at 1280x800, and a double-tap at 390x844, turned both
        // down. The second mousedown carried `detail` 2. It is let go after
        // preventDefault, so it moves no focus either: let go before it, it
        // left the second offer up with the focus on <body>. Nor does the rest
        // of a longer run close it: the fourth of four quick taps there,
        // counted 1, closed the second offer all the same, and so did the
        // second of two taps 25px apart, counted 1 and 1 (see
        // leftOverPresses).
        if (event.detail > 1 || leftOver.press(event)) return;
        close(null);
      });

      // A double-click goes on into whatever opens under it, and so does a
      // double-tap: a dialog that the first click opens can have its own
      // buttons under the second. Measured in demo mode, on the matches page:
      // a double-click on the "Block and unmatch" of an offer to block also
      // pressed the "Block and unmatch" of the confirmation it opened, and the
      // person was blocked and unmatched with no second decision, at 390x844,
      // where both are sheets along the bottom of the window, and at 1280x800
      // while the offer was still sliding in; a double-tap at 390x844 did the
      // same. One on the Cancel or the × of the first of two offers turned the
      // second down too, at both sizes, and at 1280x800 one on Unmatch in a
      // conversation's menu, once the menu had settled, pressed Cancel in the
      // confirmation it opened. On the plans page at 1280x800, one on Switch
      // to Premium half way down the window pressed "Switch it on (no
      // payment)". The second click carried `detail` 2. The fourth of four
      // quick taps, which Chromium counts 1 again, answered each of these too,
      // and so did the second of two taps that landed more than 20px from the
      // first, which Chromium counts 1 as well. So did a press counted 1 that
      // came 100 ms after a press held down 700 ms on the same spot was let
      // up, on each but Unmatch, where it took the focus off Cancel, and so
      // did one 100 ms after, where a press held 700 ms on an offer's "Block
      // and unmatch" was let up once it had slid 60px along it. So until
      // a press begins a click in this dialog or beside it, the presses and
      // clicks of a run begun before it opened are let go: a press the
      // browser counts on from the press before it, and any other that comes
      // within half a second after the press before it was let up and lands
      // within 48px on the screen of where that one went down or was let up,
      // or follows a press let go here (leftOverPresses). They answer nothing,
      // and after preventDefault they move no focus, which stays where the
      // dialog put it. A click made with Enter or Space carries `detail` 0 and
      // comes with no press, so it still answers it. A screen reader's comes
      // with a press at the middle of the button, counted 0, and answers once
      // it comes half a second after the press before it was let up, or more
      // than 48px from where that one went down and where it was let up while
      // no press of the run has been let go here.
      backdrop.addEventListener('mousedown', function (event) {
        if (leftOver.press(event)) event.preventDefault();
      }, true);
      backdrop.addEventListener('click', function (event) {
        if (!leftOver.click(event)) return;
        event.preventDefault();
        event.stopPropagation();
      }, true);

      // Escape to dismiss, Tab to cycle inside the dialog.
      backdrop.addEventListener('keydown', function (event) {
        // A repeat is not a fresh press, by the rule the deck and its match
        // overlay keep (dashboard.js). A dialog that waited for another (see
        // showing) opens during the keydown that closes that one, so the first
        // repeat of an Escape held a moment too long closed it as well, before
        // anybody had read it: measured on the matches page, with an offer to
        // block waiting behind the conversation's menu. The repeat stops here,
        // so it reaches nothing behind the dialog either.
        if (event.key === 'Escape' && event.repeat) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        // An Enter held down repeats too, and Chromium clicks the focused
        // button on every repeated Enter. An offer to block opens during the
        // press that answers the one before it (offerBlock in matches.js),
        // so the first repeat of an Enter held on the first of two offers
        // answered the second, before anybody had read it: measured on the
        // matches page at 390x844 and at 1280x800, with two reports held and
        // let go together and Enter held on the first offer's Cancel. A
        // dialog that asks for it takes only a fresh Enter, and the repeat
        // stops here, as an Escape's does. Not every dialog asks: a repeat is
        // what dismisses a destructive confirmation, which opens on Cancel
        // (see where the focus starts, below), when the Enter that opened it
        // is held.
        if (freshEnter && event.key === 'Enter' && event.repeat) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.key === 'Escape' && dismissible) {
          // The Escape was spent closing this dialog, so it stops here. Left to
          // bubble, it reached the document after close() had already removed
          // the backdrop, and a page handler that looked for an open dialog
          // could not tell it from an Escape meant for the page: on the matches
          // page, below its two-pane width, the conversation behind the dialog
          // closed with it and its unsent reply was discarded.
          event.preventDefault();
          event.stopPropagation();
          close(null);
          return;
        }
        if (event.key !== 'Tab') return;
        const candidates = $$(FOCUSABLE, dialog);
        const visible = candidates.filter(function (node) {
          return node.offsetParent !== null || node === document.activeElement;
        });
        // Never trap the user in a dialog they cannot tab through.
        const focusables = visible.length ? visible : candidates;
        if (!focusables.length) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      });

      function close(result) {
        if (settled) return;
        settled = true;
        document.removeEventListener('focus', enforceFocus, true);
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
        unlockScroll();
        showing = null;
        // Give focus back to whatever opened the dialog.
        if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
        resolve(result);
      }

      // Belt-and-braces trap: pull focus back if it escapes the dialog.
      function enforceFocus(event) {
        if (settled) return;
        if (backdrop.contains(event.target)) return;
        event.stopPropagation();
        dialog.focus();
      }

      (document.body || document.documentElement).appendChild(backdrop);
      lockScroll();
      document.addEventListener('focus', enforceFocus, true);

      // Where focus starts is what a stray Enter answers. A dialog that asks for
      // something starts on its first field. Otherwise it starts on the primary
      // action, and no caller gives a destructive choice that variant: those are
      // all `danger`. With neither, it starts on the way out (Cancel, Close),
      // never on a danger button. Every danger confirmation used to open on its
      // own commitment, so the Enter that opened it, held past the OS auto-repeat
      // delay, answered it too: one keypress unmatched someone or wiped the demo
      // data.
      const start = $('input:not([disabled]), select:not([disabled]), textarea:not([disabled])', bodyEl) ||
        $('.btn-primary', foot) ||
        $('.btn-ghost, .btn-secondary', foot) ||
        $(FOCUSABLE, bodyEl);
      if (start && typeof start.focus === 'function' && !opts.fromTop) start.focus();
      else dialog.focus();
    });
    return showing;
  }

  /**
   * Yes/no dialog built on modal().
   * @param {string} message question to ask
   * @param {Object} [options] labels and tone
   * @param {string} [options.title='Are you sure?'] heading
   * @param {string} [options.confirmLabel='Confirm'] confirm button label
   * @param {string} [options.cancelLabel='Cancel'] cancel button label
   * @param {string} [options.variant='primary'] confirm button variant
   * @param {boolean} [options.freshEnter=false] answer only a fresh press of
   *   Enter (see modal)
   * @returns {Promise<boolean>}
   */
  function confirm(message, options) {
    const opts = options || {};
    return modal({
      title: opts.title || 'Are you sure?',
      body: message,
      freshEnter: opts.freshEnter === true,
      actions: [
        { id: 'cancel', label: opts.cancelLabel || 'Cancel', variant: 'ghost' },
        { id: 'confirm', label: opts.confirmLabel || 'Confirm', variant: opts.variant || 'primary' }
      ]
    }).then(function (choice) {
      return choice === 'confirm';
    });
  }

  /* ------------------------------------------------------------------------
     9. ZC.ui — button busy state and skeletons
     ------------------------------------------------------------------------ */

  // Original button children are parked here so labels with icons survive.
  const busyContents = new WeakMap();

  // The last button that had the keyboard focus when it went busy, until it
  // comes out of its busy state again (see setBusy).
  let busyFocus = null;

  // The buttons setBusy has had, each given onePress once.
  const onePressButtons = new WeakSet();

  /**
   * Swallow the repeats of a held Enter on a button setBusy has had, so one
   * press is one action. Holding a key makes the operating system send its
   * keydown again, many times a second, with `repeat` set, and Chromium
   * clicks a focused button again on every repeated Enter. setBusy gives the
   * focus back to the button once its work is done (see below), and the
   * repeats then pressed it again, once each time it came out of its busy
   * state: against the emulator, Enter held for two seconds on the sign-in
   * page's Send reset link sent 43 reset emails on a desktop and 42 on a
   * phone, and on Settings' Save account saved 17 and 21 times, where the
   * focus left on <body> had let the repeats press nothing. The deck, the
   * plans page, the profile's photos and Settings' reports list swallow them
   * the same way (dashboard.js, subscription.js, profile.js, settings.js).
   * @param {KeyboardEvent} event keydown on the button
   * @returns {void}
   */
  function onePress(event) {
    if (event.repeat && event.key === 'Enter') event.preventDefault();
  }

  /**
   * Put a button into (or out of) its loading state: disabled, spinner shown,
   * original label restored afterwards, and the keyboard focus given back to
   * it, without scrolling the page, when it had the focus as it went busy, no
   * button has gone busy with the focus since, and the focus is on <body>
   * when it comes out. A held Enter's repeats are swallowed on it from its
   * first busy state on (see onePress).
   * @param {HTMLElement} buttonEl the button
   * @param {boolean} busy true to start, false to finish
   * @param {string} [busyLabel] text shown while busy
   * @returns {void}
   */
  function setBusy(buttonEl, busy, busyLabel) {
    if (!buttonEl) return;
    if (busy) {
      if (!onePressButtons.has(buttonEl)) {
        onePressButtons.add(buttonEl);
        buttonEl.addEventListener('keydown', onePress);
      }
      if (busyContents.has(buttonEl)) return;
      busyContents.set(buttonEl, Array.prototype.slice.call(buttonEl.childNodes));
      const label = busyLabel || buttonEl.textContent.trim() || 'Working…';
      while (buttonEl.firstChild) buttonEl.removeChild(buttonEl.firstChild);
      buttonEl.appendChild(el('span', { class: 'btn-spinner', attrs: { 'aria-hidden': 'true' } }));
      buttonEl.appendChild(document.createTextNode(label));
      buttonEl.classList.add('is-loading');
      buttonEl.setAttribute('aria-busy', 'true');
      // A disabled button cannot keep the keyboard focus, and nothing gave it
      // back. Chromium 158 leaves the focus on the button until after the next
      // layout and then drops it on <body>, so a press whose work spans a
      // layout ended with the button enabled again and the focus on <body>:
      // Enter no longer pressed it, and a screen reader was moved to the
      // document. Every save and the reset link wait on the network in
      // firebase mode (busy for 12 to 341 ms against the emulator), and "Use
      // my location" waits on the browser's answer in either mode: in demo
      // mode, with the permission granted, pressed from the keyboard, it
      // ended on <body> too. A demo save settles before any layout, so there
      // the focus never left. Read before the button is disabled, because
      // Chromium 141 has the focus on <body> within the task that disables it
      // (see updateControls in dashboard.js).
      if (document.activeElement === buttonEl) busyFocus = buttonEl;
      buttonEl.disabled = true;
      return;
    }
    const original = busyContents.get(buttonEl);
    if (!original) return;
    busyContents.delete(buttonEl);
    while (buttonEl.firstChild) buttonEl.removeChild(buttonEl.firstChild);
    original.forEach(function (node) { buttonEl.appendChild(node); });
    buttonEl.classList.remove('is-loading');
    buttonEl.removeAttribute('aria-busy');
    buttonEl.disabled = false;
    // Given back only to the last button that went busy with the focus, since
    // a button pressed after this one is where the person went next, and only
    // from <body>, where Chromium drops it. Focus still on the button never
    // left it, and focus anywhere else has been put there since, by the person
    // or by the page. <body> does not say where the focus fell from: a
    // control the person moved on to, disabled by the page while the work was
    // out, leaves it there as well, and it is given back here all the same.
    // And given back without scrolling, so the page is left where the person
    // put it, as it is when the focus never leaves: focus() scrolls the button
    // into view, so a page scrolled while the save was out, with the wheel, a
    // finger or the keyboard, was pulled back to the button when the save
    // landed. Against the emulator, Settings scrolled down with the wheel
    // while Save preferences was out went back to the button, to 971px on a
    // desktop and 1238px on a phone, and in demo mode with the save held,
    // scrolled to the top, it went back down the same way.
    if (busyFocus === buttonEl) {
      busyFocus = null;
      const active = document.activeElement;
      if (!active || active === document.body) buttonEl.focus({ preventScroll: true });
    }
  }

  /**
   * A fragment of placeholder blocks to show while data loads.
   * @param {number} [count=1] how many blocks
   * @param {string} [className] extra class per block, e.g. 'skeleton-card'
   * @returns {DocumentFragment}
   */
  function skeleton(count, className) {
    const frag = document.createDocumentFragment();
    const n = Math.max(0, Math.floor(count === undefined || count === null ? 1 : Number(count) || 0));
    for (let i = 0; i < n; i += 1) {
      frag.appendChild(el('div', {
        class: 'skeleton' + (className ? ' ' + className : ''),
        attrs: { 'aria-hidden': 'true' }
      }));
    }
    return frag;
  }

  ZC.ui = {
    toast: toast,
    modal: modal,
    leftOverPresses: leftOverPresses,
    confirm: confirm,
    setBusy: setBusy,
    skeleton: skeleton,
    mountToastHost: mountToastHost
  };
})();
