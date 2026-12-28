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

  /**
   * Something somebody wrote, without the controls that set a direction for
   * what comes after them: the embeddings and overrides, U+202A to U+202E,
   * and the isolates, U+2066 to U+2069. A line of ours sets a name it quotes
   * apart with an isolate (see isolate below), and a name holding its own
   * U+2069 closed that isolate early, so what followed it in the name acted
   * on the rest of our line. Measured on the matches page with a name stored
   * as "Eve" then U+2069 and U+202E, as another account's client can store
   * it: at 1280x800 the notice of a conversation that has ended read "Eve
   * can more nothing so , you with matched longer no is", the Block dialog's
   * question ran backwards the same way, and the header drew "Eve, 33" as
   * "Eve 33 ,", at 390x844 as well. U+2069 then U+202B moved the notice's
   * last period to the front of its line.
   *
   * The end of a paragraph closes every isolate open before it as well, so
   * each character that ends one becomes a space: line feed, carriage
   * return, U+001C to U+001E, U+0085 and U+2029, the seven that Unicode
   * gives the class of a paragraph separator. After one, what followed it in
   * the name set the direction of the rest of our line: "Eve" then U+2029
   * and U+200F drew the header's "Eve, 33" as "Eve 33 ,", at 390x844 and at
   * 1280x800, as did U+001C, U+001D, U+001E or U+0085 in place of the
   * U+2029, U+2029 then a Hebrew letter, and U+2029 between two U+061C.
   * Settings saved the first of these as typed. The header draws a line feed
   * as a space, so there it moved nothing, but it split the Block dialog's
   * question in two at the name, as ZC.ui.confirm makes a paragraph of each
   * line it is given. A carriage return moved nothing on these lines, and
   * goes with the rest of its class. A space, rather than nothing, keeps the
   * words on either side apart, as a line feed drawn as one did.
   *
   * So does each character that separates segments of a line: a tab, U+000B
   * and U+001F, the three that Unicode gives that class. Unicode puts each
   * back at the level of its paragraph, inside an isolate or not, so one
   * splits a name written right to left in two where the line that draws it
   * runs left to right. "נועה" then U+000B and " ל." read "ל . נועה" from the
   * right in the profile's header, typed, saved and after a reload, and in
   * Settings' list of reports and the question asked before a retraction,
   * at 390x844 and at 1280x800, as did U+001F in place of the U+000B. A
   * place stored with a tab in it, "תל אביב" then a tab and ", Israel", read
   * ", Israel תל אביב" from the right at 1280x800 in the bubble of an opener
   * that quoted it, once sent, and "תל , Israel אביב" at 390x844, as the
   * bubble keeps white space as written; where white space is collapsed, a
   * tab is drawn as a space and moved nothing. Measured after "Eve", none of
   * the three had anything written right to left to move. The characters
   * next to these end neither and stay: form feed, U+000E, U+001B, U+0084,
   * U+0086 and U+2028 moved nothing at either size, each after "Eve" with
   * U+200F after it, and each between "נועה" and " ל." in the header, the
   * list and the question, and form feed and U+2028 in that place in the
   * bubble.
   *
   * The marks, U+200E, U+200F and U+061C, stay: right-to-left text uses
   * them, and with nothing left in a name that can end the isolate, they act
   * inside it alone. "Eve" with any one of them after it, or with U+200F
   * before it, left the header, the dialog and the notice as written, and so
   * did each name above once its controls were out and its separators were
   * spaces, written past the store or saved through it, at both sizes.
   *
   * A name, pronouns and a place are kept so on every read and every save
   * (normalizeUser in data-store.js), and isolate() does the same to every
   * quote, a document another client wrote included. Messages and bios keep
   * the controls and the separators as written, all but an isolate a
   * message leaves open, which is closed, or taken out, where the message
   * is drawn (withIsolatesClosed). Each is drawn in an element
   * of its own with dir="auto", and what the controls do ends where that
   * element ends: measured with a message and a bio holding U+2069 then
   * U+202E, only their own words after the controls were drawn backwards, in
   * the bubble, the list row's preview and the card's bio, while the time
   * under the bubble, the next bubble, the row's stamp, the next row and the
   * card's interests were drawn as written, at 390x844 and at 1280x800. With
   * U+2029 then U+200F in place of the controls, every one of those was
   * drawn as written, their own words included.
   * @param {*} text what was written
   * @returns {string}
   */
  function withoutDirectionControls(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
      .replace(/[\t\n\u000B\r\u001C-\u001F\u0085\u2029]/g, ' ');
  }

  /**
   * Something somebody wrote, set apart from a line of ours that quotes it,
   * for a line that goes in as text: FIRST STRONG ISOLATE (U+2068) in front
   * of it and POP DIRECTIONAL ISOLATE (U+2069) after it, which is what <bdi>
   * is in markup. Inside them it is drawn in the direction of its own first
   * letter that has one, as a name with dir="auto" is, and the line keeps the
   * page's direction around it. With nothing around it, a name written right
   * to left gave the marks at its edges the line's direction: in the toast
   * that says a message to "נועה ל." could not be sent, its period was drawn
   * at its right, where its reader starts. The marks take no room: measured
   * in a toast, the line is as wide with them as without them. What was
   * written goes in without its own direction controls, and with a space for
   * each character that ends a paragraph or separates segments of a line
   * (withoutDirectionControls): the first two could otherwise close the
   * isolate and turn the rest of the line around, and the last split what
   * was written in two inside it.
   * @param {*} text what was written
   * @returns {string}
   */
  function isolate(text) {
    return '\u2068' + withoutDirectionControls(text) + '\u2069';
  }

  // A letter, or one of the marks Hebrew and Arabic write with their letters
  // and in their direction: every character from U+0590 to U+06FF that is no
  // letter but has Unicode's bidi class R or AL, the maqaf, paseq, sof
  // pasuq, nun hafukha, geresh and gershayim, and the Arabic ray, Afghani
  // sign, date separator, semicolon, end of text mark, triple dot, question
  // mark, five pointed star, full stop and the two Sindhi signs, all but
  // ARABIC LETTER MARK, which draws nothing (see withIsolatesClosed).
  const LETTER = /[\p{L}\u05BE\u05C0\u05C3\u05C6\u05F3\u05F4\u0608\u060B\u060D\u061B\u061D-\u061F\u066D\u06D4\u06FD\u06FE]/u;
  const STARTS_WITH_LETTER = new RegExp('^' + LETTER.source, 'u');
  const ENDS_WITH_LETTER = new RegExp(LETTER.source + '\\p{M}*$', 'u');

  /**
   * A message as its bubble and its list row draw it: each isolate it leaves
   * open is closed after the last letter of its line, or taken out (a line
   * of the bubble, or the row's one line: see the last paragraph). An
   * isolate nothing closes runs to the end of its line, and what follows
   * the words it was opened for is drawn in their direction instead of the
   * line's. An opener that quotes a place puts the place's marks in the box
   * (see icebreakers in matching-engine.js), and a Backspace past its "?"
   * removed the U+2069 that closes them, which shows nothing: a "!" typed
   * then went inside the place's isolate, and the message went out with
   * U+2068 in front of "תל אביב, Israel!" and nothing to close it. Its
   * bubble read "What’s the best thing about ! Israel , אביב תל" from the
   * left at 1280x800, and "What’s the best thing about תל / ! Israel , אביב"
   * at 390x844, where the line broke inside the place, and the list row's
   * preview read "What’s the best thing about ! Israel , אביב תל" at both
   * sizes. Closed after "Israel", the place is drawn in its own direction
   * and the "!" after it, at the end of the line, in the bubble and the row
   * at both sizes. Closed at the end of the line instead, it was drawn as
   * if it were still open: the end of a line closes every isolate open in
   * it. The box now keeps the pair as it is edited (keepMarksPaired in
   * matches.js), so a message comes with an isolate open from a client that
   * did not, or from what the box leaves alone: a paste that holds one, a
   * drag within the box, and IME composition. Words after the place stay
   * inside its isolate, as nothing in the message says where the place
   * ended: with " and the beach?" there, the bubble reads "What’s the best
   * thing about Israel and the beach , אביב תל ?" from the left at
   * 1280x800, its "?" at the end, where it read "? Israel and the beach ,
   * אביב תל" after "about".
   *
   * A letter is one of Unicode's letters, or one of the marks Hebrew and
   * Arabic write with their letters, in their direction (LETTER). Counted
   * as no letters, a geresh that ends "סנדוויץ׳" was put outside its word,
   * "Try the סנדוויץ ׳ !" from the left, and so was a sof pasuq after
   * "שלום", and an Arabic question mark after "كيف حالك" was drawn apart
   * from it, at the far right, "Hi حالك كيف ؟", each at both sizes; now
   * each stays with its word, as it did left open. The last letter can be
   * inside an isolate that is closed, and the isolate left open is then
   * closed after that one's U+2069: closed straight after the letter, it
   * paired with the closed isolate's U+2068 instead, and "שלום " then
   * U+2068, "Hi " and "עולם!" set apart read "Hi עולם ! שלום" from the left
   * at both sizes, the "!" moved out of its quote, where it reads "Hi !
   * עולם שלום" as written.
   *
   * That is for an isolate between its line's first letter and its last.
   * One in front of the first letter, or after the last, is taken out if it
   * is U+2068. A line that opens with an isolate takes its direction from
   * inside it, and closed after its last letter, the isolate left nothing
   * outside it with a direction, and the line was laid out left to right:
   * written past the composer, U+2068 then "שלום, מה שלומך?" read "? שלום ,
   * מה שלומך" from the right, and U+2068 then "תל אביב, Israel!" read "! תל
   * אביב , Israel", at both sizes. Left open, or taken out, each read as
   * written. The first letter is the first outside every isolate that is
   * closed, as an isolate gives its line no direction: with "שלום" set
   * apart in front of U+2068 and "תל אביב, Israel!", the second isolate was
   * closed as one between letters, every letter was then inside an
   * isolate, and the bubble read "שלום Israel , אביב תל !" from the left at
   * both sizes, laid out left to right; taken out, it reads "! Israel ,
   * אביב תל שלום", from the right as written. U+2066 and U+2067 say a
   * direction themselves, and one in front of the first letter or after the
   * last is kept open, as written: taken out, U+2067 then "Hello world!"
   * read "Hello world !" where it reads "! Hello world" as written, and
   * U+2066 then "שלום!" read "! שלום" where it reads "שלום !", at both
   * sizes. And a line with no letter at all is kept as written, as an
   * isolate moves no letter in it: U+2068 alone, taken out, left a bubble
   * 20px tall, where "Hi" is 40, and a row's preview 0px tall, at both
   * sizes.
   *
   * An isolate that is closed is kept as written, the opener's among them,
   * and so is everything else in the message, the marks, the embeddings and
   * overrides and a U+2069 that closes nothing included: what they do ends
   * where the message's own element ends (see withoutDirectionControls).
   *
   * A line is what the message is drawn as. The bubble keeps the message's
   * line breaks, and there each line feed and carriage return ends one, as
   * do U+001C to U+001E, U+0085 and U+2029. The list row lays its preview
   * out on one line (white-space: nowrap), and there a line feed or a
   * carriage return is drawn as a space and ends nothing, measured in
   * Chromium: the row is drawn as wide with one as with a space, and the
   * place in "What’s the best thing about" then U+2068, "תל אביב," a line
   * feed and " Israel" then U+2069 and "? I keep meaning to visit." read
   * "Israel , אביב תל" from the left there, in its own direction, its
   * isolate closed on the next line. Closed early at the line feed, as in
   * the bubble, the row read "What’s the best thing about אביב תל , Israel ?
   * I keep meaning to visit ." at 390x844 and at 1280x800, so the row asks
   * for its line breaks as spaces (`lineBreaksAsSpaces`); the separators
   * end a paragraph in the row too, measured the same way.
   * @param {*} text a message as written
   * @param {Object} [options]
   * @param {boolean} [options.lineBreaksAsSpaces] the message is drawn on
   *   one line, where a line feed or a carriage return ends nothing
   * @returns {string}
   */
  function withIsolatesClosed(text, options) {
    const written = String(text === null || text === undefined ? '' : text);
    if (!/[\u2066-\u2068]/.test(written)) return written;
    // A line at a time: the end of a paragraph closes every isolate open in it.
    const ends = options && options.lineBreaksAsSpaces
      ? /([\u001C-\u001E\u0085\u2029])/ : /([\n\r\u001C-\u001E\u0085\u2029])/;
    return written.split(ends).map(function (line, index) {
      if (index % 2) return line;
      // Which mark closes which isolate: a U+2069 closes the last one opened.
      const partner = [];
      const open = [];
      for (let i = 0; i < line.length; i += 1) {
        const ch = line.charAt(i);
        partner.push(-1);
        if (ch >= '\u2066' && ch <= '\u2068') {
          open.push(i);
        } else if (ch === '\u2069' && open.length) {
          const opened = open.pop();
          partner[opened] = i;
          partner[i] = opened;
        }
      }
      if (!open.length || !LETTER.test(line)) return line;
      // The line's first letter outside every closed isolate, which gives the
      // line its direction, and the end of its last letter with its marks,
      // past every closed isolate around it.
      const each = new RegExp('[\\u2066-\\u2069]|' + LETTER.source + '\\p{M}*', 'gu');
      let first = -1;
      let inside = 0;
      let last = null;
      let found;
      while ((found = each.exec(line))) {
        if (partner[found.index] !== -1) inside += found[0] === '\u2069' ? -1 : 1;
        else if (!/^[\u2066-\u2069]$/.test(found[0])) {
          if (first === -1 && !inside) first = found.index;
          last = found;
        }
      }
      let end = last.index + last[0].length;
      for (let i = 0; i < last.index; i += 1) {
        if (partner[i] > last.index && line.charAt(i) !== '\u2069') {
          end = Math.max(end, partner[i] + 1);
          break;
        }
      }
      const between = function (at) { return first !== -1 && first < at && at < end; };
      const closes = '\u2069'.repeat(open.filter(between).length);
      let drawn = '';
      for (let i = 0; i < line.length; i += 1) {
        if (i === end) drawn += closes;
        // Only U+2068 is taken out: U+2066 and U+2067 say a direction themselves.
        if (open.indexOf(i) === -1 || between(i) || line.charAt(i) !== '\u2068') drawn += line.charAt(i);
      }
      return end === line.length ? drawn + closes : drawn;
    }).join('');
  }

  // A mark that sets a quote apart: U+2066 to U+2068 open an isolate, U+2069
  // closes the last one opened.
  function isIsolateMark(ch) {
    return ch >= '\u2066' && ch <= '\u2069';
  }

  // Typed text that starts with punctuation or a symbol, an emoji among the
  // symbols, which typedNextToIsolates puts outside the marks.
  const STARTS_WITH_PUNCTUATION = /^[\p{P}\p{S}]/u;
  // A mark that combines with the letter before it, a Hebrew point or an
  // accent, which typedNextToIsolates puts on the isolate's last letter.
  const COMBINES = /^\p{M}/u;
  // The white space an isolate's text ends with, and that white space after a
  // letter: what a space typed after the isolate's last word left there.
  const ENDS_WITH_SPACE = /[\p{Zs}\t\n\r]+$/u;
  const ENDS_WITH_WORD_AND_SPACE = new RegExp(LETTER.source + '\\p{M}*[\\p{Zs}\\t\\n\\r]+$', 'u');
  // A space or a dash, which typedPastIsolate lets a word after the U+2069
  // join the isolate's last word by: Unicode's spaces (Zs), and its dashes
  // (Pd), the hyphen-minus, U+2010 and U+2011, the en and em dashes and the
  // maqaf among them. A line break or a tab ends the line or splits it
  // where a message is drawn (withIsolatesClosed, withoutDirectionControls),
  // and is not one.
  const JOINS_WORDS = /^[\p{Zs}\p{Pd}]$/u;
  // What can follow the word typed there with nothing between them, which
  // typedPastIsolate asks of what follows the caret: white space (a space
  // Unicode calls Zs, a tab, a line feed or a carriage return) or the end of
  // the text, with nothing in front of it but the punctuation that ends a
  // clause or a sentence (Unicode's Terminal_Punctuation: a "?", a "!", a
  // comma, a period, a colon or a semicolon, and their kin in other scripts,
  // the Arabic comma and question mark and the sof pasuq among them), an
  // ellipsis, a closing bracket (Pe), a closing quote (Pf) or a straight one.
  // Such punctuation is drawn against the place even where a space stood
  // before it, as French puts one before "?", "!", ":", ";" and "»".
  // Punctuation with a letter after it starts a word, as a straight quote or a
  // "»" in front of "Jaffa" does, and is not. Asked only for that punctuation
  // after the caret, a copy of bb06132 sent "יפו " typed just before the quote
  // of ' "Jaffa"' past a place's U+2069 as '…[U+2068]תל אביב יפו
  // [U+2069]"Jaffa"? …', and the quote was drawn 0 px from the word to its
  // left in the bubble and the row, at 390x844 and at 1280x800; a "»" the
  // same. Nor is the rest of the punctuation Unicode calls other (Po): an "&",
  // a "/", a "#" or a "•" in front of white space stands as a word of its own,
  // and a geresh or a gershayim is part of a Hebrew word (LETTER), as "יפו"
  // after the caret is: with all of it asked for, e8a224b sent "יפו " typed
  // just before the "&" of " & Jaffa" as '…[U+2068]תל אביב יפו [U+2069]&
  // Jaffa? …', and the "&" was drawn 0 px from the word to its left in the
  // bubble and the row, at both sizes; a "/" the same. JavaScript's \s also
  // takes a U+FEFF, which draws nothing: with \s asked for, a letter typed in
  // front of a U+FEFF and "and" joined the place in Node, leaving "and" after
  // the U+2069 with nothing drawn between them. Nor is a smiley, a colon or a
  // semicolon with a closing bracket after it, as in ":)" or ";]", a tear
  // between them or not (an apostrophe, a straight or closing double quote or
  // a comma, as in ":')", ':")', ":”)" or ":,)"), which stands as a word of its
  // own though it is made of that punctuation: 687eca8 sent "יפו " typed just
  // before the ":)" of " :) Jaffa" as '…[U+2068]תל אביב יפו [U+2069]:) Jaffa?
  // …', and the smiley was drawn 0 px from the word to its left in the bubble
  // and the row, at both sizes; 33cc70a drew ':")', ":”)" and ":,)" the same.
  const FOLLOWS_A_WORD = /^(?![:;]['\u2019"\u201D,]?\p{Pe})[\p{Terminal_Punctuation}\p{Pe}\p{Pf}"'\u2026]*(?:[\p{Zs}\t\n\r]|$)/u;
  // The blocks Unicode gives the letters written right to left, Hebrew's,
  // Arabic's, Syriac's and Thaana's among them: U+0590 to U+08FF, U+FB1D to
  // U+FDFF and U+FE70 to U+FEFF, and U+10800 to U+10FFF and U+1E800 to
  // U+1EFFF past the first plane, where Unicode's bidi class is R or AL for
  // every letter.
  const RIGHT_TO_LEFT = /^[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

  /**
   * Which way a letter is written: right to left in one of the blocks
   * RIGHT_TO_LEFT names, left to right anywhere else.
   * @param {string} letter one letter
   * @returns {string} 'rtl' or 'ltr'
   */
  function letterDirection(letter) {
    return RIGHT_TO_LEFT.test(letter) ? 'rtl' : 'ltr';
  }

  /**
   * The direction an isolate is drawn in, as Unicode's bidi algorithm gives
   * it: left to right for U+2066, right to left for U+2067, and for U+2068
   * that of the first letter it holds outside the isolates inside it, or
   * left to right when it holds none.
   * @param {string} text the box's text
   * @param {number} opener the index of the mark that opens the isolate
   * @param {number[]} partner isolatePartners(text)
   * @returns {string} 'rtl' or 'ltr'
   */
  function isolateDirection(text, opener, partner) {
    const mark = text.charAt(opener);
    if (mark === '\u2066') return 'ltr';
    if (mark === '\u2067') return 'rtl';
    const end = partner[opener] === -1 ? text.length : partner[opener];
    const each = new RegExp('[\\u2066-\\u2068\\u001C-\\u001E\\u0085\\u2029]|' + LETTER.source, 'gu');
    each.lastIndex = opener + 1;
    let found;
    while ((found = each.exec(text)) && found.index < end) {
      if (/^[\u2066-\u2068]$/.test(found[0])) {
        if (partner[found.index] === -1) break;
        each.lastIndex = partner[found.index] + 1;
      } else if (/^[\u001C-\u001E\u0085\u2029]$/.test(found[0])) {
        break;
      } else {
        return letterDirection(found[0]);
      }
    }
    return 'ltr';
  }

  /**
   * Which mark closes which isolate, in text that a line feed or a carriage
   * return does not end: for each index, the index of the mark it is paired
   * with, or -1. The list row lays a message out on one line, where a line
   * feed or a carriage return is drawn as a space and ends nothing, so an
   * isolate opened on one line of the box and closed on the next is a pair
   * there; the separators U+001C to U+001E, U+0085 and U+2029 end a
   * paragraph wherever a message is drawn, and every isolate open in it.
   * @param {string} text the box's text
   * @returns {number[]}
   */
  function isolatePartners(text) {
    const partner = [];
    const open = [];
    for (let i = 0; i < text.length; i += 1) {
      // By the character's code: a paste typed a character at a time works
      // this out for each one it types (typedNextToIsolates).
      const code = text.charCodeAt(i);
      partner.push(-1);
      if ((code >= 0x1C && code <= 0x1E) || code === 0x85 || code === 0x2029) open.length = 0;
      else if (code >= 0x2066 && code <= 0x2068) open.push(i);
      else if (code === 0x2069 && open.length) {
        const opened = open.pop();
        partner[opened] = i;
        partner[i] = opened;
      }
    }
    return partner;
  }

  /**
   * An isolate opened right before the mark that closes it holds nothing,
   * and both marks go: between `from` and `to`, and in the marks on either
   * side of that stretch. The caret moves with what is taken out in front
   * of it.
   * @param {string} value the box's text
   * @param {number} from where the edit's stretch starts
   * @param {number} to where it ends
   * @param {number} caret where the caret is
   * @returns {{value: string, caret: number}}
   */
  function withoutEmptyIsolates(value, from, to, caret) {
    let text = value;
    let start = from;
    let end = to;
    let at = caret;
    while (start > 0 && isIsolateMark(text.charAt(start - 1))) start -= 1;
    while (end < text.length && isIsolateMark(text.charAt(end))) end += 1;
    for (let i = start; i + 1 < end;) {
      const ch = text.charAt(i);
      if (ch >= '\u2066' && ch <= '\u2068' && text.charAt(i + 1) === '\u2069') {
        text = text.slice(0, i) + text.slice(i + 2);
        end -= 2;
        if (at >= i + 2) at -= 2;
        else if (at > i) at = i;
        i = Math.max(start, i - 1);
      } else {
        i += 1;
      }
    }
    return { value: text, caret: at };
  }

  /**
   * The box's text after an edit that puts `text` where `from` to `to` was,
   * with the marks that set a quote apart kept paired, and the caret after
   * it. An opener that quotes a place puts the place's marks in the box
   * (see icebreakers in matching-engine.js), and they are text there that
   * nobody sees. A double-click on "Israel" in "What’s the best thing about
   * תל אביב, Israel? I keep meaning to visit." selected the word and the
   * U+2069 after it, at 390x844 and at 1280x800, and "Haifa" typed over the
   * selection went out with the U+2068 in front of the place and nothing to
   * close it: its bubble read "What’s the best thing about Haifa ? I keep
   * meaning to visit , אביב תל ." from the left at 1280x800, the rest of the
   * opener drawn inside the place's isolate.
   *
   * A mark the edit would take while the mark it is paired with stays is
   * kept, so the edit takes only what shows. What the edit takes goes first,
   * its kept marks left where it was, the caret after those at its very
   * start, as nothing that shows is between them and where the edit starts,
   * and in front of the others; `text` is then typed at that caret, where
   * typedNextToIsolates puts it. So "Haifa" typed over "Israel" and its
   * U+2069 goes inside the place, the U+2069 after it, and so does "Haifa"
   * typed over "Israel? I keep", where the selection started; "near " typed
   * over "about " and the U+2068 goes in front of the place, the U+2068
   * after it. A "?" typed over ", Israel", its U+2069 and the rest of the
   * opener, selected with Ctrl+Shift+End from the comma, goes after the
   * U+2069: put in front of the U+2069, which was not at the selection's
   * start, the "?" was drawn in front of the place, "What’s the best thing
   * about ? אביב תל" from the left at 1280x800 in the bubble and the list
   * row, and "What’s the best thing about תל / ? אביב" in the bubble at
   * 390x844. An isolate the edit leaves holding nothing goes with its marks.
   * A mark whose partner the edit takes too goes with it, and so does a mark
   * with no partner.
   * @param {string} value the box's text before the edit
   * @param {number} from where what the edit takes starts
   * @param {number} to where it ends
   * @param {string} text what the edit puts in its place
   * @param {number} [max] the most characters the box holds: `text` is cut
   *   to what fits with what the edit keeps, a kept mark counted
   * @returns {?{value: string, caret: number}} the box's text and caret
   *   after the edit, or null when the browser's own edit gives the same
   */
  function editKeepingIsolates(value, from, to, text, max) {
    const written = String(value === null || value === undefined ? '' : value);
    const partner = isolatePartners(written);
    let front = '';
    let back = '';
    let leading = true;
    for (let i = from; i < to; i += 1) {
      const ch = written.charAt(i);
      if (!isIsolateMark(ch)) {
        leading = false;
      } else if (partner[i] !== -1 && (partner[i] < from || partner[i] >= to)) {
        if (leading) front += ch;
        else back += ch;
      }
    }
    const kept = written.slice(0, from) + front + back + written.slice(to);
    const typed = cutToRoom(String(text === null || text === undefined ? '' : text), max - kept.length);
    if (!front && !back && !typed) return null;
    const caret = from + front.length;
    const next = (typed && typedNextToIsolates(kept, caret, typed)) ||
      { value: kept.slice(0, caret) + typed + kept.slice(caret), caret: caret + typed.length };
    const done = withoutEmptyIsolates(next.value, from, Math.max(from, next.caret), next.caret);
    if (done.value === written.slice(0, from) + typed + written.slice(to) && done.caret === from + typed.length) return null;
    return done;
  }

  /**
   * The box's text after `text` is typed with the caret next to the marks
   * that set a quote apart, and the caret after it. The marks show nothing,
   * and the caret on either side of one is drawn in the same place: measured
   * in the demo's box at 1280x800, with the caret just before or just after
   * the U+2068 of the place in an opener it was drawn at the place's left
   * edge, right after "about ", and just before or just after the U+2069 at
   * its right edge, before the "?". A click just right of the space after
   * "about" put it before the U+2068, and one ArrowRight more after it, as
   * did a click on the left edge of a place that is "תל אביב". So what is
   * typed there goes to the side of the marks that what it is calls for:
   *
   * - A letter typed against the place's first word, on either side of its
   *   U+2068, goes inside the marks when it is written in the place's
   *   direction (isolateDirection), and in front of them when it is not. An
   *   isolate takes its direction from its first letter, and "living in "
   *   typed in front of the U+2068 went inside the place and turned it left
   *   to right: the bubble read "What’s the best thing about living in אביב
   *   תל , Israel ? I keep meaning to / visit ." from the left at 1280x800,
   *   and the list row the same, where they read "…about living in Israel ,
   *   אביב תל ? …" now. A Hebrew letter typed there joins the place.
   * - A letter typed against the place's last word, on either side of its
   *   U+2069, goes inside, with the word: two Backspaces with the caret just
   *   after the U+2069 that closes "תל אביב, Israel" took "el" off "Israel"
   *   and left the caret outside the place, and an "l" typed then went
   *   outside it, "What’s the best thing about Isra , אביב תל l ? I keep
   *   meaning to visit ." from the left.
   * - A letter typed after a space that follows the place's last letter
   *   inside its marks starts a word, which stays inside with the space when
   *   it is written in the place's direction and goes after the U+2069 with
   *   the space when it is not: " יפו" typed at the end of "תל אביב" makes
   *   the place "תל אביב יפו", and " and the beach" typed at the end of "תל
   *   אביב, Israel" follows the place.
   * - So does a letter typed past the U+2069, where only white space and
   *   dashes lie between the caret and it, when the place ends with a letter
   *   and nothing but punctuation that can end a word lies between the caret
   *   and white space or the end of the text, as the "?" after the place
   *   does: written in the place's direction, it goes in front of the U+2069
   *   with them (typedPastIsolate). A click just left of the "?" put the
   *   caret just after the U+2069, at 390x844 and at 1280x800, as did one
   *   ArrowLeft from after the "?", and " יפו" typed there went out of a
   *   place that is "תל אביב": "What’s the best thing about אביב תל יפו ? I
   *   keep meaning to visit ." from the left in the bubble and the row at
   *   1280x800, and "…about תל / אביב יפו ? …" in the bubble at 390x844. A
   *   hyphen typed on either side of the U+2069 went after it, being
   *   punctuation, and "יפו" typed next with it: "…about אביב תל - יפו ? …"
   *   in the bubble and the row at 1280x800, and "…about תל / אביב - יפו ? …"
   *   in the bubble at 390x844. Before the box kept the marks paired
   *   (5375689), "-יפו" typed just before the U+2069 went inside and read
   *   "…about יפו - אביב תל ? …", the place as written read from the right,
   *   and so do these now. In front of anything else, a word, a digit, an
   *   emoji, an opening bracket, a quote that opens a word, or punctuation
   *   that stands as a word of its own, an "&" or a "/" with white space
   *   after it or a smiley such as ":)", the white space and dashes keep what
   *   follows apart from the place, and the letter stays where the caret
   *   is. Measured on bb06132, with " and Jaffa" typed after that click, "יפו
   *   " typed after a click on the left edge of "and" went in front of the
   *   U+2069 with the space, as "…about [U+2068]תל אביב יפו [U+2069]and
   *   Jaffa? …", and "and" was drawn 0 px from the word to its left in the
   *   bubble and the row, at 390x844 and at 1280x800, where fb8a229, before a
   *   letter typed there joined the place, drew every word 4 px from the next
   *   in the bubble and 3 px in the row.
   * - Punctuation or a symbol goes outside the marks, after the U+2069 or in
   *   front of the U+2068, with the white space the place ends with in front
   *   of it: with the caret just before the U+2069, a "!" typed after
   *   "Israel" went inside the place and was drawn in front of it, "What’s
   *   the best thing about ! Israel , אביב תל ? I keep meaning to visit .".
   * - A mark that combines with the letter before it, a Hebrew point among
   *   them, typed on either side of the U+2069 of a place that ends with a
   *   letter goes in front of the U+2069, on that letter. Typed just after
   *   the U+2069, where a click just left of the "?" puts the caret, a
   *   dagesh was drawn apart from its letter: "What’s the best thing about
   *   אביב תל ּ ? I keep meaning to visit ." from the left in the bubble and
   *   the row at 1280x800, and "…about תל / אביב ּ ? …" in the bubble at
   *   390x844.
   * - White space, a digit or anything else goes in front of the U+2068
   *   when it is typed against the place's first word, and stays where the
   *   caret is at the place's end. A space typed with the caret just before
   *   the U+2069 of "תל אביב" went after it, and "יפו" typed next went with
   *   it, out of the place: "What’s the best thing about אביב תל יפו ? I
   *   keep meaning to visit ." from the left in the bubble and the row at
   *   1280x800, where they read "…about יפו אביב תל ? …" now.
   *
   * With the caret inside an isolate that holds nothing, which an edit over
   * a selection can leave, punctuation goes outside it, and it goes with its
   * marks; anything else is typed inside it.
   *
   * Text of more than one character, a paste among them, goes in as if
   * typed a character at a time while a mark of the box is next to the
   * caret, or only white space and dashes lie between the caret and a
   * U+2069 behind it (nextToIsolates), so " and the beach" pasted at the
   * place's end follows it as it does typed. From the first character typed
   * anywhere else, as nothing typed from there on can go anywhere but the
   * caret, or from the first mark the text brings with it, U+2066 to U+2069,
   * the rest goes in as it is, in one piece.
   *
   * Typed a character at a time all through, a paste took time that grew
   * with the square of its length, before the browser cut it to the room the
   * box has. Measured in the page at 1280x800, from the paste's beforeinput
   * to the box's input: 200,000 letters and spaces pasted at the end of the
   * opener took 9,846 ms, and 20,000 characters of Hebrew pasted with the
   * caret just before the place's U+2069 took 12,779 ms, where d919724 took
   * 2 and 3 ms; the box held its 1000 characters after each. So `text` is
   * cut first to the room `max` leaves (cutToRoom), and the characters typed
   * one at a time are no more than that.
   *
   * Typed a character at a time all through, a paste's own marks were also
   * taken for the box's. A U+2068 just typed, with nothing yet to close
   * it, was taken to be left to right, so the Hebrew letters after it went
   * in front of it, and so did the U+2069 after them: the opener "What’s the
   * best thing about [U+2068]תל אביב, Israel[U+2069]? I keep meaning to
   * visit." copied from the box and pasted into another conversation's
   * empty box went in as "…about תל אביב, [U+2068]Israel[U+2069]? …", and
   * its bubble and its list row read "What’s the best thing about אביב תל ,
   * Israel ? I keep meaning to visit ." from the left at 1280x800, where the
   * opener sent as it is reads "…about Israel , אביב תל ? …"; at 390x844 the
   * bubble read "…about תל / אביב , Israel ? …" and the row as at 1280x800.
   * A U+2068 and its U+2069 pasted alone went in as U+2069 then U+2068.
   * @param {string} value the box's text
   * @param {number} caret where the caret is, with nothing selected
   * @param {string} text what is typed
   * @param {number} [max] the most characters the box holds: `text` is cut
   *   to what fits with the box's text, as the browser cuts it
   * @returns {?{value: string, caret: number}} the box's text and caret
   *   after the typing, or null when the caret is where the text goes
   */
  function typedNextToIsolates(value, caret, text, max) {
    const written = String(value === null || value === undefined ? '' : value);
    const typed = cutToRoom(String(text === null || text === undefined ? '' : text), max - written.length);
    let now = { value: written, caret: caret };
    let at = 0;
    while (at < typed.length) {
      const ch = String.fromCodePoint(typed.codePointAt(at));
      if (isIsolateMark(ch) || !nextToIsolates(now.value, now.caret)) break;
      now = typedCharacterNextToIsolates(now.value, now.caret, ch) ||
        { value: now.value.slice(0, now.caret) + ch + now.value.slice(now.caret), caret: now.caret + ch.length };
      at += ch.length;
    }
    const rest = typed.slice(at);
    if (rest) now = { value: now.value.slice(0, now.caret) + rest + now.value.slice(now.caret), caret: now.caret + rest.length };
    if (now.value === written.slice(0, caret) + typed + written.slice(caret) && now.caret === caret + typed.length) return null;
    return now;
  }

  /**
   * Whether a character typed at `caret` can go anywhere but the caret
   * (typedCharacterNextToIsolates): only when a mark that sets a quote apart
   * is next to it, or only white space and dashes lie between it and a
   * U+2069 behind it (typedPastIsolate).
   * @param {string} value the box's text
   * @param {number} caret where the caret is
   * @returns {boolean}
   */
  function nextToIsolates(value, caret) {
    if (isIsolateMark(value.charAt(caret - 1)) || isIsolateMark(value.charAt(caret))) return true;
    const back = joinedBack(value, caret);
    return back < caret && value.charAt(back - 1) === '\u2069';
  }

  /**
   * `text` cut to `room` UTF-16 units, as Chromium cuts what goes into a box
   * with a maxlength: never between the two units of a character written as
   * two, an emoji among them, which goes in whole or not at all. Measured in
   * a textarea with a maxlength of 10: nine letters and an emoji pasted into
   * it left the nine letters, eight letters, an emoji and a letter left the
   * eight and the emoji, and a letter and eleven marks that combine with it
   * were cut after the tenth unit all the same. A carriage return and the
   * line feed after it count as one there, which the box holds as a line
   * feed alone (see keepMarksPaired in matches.js).
   * @param {string} text what goes in
   * @param {number} room how many units the box has room for; anything but
   *   a number smaller than the text's length leaves it whole
   * @returns {string}
   */
  function cutToRoom(text, room) {
    if (!(room < text.length)) return text;
    let end = Math.max(0, Math.floor(room));
    const unit = text.charCodeAt(end - 1);
    if (unit >= 0xD800 && unit <= 0xDBFF) end -= 1;
    return text.slice(0, end);
  }

  /**
   * typedNextToIsolates for one character.
   * @param {string} written the box's text
   * @param {number} caret where the caret is, with nothing selected
   * @param {string} typed one character, as a code point
   * @returns {?{value: string, caret: number}}
   */
  function typedCharacterNextToIsolates(written, caret, typed) {
    let from = caret;
    let to = caret;
    while (from > 0 && isIsolateMark(written.charAt(from - 1))) from -= 1;
    while (to < written.length && isIsolateMark(written.charAt(to))) to += 1;
    if (!typed) return null;
    if (from === to) return typedPastIsolate(written, caret, typed);
    const partner = isolatePartners(written);
    if (caret > 0 && /[\u2066-\u2068]/.test(written.charAt(caret - 1)) && partner[caret - 1] === caret) {
      if (!STARTS_WITH_PUNCTUATION.test(typed)) return null;
      const without = written.slice(0, caret - 1) + written.slice(caret + 1);
      return typedCharacterNextToIsolates(without, caret - 1, typed) ||
        { value: without.slice(0, caret - 1) + typed + without.slice(caret - 1), caret: caret - 1 + typed.length };
    }
    // Outside: past the marks that close an isolate, short of those that open one.
    let out = from;
    while (out < to && written.charAt(out) === '\u2069') out += 1;
    let upTo = to;
    while (upTo > out && /[\u2066-\u2068]/.test(written.charAt(upTo - 1))) upTo -= 1;
    const outside = Math.min(Math.max(caret, out), upTo);
    // The isolate the caret is at the end of and what it holds, and the one
    // it is at the start of.
    const ending = written.charAt(from) === '\u2069' ? partner[from] : -1;
    const held = ending === -1 ? '' : written.slice(ending + 1, from);
    const starting = /[\u2066-\u2068]/.test(written.charAt(to - 1)) ? to - 1 : -1;
    const letter = STARTS_WITH_LETTER.exec(typed);
    let at = caret;
    let space = '';
    if (letter && ending !== -1 && ENDS_WITH_LETTER.test(held)) {
      at = from;
    } else if (letter && ending !== -1 && ENDS_WITH_WORD_AND_SPACE.test(held)) {
      if (letterDirection(letter[0]) === isolateDirection(written, ending, partner)) at = from;
      else space = ENDS_WITH_SPACE.exec(held)[0];
    } else if (letter && starting !== -1) {
      at = letterDirection(letter[0]) === isolateDirection(written, starting, partner) ? to : outside;
    } else if (!letter && STARTS_WITH_PUNCTUATION.test(typed)) {
      at = outside;
      const trailing = ending !== -1 && at >= out ? ENDS_WITH_SPACE.exec(held) : null;
      if (trailing && trailing[0].length < held.length) space = trailing[0];
    } else if (!letter && ending !== -1 && COMBINES.test(typed) && ENDS_WITH_LETTER.test(held)) {
      at = from;
    } else if (!letter && starting !== -1 && caret > upTo) {
      at = upTo;
    }
    if (space) {
      // The white space the isolate ends with goes out, in front of what is typed.
      const head = written.slice(0, from - space.length) + written.slice(from, out) + space + typed;
      return { value: head + written.slice(out), caret: head.length };
    }
    if (at === caret) return null;
    return { value: written.slice(0, at) + typed + written.slice(at), caret: at + typed.length };
  }

  /**
   * typedCharacterNextToIsolates with no mark next to the caret: a letter
   * typed where only white space and dashes lie between the caret and a
   * U+2069 behind it goes in front of that U+2069, with them, when the
   * isolate it closes ends with a letter, the letter typed is written in its
   * direction, and the caret is at the end of the text or in front of what
   * can follow a word with nothing between them (FOLLOWS_A_WORD), as the "?"
   * after the place can (typedNextToIsolates).
   * @param {string} written the box's text
   * @param {number} caret where the caret is, no mark next to it
   * @param {string} typed one character, as a code point
   * @returns {?{value: string, caret: number}}
   */
  function typedPastIsolate(written, caret, typed) {
    const letter = STARTS_WITH_LETTER.exec(typed);
    if (!letter) return null;
    const back = joinedBack(written, caret);
    if (back === caret || written.charAt(back - 1) !== '\u2069') return null;
    // In front of anything else, a word, a digit, an emoji, an opening
    // bracket, a quote that opens a word or punctuation that stands as a word
    // of its own, a smiley among it, the white space and dashes are what keep
    // it apart from the place, and the letter stays where the caret is.
    if (!FOLLOWS_A_WORD.test(written.slice(caret))) return null;
    const close = back - 1;
    const partner = isolatePartners(written);
    const opener = partner[close];
    if (opener === -1 || !ENDS_WITH_LETTER.test(written.slice(opener + 1, close)) ||
      letterDirection(letter[0]) !== isolateDirection(written, opener, partner)) return null;
    const head = written.slice(0, close) + written.slice(back, caret) + typed;
    return { value: head + '\u2069' + written.slice(caret), caret: head.length };
  }

  /**
   * Where the white space and dashes just before `at` start, which a word
   * can follow the word before them by, as "יפו" follows "תל אביב" in "תל
   * אביב יפו" and "תל אביב-יפו": `at` itself when there are none.
   * @param {string} text the box's text
   * @param {number} at an index in it
   * @returns {number}
   */
  function joinedBack(text, at) {
    let back = at;
    while (back > 0 && JOINS_WORDS.test(text.charAt(back - 1))) back -= 1;
    return back;
  }

  /**
   * Where the character next to `at` starts (backward) or ends: one the
   * reader sees as one, as Intl.Segmenter splits text, or else one code
   * point with the marks that combine with it.
   * @param {string} text the box's text
   * @param {number} at an index in it
   * @param {boolean} backward the character before `at`, not after it
   * @returns {number}
   */
  function characterEdge(text, at, backward) {
    if (backward ? at <= 0 : at >= text.length) return at;
    if (typeof Intl === 'object' && Intl && typeof Intl.Segmenter === 'function') {
      try {
        const segment = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
          .segment(text).containing(backward ? at - 1 : at);
        if (segment) return backward ? segment.index : segment.index + segment.segment.length;
      } catch (err) {
        // The code point below does instead.
      }
    }
    if (backward) {
      const low = text.charCodeAt(at - 1);
      const high = at > 1 ? text.charCodeAt(at - 2) : 0;
      return low >= 0xDC00 && low <= 0xDFFF && high >= 0xD800 && high <= 0xDBFF ? at - 2 : at - 1;
    }
    const point = String.fromCodePoint(text.codePointAt(at));
    const marks = /^\p{M}*/u.exec(text.slice(at + point.length))[0];
    return at + point.length + marks.length;
  }

  /**
   * The box's text after a Backspace (backward) or a Delete with the caret
   * next to the marks that set a quote apart, and the caret after it: the
   * press takes the character on the far side of the marks, and leaves the
   * marks and the caret where they were. The marks show nothing, and a press
   * that took one took only that, measured at 390x844 and at 1280x800. With
   * the caret just after the U+2069 that closes the place in an opener,
   * before its "?", a Backspace changed nothing on screen, and the opener
   * went out with the U+2068 in front of the place left open: its bubble
   * read "What’s the best thing about Israel ? I keep meaning to visit ,
   * אביב תל ." from the left at 1280x800, as it did with a Delete just
   * before the U+2069. At the end of the line, once the "?" and all after it
   * were taken, the press that took the mark showed nothing either, and a
   * "!" typed then went inside the place. A Backspace just after the U+2068,
   * or a Delete just before it, left the place nothing to set it apart:
   * "What’s the best thing about אביב תל , Israel ? I keep meaning to visit
   * ." from the left.
   *
   * The caret stays on its side of the marks, so a "!" typed after a
   * Backspace at the end of the line goes after the place, where it was
   * typed. A press that takes the last character an isolate holds takes its
   * marks too, so a box Backspaced to nothing holds nothing, and Send stays
   * off; with nothing on the far side of the marks, at the start of the box
   * or its end, the press takes nothing.
   *
   * Only a mark with a partner is passed over. One with none, which a paste
   * can bring, or an undo, is taken as the browser takes it: passed over as
   * well, a U+2068 left with nothing to close it could not be taken at all,
   * and Backspaced to nothing else the box held only that mark, at 390x844
   * and at 1280x800, its counter at "1 / 1000" and Send on, and sent, it
   * was drawn as an empty bubble 32px wide.
   * @param {string} value the box's text
   * @param {number} caret where the caret is, with nothing selected
   * @param {boolean} backward a Backspace, not a Delete
   * @returns {?{value: string, caret: number}} the box's text and caret
   *   after the press, or null when no mark with a partner is next to the
   *   caret on the side the press takes from
   */
  function pressPastIsolates(value, caret, backward) {
    const written = String(value === null || value === undefined ? '' : value);
    const partner = isolatePartners(written);
    let far = caret;
    if (backward) {
      while (far > 0 && isIsolateMark(written.charAt(far - 1)) && partner[far - 1] !== -1) far -= 1;
    } else {
      while (far < written.length && isIsolateMark(written.charAt(far)) && partner[far] !== -1) far += 1;
    }
    if (far === caret) return null;
    const edge = characterEdge(written, far, backward);
    if (backward) {
      const text = written.slice(0, edge) + written.slice(far);
      return withoutEmptyIsolates(text, edge, edge + caret - far, caret - (far - edge));
    }
    return withoutEmptyIsolates(written.slice(0, far) + written.slice(edge), caret, far, caret);
  }

  /**
   * What of a name, pronouns or a place somebody wrote can be seen: what
   * withoutDirectionControls leaves of it, without the characters Unicode
   * says are drawn as nothing (Default_Ignorable_Code_Point: the marks
   * U+200E, U+200F and U+061C, the zero-width space, non-joiner and joiner
   * U+200B to U+200D, the word joiner U+2060, U+FEFF, the Hangul fillers and
   * the variation selectors among them), and without white space at either
   * end. It tells whether one shows anything, and counts what shows; it is
   * never what is drawn, which keeps its marks to set the direction of what
   * is next to them. Written past the store as a name, two U+200F, two
   * U+200B or two U+3164 were each drawn 0px wide in Settings' list of
   * reports and on the deck's card, at 390x844 and at 1280x800, where "Devin
   * A." took 66px in the list and 88px on the card; the conversation's
   * header read ", 33", and the question asked before a retraction "Retract
   * your report about ?". Two separators, U+001C and U+0085, which the store
   * reads as two spaces, left the list's row as blank. Each is now taken for
   * a name that shows nothing (see nameOf in js/matches.js), and the forms
   * count a name's length on what this leaves. It tells the same of a
   * message: a box that shows nothing keeps Send off, and an Enter sends
   * nothing from it (syncComposer and sendMessage in js/matches.js).
   * @param {*} text what was written
   * @returns {string}
   */
  function visibleText(text) {
    return withoutDirectionControls(text).replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim();
  }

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
    withoutDirectionControls: withoutDirectionControls,
    isolate: isolate,
    withIsolatesClosed: withIsolatesClosed,
    editKeepingIsolates: editKeepingIsolates,
    pressPastIsolates: pressPastIsolates,
    typedNextToIsolates: typedNextToIsolates,
    visibleText: visibleText,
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
