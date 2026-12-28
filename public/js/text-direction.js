/* ==========================================================================
   Zero Cost AI Dating — text written in either direction
   The helpers that keep somebody's writing from turning the rest of one of
   our lines around: what a name, a place or a message may hold of the
   controls that set a direction, the isolate a quote is set apart in, and
   the composer's editing around isolates. Every reason is with its helper.

   Only the demo's pages use them: data-store.js, matching-engine.js,
   auth.js, dashboard.js, profile.js, settings.js and matches.js. They were
   in utils.js, which the companion pages load too, and those pages call
   none of them, so each one downloaded 50.8 KB (12.9 KB compressed) it never
   ran. Every demo page loads this file straight after utils.js (section 2 of
   docs/ARCHITECTURE.md), so the helpers are on ZC.util before any script
   that calls them runs, as they were.
   Adds to ZC.util: withoutDirectionControls, isolate, withIsolatesClosed,
   editKeepingIsolates, pressPastIsolates, typedNextToIsolates, visibleText.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;
  ZC.util = ZC.util || {};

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

  Object.assign(ZC.util, {
    withoutDirectionControls: withoutDirectionControls,
    isolate: isolate,
    withIsolatesClosed: withIsolatesClosed,
    editKeepingIsolates: editKeepingIsolates,
    pressPastIsolates: pressPastIsolates,
    typedNextToIsolates: typedNextToIsolates,
    visibleText: visibleText
  });
})();
