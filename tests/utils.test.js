/* ==========================================================================
   Zero Cost AI Dating — utility tests
   Loads the real public/js/utils.js in Node (window aliased to globalThis, the
   same trick the data-store suite uses) and exercises the pure half of ZC.util:
   numbers, timing, dates, geo, hashing, avatars and URL parsing. The DOM half
   ($, el, append) and all of ZC.ui (toasts, modals, busy state, skeletons) need
   a live document and layout, so they belong to the browser suite, not here.
   Timing is driven by a hand-rolled fake clock — no real sleeps, no flakes.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

/* ------------------------------------------------------------------------
   Harness
   ------------------------------------------------------------------------ */

// utils.js addresses everything through `window.*`; aliasing window to
// globalThis lets the browser IIFE run untouched under Node.
globalThis.window = globalThis;
require('../public/js/utils.js');
require('../public/js/text-direction.js');

const util = window.ZC.util;

/**
 * A deterministic stand-in for setTimeout/clearTimeout/Date.now.
 * utils.js reaches for those globals at call time, so swapping them for the
 * duration of a synchronous test body is enough to control every timer.
 * @returns {{advance:Function, delays:Function, pending:Function, uninstall:Function}}
 */
function installFakeClock() {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realNow = Date.now;
  const timers = new Map();
  // Start well past zero: throttle() seeds its `last` stamp at 0 and would
  // otherwise think its cooldown was already running at t=0.
  let now = 1000000000;
  let seq = 0;

  globalThis.setTimeout = function (fn, ms) {
    seq += 1;
    timers.set(seq, { at: now + Math.max(0, Number(ms) || 0), fn: fn, seq: seq });
    return seq;
  };
  globalThis.clearTimeout = function (id) {
    timers.delete(id);
  };
  Date.now = function () { return now; };

  return {
    /** Run every timer due within `ms`, in scheduled order, then park the clock. */
    advance: function (ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        timers.forEach(function (timer) {
          if (timer.at > target) return;
          if (!next || timer.at < next.at || (timer.at === next.at && timer.seq < next.seq)) next = timer;
        });
        if (!next) break;
        timers.delete(next.seq);
        now = next.at;
        next.fn();
      }
      now = target;
    },
    /** Remaining delays, in milliseconds from the current instant. */
    delays: function () {
      return Array.from(timers.values()).map(function (timer) { return timer.at - now; }).sort(function (a, b) { return a - b; });
    },
    pending: function () { return timers.size; },
    uninstall: function () {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      Date.now = realNow;
    }
  };
}

/**
 * Run a synchronous body with the fake clock installed, restoring the real
 * timers even when an assertion throws.
 * @param {Function} body receives the clock
 * @returns {void}
 */
function withFakeClock(body) {
  const clock = installFakeClock();
  try {
    body(clock);
  } finally {
    clock.uninstall();
  }
}

/**
 * Run a synchronous body with Date.now() frozen at `instant`.
 * @param {number} instant epoch milliseconds
 * @param {Function} body receives the frozen instant
 * @returns {void}
 */
function withFrozenNow(instant, body) {
  const realNow = Date.now;
  Date.now = function () { return instant; };
  try {
    body(instant);
  } finally {
    Date.now = realNow;
  }
}

const AVATAR_PREFIX = 'data:image/svg+xml,';

/** The SVG source behind an avatar data URI. */
function avatarSvg(uri) {
  return decodeURIComponent(uri.slice(AVATAR_PREFIX.length));
}

/* ------------------------------------------------------------------------
   1. escapeHtml
   ------------------------------------------------------------------------ */

test('escapeHtml escapes all five entities, everywhere, and never throws on junk', function () {
  assert.equal(util.escapeHtml('<script>'), '&lt;script&gt;');
  assert.equal(util.escapeHtml('a & b'), 'a &amp; b');
  assert.equal(util.escapeHtml('say "hi"'), 'say &quot;hi&quot;');
  assert.equal(util.escapeHtml("it's"), 'it&#39;s');
  assert.equal(util.escapeHtml('<a href="x" title=\'y\'>&</a>'),
    '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');

  // Every occurrence, not just the first.
  assert.equal(util.escapeHtml('<<>>'), '&lt;&lt;&gt;&gt;');

  // Escaping is not idempotent — the ampersand of an existing entity is escaped
  // again, which is correct for a function that assumes raw input.
  assert.equal(util.escapeHtml('&amp;'), '&amp;amp;');

  // Non-strings are stringified; only null/undefined collapse to empty.
  assert.equal(util.escapeHtml(null), '');
  assert.equal(util.escapeHtml(undefined), '');
  assert.equal(util.escapeHtml(0), '0');
  assert.equal(util.escapeHtml(false), 'false');
  assert.equal(util.escapeHtml('plain'), 'plain');
});

/* ------------------------------------------------------------------------
   1b. withoutDirectionControls and isolate
   A line of ours puts U+2068 in front of a name it quotes and U+2069 after
   it. A name holding its own U+2069 closed that early, and a U+202E after it
   drew the rest of the line backwards (measured in utils.js). Every control
   that sets a direction goes, and each character that ends a paragraph,
   which ended the quote too, or separates segments of a line, which split
   it, becomes a space; the three marks stay.
   ------------------------------------------------------------------------ */

const DIRECTION_CONTROLS = {
  LRE: '\u202A', RLE: '\u202B', PDF: '\u202C', LRO: '\u202D', RLO: '\u202E',
  LRI: '\u2066', RLI: '\u2067', FSI: '\u2068', PDI: '\u2069'
};
const EVERY_CONTROL = Object.keys(DIRECTION_CONTROLS).map(function (name) { return DIRECTION_CONTROLS[name]; }).join('');

test('withoutDirectionControls takes out every control that sets a direction, wherever it is in a name', function () {
  Object.keys(DIRECTION_CONTROLS).forEach(function (name) {
    const ch = DIRECTION_CONTROLS[name];
    assert.equal(util.withoutDirectionControls(ch + 'Eve'), 'Eve', name + ' at the start');
    assert.equal(util.withoutDirectionControls('E' + ch + 've'), 'Eve', name + ' in the middle');
    assert.equal(util.withoutDirectionControls('Eve' + ch), 'Eve', name + ' at the end');
    assert.equal(util.withoutDirectionControls(ch), '', name + ' alone is nothing');
  });
  assert.equal(util.withoutDirectionControls('Eve\u2069\u202E'), 'Eve', 'the pop and the override that turned a line around');
  assert.equal(util.withoutDirectionControls(EVERY_CONTROL + 'Eve' + EVERY_CONTROL + ' A.' + EVERY_CONTROL), 'Eve A.',
    'all of them at once, in runs, around and inside a name');

  // The code points on either side of the two ranges are not controls: the
  // narrow no-break space above U+202A to U+202E, and an unassigned one and
  // INHIBIT SYMMETRIC SWAPPING below and above U+2066 to U+2069, stay. The
  // one below U+202A, the paragraph separator, was pinned here as staying
  // too, until it was measured ending the isolate around a name as U+2069
  // did (utils.js). It now becomes a space, as each character that ends a
  // paragraph does (tested below), which still tells it from a control
  // taken out.
  ['\u202F', '\u2065', '\u206A'].forEach(function (ch) {
    assert.equal(util.withoutDirectionControls('E' + ch + 've'), 'E' + ch + 've',
      'U+' + ch.charCodeAt(0).toString(16).toUpperCase() + ' stays');
  });
  assert.equal(util.withoutDirectionControls('E\u2029ve'), 'E ve', 'U+2029 becomes a space, not nothing');
});

test('withoutDirectionControls keeps the marks and everything else as it was written', function () {
  // The marks right-to-left text uses cannot close an isolate (measured in
  // utils.js), so they stay wherever they are.
  assert.equal(util.withoutDirectionControls('Eve\u200E'), 'Eve\u200E', 'LEFT-TO-RIGHT MARK');
  assert.equal(util.withoutDirectionControls('\u200FEve'), '\u200FEve', 'RIGHT-TO-LEFT MARK');
  assert.equal(util.withoutDirectionControls('Eve\u061C'), 'Eve\u061C', 'ARABIC LETTER MARK');
  assert.equal(util.withoutDirectionControls('Eve\u2069\u200F'), 'Eve\u200F', 'the pop goes, the mark after it stays');

  // Right-to-left names, an emoji sequence held together by a zero-width
  // joiner, and the punctuation of a name are untouched.
  assert.equal(util.withoutDirectionControls('נועה ל.'), 'נועה ל.');
  assert.equal(util.withoutDirectionControls('نور ر.'), 'نور ر.');
  assert.equal(util.withoutDirectionControls('Sam \u{1F469}\u200D\u{1F4BB}'), 'Sam \u{1F469}\u200D\u{1F4BB}');
  assert.equal(util.withoutDirectionControls("  O'Brien-Smith, Jr.  "), "  O'Brien-Smith, Jr.  ", 'spaces are not trimmed here');

  // As escapeHtml does: null and undefined are empty, anything else a string.
  assert.equal(util.withoutDirectionControls(null), '');
  assert.equal(util.withoutDirectionControls(undefined), '');
  assert.equal(util.withoutDirectionControls(0), '0');
});

test('isolate sets what was written between one U+2068 and one U+2069, without its own controls', function () {
  assert.equal(util.isolate('Eve'), '\u2068Eve\u2069');
  assert.equal(util.isolate('Eve\u2069\u202E'), '\u2068Eve\u2069',
    'a pop and an override in the name are gone, so nothing closes the isolate early');
  Object.keys(DIRECTION_CONTROLS).forEach(function (name) {
    const ch = DIRECTION_CONTROLS[name];
    assert.equal(util.isolate(ch + 'E' + ch + 've' + ch), '\u2068Eve\u2069', name + ' anywhere in the name');
  });
  const quoted = util.isolate(EVERY_CONTROL + 'נועה' + EVERY_CONTROL + ' ל.' + EVERY_CONTROL);
  assert.equal(quoted, '\u2068נועה ל.\u2069');
  assert.equal(quoted.replace(/[^\u202A-\u202E\u2066-\u2069]/g, ''), '\u2068\u2069',
    'the only controls left are the one in front and the one after');

  // The marks stay inside the isolate.
  assert.equal(util.isolate('\u200FEve\u061C\u200E'), '\u2068\u200FEve\u061C\u200E\u2069');

  // Nothing written is an empty quote, as before.
  assert.equal(util.isolate(null), '\u2068\u2069');
  assert.equal(util.isolate(undefined), '\u2068\u2069');
  assert.equal(util.isolate(''), '\u2068\u2069');
  assert.equal(util.isolate(EVERY_CONTROL), '\u2068\u2069');
  assert.equal(util.isolate(0), '\u20680\u2069');
});

// Unicode gives seven characters the class of a paragraph separator, and the
// end of a paragraph ends every isolate open before it, the one around a
// quoted name included: after one, a U+200F or a Hebrew letter in a name set
// the direction of the rest of the line that quoted it (measured in
// utils.js).
const PARAGRAPH_SEPARATORS = {
  'LINE FEED': '\n', 'CARRIAGE RETURN': '\r', 'U+001C': '\u001C', 'U+001D': '\u001D',
  'U+001E': '\u001E', 'NEXT LINE': '\u0085', 'PARAGRAPH SEPARATOR': '\u2029'
};

test('withoutDirectionControls turns each character that ends a paragraph into a space, wherever it is in a name', function () {
  Object.keys(PARAGRAPH_SEPARATORS).forEach(function (name) {
    const ch = PARAGRAPH_SEPARATORS[name];
    assert.equal(util.withoutDirectionControls(ch + 'Eve'), ' Eve', name + ' at the start');
    assert.equal(util.withoutDirectionControls('E' + ch + 've'), 'E ve', name + ' in the middle');
    assert.equal(util.withoutDirectionControls('Eve' + ch), 'Eve ', name + ' at the end');
    assert.equal(util.withoutDirectionControls('Eve' + ch + '\u200F'), 'Eve \u200F', name + ', and the mark after it stays');
  });
  assert.equal(util.withoutDirectionControls('Eve\r\n\u2029Smith'), 'Eve   Smith', 'one space for each of them');
  assert.equal(util.withoutDirectionControls('Eve\u2029\u2069\u202E'), 'Eve ', 'and the controls after one go, as before');

  // The characters next to them that end neither a paragraph nor a segment
  // of a line stay as written: form feed and U+2028 are white space, and
  // U+000E, U+001B, U+0084 and U+0086 have no direction. None of them moved a
  // line that quoted a name, with U+200F after it, nor a Hebrew name with it
  // inside, at 390x844 or at 1280x800. A tab, U+000B and U+001F were pinned
  // here as staying too, until U+000B and U+001F were measured splitting a
  // Hebrew name in two, and a tab a place in a bubble (utils.js). They
  // separate segments of a line, and now each becomes a space (tested below).
  ['\f', '\u000E', '\u001B', '\u0084', '\u0086', '\u2028'].forEach(function (ch) {
    assert.equal(util.withoutDirectionControls('E' + ch + 've'), 'E' + ch + 've',
      'U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + ' stays');
  });
});

test('isolate turns each character that ends a paragraph into a space, so nothing in a name can end the quote early', function () {
  assert.equal(util.isolate('Eve\u2029\u200F'), '\u2068Eve \u200F\u2069', 'the mark stays, inside the quote');
  Object.keys(PARAGRAPH_SEPARATORS).forEach(function (name) {
    assert.equal(util.isolate('Eve' + PARAGRAPH_SEPARATORS[name] + '\u200F'), '\u2068Eve \u200F\u2069', name);
  });
  // Nor can a line feed split a dialog's question in two at the name, as
  // ZC.ui.confirm makes a paragraph of each line it is given.
  assert.equal(util.isolate('Eve\n\u200F').indexOf('\n'), -1);
});

// Unicode gives three characters the class of a segment separator, and puts
// each back at the level of its paragraph, inside the isolate around a quoted
// name or not: in a name written right to left, one split the name in two
// wherever the line that drew it ran left to right, and a tab in a place did
// so in a bubble, which keeps white space as written (measured in utils.js).
const SEGMENT_SEPARATORS = { TAB: '\t', 'U+000B': '\u000B', 'U+001F': '\u001F' };

test('withoutDirectionControls turns each character that separates segments of a line into a space, wherever it is in a name', function () {
  Object.keys(SEGMENT_SEPARATORS).forEach(function (name) {
    const ch = SEGMENT_SEPARATORS[name];
    assert.equal(util.withoutDirectionControls(ch + 'Eve'), ' Eve', name + ' at the start');
    assert.equal(util.withoutDirectionControls('E' + ch + 've'), 'E ve', name + ' in the middle');
    assert.equal(util.withoutDirectionControls('Eve' + ch), 'Eve ', name + ' at the end');
    assert.equal(util.withoutDirectionControls('Eve' + ch + '\u200F'), 'Eve \u200F', name + ', and the mark after it stays');
    assert.equal(util.withoutDirectionControls('נועה' + ch + ' ל.'), 'נועה  ל.', name + ' in a Hebrew name, beside the space written');
  });
  assert.equal(util.withoutDirectionControls('Eve\t\u000B\u001FSmith'), 'Eve   Smith', 'one space for each of them');
  assert.equal(util.withoutDirectionControls('Eve\u001F\u2069\u202E'), 'Eve ', 'and the controls after one go, as before');
  assert.equal(util.withoutDirectionControls('Eve\u000B\u2029Smith'), 'Eve  Smith', 'and a paragraph separator after one is a space too');
});

test('isolate turns each character that separates segments of a line into a space, so nothing in a name can split the quote', function () {
  Object.keys(SEGMENT_SEPARATORS).forEach(function (name) {
    const ch = SEGMENT_SEPARATORS[name];
    assert.equal(util.isolate('Eve' + ch + '\u200F'), '\u2068Eve \u200F\u2069', name + ', the mark inside the quote');
    assert.equal(util.isolate('נועה' + ch + ' ל.'), '\u2068נועה  ל.\u2069', name + ' in a Hebrew name');
  });
});

// A message keeps what it was written with, an opener's marks included, and
// a Backspace past the opener's "?" removed the U+2069 that closed the place
// it quotes: a "!" typed then went inside the place's isolate and was drawn
// in front of the place (measured in utils.js). withIsolatesClosed is the
// message as its bubble and its list row draw it.
const PLACE_OPENER = 'What’s the best thing about \u2068תל אביב, Israel\u2069? I keep meaning to visit.';

test('withIsolatesClosed closes an isolate a message leaves open after the last letter of its line', function () {
  assert.equal(util.withIsolatesClosed('What’s the best thing about \u2068תל אביב, Israel!'),
    'What’s the best thing about \u2068תל אביב, Israel\u2069!', 'the opener, its "?" and closing mark gone and a "!" typed');
  assert.equal(util.withIsolatesClosed('about \u2068תל אביב, Israel ?! '), 'about \u2068תל אביב, Israel\u2069 ?! ',
    'everything after the last letter goes outside it');
  assert.equal(util.withIsolatesClosed('about \u2068תל אביב, Israel'), 'about \u2068תל אביב, Israel\u2069',
    'with nothing after the last letter it is closed at the end');
  assert.equal(util.withIsolatesClosed('מה הכי טוב ב\u2068Portland, OR!'), 'מה הכי טוב ב\u2068Portland, OR\u2069!',
    'in a line written right to left');
  ['\u2066', '\u2067', '\u2068'].forEach(function (ch) {
    assert.equal(util.withIsolatesClosed('Hi ' + ch + 'נועה!'), 'Hi ' + ch + 'נועה\u2069!',
      'U+' + ch.charCodeAt(0).toString(16).toUpperCase());
  });
  // Nested: one for each left open, and one already closed inside another.
  assert.equal(util.withIsolatesClosed('x \u2068a \u2068b!'), 'x \u2068a \u2068b\u2069\u2069!');
  assert.equal(util.withIsolatesClosed('x \u2068a \u2068b\u2069 c!'), 'x \u2068a \u2068b\u2069 c\u2069!');
  // A letter keeps its marks inside, and one outside the Basic Multilingual
  // Plane is a letter too.
  assert.equal(util.withIsolatesClosed('I love \u2068cafe\u0301!'), 'I love \u2068cafe\u0301\u2069!');
  assert.equal(util.withIsolatesClosed('x \u2068\u{1D400}!'), 'x \u2068\u{1D400}\u2069!');
});

test('withIsolatesClosed takes out an isolate a message leaves open in front of its line\'s first letter or after its last', function () {
  // A line that opens with one takes its direction from inside it, and closed
  // after its last letter its "?" or "!" was drawn first (measured in utils.js).
  assert.equal(util.withIsolatesClosed('\u2068שלום, מה שלומך?'), 'שלום, מה שלומך?');
  assert.equal(util.withIsolatesClosed('\u2068תל אביב, Israel!'), 'תל אביב, Israel!');
  assert.equal(util.withIsolatesClosed('1. \u2068שלום?'), '1. שלום?', 'digits and punctuation are no letters');
  assert.equal(util.withIsolatesClosed('Hi \u2068!!'), 'Hi !!', 'no letter after it');
  // A line with no letter at all is kept as written: an isolate moves no
  // letter in it, and taken out, U+2068 alone left a bubble 20px tall where
  // "Hi" is 40, and a row's preview 0px tall (measured in utils.js).
  assert.equal(util.withIsolatesClosed('\u2068!'), '\u2068!', 'no letter at all');
  assert.equal(util.withIsolatesClosed('\u2068'), '\u2068');
  assert.equal(util.withIsolatesClosed('\u2068a \u2068b!'), 'a \u2068b\u2069!', 'the one in front goes, the next is closed');
});

// Four more shapes, written past the composer (measured in utils.js): a
// letter inside a closed isolate, a Hebrew or Arabic mark that has its
// letters' direction, a line whose letters start inside a closed isolate,
// and U+2066 and U+2067, which say a direction themselves.
test('withIsolatesClosed closes past a closed isolate around the last letter, takes the marks Hebrew and Arabic write with their letters for letters, finds the first letter outside closed isolates, and takes out only U+2068', function () {
  assert.equal(util.withIsolatesClosed('שלום \u2068Hi \u2068עולם!\u2069'), 'שלום \u2068Hi \u2068עולם!\u2069\u2069',
    'closed after the U+2069 that closes the isolate around the last letter');
  assert.equal(util.withIsolatesClosed('a \u2068b \u2068\u2066c\u2069!\u2069 d \u2068e!'), 'a \u2068b \u2068\u2066c\u2069!\u2069 d \u2068e\u2069\u2069!',
    'a letter outside them after them is the last');
  assert.equal(util.withIsolatesClosed('x \u2068a \u2068\u2066b\u2069\u2069!'), 'x \u2068a \u2068\u2066b\u2069\u2069\u2069!', 'past every closed isolate around it');
  assert.equal(util.withIsolatesClosed('Try the \u2068סנדוויץ׳!'), 'Try the \u2068סנדוויץ׳\u2069!', 'geresh');
  assert.equal(util.withIsolatesClosed('קראתי \u2068ספר ״הנסיך הקטן״!'), 'קראתי \u2068ספר ״הנסיך הקטן״\u2069!', 'gershayim');
  assert.equal(util.withIsolatesClosed('He wrote \u2068שלום׃'), 'He wrote \u2068שלום׃\u2069', 'sof pasuq');
  assert.equal(util.withIsolatesClosed('Hi \u2068كيف حالك؟'), 'Hi \u2068كيف حالك؟\u2069', 'the Arabic question mark');
  assert.equal(util.withIsolatesClosed('\u2068؟ مرحبا'), '؟ مرحبا', 'and in front of the first letter');
  assert.equal(util.withIsolatesClosed('Hi \u2068\u061C!'), 'Hi \u061C!', 'ARABIC LETTER MARK is not a letter: after the last');
  assert.equal(util.withIsolatesClosed('\u2068שלום\u2069 \u2068תל אביב, Israel!'), '\u2068שלום\u2069 תל אביב, Israel!',
    'the first letter outside closed isolates is after it');
  assert.equal(util.withIsolatesClosed('\u2068שלום\u2069 \u2068!!'), '\u2068שלום\u2069 !!', 'none outside them');
  assert.equal(util.withIsolatesClosed('\u2067Hello world!'), '\u2067Hello world!', 'U+2067 in front of the first letter');
  assert.equal(util.withIsolatesClosed('\u2066שלום!'), '\u2066שלום!', 'U+2066 in front of it');
  assert.equal(util.withIsolatesClosed('Hi \u2067!?'), 'Hi \u2067!?', 'U+2067 after the last');
  assert.equal(util.withIsolatesClosed('\u2066a \u2068b!'), '\u2066a \u2068b\u2069!', 'one kept open in front, the next closed');
});

test('withIsolatesClosed works a line at a time and keeps everything else as written', function () {
  assert.equal(util.withIsolatesClosed('about \u2068תל אביב, Israel!\nSee you there.'),
    'about \u2068תל אביב, Israel\u2069!\nSee you there.');
  // The end of a paragraph closes every isolate open in it, so a U+2069 on
  // the next line closes nothing and stays as it is.
  Object.keys(PARAGRAPH_SEPARATORS).forEach(function (name) {
    const ch = PARAGRAPH_SEPARATORS[name];
    assert.equal(util.withIsolatesClosed('a \u2068b!' + ch + 'c'), 'a \u2068b\u2069!' + ch + 'c', name);
    assert.equal(util.withIsolatesClosed('a \u2068b' + ch + 'c\u2069'), 'a \u2068b\u2069' + ch + 'c\u2069', name + ', closed on the next line');
  });
  assert.equal(util.withIsolatesClosed('a \u2068b!\r\nc'), 'a \u2068b\u2069!\r\nc', 'CR LF');

  // Isolates that are closed stay as written, the opener's and a quote's.
  assert.equal(util.withIsolatesClosed(PLACE_OPENER), PLACE_OPENER);
  assert.equal(util.withIsolatesClosed('Tell ' + util.isolate('נועה ל.') + ' hi!'), 'Tell \u2068נועה ל.\u2069 hi!');
  // So do a U+2069 that closes nothing, the overrides, the marks, and white
  // space as written.
  assert.equal(util.withIsolatesClosed('Eve\u2069\u202E rest'), 'Eve\u2069\u202E rest');
  assert.equal(util.withIsolatesClosed('\u200F\u202Babc\u202C'), '\u200F\u202Babc\u202C');
  assert.equal(util.withIsolatesClosed('  a\tb\n\n c  '), '  a\tb\n\n c  ');

  // As escapeHtml does: null and undefined are empty, anything else a string.
  assert.equal(util.withIsolatesClosed(null), '');
  assert.equal(util.withIsolatesClosed(undefined), '');
  assert.equal(util.withIsolatesClosed(0), '0');
});

// The list row lays a message out on one line, where a line feed or a
// carriage return is drawn as a space and ends nothing (measured in
// utils.js), so the row asks for its line breaks as spaces.
test('withIsolatesClosed takes a line feed and a carriage return for spaces where the message is drawn on one line', function () {
  const split = 'What’s the best thing about \u2068תל אביב,\n Israel\u2069? I keep meaning to visit.';
  const row = { lineBreaksAsSpaces: true };
  assert.equal(util.withIsolatesClosed(split, row), split, 'an isolate closed on the next line is closed');
  assert.equal(util.withIsolatesClosed(split), 'What’s the best thing about \u2068תל אביב\u2069,\n Israel\u2069? I keep meaning to visit.',
    'where each line is a paragraph, as in the bubble, it is closed on its own line');
  assert.equal(util.withIsolatesClosed('a \u2068b\r c\u2069!', row), 'a \u2068b\r c\u2069!', 'CR');
  assert.equal(util.withIsolatesClosed('a \u2068b\r\n c\u2069!', row), 'a \u2068b\r\n c\u2069!', 'CR LF');
  // A line that opens with one is not the row's first: what is before the
  // line feed comes first.
  assert.equal(util.withIsolatesClosed('Hi!\n\u2068תל אביב, Israel!', row), 'Hi!\n\u2068תל אביב, Israel\u2069!');
  assert.equal(util.withIsolatesClosed('Hi!\n\u2068תל אביב, Israel!'), 'Hi!\nתל אביב, Israel!');
  // The separators still end a paragraph there.
  Object.keys(PARAGRAPH_SEPARATORS).forEach(function (name) {
    const ch = PARAGRAPH_SEPARATORS[name];
    if (ch === '\n' || ch === '\r') return;
    assert.equal(util.withIsolatesClosed('a \u2068b' + ch + 'c\u2069', row), 'a \u2068b\u2069' + ch + 'c\u2069', name);
  });
});

// The box keeps an opener's marks paired as it is edited (keepMarksPaired in
// matches.js), and these are the edits it makes instead of the browser's: an
// ordinary edit took one mark of the pair and left the other, and the opener
// went out with the place's isolate open (measured in utils.js). Each returns
// the box's text and caret after the edit, the marks written out here as
// FSI and PDI.
const FSI = '\u2068';
const PDI = '\u2069';
const PLACE_AT = PLACE_OPENER.indexOf(FSI);
const PLACE_END = PLACE_OPENER.indexOf(PDI);
const edited = function (head, tail) {
  return { value: head + tail, caret: head.length };
};

test('editKeepingIsolates keeps a mark an edit over a selection would take while its partner stays', function () {
  const about = 'What’s the best thing about ';
  const rest = '? I keep meaning to visit.';
  // "Israel" double-clicked selects it and the PDI after it.
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_END - 6, PLACE_END + 1, 'H'),
    edited(about + FSI + 'תל אביב, H', PDI + rest), 'a letter typed over "Israel" and its mark goes inside, the mark after it');
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_END - 6, PLACE_END + 1, ''),
    edited(about + FSI + 'תל אביב, ', PDI + rest), 'deleted, the mark stays');
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_END - 6, PLACE_END + 9, 'Haifa'),
    edited(about + FSI + 'תל אביב, Haifa', PDI + ' meaning to visit.'), '"Israel? I keep" selected: a mark inside it goes after the text');
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT - 6, PLACE_AT + 1, 'near '),
    edited('What’s the best thing near ', FSI + 'תל אביב, Israel' + PDI + rest), 'so does one that opens the isolate');
  // A kept mark at the very start of the selection stays in front of what
  // is typed when that is written in the place's direction, a Hebrew letter
  // typed over the FSI and "תל". An "x" goes in front of the FSI instead:
  // kept inside, it was the first letter the isolate held and turned the
  // place left to right (measured in utils.js, for "living in " typed
  // there), where this pinned the "x" inside before.
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT, PLACE_AT + 3, 'ב'),
    edited(about + FSI + 'ב', ' אביב, Israel' + PDI + rest));
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT, PLACE_AT + 3, 'x'),
    edited(about + 'x', FSI + ' אביב, Israel' + PDI + rest));
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_END, PLACE_END + 2, '!'),
    edited(about + FSI + 'תל אביב, Israel' + PDI + '!', ' I keep meaning to visit.'));
  // An isolate left holding nothing goes with its marks.
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT + 1, PLACE_END + 1, ''), edited(about, rest));
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT, PLACE_END, ''), edited(about, rest));
  // A pair the edit takes whole, a mark with no partner and a selection
  // with no mark are the browser's to edit.
  assert.equal(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT, PLACE_END + 1, 'Haifa'), null);
  assert.equal(util.editKeepingIsolates('Eve' + PDI + ' x', 2, 5, ''), null);
  assert.equal(util.editKeepingIsolates(PLACE_OPENER, 0, 5, 'x'), null);
  // A pair split by a line feed is a pair, as the list row draws it on one
  // line; U+2029 ends the paragraph and every isolate open in it.
  assert.deepEqual(util.editKeepingIsolates('a ' + FSI + 'b\nc' + PDI + '!', 5, 7, ''), edited('a ' + FSI + 'b\n', PDI + '!'));
  assert.equal(util.editKeepingIsolates('a ' + FSI + 'b\u2029c' + PDI + '!', 5, 7, ''), null);
});

// What an edit over a selection puts in is typed at the caret the edit
// leaves, between the kept marks at the selection's start and the others,
// where typedNextToIsolates puts it. Put in front of a kept PDI that was not
// at the selection's start, the "?" typed over ", Israel" and all after it,
// Ctrl+Shift+End from the comma, was drawn in front of the place (measured
// in utils.js).
test('editKeepingIsolates puts what is typed over a selection where typedNextToIsolates puts it, punctuation after a kept PDI', function () {
  const about = 'What’s the best thing about ';
  const rest = '? I keep meaning to visit.';
  const comma = PLACE_OPENER.indexOf(',');
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, comma, PLACE_OPENER.length, '?'),
    edited(about + FSI + 'תל אביב' + PDI + '?', ''), 'a "?" over ", Israel" and the rest goes after the PDI');
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_END - 6, PLACE_OPENER.length, '!'),
    edited(about + FSI + 'תל אביב,' + PDI + ' !', ''), 'with the white space the place then ends with in front of it');
  // A space stays inside, where the caret is, and the word typed next
  // decides: " and the beach" over ", Israel" and its PDI follows the place.
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, comma, PLACE_END + 1, ' '),
    edited(about + FSI + 'תל אביב ', PDI + rest));
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, comma, PLACE_END + 1, ' and the beach'),
    edited(about + FSI + 'תל אביב' + PDI + ' and the beach', rest));
  // A selection with no mark in it that ends against one: a "!" typed over
  // "Israel" goes after the PDI, where the browser put it in front of it,
  // and a letter goes where the browser puts it, so the edit is the
  // browser's.
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_END - 6, PLACE_END, '!'),
    edited(about + FSI + 'תל אביב,' + PDI + ' !', rest));
  assert.equal(util.editKeepingIsolates(PLACE_OPENER, PLACE_END - 6, PLACE_END, 'H'), null);
  // Typed over all the place holds, letters go inside its marks, and a "?"
  // outside them, which then go.
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT + 1, PLACE_END + 1, 'Haifa'),
    edited(about + FSI + 'Haifa', PDI + rest));
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_AT + 1, PLACE_END + 1, '?'), edited(about + '?', rest));
});

test('pressPastIsolates takes the character past the marks next to the caret and leaves the marks and the caret where they were', function () {
  const about = 'What’s the best thing about ';
  const rest = '? I keep meaning to visit.';
  assert.deepEqual(util.pressPastIsolates(PLACE_OPENER, PLACE_END + 1, true),
    edited(about + FSI + 'תל אביב, Israe' + PDI, rest), 'a Backspace just after the PDI takes the "l"');
  assert.deepEqual(util.pressPastIsolates(PLACE_OPENER, PLACE_END, false),
    edited(about + FSI + 'תל אביב, Israel', PDI + ' I keep meaning to visit.'), 'a Delete just before it takes the "?"');
  assert.deepEqual(util.pressPastIsolates(PLACE_OPENER, PLACE_AT + 1, true),
    edited('What’s the best thing about' + FSI, 'תל אביב, Israel' + PDI + rest), 'a Backspace just after the FSI takes the space');
  assert.deepEqual(util.pressPastIsolates(PLACE_OPENER, PLACE_AT, false),
    edited(about, FSI + 'ל אביב, Israel' + PDI + rest), 'a Delete just before it takes the "ת"');
  // At the end of the line, as after the opener's "?" and all after it.
  assert.deepEqual(util.pressPastIsolates(about + FSI + 'תל אביב, Israel' + PDI, PLACE_END + 1, true),
    edited(about + FSI + 'תל אביב, Israe' + PDI, ''));
  // The last character an isolate holds takes its marks with it.
  assert.deepEqual(util.pressPastIsolates('Hi ' + FSI + 'x' + PDI, 6, true), edited('Hi ', ''));
  assert.deepEqual(util.pressPastIsolates('Hi ' + FSI + 'x' + PDI + '!', 3, false), edited('Hi ', '!'));
  assert.deepEqual(util.pressPastIsolates('a' + FSI + PDI, 3, true), edited('', ''), 'marks that hold nothing go too');
  // Nothing on the far side: the press takes nothing.
  assert.deepEqual(util.pressPastIsolates(FSI + 'x' + PDI, 1, true), edited(FSI, 'x' + PDI));
  assert.deepEqual(util.pressPastIsolates(FSI + 'x' + PDI, 2, false), edited(FSI + 'x', PDI));
  // One character as the reader sees it: an emoji with its skin tone, a
  // letter with its accent. The emoji's PDI closed nothing here before, and
  // such a mark is the browser's to take now (below), so here it closes an
  // isolate.
  assert.deepEqual(util.pressPastIsolates('a ' + FSI + 'x \uD83D\uDC4D\uD83C\uDFFD' + PDI + ' b', 10, true),
    edited('a ' + FSI + 'x ' + PDI, ' b'));
  assert.deepEqual(util.pressPastIsolates('a' + FSI + 'e\u0301x' + PDI, 1, false), edited('a', FSI + 'x' + PDI));
  // No mark next to the caret on that side: the browser's press.
  assert.equal(util.pressPastIsolates(PLACE_OPENER, 5, true), null);
  assert.equal(util.pressPastIsolates(PLACE_OPENER, PLACE_END + 1, false), null);
});

// Passed over as well, a FSI left with nothing to close it could not be
// taken at all, and the box Backspaced to nothing else held only that mark,
// with Send on (measured in utils.js).
test('pressPastIsolates passes over only a mark with a partner, and leaves one with none to the browser to take', function () {
  const about = 'What’s the best thing about ';
  const rest = '? I keep meaning to visit.';
  assert.equal(util.pressPastIsolates(FSI, 1, true), null, 'a FSI alone, Backspace');
  assert.equal(util.pressPastIsolates(FSI, 0, false), null, 'Delete');
  assert.equal(util.pressPastIsolates('Hi ' + FSI, 4, true), null);
  // "Israel" and its PDI pasted back in front of the PDI the box kept.
  const twice = about + FSI + 'תל אביב, Israel' + PDI + PDI + rest;
  assert.equal(util.pressPastIsolates(twice, PLACE_END + 2, true), null, 'the second PDI, which closes nothing, is taken');
  assert.deepEqual(util.pressPastIsolates(twice, PLACE_END + 1, true),
    edited(about + FSI + 'תל אביב, Israe' + PDI, PDI + rest), 'the first, which closes the place, is passed over');
  assert.deepEqual(util.pressPastIsolates('a' + PDI + FSI + 'b' + PDI, 3, true), edited('a' + FSI, 'b' + PDI),
    'and one with no partner past a pair is the character the press takes');
});

test('typedNextToIsolates puts a letter typed against a word the marks hold inside them, and punctuation outside them', function () {
  const about = 'What’s the best thing about ';
  const pressed = about + FSI + 'תל אביב, Israe' + PDI;
  // The caret just after the PDI, where a Backspace there leaves it.
  assert.deepEqual(util.typedNextToIsolates(pressed + '?', pressed.length, 'l'),
    edited(about + FSI + 'תל אביב, Israel', PDI + '?'), 'a letter joins "Israe"');
  assert.equal(util.typedNextToIsolates(pressed + '?', pressed.length, '!'), null, 'a "!" stays outside');
  // The caret just before it, after the letter typed back.
  const typed = about + FSI + 'תל אביב, Israel';
  assert.deepEqual(util.typedNextToIsolates(typed + PDI, typed.length, '!'), edited(typed + PDI + '!', ''), 'a "!" goes outside');
  // A space or a line break stays where the caret is, and the word typed
  // next decides (below). Put after the PDI, a space typed at the end of
  // "תל אביב" took the word typed next out of the place, which then read
  // "אביב תל יפו" from the left (measured in utils.js), where these pinned
  // the space and the line break after the PDI before.
  assert.equal(util.typedNextToIsolates(typed + PDI, typed.length, ' '), null, 'a space stays where the caret is');
  assert.equal(util.typedNextToIsolates(typed + PDI, typed.length, '\n'), null, 'and so does a line break');
  assert.equal(util.typedNextToIsolates(typed + PDI, typed.length, 's'), null, 'a letter is already inside');
  // At the front of the place: a letter against its first word goes inside,
  // a space outside.
  assert.deepEqual(util.typedNextToIsolates(about + FSI + 'ל', about.length, '\u05EA'), edited(about + FSI + '\u05EA', 'ל'));
  assert.deepEqual(util.typedNextToIsolates(about + FSI + 'ל', about.length + 1, ' '), edited(about + ' ', FSI + 'ל'));
  assert.equal(util.typedNextToIsolates(about + FSI + 'ל', about.length, ' '), null);
  // A geresh typed against a Hebrew word joins it, as it has the word's
  // direction.
  const sandwich = 'Try the ' + FSI + 'סנדוויץ' + PDI;
  assert.deepEqual(util.typedNextToIsolates(sandwich, sandwich.length, '׳'), edited('Try the ' + FSI + 'סנדוויץ׳', PDI));
  // A letter with nothing to join stays where the caret is, and so does
  // anything typed away from the marks.
  assert.equal(util.typedNextToIsolates('a ' + PDI + 'b', 3, 'c'), null);
  assert.equal(util.typedNextToIsolates(PLACE_OPENER, 5, '!'), null);
  // An isolate that holds nothing, the caret inside it: punctuation goes out
  // of it, and it goes; anything else is typed inside it.
  assert.deepEqual(util.typedNextToIsolates(about + FSI + PDI + '? I', about.length + 1, '!'), edited(about + '!', '? I'));
  assert.equal(util.typedNextToIsolates(about + FSI + PDI + '? I', about.length + 1, 'H'), null);
});

// An isolate takes its direction from its first letter, and "living in "
// typed with the caret just before the place's FSI went inside and turned
// the place left to right (measured in utils.js). The caret on either side
// of the FSI is drawn in the same place.
test('typedNextToIsolates puts a letter typed against the place\'s first word inside its marks only when it is written in the place\'s direction', function () {
  const about = 'What’s the best thing about ';
  assert.equal(util.typedNextToIsolates(PLACE_OPENER, PLACE_AT, 'l'), null, '"living in " stays in front of the place');
  assert.deepEqual(util.typedNextToIsolates(PLACE_OPENER, PLACE_AT + 1, 'l'),
    edited(about + 'l', FSI + 'תל אביב, Israel' + PDI + '? I keep meaning to visit.'), 'and goes there from inside it');
  assert.equal(util.typedNextToIsolates(about + FSI + 'ל', about.length + 1, '\u05EA'), null, 'a Hebrew letter stays inside');
  assert.deepEqual(util.typedNextToIsolates('מה הכי טוב ב' + FSI + 'Portland, OR' + PDI + '?', 12, 'd'),
    edited('מה הכי טוב ב' + FSI + 'd', 'Portland, OR' + PDI + '?'), 'a place written left to right takes a Latin letter in');
  // Everything else typed against the place's first word goes in front of
  // its FSI.
  assert.deepEqual(util.typedNextToIsolates(about + FSI + 'ל', about.length + 1, '('), edited(about + '(', FSI + 'ל'));
  assert.deepEqual(util.typedNextToIsolates(about + FSI + 'ל', about.length + 1, '5'), edited(about + '5', FSI + 'ל'));
  // U+2066 and U+2067 say their direction themselves.
  assert.deepEqual(util.typedNextToIsolates('Hi \u2067Noa' + PDI, 3, 'ש'), edited('Hi \u2067ש', 'Noa' + PDI));
  assert.equal(util.typedNextToIsolates('Hi \u2067Noa' + PDI, 3, 'x'), null);
  assert.deepEqual(util.typedNextToIsolates('Hi \u2066נועה' + PDI, 3, 'x'), edited('Hi \u2066x', 'נועה' + PDI));
});

// A space typed at the place's end stays where the caret is, and a letter
// typed after it starts a word that stays in the place when it is written in
// the place's direction and goes after the PDI, with the space, when it is
// not. Put after the PDI at once, the space took "יפו" typed next out of
// "תל אביב" (measured in utils.js).
test('typedNextToIsolates leaves white space where the caret is at the place\'s end, and lets the word typed next decide', function () {
  const about = 'What’s the best thing about ';
  const typed = about + FSI + 'תל אביב, Israel';
  assert.equal(util.typedNextToIsolates(typed + PDI, typed.length + 1, ' '), null, 'a space after the PDI stays there');
  const telAviv = about + FSI + 'תל אביב ';
  assert.equal(util.typedNextToIsolates(telAviv + PDI + '?', telAviv.length, 'י'), null,
    'a word written in the place\'s direction stays in it: "תל אביב יפו"');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + '?', telAviv.length + 1, 'י'), edited(telAviv + 'י', PDI + '?'),
    'from either side of the PDI');
  assert.deepEqual(util.typedNextToIsolates(typed + ' ' + PDI + '?', typed.length + 1, 'a'),
    edited(typed + PDI + ' a', '?'), 'one written the other way goes out, with the space: " and the beach" follows the place');
  assert.deepEqual(util.typedNextToIsolates(typed + '\n' + PDI + '?', typed.length + 2, 'a'),
    edited(typed + PDI + '\na', '?'), 'from either side, and after a line break too');
  assert.equal(util.typedNextToIsolates(about + FSI + 'תל אביב, ' + PDI, about.length + 10, 'H'), null,
    'a word after the place\'s comma, where Ctrl+Backspace on "Israel" leaves the caret, stays in it');
  assert.deepEqual(util.typedNextToIsolates(typed + ' ' + PDI + '?', typed.length + 1, '!'), edited(typed + PDI + ' !', '?'),
    'punctuation takes the white space the place ends with out with it');
  assert.equal(util.typedNextToIsolates(typed + PDI, typed.length, '2'), null, 'a digit stays where the caret is');
});

// A click just left of the "?" puts the caret just after the place's PDI, and
// " יפו" typed there went out of "תל אביב", as did "-יפו" typed on either
// side of the PDI, the hyphen being punctuation: each read "אביב תל" and then
// "יפו" from the left (measured in utils.js).
test('typedNextToIsolates puts a letter typed past the PDI after white space or dashes in front of it, with them, when it is written in the place\'s direction', function () {
  const about = 'What’s the best thing about ';
  const telAviv = about + FSI + 'תל אביב';
  const rest = '? I keep meaning to visit.';
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' ' + rest, telAviv.length + 2, 'י'),
    edited(telAviv + ' י', PDI + rest), 'after a space: "תל אביב יפו"');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + '-' + rest, telAviv.length + 2, 'י'),
    edited(telAviv + '-י', PDI + rest), 'after a hyphen: "תל אביב-יפו"');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' – ' + rest, telAviv.length + 4, 'י'),
    edited(telAviv + ' – י', PDI + rest), 'after an en dash and spaces');
  // Pasted as typed.
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + rest, telAviv.length + 1, ' יפו'), edited(telAviv + ' יפו', PDI + rest));
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + rest, telAviv.length + 1, '-יפו'), edited(telAviv + '-יפו', PDI + rest));
  // A word written the other way stays where it is typed, and so does one
  // after a line break, which ends the bubble's line, or after anything but
  // white space and dashes, one past a place that ends with no letter, and
  // one past a PDI that closes nothing.
  assert.equal(util.typedNextToIsolates(telAviv + PDI + ' ' + rest, telAviv.length + 2, 'a'), null);
  assert.equal(util.typedNextToIsolates(telAviv + PDI + '\n' + rest, telAviv.length + 2, 'י'), null);
  assert.equal(util.typedNextToIsolates(telAviv + PDI + '! ' + rest, telAviv.length + 3, 'י'), null);
  assert.equal(util.typedNextToIsolates(telAviv + ',' + PDI + ' ' + rest, telAviv.length + 3, 'י'), null);
  assert.equal(util.typedNextToIsolates('a ' + PDI + ' b', 4, 'י'), null);
});

// With " and Jaffa" typed past the place's PDI, "יפו " typed just before
// "and" took the space in front of "and" into the place, and "and" was drawn
// against the place, 0 px from the word to its left, and an "&" with a space
// after it the same (measured in utils.js).
test('typedNextToIsolates leaves a letter typed past the PDI where it is when a word, a digit, a quote that opens a word or punctuation that stands as a word of its own follows the caret', function () {
  const about = 'What’s the best thing about ';
  const telAviv = about + FSI + 'תל אביב';
  const rest = '? I keep meaning to visit.';
  // The caret just after the space past the PDI, in front of what follows.
  const at = telAviv.length + 2;
  ['and Jaffa', '2024', '\uD83D\uDE00', '(Jaffa)', '-x', '"Jaffa"', '\'Jaffa\'', '»Jaffa«', '#Jaffa', 'יפו',
    '& Jaffa', '/ Jaffa', '• Jaffa', '* Jaffa', '@ Jaffa', '# Jaffa', '\uFEFFand Jaffa',
    ':) Jaffa', ';) Jaffa', ':] Jaffa', ';} Jaffa', ':\') Jaffa', ':\u2019)', ':)', ':") Jaffa', ':\u201D) Jaffa', ':,) Jaffa',
    ';,]'].forEach(function (what) {
    assert.equal(util.typedNextToIsolates(telAviv + PDI + ' ' + what + rest, at, 'י'), null, 'in front of ' + what);
  });
  // Pasted as typed: the browser's own paste, "יפו" outside the place.
  assert.equal(util.typedNextToIsolates(telAviv + PDI + ' and Jaffa' + rest, at, 'יפו '), null);
  // In front of white space, a line break among it, or the end of the text,
  // with nothing but punctuation that can end a word before it, the letter
  // joins the place, and what follows keeps the white space after the caret.
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + '  and Jaffa' + rest, at, 'י'),
    edited(telAviv + ' י', PDI + ' and Jaffa' + rest), 'in front of a second space');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' \nand Jaffa', at, 'י'),
    edited(telAviv + ' י', PDI + '\nand Jaffa'), 'in front of a line break');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' ', at, 'י'), edited(telAviv + ' י', PDI), 'at the end of the text');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' ?!', at, 'י'), edited(telAviv + ' י', PDI + '?!'), 'in front of "?!" at the end');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' ”, she said', at, 'י'),
    edited(telAviv + ' י', PDI + '”, she said'), 'in front of a closing quote and a comma');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' ")', at, 'י'), edited(telAviv + ' י', PDI + '")'),
    'in front of a straight quote and a bracket that close what the place is in');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' .) and Jaffa', at, 'י'), edited(telAviv + ' י', PDI + '.) and Jaffa'),
    'in front of a period and a bracket');
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + ' !:) Jaffa', at, 'י'), edited(telAviv + ' י', PDI + '!:) Jaffa'),
    'in front of a smiley the punctuation it follows holds to the word');
});

// Typed just after the place's PDI, where a click just left of the "?" puts
// the caret, a dagesh was drawn apart from its letter (measured in utils.js).
test('typedNextToIsolates puts a mark that combines, typed just after the PDI, on the place\'s last letter', function () {
  const about = 'What’s the best thing about ';
  const telAviv = about + FSI + 'תל אביב';
  const rest = '? I keep meaning to visit.';
  assert.deepEqual(util.typedNextToIsolates(telAviv + PDI + rest, telAviv.length + 1, '\u05BC'), edited(telAviv + '\u05BC', PDI + rest));
  assert.deepEqual(util.typedNextToIsolates(telAviv + '\u05BC' + PDI + rest, telAviv.length + 2, '\u05B8'),
    edited(telAviv + '\u05BC\u05B8', PDI + rest), 'after the marks the letter has');
  assert.equal(util.typedNextToIsolates(telAviv + PDI + rest, telAviv.length, '\u05BC'), null, 'just before the PDI it is on the letter already');
  assert.equal(util.typedNextToIsolates(telAviv + ',' + PDI + rest, telAviv.length + 2, '\u05BC'), null, 'a place that ends with no letter');
});

test('typedNextToIsolates takes more than one character in, as a paste brings, as if typed one at a time', function () {
  const about = 'What’s the best thing about ';
  const typed = about + FSI + 'תל אביב, Israel';
  assert.deepEqual(util.typedNextToIsolates(typed + PDI + '?', typed.length, ' and the beach'),
    edited(typed + PDI + ' and the beach', '?'), '" and the beach" pasted at the place\'s end follows the place');
  assert.equal(util.typedNextToIsolates(about + FSI + 'תל אביב' + PDI + '?', about.length + 8, ' יפו'), null,
    '" יפו" pasted at the end of "תל אביב" lengthens it, where the browser puts it');
  assert.equal(util.typedNextToIsolates(PLACE_OPENER, PLACE_AT, 'living in '), null, '"living in " stays in front of the place');
  assert.deepEqual(util.typedNextToIsolates(PLACE_OPENER, PLACE_AT + 1, 'living in '),
    edited(about + 'living in ', FSI + 'תל אביב, Israel' + PDI + '? I keep meaning to visit.'), 'and goes there from inside it');
});

// Typed a character at a time all through, a paste's own marks were taken
// for the box's: the opener copied from the box and pasted into an empty one
// went in as "…about תל אביב, [FSI]Israel[PDI]? …" and was drawn out of order
// (measured in utils.js), where each of these was the browser's own paste.
test('typedNextToIsolates leaves the marks a paste brings as they are', function () {
  const about = 'What’s the best thing about ';
  assert.equal(util.typedNextToIsolates('', 0, PLACE_OPENER), null, 'the opener, into an empty box');
  assert.equal(util.typedNextToIsolates('Hi! ', 4, PLACE_OPENER), null, 'after "Hi! "');
  assert.equal(util.typedNextToIsolates('', 0, FSI + PDI), null, 'a FSI and its PDI');
  assert.equal(util.typedNextToIsolates('', 0, 'Hi \u2067Noa' + PDI + '!'), null, 'a name set apart with RLI');
  // Next to the box's marks the paste is typed a character at a time up to
  // its first mark, which goes in with the rest as it is: a place pasted with
  // its marks just after the place's PDI keeps them, where the "ח" went in
  // front of the pasted FSI and the pasted PDI closed nothing.
  const telAviv = about + FSI + 'תל אביב' + PDI + '?';
  assert.equal(util.typedNextToIsolates(telAviv, telAviv.length - 1, FSI + 'חיפה' + PDI), null);
  // " and " follows "תל אביב, Israel" as typed, and the place pasted after
  // it keeps its marks.
  const typed = about + FSI + 'תל אביב, Israel';
  assert.deepEqual(util.typedNextToIsolates(typed + PDI + '?', typed.length, ' and ' + FSI + 'Haifa' + PDI),
    edited(typed + PDI + ' and ' + FSI + 'Haifa' + PDI, '?'));
});

// The box holds 1000 characters (its maxlength), and the browser cuts what
// goes in to the room left, never inside an emoji. Worked on whole before
// that, a long paste froze the page (measured in utils.js), so the helpers
// cut it first, the same way.
test('typedNextToIsolates and editKeepingIsolates cut what goes in to the room the box has, as the browser cuts it', function () {
  const about = 'What’s the best thing about ';
  const rest = '? I keep meaning to visit.';
  const room = 1000 - PLACE_OPENER.length;
  // A "!" pasted just before the PDI goes after it, and the rest of the
  // paste after the "!", up to the room.
  assert.deepEqual(util.typedNextToIsolates(PLACE_OPENER, PLACE_END, '!' + 'x'.repeat(5000), 1000),
    edited(about + FSI + 'תל אביב, Israel' + PDI + '!' + 'x'.repeat(room - 1), rest));
  assert.deepEqual(util.typedNextToIsolates(PLACE_OPENER, PLACE_END, '!' + 'x'.repeat(room - 2) + '\uD83D\uDE00y', 1000),
    edited(about + FSI + 'תל אביב, Israel' + PDI + '!' + 'x'.repeat(room - 2), rest), 'an emoji the cut would split stays out');
  assert.equal(util.typedNextToIsolates(PLACE_OPENER, PLACE_END, '!', PLACE_OPENER.length), null, 'with no room, nothing goes in');
  // Over a selection, a mark the edit keeps takes room too: typed over
  // "Israel" and its PDI, which stays, the paste has the room "Israel" took
  // and no more.
  assert.deepEqual(util.editKeepingIsolates(PLACE_OPENER, PLACE_END - 6, PLACE_END + 1, 'H' + 'a'.repeat(5000), 1000),
    edited(about + FSI + 'תל אביב, H' + 'a'.repeat(room + 5), PDI + rest));
});

// Typed a character at a time all through, a paste took time that grew with
// the square of its length: in the page, 200,000 characters at the end of the
// opener took 9,846 ms, and 20,000 characters of Hebrew just before the
// place's PDI took 12,779 ms (measured in utils.js).
test('typedNextToIsolates and editKeepingIsolates take no time, however long the paste', function () {
  const latin = 'Lorem ipsum dolor sit amet, '.repeat(8000).slice(0, 200000);
  const hebrew = 'שלום עולם '.repeat(2000);
  const timed = function (label, run) {
    const at = process.hrtime.bigint();
    run();
    const ms = Number(process.hrtime.bigint() - at) / 1e6;
    assert.ok(ms < 1000, label + ' took ' + ms.toFixed(0) + ' ms');
  };
  // Away from the marks the paste goes in whole, with no room given to cut
  // it to.
  timed('200,000 characters at the end of the opener', function () {
    util.typedNextToIsolates(PLACE_OPENER, PLACE_OPENER.length, latin);
  });
  // Next to them it is typed a character at a time, after the cut.
  timed('20,000 characters of Hebrew just before the PDI, the box holding 1000', function () {
    util.typedNextToIsolates(PLACE_OPENER, PLACE_END, hebrew, 1000);
  });
  timed('200,000 characters over the whole opener, the box holding 1000', function () {
    util.editKeepingIsolates(PLACE_OPENER, 0, PLACE_OPENER.length, latin, 1000);
  });
});

// A name, pronouns or a place can be nothing a reader sees: two marks, two
// zero-width spaces or two Hangul fillers were each drawn 0px wide where a
// name goes (measured in utils.js). visibleText is what is left to see, which
// the pages test before they draw one and the forms count a name's length
// on; what is drawn keeps its marks.
test('visibleText leaves what can be seen of what was written: no controls, separators, marks or other characters drawn as nothing, and no white space at its ends', function () {
  // Nothing to see.
  const NOTHING = {
    'two controls': '\u2069\u202E',
    'every control': EVERY_CONTROL,
    'two characters that end a paragraph': '\u001C\u0085',
    'every separator': '\n\r\u001C\u001D\u001E\u0085\u2029\t\u000B\u001F',
    'two RIGHT-TO-LEFT MARKs': '\u200F\u200F',
    'the three marks with spaces between': '\u200E \u200F \u061C',
    'two zero-width spaces': '\u200B\u200B',
    'the joiners': '\u200C\u200D\u2060',
    'a zero-width no-break space': '\uFEFF',
    'two Hangul fillers': '\u3164\u3164',
    'a soft hyphen': '\u00AD',
    'a variation selector': '\uFE0F',
    'a tag character': '\u{E0041}',
    'spaces and an ideographic space': '  \u3000 ',
    'all of them together': '\u200F\u2069 \u001F\u200B\u3164\u202E'
  };
  Object.keys(NOTHING).forEach(function (label) {
    assert.equal(util.visibleText(NOTHING[label]), '', label);
  });
  assert.equal(util.visibleText(''), '');
  assert.equal(util.visibleText(null), '');
  assert.equal(util.visibleText(undefined), '');

  // What can be seen stays, without what draws nothing around or inside it.
  assert.equal(util.visibleText('Eve'), 'Eve');
  assert.equal(util.visibleText('\u200FEve\u200E'), 'Eve', 'the marks at its ends');
  assert.equal(util.visibleText('E\u200Bve'), 'Eve', 'a zero-width space inside it');
  assert.equal(util.visibleText('  Eve A.  '), 'Eve A.', 'spaces at its ends go, and the one inside stays');
  assert.equal(util.visibleText('נועה\u000B ל.'), 'נועה  ל.', 'a separator inside a Hebrew name is a space, as the store keeps it');
  assert.equal(util.visibleText('Eve\u2069\u202E'), 'Eve', 'controls at its end');
  assert.equal(util.visibleText('\u{1F469}\u200D\u{1F4BB}'), '\u{1F469}\u{1F4BB}', 'an emoji sequence keeps the two it joins');
  assert.equal(util.visibleText(0), '0');

  // What is counted: two letters with marks or controls around them are two,
  // and a name of two marks is none.
  assert.equal(util.visibleText('\u200FA\u200FB\u200F').length, 2);
  assert.equal(util.visibleText('\u2069\u202EA').length, 1);
  assert.equal(util.visibleText('\u200F\u200F').length, 0);

  // The characters next to those drawn as nothing are not taken: between
  // letters, a hair space, a hyphen, a narrow no-break space and U+2028 stay.
  ['\u200A', '\u2010', '\u202F', '\u2028'].forEach(function (ch) {
    assert.equal(util.visibleText('E' + ch + 've'), 'E' + ch + 've',
      'U+' + ch.charCodeAt(0).toString(16).toUpperCase() + ' stays');
  });

  // It is what is tested and counted, never what is drawn: the name a page
  // draws keeps its marks.
  assert.equal(util.withoutDirectionControls('\u200FEve'), '\u200FEve');
});

/* ------------------------------------------------------------------------
   2. clamp
   ------------------------------------------------------------------------ */

test('clamp bounds numbers and sends everything non-finite to the low bound', function () {
  assert.equal(util.clamp(5, 0, 10), 5);
  assert.equal(util.clamp(-1, 0, 10), 0);
  assert.equal(util.clamp(11, 0, 10), 10);
  assert.equal(util.clamp(0, 0, 10), 0, 'the bounds themselves are inside');
  assert.equal(util.clamp(10, 0, 10), 10);
  assert.equal(util.clamp(2.5, 0, 10), 2.5, 'no rounding');
  assert.equal(util.clamp('7', 0, 10), 7, 'numeric strings coerce');
  assert.equal(util.clamp(-40, -10, -5), -10, 'negative ranges work');

  // Anything that is not a finite number yields `lo`. Note that this catches
  // Infinity too, so clamp(Infinity, 0, 10) is 0 rather than the 10 you might
  // expect from a saturating clamp.
  assert.equal(util.clamp('abc', 3, 9), 3);
  assert.equal(util.clamp(NaN, 3, 9), 3);
  assert.equal(util.clamp(undefined, 3, 9), 3);
  assert.equal(util.clamp(Infinity, 0, 10), 0, 'Infinity is not finite, so it lands on lo');
  assert.equal(util.clamp(-Infinity, 0, 10), 0);
  // null is the exception: Number(null) is a finite 0, so it clamps like a
  // zero rather than falling back to lo.
  assert.equal(util.clamp(null, -5, 5), 0);
  assert.equal(util.clamp(undefined, -5, 5), -5, 'undefined, by contrast, is NaN and lands on lo');
});

/* ------------------------------------------------------------------------
   3. debounce
   ------------------------------------------------------------------------ */

test('debounce fires once, after the quiet period, with the last arguments', function () {
  withFakeClock(function (clock) {
    const calls = [];
    const debounced = util.debounce(function (value) {
      calls.push([value, this === null || this === undefined ? null : this.tag]);
    }, 100);

    const context = { tag: 'ctx' };
    debounced.call(context, 'a');
    debounced.call(context, 'b');
    clock.advance(99);
    assert.deepEqual(calls, [], 'nothing fires while calls keep arriving');

    clock.advance(1);
    assert.deepEqual(calls, [['b', 'ctx']], 'one call, the last arguments, the original `this`');
    assert.equal(clock.pending(), 0, 'the timer is not left behind');

    // A later burst is a fresh window, not a continuation.
    debounced.call(context, 'c');
    clock.advance(60);
    debounced.call(context, 'd');
    clock.advance(60);
    assert.equal(calls.length, 1, 'the second call restarted the quiet period');
    clock.advance(40);
    assert.deepEqual(calls[1], ['d', 'ctx']);
  });
});

test('debounce.cancel drops the pending call and is safe to repeat', function () {
  withFakeClock(function (clock) {
    let fired = 0;
    const debounced = util.debounce(function () { fired += 1; }, 50);

    debounced();
    assert.equal(clock.pending(), 1);
    debounced.cancel();
    assert.equal(clock.pending(), 0, 'cancel clears the timer, it does not just ignore it');
    clock.advance(500);
    assert.equal(fired, 0);

    // Cancelling nothing is a no-op, and the function still works afterwards.
    debounced.cancel();
    debounced();
    clock.advance(50);
    assert.equal(fired, 1);
  });
});

/* ------------------------------------------------------------------------
   4. throttle
   ------------------------------------------------------------------------ */

test('throttle runs on the leading edge, then once more for the last call in the window', function () {
  withFakeClock(function (clock) {
    const seen = [];
    const throttled = util.throttle(function (value) { seen.push(value); }, 100);

    throttled('1');
    assert.deepEqual(seen, ['1'], 'the first call is immediate');

    throttled('2');
    throttled('3');
    clock.advance(99);
    assert.deepEqual(seen, ['1'], 'the cooldown holds the queued calls');

    clock.advance(1);
    assert.deepEqual(seen, ['1', '3'], 'only the last queued call runs — "2" is dropped');
    assert.equal(clock.pending(), 0);

    // Once the cooldown has fully elapsed, the next call is immediate again.
    clock.advance(1000);
    throttled('4');
    assert.deepEqual(seen, ['1', '3', '4']);

    // The trailing invocation restarts the cooldown, so a call right after it
    // is queued rather than run.
    throttled('5');
    assert.deepEqual(seen, ['1', '3', '4'], 'no double-fire inside the new window');
    clock.advance(100);
    assert.deepEqual(seen, ['1', '3', '4', '5']);
  });
});

test('throttle preserves `this` and arguments, and cancel forgets the trailing call', function () {
  withFakeClock(function (clock) {
    const seen = [];
    const throttled = util.throttle(function (a, b) { seen.push([this.tag, a, b]); }, 100);
    const context = { tag: 'ctx' };

    throttled.call(context, 'x', 1);
    assert.deepEqual(seen, [['ctx', 'x', 1]]);

    throttled.call(context, 'y', 2);
    throttled.cancel();
    assert.equal(clock.pending(), 0);
    clock.advance(1000);
    assert.equal(seen.length, 1, 'the queued trailing call was discarded');

    // Cancel does not disable the throttle for good.
    throttled.call(context, 'z', 3);
    assert.deepEqual(seen[1], ['ctx', 'z', 3]);
  });
});

/* ------------------------------------------------------------------------
   5. uid and sleep
   ------------------------------------------------------------------------ */

test('uid returns 20 alphanumeric characters and does not repeat itself', function () {
  const first = util.uid();
  assert.equal(first.length, 20);
  assert.match(first, /^[A-Za-z0-9]{20}$/);

  const seen = new Set();
  for (let i = 0; i < 2000; i += 1) {
    const id = util.uid();
    assert.match(id, /^[A-Za-z0-9]{20}$/);
    seen.add(id);
  }
  assert.equal(seen.size, 2000, 'no collisions across 2000 ids');
});

test('uid falls back to Math.random when crypto.getRandomValues is missing', function () {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  try {
    const id = util.uid();
    assert.match(id, /^[A-Za-z0-9]{20}$/, 'the non-crypto path produces the same shape');
    assert.notEqual(id, util.uid(), 'and still varies');
  } finally {
    Object.defineProperty(globalThis, 'crypto', descriptor);
  }
  assert.equal(typeof globalThis.crypto.getRandomValues, 'function', 'the real crypto global is restored');
});

test('sleep schedules the requested delay and clamps nonsense to zero', async function () {
  withFakeClock(function (clock) {
    util.sleep(50);
    assert.deepEqual(clock.delays(), [50]);
    util.sleep(-5);
    util.sleep('nope');
    util.sleep();
    assert.deepEqual(clock.delays(), [0, 0, 0, 50], 'negative, unparseable and missing all become 0');
  });
  assert.equal(await util.sleep(0), undefined, 'and it really resolves, with no value');
});

/* ------------------------------------------------------------------------
   6. toDate and todayKey
   ------------------------------------------------------------------------ */

test('toDate accepts Dates, epochs, Timestamps and ISO strings, and rejects the rest', function () {
  const date = new Date(2026, 2, 5, 12, 30);
  assert.equal(util.toDate(date), date, 'a valid Date passes straight through');
  assert.equal(util.toDate(new Date('nope')), null, 'an Invalid Date is not a date');

  assert.equal(util.toDate(1772000000000).getTime(), 1772000000000);
  assert.equal(util.toDate(NaN), null);
  // 0 is a number, not one of the empty values, so it parses as the epoch.
  // (todayKey is the one caller that treats a falsy argument as "no argument".)
  assert.equal(util.toDate(0).getTime(), 0);

  // Firestore Timestamps quack via .toDate(), including the ones that throw.
  assert.equal(util.toDate({ toDate: function () { return new Date(2026, 0, 2); } }).getFullYear(), 2026);
  assert.equal(util.toDate({ toDate: function () { throw new Error('detached'); } }), null);
  assert.equal(util.toDate({ toDate: function () { return 'not a date'; } }), null);

  // A bare YYYY-MM-DD is a local calendar day, not a UTC instant — this is the
  // whole reason for the PLAIN_DATE_RE branch.
  const plain = util.toDate('2026-03-05');
  assert.equal(plain.getFullYear(), 2026);
  assert.equal(plain.getMonth(), 2);
  assert.equal(plain.getDate(), 5, 'never slips to the 4th in a negative offset');
  assert.equal(plain.getHours(), 0, 'local midnight');

  // Full ISO strings keep their timezone.
  assert.equal(util.toDate('2026-03-05T09:00:00.000Z').getTime(), Date.parse('2026-03-05T09:00:00.000Z'));

  assert.equal(util.toDate(null), null);
  assert.equal(util.toDate(undefined), null);
  assert.equal(util.toDate(''), null);
  assert.equal(util.toDate('not a date'), null);

  // A date-shaped string with impossible components rolls over instead of
  // failing, because the local-day branch feeds the parts to the Date
  // constructor: month 13 becomes January of the next year.
  const rolled = util.toDate('2026-13-45');
  assert.equal(rolled.getFullYear(), 2027);
  assert.equal(rolled.getMonth(), 1, 'month 13 + day 45 rolls into February 2027');
});

test('toDate keeps a year below 100 as written, where the Date constructor moved it to the 1900s', function () {
  // A birthdate typed with a two-digit year comes out of the date box as
  // 0008-06-15. The constructor reads a year from 0 to 99 as 1900 to 1999, and
  // the local-day branch handed it the parts, so this was 15 June 1908.
  const short = util.toDate('0008-06-15');
  assert.equal(short.getFullYear(), 8, 'year 8, not 1908');
  assert.equal(short.getMonth(), 5);
  assert.equal(short.getDate(), 15);
  assert.equal(short.getHours(), 0, 'still local midnight');
  assert.equal(util.toDate('0000-01-01').getFullYear(), 0);
  assert.equal(util.toDate('0099-12-31').getFullYear(), 99);
  assert.equal(util.toDate('0100-01-01').getFullYear(), 100, 'the first year the constructor left alone');

  // Rolling over still starts from the year as written: month 13 of year 8 is
  // in year 9, where the constructor made it 1909.
  const rolled = util.toDate('0008-13-45');
  assert.equal(rolled.getFullYear(), 9);
  assert.equal(rolled.getMonth(), 1, 'month 13 + day 45 rolls into February of year 9');
  assert.equal(rolled.getDate(), 14);
});

test('todayKey is a local YYYY-MM-DD and falls back to today for anything unusable', function () {
  const key = util.todayKey();
  assert.match(key, /^\d{4}-\d{2}-\d{2}$/);
  const now = new Date();
  assert.equal(key, now.getFullYear() + '-' +
    String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0'));

  assert.equal(util.todayKey('2026-03-05'), '2026-03-05', 'a given day round-trips');
  assert.equal(util.todayKey(new Date(2026, 0, 9)), '2026-01-09', 'single digits are zero-padded');
  assert.equal(util.todayKey('nonsense'), key, 'unparseable input keys today, never a crash');
  assert.equal(util.todayKey(0), key, 'so does a falsy argument');
});

/* ------------------------------------------------------------------------
   7. ageFromBirthdate
   ------------------------------------------------------------------------ */

/** Format a Date as the local YYYY-MM-DD string profiles actually store. */
function isoDay(date) {
  return date.getFullYear() + '-' +
    String(date.getMonth() + 1).padStart(2, '0') + '-' +
    String(date.getDate()).padStart(2, '0');
}

test('ageFromBirthdate counts whole years and waits for the birthday', function () {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();

  // The Date constructor normalises the day overflow/underflow for us, so
  // these three cases hold on every calendar day of the year.
  assert.equal(util.ageFromBirthdate(isoDay(new Date(y - 30, m, d))), 30, 'birthday is today');
  assert.equal(util.ageFromBirthdate(isoDay(new Date(y - 30, m, d - 1))), 30, 'birthday was yesterday');
  assert.equal(util.ageFromBirthdate(isoDay(new Date(y - 30, m, d + 1))), 29, 'birthday is tomorrow');
  assert.equal(util.ageFromBirthdate(new Date(y - 30, m, d)), 30, 'Date objects work too');
});

test('ageFromBirthdate handles a leap-day birthday the way a non-leap year forces', function () {
  // Someone born on 29 February: in a non-leap year the comparison
  // `now.getDate() < born.getDate()` only clears on 1 March, so they age a day
  // late rather than on the 28th. Cross-checked against an independently
  // written rule (compare the MMDD of today against the MMDD of the birthday).
  const now = new Date();
  const nowMMDD = (now.getMonth() + 1) * 100 + now.getDate();
  const leapYear = 1996;
  const expected = now.getFullYear() - leapYear - (nowMMDD >= 229 ? 0 : 1);
  assert.equal(util.ageFromBirthdate('1996-02-29'), expected);

  // The same person, one day either side of the (non-existent) birthday.
  assert.equal(util.ageFromBirthdate('1996-02-28'),
    now.getFullYear() - leapYear - (nowMMDD >= 228 ? 0 : 1));
  assert.equal(util.ageFromBirthdate('1996-03-01'),
    now.getFullYear() - leapYear - (nowMMDD >= 301 ? 0 : 1));
});

test('ageFromBirthdate returns null for unparseable, future and absurd dates', function () {
  assert.equal(util.ageFromBirthdate(null), null);
  assert.equal(util.ageFromBirthdate(''), null);
  assert.equal(util.ageFromBirthdate('yesterday'), null);
  assert.equal(util.ageFromBirthdate('1800-01-01'), null, 'over 130 is not a person');

  const now = new Date();
  assert.equal(util.ageFromBirthdate(isoDay(new Date(now.getFullYear() + 1, 0, 1))), null,
    'a birthdate in the future is refused, not negated');
  assert.equal(util.ageFromBirthdate(isoDay(now)), 0, 'a newborn is 0, not null');
});

test('ageFromBirthdate has no age for a year typed as two digits, where it gave one from the 1900s', function () {
  // The year of someone who is 19 this year, typed short: 07 in 2026, which
  // the date box holds as 0007. Read as 1907 it was an age of 119, inside the
  // profile's 18-to-120 check, so it was saved and published, and no one's age
  // range (100 at most) reached it. Read as written it is over 130 years back.
  // Computed from today, so that it reads as 119 in every year of this century.
  const year = new Date().getFullYear() - 19;
  const typedShort = String(year % 100).padStart(4, '0') + '-01-01';
  assert.equal(util.ageFromBirthdate(typedShort), null, typedShort + ' is no age');
  assert.equal(util.ageFromBirthdate(year + '-01-01'), 19, 'the same day with its year in full is 19');
  assert.equal(util.ageFromBirthdate('0008-06-15'), null, 'the date the box held when 06/15/08 was typed');
});

/* ------------------------------------------------------------------------
   8. timeAgo
   ------------------------------------------------------------------------ */

test('timeAgo walks every boundary it implements', function () {
  const base = Date.UTC(2026, 4, 20, 12, 0, 0);
  withFrozenNow(base, function () {
    function ago(ms) { return util.timeAgo(new Date(base - ms)); }

    // Under 45 seconds is "just now" — including a clock that is running fast.
    assert.equal(ago(0), 'just now');
    assert.equal(ago(44999), 'just now');
    assert.equal(ago(-100000), 'just now', 'a future stamp reads as just now, never "-2m"');

    // Minutes are rounded.
    assert.equal(ago(45000), '1m', 'the very first minute rounds up from 45s');
    assert.equal(ago(60000), '1m');
    assert.equal(ago(89999), '1m');
    assert.equal(ago(90000), '2m', 'exactly 90s rounds to 2m');
    assert.equal(ago(3540000), '59m');
    // Rounding is applied before the hour cutoff, so the last millisecond of
    // the hour renders as "60m" rather than "1h".
    assert.equal(ago(3599999), '60m');

    // Hours and days are floored.
    assert.equal(ago(3600000), '1h');
    assert.equal(ago(7199999), '1h');
    assert.equal(ago(7200000), '2h');
    assert.equal(ago(86399999), '23h');
    assert.equal(ago(86400000), '1d');
    assert.equal(ago(6 * 86400000), '6d');
    assert.equal(ago(7 * 86400000 - 1), '6d', 'the last millisecond inside the week');

    // A week or older switches to an absolute day/month label.
    const old = new Date(base - 7 * 86400000);
    assert.equal(ago(7 * 86400000), old.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
    assert.match(ago(400 * 86400000), /\d/, 'ancient stamps still render a date');

    assert.equal(util.timeAgo('gibberish'), '', 'unparseable is empty, never "NaN"');
    assert.equal(util.timeAgo(null), '');
    assert.equal(util.timeAgo(undefined), '');
  });
});

/* ------------------------------------------------------------------------
   9. fmtDate and fmtTime
   ------------------------------------------------------------------------ */

test('fmtDate and fmtTime render the runtime locale and stay empty on junk', function () {
  const day = new Date(2026, 2, 5, 21, 4);

  assert.equal(util.fmtDate(day), day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
  assert.match(util.fmtDate(day), /\b5\b/, 'the day number is present');
  assert.match(util.fmtDate(day), /2026/, 'so is the year');
  assert.equal(util.fmtDate('2026-03-05'), util.fmtDate(day), 'the plain-date string keys the same local day');

  assert.equal(util.fmtTime(day), day.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
  assert.match(util.fmtTime(day), /\d{1,2}:04/, 'minutes are two digits');
  assert.equal(util.fmtTime(new Date(2026, 2, 5, 9, 7)).indexOf(':07') > 0, true, 'a leading-zero minute is padded');

  assert.equal(util.fmtDate(''), '');
  assert.equal(util.fmtDate('nope'), '');
  assert.equal(util.fmtTime(null), '');
  assert.equal(util.fmtTime('nope'), '');
});

/* ------------------------------------------------------------------------
   10. haversineKm
   ------------------------------------------------------------------------ */

test('haversineKm matches known city pairs and the degenerate cases', function () {
  const london = { lat: 51.5074, lng: -0.1278 };
  const paris = { lat: 48.8566, lng: 2.3522 };
  const newYork = { lat: 40.7128, lng: -74.0060 };
  const losAngeles = { lat: 34.0522, lng: -118.2437 };

  // Published great-circle distances, to a 1% tolerance.
  assert.ok(Math.abs(util.haversineKm(london, paris) - 343) < 4,
    'London to Paris is about 343 km, got ' + util.haversineKm(london, paris));
  assert.ok(Math.abs(util.haversineKm(newYork, losAngeles) - 3936) < 40,
    'New York to Los Angeles is about 3,936 km, got ' + util.haversineKm(newYork, losAngeles));

  // Symmetric, and zero for a point against itself.
  assert.equal(util.haversineKm(london, paris), util.haversineKm(paris, london));
  assert.equal(util.haversineKm(london, london), 0);
  assert.equal(util.haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }), 0);

  // Antipodes are half the circumference, and the Math.min(1, …) guard keeps
  // asin inside its domain at exactly 180 degrees apart.
  const halfway = Math.PI * 6371;
  assert.ok(Math.abs(util.haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 180 }) - halfway) < 0.001);
  assert.ok(Math.abs(util.haversineKm({ lat: 90, lng: 0 }, { lat: -90, lng: 0 }) - halfway) < 0.001);

  // A degree of latitude is about 111 km anywhere.
  assert.ok(Math.abs(util.haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }) - 111.19) < 0.5);

  // Missing or non-numeric coordinates are null, never NaN.
  assert.equal(util.haversineKm(null, london), null);
  assert.equal(util.haversineKm(london, undefined), null);
  assert.equal(util.haversineKm({ lat: 'x', lng: 0 }, london), null);
  assert.equal(util.haversineKm({ lat: 1 }, london), null, 'a missing lng is not zero');
  assert.equal(util.haversineKm({ lat: '51.5074', lng: '-0.1278' }, paris), util.haversineKm(london, paris),
    'numeric strings coerce');
});

/* ------------------------------------------------------------------------
   11. hashString
   ------------------------------------------------------------------------ */

test('hashString is a deterministic, unsigned, well-spread 32-bit FNV-1a', function () {
  // The FNV-1a offset basis, i.e. the hash of the empty string.
  assert.equal(util.hashString(''), 2166136261);
  assert.equal(util.hashString(null), 2166136261, 'null hashes as empty');
  assert.equal(util.hashString(undefined), 2166136261);

  assert.equal(util.hashString('demo-you'), util.hashString('demo-you'), 'same input, same hash');
  assert.notEqual(util.hashString('a'), util.hashString('b'));
  assert.notEqual(util.hashString('ab'), util.hashString('ba'), 'order matters');
  assert.equal(util.hashString(123), util.hashString('123'), 'values are stringified first');

  // Always in the unsigned 32-bit range, never negative, and integral.
  let distinct = new Set();
  for (let i = 0; i < 5000; i += 1) {
    const h = util.hashString('user-' + i + '-' + 'x'.repeat(i % 40));
    assert.ok(h >= 0 && h <= 4294967295, 'hash out of range: ' + h);
    assert.equal(Number.isInteger(h), true);
    distinct.add(h);
  }
  assert.ok(distinct.size > 4990, 'a 32-bit hash over 5000 short strings should barely collide, got ' + distinct.size);

  // Single-bit input changes move the hash somewhere else entirely.
  assert.notEqual(util.hashString('demo-you'), util.hashString('demo-yov'));
});

/* ------------------------------------------------------------------------
   12. initials
   ------------------------------------------------------------------------ */

test('initials takes the first and last word, code-point by code-point', function () {
  assert.equal(util.initials('Ada Lovelace'), 'AL');
  assert.equal(util.initials('Ada'), 'A', 'one word gives one letter');
  assert.equal(util.initials('ada lovelace'), 'AL', 'uppercased');
  assert.equal(util.initials('Ada B C Lovelace'), 'AL', 'the middle names are skipped, not included');
  assert.equal(util.initials('  spaced   out  '), 'SO', 'runs of whitespace collapse');
  assert.equal(util.initials('Anne-Marie Dupont'), 'AD', 'a hyphen is not a word break');

  // Nothing usable falls back to a question mark rather than an empty label.
  assert.equal(util.initials(''), '?');
  assert.equal(util.initials('   '), '?');
  assert.equal(util.initials(null), '?');
  assert.equal(util.initials(undefined), '?');

  // Non-Latin scripts keep their own casing; surrogate pairs stay whole.
  assert.equal(util.initials('中村 由紀'), '中由');
  assert.equal(util.initials('иван петров'), 'ИП');
  assert.equal(util.initials('Ямал'), 'Я');
  assert.equal(util.initials('🎉 party'), '🎉P');
  assert.equal(Array.from(util.initials('🎉 party')).length, 2, 'the emoji is one code point, not half of one');
});

/* ------------------------------------------------------------------------
   13. avatarDataUri
   ------------------------------------------------------------------------ */

test('avatarDataUri is deterministic per seed and never base64', function () {
  const a = util.avatarDataUri('demo-you', 'Ada Lovelace');
  assert.equal(a, util.avatarDataUri('demo-you', 'Ada Lovelace'), 'the same seed always draws the same picture');
  assert.notEqual(a, util.avatarDataUri('demo-them', 'Ada Lovelace'), 'a different seed repaints');
  assert.notEqual(a, util.avatarDataUri('demo-you', 'Bea Lovelace'), 'a different name relabels');
  assert.ok(a.startsWith(AVATAR_PREFIX), 'it is a URI-encoded SVG, not a base64 payload');

  const svg = avatarSvg(a);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.endsWith('</svg>'));
  assert.ok(svg.indexOf('width="400" height="400"') > 0);
  assert.ok(svg.indexOf('>AL</text>') > 0, 'the initials are drawn');

  // The gradient id is derived from the hash and is referenced by the rect.
  const gradId = 'g' + util.hashString('demo-you').toString(36);
  assert.ok(svg.indexOf('id="' + gradId + '"') > 0);
  assert.ok(svg.indexOf('fill="url(#' + gradId + ')"') > 0, 'the reference matches the definition');

  // Omitting the name draws initials from the seed itself.
  assert.equal(avatarSvg(util.avatarDataUri('Ada Lovelace')).indexOf('>AL</text>') > 0, true);

  // Distinct seeds produce distinct pictures.
  const uris = new Set();
  for (let i = 0; i < 60; i += 1) uris.add(util.avatarDataUri('seed-' + i, 'N' + i));
  assert.equal(uris.size, 60);
});

test('avatarDataUri URI-encodes everything, so #, & and non-Latin names survive', function () {
  // A name whose initials are the two characters that would break a data URI.
  const hostile = util.avatarDataUri('seed-1', '& #');
  assert.equal(hostile.indexOf('#', AVATAR_PREFIX.length), -1,
    'a raw # would truncate the URI at the fragment');
  assert.equal(hostile.indexOf('&', AVATAR_PREFIX.length), -1);
  assert.equal(hostile.indexOf('<', AVATAR_PREFIX.length), -1);
  assert.equal(hostile.indexOf('>', AVATAR_PREFIX.length), -1);
  assert.equal(hostile.indexOf('"', AVATAR_PREFIX.length), -1);
  // The characters are XML-escaped first, then percent-encoded.
  assert.ok(avatarSvg(hostile).indexOf('>&amp;#</text>') > 0);

  // Cyrillic initials: encodeURIComponent handles them, btoa would have thrown.
  const cyrillic = util.avatarDataUri('s', 'Ямал Ненец');
  assert.ok(cyrillic.indexOf('%D0%AF') > 0, 'the non-ASCII initial is percent-encoded');
  assert.ok(avatarSvg(cyrillic).indexOf('>ЯН</text>') > 0);

  // An apostrophe or quote in the name cannot escape the attribute either.
  const quoted = util.avatarDataUri('s', '"Q\' Z');
  assert.ok(avatarSvg(quoted).indexOf('&quot;Z') > 0);
});

test('avatarDataUri keeps its generated colours inside their documented ranges', function () {
  const hslRe = /hsl\((\d+),(\d+)%,(\d+)%\)/g;
  for (let i = 0; i < 200; i += 1) {
    const svg = avatarSvg(util.avatarDataUri('palette-' + i, 'X Y'));
    const stops = [];
    let match = hslRe.exec(svg);
    while (match) {
      stops.push([Number(match[1]), Number(match[2]), Number(match[3])]);
      match = hslRe.exec(svg);
    }
    assert.equal(stops.length, 2, 'two gradient stops per avatar');
    stops.forEach(function (stop) {
      assert.ok(stop[0] >= 0 && stop[0] < 360, 'hue in range: ' + stop[0]);
      assert.ok(stop[1] >= 58 && stop[1] <= 79, 'saturation in range: ' + stop[1]);
    });
    assert.ok(stops[0][2] >= 46 && stops[0][2] <= 57, 'the first stop stays mid-light: ' + stops[0][2]);
    assert.ok(stops[1][2] >= 30 && stops[1][2] <= 43, 'the second stop stays darker: ' + stops[1][2]);
    assert.notEqual(stops[0][0], stops[1][0], 'the two hues are always at least 35 degrees apart');
  }
});

/* ------------------------------------------------------------------------
   14. photoOf
   ------------------------------------------------------------------------ */

test('photoOf prefers the first https photo and refuses every other scheme', function () {
  assert.equal(util.photoOf({ profile: { photos: ['https://cdn.example/a.png'] } }), 'https://cdn.example/a.png');
  assert.equal(util.photoOf({ photos: ['https://cdn.example/a.png'] }), 'https://cdn.example/a.png',
    'a bare profile object works as well as a whole UserDoc');
  assert.equal(util.photoOf({ profile: { photos: ['  https://cdn.example/a.png  '] } }), 'https://cdn.example/a.png',
    'surrounding whitespace is trimmed');
  assert.equal(util.photoOf({ profile: { photos: ['HTTPS://CDN.example/a.png'] } }), 'HTTPS://CDN.example/a.png',
    'the scheme test is case-insensitive');

  // The first *acceptable* photo wins, not simply the first entry.
  assert.equal(util.photoOf({ profile: { photos: ['http://cdn.example/a.png', 'https://cdn.example/b.png'] } }),
    'https://cdn.example/b.png');
  assert.equal(util.photoOf({ profile: { photos: [null, 42, 'https://cdn.example/c.png'] } }),
    'https://cdn.example/c.png', 'non-string entries are skipped, not stringified');

  // Anything not https falls through to a generated avatar.
  ['http://cdn.example/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '//cdn.example/a.png', ''].forEach(
    function (bad) {
      assert.ok(util.photoOf({ uid: 'u1', profile: { photos: [bad] } }).startsWith(AVATAR_PREFIX),
        bad + ' must never be used as an image source');
    });
});

test('photoOf falls back to a stable generated avatar seeded by uid, then displayName', function () {
  assert.equal(util.photoOf({ uid: 'u1', displayName: 'Ada Lovelace', profile: { photos: [] } }),
    util.avatarDataUri('u1', 'Ada Lovelace'), 'the uid seeds the picture and the name labels it');
  assert.equal(util.photoOf({ profile: { uid: 'u2', displayName: 'Bea Nash', photos: [] } }),
    util.avatarDataUri('u2', 'Bea Nash'), 'an inner uid/displayName is found too');
  assert.equal(util.photoOf({ displayName: 'Cai Ren' }), util.avatarDataUri('Cai Ren', 'Cai Ren'),
    'with no uid the name is its own seed');
  assert.equal(util.photoOf({}), util.avatarDataUri('zc', ''), 'an empty object still yields a picture');
  assert.equal(util.photoOf(null), util.avatarDataUri('anonymous', ''), 'so does no profile at all');

  // A photos field of the wrong type is ignored rather than thrown over.
  assert.equal(util.photoOf({ uid: 'u3', profile: { photos: 'https://cdn.example/a.png' } }),
    util.avatarDataUri('u3', ''), 'a string is not a photo array');
  assert.equal(util.photoOf({ uid: 'u3', profile: { photos: null } }), util.avatarDataUri('u3', ''));

  // Same input, same output — deck cards must not flicker between renders.
  assert.equal(util.photoOf({ uid: 'u1', profile: {} }), util.photoOf({ uid: 'u1', profile: {} }));
});

/* ------------------------------------------------------------------------
   14b. The demo profiles' bundled portraits
   Every seeded profile showed a monogram on a gradient, under the card's
   text, because not one of them had a photo: the deck had no faces at all.
   They now ship illustrated portraits (scripts/build-portraits.js), and these
   hold the list utils.js serves, the table they are drawn from, the files on
   disk and the seed itself to each other.
   ------------------------------------------------------------------------ */

const fs = require('node:fs');
const path = require('node:path');
const PEOPLE_DIR = path.join(__dirname, '..', 'public', 'img', 'people');
const SEED = require('../seed/profiles.json');
const PORTRAIT_TABLE = require('../seed/portraits.json').portraits;
const SEEDED_UIDS = SEED.profiles.map(function (p) { return p.uid; });

/**
 * The address utils.js names a portrait at: its file, and `?v=` with the first
 * eight hex digits of the file's SHA-256, so that a redrawn portrait is a new
 * address (scripts/build-companions.js writes the table it comes from).
 */
function portraitAt(file) {
  const bytes = fs.readFileSync(path.join(PEOPLE_DIR, file + '.svg'));
  return 'img/people/' + file + '.svg?v=' + require('node:crypto').createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

/** The uids util.portraitOf answers for, found by asking it about every seeded uid. */
function servedUids() {
  return SEEDED_UIDS.filter(function (uid) { return util.portraitOf(uid) !== null; }).sort();
}

test('every seeded profile but the visitor\'s own has a portrait, and nothing else does', function () {
  const expected = SEEDED_UIDS.filter(function (uid) { return uid !== 'demo-you'; }).sort();
  assert.equal(expected.length, 31, 'the seed has the 31 other people this was written for');
  assert.deepEqual(servedUids(), expected, 'utils.js serves a portrait for exactly these');
  assert.deepEqual(Object.keys(PORTRAIT_TABLE).sort(), expected, 'seed/portraits.json draws exactly these');
  assert.equal(util.portraitOf('demo-you'), null,
    'the demo account is the visitor themselves, so it keeps its monogram');
  assert.ok(util.photoOf({ uid: 'demo-you', displayName: 'You', profile: { photos: [] } }).startsWith(AVATAR_PREFIX));
});

test('each portrait is on disk in every shape, and no stray file ships beside them', function () {
  const onDisk = fs.readdirSync(PEOPLE_DIR).sort();
  const expected = [];
  servedUids().forEach(function (uid) { expected.push(uid + '-card.svg', uid + '-cut.svg', uid + '.svg'); });
  assert.deepEqual(onDisk, expected.sort());
  servedUids().forEach(function (uid) {
    assert.equal(util.portraitOf(uid), portraitAt(uid));
    assert.equal(util.portraitOf(uid, 'card'), portraitAt(uid + '-card'));
    assert.equal(util.portraitOf(uid, 'cut'), portraitAt(uid + '-cut'));
  });
});

test('each portrait is a self-contained SVG: no script, no handler, nothing fetched', function () {
  fs.readdirSync(PEOPLE_DIR).forEach(function (name) {
    const svg = fs.readFileSync(path.join(PEOPLE_DIR, name), 'utf8');
    // The card fills a swipe card, the square is an avatar, and the cut is the
    // person alone, with no background, for the companion pages.
    const size = /-card\.svg$/.test(name) ? '600" height="840"' : /-cut\.svg$/.test(name) ? '480" height="560"' : '400" height="400"';
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="' + size),
      name + ' opens as a standalone SVG of its shape');
    assert.ok(svg.trimEnd().endsWith('</svg>'), name + ' is complete');
    assert.equal(/<script|<foreignObject|\son[a-z]+\s*=/i.test(svg), false, name + ' carries no script');
    // Only the namespace URIs and the licence metadata may name a URL; an
    // href or a url() pointing anywhere but an id inside the file would be a
    // request the CSP and the offline cache know nothing about.
    assert.equal(/(?:href\s*=\s*["'](?!#)|url\(\s*["']?(?!#))/i.test(svg), false, name + ' fetches nothing');
    assert.ok(svg.length < 20000, name + ' stays small (' + svg.length + ' bytes)');
  });
});

test('photoOf: a linked photo still wins, then the portrait, then the monogram', function () {
  const maya = { uid: 'maya-okonkwo', displayName: 'Maya O.', profile: { photos: [] } };
  assert.equal(util.photoOf(maya), portraitAt('maya-okonkwo'), 'round avatars get the square portrait');
  assert.equal(util.photoOf(maya, 'card'), portraitAt('maya-okonkwo-card'), 'the swipe card gets the tall one');
  assert.equal(util.photoOf({ profile: { uid: 'maya-okonkwo', photos: [] } }), portraitAt('maya-okonkwo'),
    'an inner uid is found too');
  assert.equal(util.photoOf({ uid: 'maya-okonkwo', profile: { photos: ['https://cdn.example/m.png'] } }, 'card'),
    'https://cdn.example/m.png', 'a photo the person linked beats the illustration, in either shape');
  assert.equal(util.photoOf({ uid: 'maya-okonkwo', profile: { photos: ['http://cdn.example/m.png'] } }),
    portraitAt('maya-okonkwo'), 'a refused link falls through to the portrait, not to the monogram');
  assert.equal(util.photoOf({ uid: 'local-abc', displayName: 'Ada', profile: { photos: [] } }, 'card'),
    util.avatarDataUri('local-abc', 'Ada'), 'anyone else keeps the generated avatar on the card as well');
  [undefined, null, 42, '', 'MAYA-OKONKWO', '../maya-okonkwo', 'maya-okonkwo.svg'].forEach(function (bad) {
    assert.equal(util.portraitOf(bad), null, JSON.stringify(bad) + ' names no portrait');
  });
});

// The conversation header keeps one <img> and gives it each conversation's
// link in turn, so an error still to be fired for the last link can arrive
// once the next is set (round 32's review of the photo stand-in).
test('photoFallback puts the stand-in up only on an img broken as it runs', function () {
  const img = function (src, complete, naturalWidth) {
    const attrs = { src: src };
    return {
      complete: complete,
      naturalWidth: naturalWidth,
      getAttribute: function (name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
      setAttribute: function (name, value) { attrs[name] = String(value); }
    };
  };
  const ada = { uid: 'local-ada', displayName: 'Ada', profile: { photos: ['https://cdn.example/stand-in-ada.png'] } };
  const bea = { uid: 'local-bea', displayName: 'Bea', profile: { photos: ['https://cdn.example/stand-in-bea.png'] } };
  const header = img('https://cdn.example/stand-in-bea.png', false, 0);
  util.photoFallback(bea)({ currentTarget: header });
  assert.equal(header.getAttribute('src'), 'https://cdn.example/stand-in-bea.png', 'an error while the next link loads leaves it');
  assert.equal(util.photoOf(bea), 'https://cdn.example/stand-in-bea.png', 'and does not mark it failed');
  header.complete = true;
  header.naturalWidth = 120;
  util.photoFallback(bea)({ currentTarget: header });
  assert.equal(header.getAttribute('src'), 'https://cdn.example/stand-in-bea.png', 'nor once it is drawn');
  assert.equal(util.photoOf(bea), 'https://cdn.example/stand-in-bea.png');
  const row = img('https://cdn.example/stand-in-ada.png', true, 0);
  util.photoFallback(ada)({ currentTarget: row });
  assert.equal(row.getAttribute('src'), util.avatarDataUri('local-ada', 'Ada'), 'a broken img takes the stand-in');
  assert.equal(util.photoOf(ada), util.avatarDataUri('local-ada', 'Ada'), 'and the link is the stand-in from then on');
});

/* ------------------------------------------------------------------------
   15. qs
   ------------------------------------------------------------------------ */

test('qs reads a parameter from an explicit search string', function () {
  assert.equal(util.qs('next', '?next=/deck.html'), '/deck.html');
  assert.equal(util.qs('next', 'next=/deck.html'), '/deck.html', 'the leading ? is optional');
  assert.equal(util.qs('missing', '?next=/deck.html'), null);
  assert.equal(util.qs('a', '?a=1&b=two&a=3'), '1', 'the first of a repeated key wins');
  assert.equal(util.qs('e', '?e=%20sp%20'), ' sp ', 'values are percent-decoded');
  assert.equal(util.qs('flag', '?flag'), '', 'a valueless key reads as empty, not null');
  assert.equal(util.qs('a', ''), null, 'an empty search has nothing in it');
  assert.equal(util.qs('a', '?'), null);
});

test('qs reads window.location.search by default and survives its absence', function () {
  const had = Object.prototype.hasOwnProperty.call(window, 'location');
  const previous = window.location;
  try {
    window.location = { search: '?next=%2Fmatches.html&uid=demo-you' };
    assert.equal(util.qs('next'), '/matches.html');
    assert.equal(util.qs('uid'), 'demo-you');
    assert.equal(util.qs('nope'), null);

    window.location = { search: '' };
    assert.equal(util.qs('next'), null);

    // A page with no location at all (or a cross-origin one that throws on
    // access) must degrade to null rather than break the caller.
    delete window.location;
    assert.equal(util.qs('next'), null);
    window.location = { get search() { throw new Error('cross-origin'); } };
    assert.equal(util.qs('next'), null);
  } finally {
    if (had) window.location = previous;
    else delete window.location;
  }
});
