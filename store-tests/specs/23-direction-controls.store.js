/* ==========================================================================
   A name, pronouns and a place are saved without direction controls in
   both documents, and read without them from documents another client
   wrote.

   A line of ours sets a name it quotes apart, U+2068 in front of it and
   U+2069 after it (ZC.util.isolate). A name holding its own U+2069 closed
   that early, and a U+202E after it drew the rest of the line backwards: the
   conversation's header, the Block dialog and the notice of a conversation
   that has ended, measured in a browser (e2e/specs/03-matches.e2e.js).
   firestore.rules holds a name only to a string of 60, so users/{uid} and
   discovery/{uid} can hold any of the controls. normalizeUser takes them out
   of the name, the pronouns and the place on every save and every read, and
   tests/data-store.test.js holds that for the demo adapter. This is the
   Firestore adapter's half: what updateUser writes to both documents, and
   what a page is handed for documents another client wrote, read and then
   served from the face cache. The bio keeps them, as written. Then the same
   for U+000B, which separates segments of a line and is kept as a space.
   ========================================================================== */
'use strict';

/** The pop that closed the quote early, and the override after it. */
const BREAK_OUT = '\u2069\u202E';

/**
 * The three lines, as a document holds them.
 * @param {Object|null} doc a user document, a projection or a public face
 * @returns {Array|null}
 */
function lines(doc) {
  if (!doc || !doc.profile) return null;
  return [doc.displayName, doc.profile.pronouns, doc.profile.location ? doc.profile.location.label : null];
}

/**
 * The controls in a failure's detail, as code points: printed, an override
 * would turn the rest of the runner's line around.
 * @param {string} text what to print
 * @returns {string}
 */
function visible(text) {
  return String(text).replace(/[\u202A-\u202E\u2066-\u2069]/g, function (ch) {
    return '<U+' + ch.charCodeAt(0).toString(16).toUpperCase() + '>';
  });
}

module.exports = {
  title: 'A name, pronouns and a place are saved and read without direction controls, in both documents',

  async run(t, k) {
    /* ---- saved through the store ---------------------------------------- */

    const saver = 'controls-saver';
    await k.admin.set('users', saver, k.h.userDoc(saver));
    await k.admin.set('discovery', saver, k.h.discoveryDoc(saver));
    await k.store.updateUser(saver, {
      displayName: 'Eve' + BREAK_OUT,
      profile: {
        pronouns: 'she' + BREAK_OUT + '/her',
        bio: 'Hi' + BREAK_OUT + ' there',
        location: { label: 'Oslo' + BREAK_OUT, lat: 59.91, lng: 10.75 }
      }
    });
    k.ctx.drainWarnings();
    const user = await k.admin.get('users', saver);
    const face = await k.admin.get('discovery', saver);
    const saved = ['Eve', 'she/her', 'Oslo'];
    t.check(
      'a name, pronouns and a place saved with direction controls are stored without them, in users/{uid} and in discovery/{uid}',
      k.same(lines(user), saved) && k.same(lines(face), saved),
      'users ' + visible(k.show(lines(user))) + ', discovery ' + visible(k.show(lines(face)))
    );
    const bio = 'Hi' + BREAK_OUT + ' there';
    t.check(
      'and a bio saved with them keeps them, as written, in both',
      !!user && !!face && user.profile.bio === bio && face.profile.bio === bio,
      visible(k.show([user && user.profile.bio, face && face.profile.bio]))
    );

    /* ---- written by another client ---------------------------------------- */

    // Written past the store, as a client of the account's own can write
    // them: the rules check each of these only as a string of a length.
    const other = 'controls-other';
    const written = {
      pronouns: 'he' + BREAK_OUT,
      location: { label: 'Bergen' + BREAK_OUT, lat: 60.39, lng: 5.32 }
    };
    const userBase = k.h.userDoc(other);
    const faceBase = k.h.discoveryDoc(other);
    await k.admin.set('users', other, k.h.userDoc(other, {
      displayName: 'Bob' + BREAK_OUT, profile: Object.assign(userBase.profile, written)
    }));
    await k.admin.set('discovery', other, k.h.discoveryDoc(other, {
      displayName: 'Bob' + BREAK_OUT, profile: Object.assign(faceBase.profile, written)
    }));
    const own = await k.store.getUser(other);
    const shown = (await k.store.getPublicProfiles([other]))[other];
    // The first read filed the face; this one is served from that copy.
    const filed = JSON.parse(globalThis.localStorage.getItem(k.store.KEYS.profiles) || '{}');
    const cached = (await k.store.getPublicProfiles([other]))[other];
    k.ctx.drainWarnings();
    const read = ['Bob', 'he', 'Bergen'];
    const inCache = !!(filed && filed.faces && filed.faces[other]);
    t.check(
      'a name, pronouns and a place another client stored with them are read without them: by the account itself, and in the face another account is shown, read and then served from the face cache',
      k.same(lines(own), read) && k.same(lines(shown), read) && inCache && k.same(lines(cached), read),
      'own ' + visible(k.show(lines(own))) + ', face ' + visible(k.show(lines(shown))) +
        (inCache ? '' : ', not filed') + ', cached ' + visible(k.show(lines(cached)))
    );
    const storedUser = await k.admin.get('users', other);
    const storedFace = await k.admin.get('discovery', other);
    const asWritten = ['Bob' + BREAK_OUT, 'he' + BREAK_OUT, 'Bergen' + BREAK_OUT];
    t.check(
      'and reading them leaves both documents as they were written',
      k.same(lines(storedUser), asWritten) && k.same(lines(storedFace), asWritten),
      'users ' + visible(k.show(lines(storedUser))) + ', discovery ' + visible(k.show(lines(storedFace)))
    );

    /* ---- a character that separates segments of a line ------------------- */

    // A tab, U+000B and U+001F separate segments of a line, and one split a
    // name written right to left in two inside the isolate around it:
    // "נועה" then U+000B and " ל." read "ל . נועה" in the profile's header
    // and in Settings' list of reports (see withoutDirectionControls in
    // public/js/utils.js). normalizeUser turns each into a space in the
    // name, the pronouns and the place, on every save and every read, as it
    // does each character that ends a paragraph, and
    // tests/data-store.test.js holds that for the demo adapter. This is the
    // Firestore adapter's half, with U+000B: saved through updateUser, and
    // stored with it by another client.
    const segmentSaver = 'segments-saver';
    await k.admin.set('users', segmentSaver, k.h.userDoc(segmentSaver));
    await k.admin.set('discovery', segmentSaver, k.h.discoveryDoc(segmentSaver));
    await k.store.updateUser(segmentSaver, {
      displayName: 'נועה\u000B ל.',
      profile: {
        pronouns: 'she\u000Bher',
        bio: 'Hi\u000Bthere',
        location: { label: 'Oslo\u000BNorway', lat: 59.91, lng: 10.75 }
      }
    });
    k.ctx.drainWarnings();
    const segmentUser = await k.admin.get('users', segmentSaver);
    const segmentFace = await k.admin.get('discovery', segmentSaver);
    const segmentSaved = ['נועה  ל.', 'she her', 'Oslo Norway'];
    t.check(
      'a name, pronouns and a place saved with U+000B, which separates segments of a line, are stored with a space in its place, in users/{uid} and in discovery/{uid}, and a bio keeps it',
      k.same(lines(segmentUser), segmentSaved) && k.same(lines(segmentFace), segmentSaved) &&
        segmentUser.profile.bio === 'Hi\u000Bthere' && segmentFace.profile.bio === 'Hi\u000Bthere',
      'users ' + visible(k.show(lines(segmentUser))) + ', discovery ' + visible(k.show(lines(segmentFace))) +
        ', bios ' + visible(k.show([segmentUser && segmentUser.profile.bio, segmentFace && segmentFace.profile.bio]))
    );

    const segmentOther = 'segments-other';
    const segmentWritten = {
      pronouns: 'he\u000Bhim',
      location: { label: 'Bergen\u000B', lat: 60.39, lng: 5.32 }
    };
    const segmentUserBase = k.h.userDoc(segmentOther);
    const segmentFaceBase = k.h.discoveryDoc(segmentOther);
    await k.admin.set('users', segmentOther, k.h.userDoc(segmentOther, {
      displayName: 'Bob\u000B\u200F', profile: Object.assign(segmentUserBase.profile, segmentWritten)
    }));
    await k.admin.set('discovery', segmentOther, k.h.discoveryDoc(segmentOther, {
      displayName: 'Bob\u000B\u200F', profile: Object.assign(segmentFaceBase.profile, segmentWritten)
    }));
    const segmentOwn = await k.store.getUser(segmentOther);
    const segmentShown = (await k.store.getPublicProfiles([segmentOther]))[segmentOther];
    const segmentFiled = JSON.parse(globalThis.localStorage.getItem(k.store.KEYS.profiles) || '{}');
    const segmentCached = (await k.store.getPublicProfiles([segmentOther]))[segmentOther];
    k.ctx.drainWarnings();
    const segmentRead = ['Bob \u200F', 'he him', 'Bergen '];
    const segmentInCache = !!(segmentFiled && segmentFiled.faces && segmentFiled.faces[segmentOther]);
    const segmentStoredUser = await k.admin.get('users', segmentOther);
    const segmentStoredFace = await k.admin.get('discovery', segmentOther);
    const segmentAsWritten = ['Bob\u000B\u200F', 'he\u000Bhim', 'Bergen\u000B'];
    t.check(
      'and ones another client stored with U+000B are read with a space in its place, by the account itself and in the face another account is shown, read and then served from the face cache, while both documents stay as written',
      k.same(lines(segmentOwn), segmentRead) && k.same(lines(segmentShown), segmentRead) && segmentInCache &&
        k.same(lines(segmentCached), segmentRead) &&
        k.same(lines(segmentStoredUser), segmentAsWritten) && k.same(lines(segmentStoredFace), segmentAsWritten),
      'own ' + visible(k.show(lines(segmentOwn))) + ', face ' + visible(k.show(lines(segmentShown))) +
        (segmentInCache ? '' : ', not filed') + ', cached ' + visible(k.show(lines(segmentCached))) +
        ', stored ' + visible(k.show(lines(segmentStoredUser))) + ' and ' + visible(k.show(lines(segmentStoredFace)))
    );
  }
};
