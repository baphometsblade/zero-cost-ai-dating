/* matches/{matchId}/messages/{msgId} — the conversation.

   Messages are never editable, so neither side can rewrite what was said after
   the fact. Deletes ARE allowed to participants, because unmatch and account
   deletion purge the conversation. That trade-off is deliberate, and asserted
   here.

   And a conversation stays its two people's after its match has gone. Reads and
   deletes used to be proved through the match document alone, which either of
   them may delete whatever is under it, so one delete left the messages where
   nobody could read or delete them again. They are proved from the match id
   now, which names the two people, while a new message still needs the match
   itself: that is what lets a purge look once more after the match's delete
   and know nothing can arrive after it. And an account may list the messages
   it wrote, across every conversation, and nobody else's: what account
   deletion asks last, for its words under a pair nothing names any longer. */
'use strict';

module.exports = {
  title: 'matches/{id}/messages — participants only, append-only, self-authored',

  async run(t, ctx) {
    const { h, testing, seed, as, anon, ok } = ctx;
    const { assertSucceeds, assertFails } = testing;
    const ME = 'me';
    const PEER = 'peer';
    const OUTSIDER = 'outsider';
    const THIRD = 'third';

    const mine = h.pairId(ME, PEER);
    const theirs = h.pairId(OUTSIDER, THIRD);

    await seed(async function (admin) {
      const db = admin.firestore();
      await db.doc('matches/' + mine).set(h.matchDoc(ME, PEER));
      await db.doc('matches/' + theirs).set(h.matchDoc(OUTSIDER, THIRD));
      await db.doc('matches/' + mine + '/messages/seeded').set(h.messageDoc(PEER, 'seeded from them'));
      await db.doc('matches/' + theirs + '/messages/seeded').set(h.messageDoc(OUTSIDER, 'not your business'));
    });

    /* ---- reads ---- */
    t.check('a participant can read the conversation',
      await ok(assertSucceeds(as(ME).collection('matches/' + mine + '/messages').get())));

    t.check('an outsider cannot read a conversation they are not in',
      await ok(assertFails(as(ME).collection('matches/' + theirs + '/messages').get())));

    t.check('a signed-out visitor cannot read messages',
      await ok(assertFails(anon().collection('matches/' + mine + '/messages').get())));

    /* ---- create ---- */
    // One unexpected key is the whole test. `hasAll` admitted any number of them at
    // any size, so a document the rules called well-formed could still be padded to
    // Firestore's 1 MiB ceiling; a spec that actually wrote a megabyte would prove the
    // same thing and take a hundred times as long.
    // This one is the sharpest: the 1000-character cap on `text` reads like a bound on
    // the message and bounded only that field.
    t.check('a message carrying a field the shape does not name is refused',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'hello'), { padding: 'x'.repeat(64) })
      ))));

    t.check('a message timestamp longer than a timestamp is refused',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'hello'), { createdAt: 'x'.repeat(200) })
      ))));

    // A thread is ordered by these stamps on both sides, so a message dated
    // 9999-12-31 sat below every reply ever sent after it, in both people's view.
    t.check('a message stamped in the future is refused',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'pinned'), { createdAt: '9999-12-31T23:59:59.999Z' })
      ))));

    t.check('so is one a day and an hour ahead of the server\'s clock',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'pinned'), { createdAt: new Date(Date.now() + 25 * 3600000).toISOString() })
      ))));

    // The control on the other side of the allowance: a phone whose clock runs fast
    // is not an attacker, and the store stamps every message from that clock.
    t.check('but one from a device clock running hours fast still sends',
      await ok(assertSucceeds(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'fast clock'), { createdAt: new Date(Date.now() + 23 * 3600000).toISOString() })
      ))));

    // And from below, by the same day. With a ceiling alone, a participant could
    // date a message at any earlier moment, and both threads file it there: above
    // replies sent long before it was written, at the very top as a message from
    // 2001, or outside the live window of a long conversation, where the other
    // person's open thread never shows it.
    t.check('a message dated a day and an hour before the server\'s clock is refused',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'backdated'), { createdAt: new Date(Date.now() - 25 * 3600000).toISOString() })
      ))));

    t.check('so is one dated 2001',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'backdated'), { createdAt: '2001-01-01T00:00:00.000Z' })
      ))));

    // The control on that side: a phone whose clock runs slow, or a message that
    // waited in an open page for a connection, is not an attacker.
    t.check('but one from a device clock running hours slow still sends',
      await ok(assertSucceeds(as(ME).collection('matches/' + mine + '/messages').add(
        Object.assign(h.messageDoc(ME, 'slow clock'), { createdAt: new Date(Date.now() - 23 * 3600000).toISOString() })
      ))));

    t.check('a participant can send a message as themselves',
      await ok(assertSucceeds(as(ME).collection('matches/' + mine + '/messages').add(h.messageDoc(ME, 'hello')))));

    t.check('you cannot put words in the other person\'s mouth',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(h.messageDoc(PEER, 'forged')))));

    t.check('an outsider cannot post into a stranger\'s conversation',
      await ok(assertFails(as(ME).collection('matches/' + theirs + '/messages').add(h.messageDoc(ME, 'intruding')))));

    t.check('an empty message is rejected',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(h.messageDoc(ME, '')))));

    t.check('a message over 1000 characters is rejected',
      await ok(assertFails(as(ME).collection('matches/' + mine + '/messages').add(h.messageDoc(ME, 'x'.repeat(1001))))));

    t.check('exactly 1000 characters is still allowed',
      await ok(assertSucceeds(as(ME).collection('matches/' + mine + '/messages').add(h.messageDoc(ME, 'x'.repeat(1000))))));

    t.check('you cannot post to a match that does not exist',
      await ok(assertFails(as(ME).collection('matches/' + h.pairId(ME, 'ghost') + '/messages').add(h.messageDoc(ME, 'hi')))));

    /* ---- immutability ---- */
    t.check('a message can never be edited, even your own',
      await ok(assertFails(as(ME).doc('matches/' + mine + '/messages/seeded').update({ text: 'rewritten' }))));

    /* ---- delete: needed by unmatch and account deletion ---- */
    t.check('an outsider cannot delete someone else\'s message',
      await ok(assertFails(as(ME).doc('matches/' + theirs + '/messages/seeded').delete())));

    t.check('a participant can delete a message (unmatch purges the thread first)',
      await ok(assertSucceeds(as(ME).doc('matches/' + mine + '/messages/seeded').delete())));

    /* ---- after the match has gone ---- */

    // Either person may delete the match document whatever is under it (the
    // match's delete rule says why that stays), and every message rule proved
    // membership through it. Measured against the emulator with the shipped
    // store in round 31: the other person deleting the match from their own
    // client left a message its author could neither read nor delete, and
    // neither could they, nor anybody. Here a participant deletes it the same
    // way, with a message from each side under it. The longer id is a pair in
    // which `me` is only a fragment of the other uid's name: its two people are
    // `aa` and `me_zz`, so `me` is not one of them.
    const EX = 'ex';
    const ended = h.pairId(ME, EX);
    const thread = 'matches/' + ended + '/messages';
    const longer = h.pairId('aa', ME + '_zz');
    await seed(async function (admin) {
      const db = admin.firestore();
      await db.doc('matches/' + ended).set(h.matchDoc(ME, EX));
      await db.doc(thread + '/mine').set(h.messageDoc(ME, 'my number, for later'));
      await db.doc(thread + '/theirs').set(h.messageDoc(EX, 'call me after nine'));
      await db.doc(thread + '/more').set(h.messageDoc(EX, 'or text'));
      await db.doc('matches/' + longer + '/messages/seeded').set(h.messageDoc('aa', 'not yours either'));
    });
    const deleted = await ok(assertSucceeds(as(EX).doc('matches/' + ended).delete()));
    const after = {
      deleted: deleted,
      meReads: await ok(assertSucceeds(as(ME).collection(thread).get())),
      exReads: await ok(assertSucceeds(as(EX).collection(thread).get())),
      outsiderRefused: await ok(assertFails(as(OUTSIDER).collection(thread).get())),
      fragmentRefused: await ok(assertFails(as(ME).collection('matches/' + longer + '/messages').get())),
      anonRefused: await ok(assertFails(anon().collection(thread).get()))
    };
    t.check('a participant may delete the match with messages under it, and both people its id names can still read them, and nobody else',
      Object.keys(after).every(function (key) { return after[key]; }), JSON.stringify(after));

    // And remove them, which is what lets unmatch and account deletion purge a
    // conversation once its match has gone. Each removes one of the other's
    // too: a conversation cannot have one side. Writing anything new is still
    // refused to both of them, since a create needs the match itself, so a
    // purge that looks under the id after the match's delete has looked for
    // the last time.
    const removal = {
      meMine: await ok(assertSucceeds(as(ME).doc(thread + '/mine').delete())),
      meTheirs: await ok(assertSucceeds(as(ME).doc(thread + '/theirs').delete())),
      exMore: await ok(assertSucceeds(as(EX).doc(thread + '/more').delete())),
      outsiderRefused: await ok(assertFails(as(OUTSIDER).doc(thread + '/gone').delete())),
      meWritesRefused: await ok(assertFails(as(ME).collection(thread).add(h.messageDoc(ME, 'are you there?')))),
      exWritesRefused: await ok(assertFails(as(EX).collection(thread).add(h.messageDoc(EX, 'one more thing'))))
    };
    t.check('and either of them can still delete what is under it, while neither can write anything new there',
      Object.keys(removal).every(function (key) { return removal[key]; }), JSON.stringify(removal));

    /* ---- an account's own messages, wherever they are ---- */

    // Account deletion finds a conversation through its match or a like that
    // names the pair, and the other person can take all three away from their
    // own client: the match, the like aimed at them, and their own like,
    // deleted or turned into a pass. Measured against the emulator with the
    // shipped store in round 31: after those three writes, the first person's
    // deletion answered true with their message still under the pair. So the
    // purge also lists the account's own messages, wherever they are stored,
    // by a collection-group query, which the rules answer for `from == you`
    // and for nothing wider. `ended` has lost its match, and a message from
    // each side is stored under it again, beside one more of `me`'s in the
    // live conversation.
    await seed(async function (admin) {
      const db = admin.firestore();
      await db.doc(thread + '/left').set(h.messageDoc(ME, 'still here'));
      await db.doc(thread + '/theirs-left').set(h.messageDoc(EX, 'and mine'));
      await db.doc('matches/' + mine + '/messages/live').set(h.messageDoc(ME, 'in the live one'));
    });
    const group = function (db, from) {
      const all = db.collectionGroup('messages');
      return from === undefined ? all : all.where('from', '==', from);
    };
    let found = [];
    const listed = {
      own: await ok(assertSucceeds(group(as(ME), ME).get()).then(function (snap) {
        found = snap.docs.map(function (doc) { return { path: doc.ref.path, from: doc.data().from }; });
      })),
      ownOneAtATime: await ok(assertSucceeds(group(as(ME), ME).limit(1).get())),
      otherPersonRefused: await ok(assertFails(group(as(EX), ME).get())),
      outsiderRefused: await ok(assertFails(group(as(OUTSIDER), ME).get())),
      unfilteredRefused: await ok(assertFails(group(as(ME)).get())),
      theirsRefused: await ok(assertFails(group(as(ME), EX).get())),
      anonRefused: await ok(assertFails(group(anon(), ME).get()))
    };
    listed.foundUnderTheGoneMatch = found.some(function (one) { return one.path === thread + '/left'; }) &&
      found.some(function (one) { return one.path === 'matches/' + mine + '/messages/live'; });
    listed.onlyItsOwn = found.length > 0 && found.every(function (one) { return one.from === ME; });
    t.check('an account can list its own messages across every conversation, one whose match has gone included, and nobody can list anybody else\'s',
      Object.keys(listed).every(function (key) { return listed[key]; }),
      JSON.stringify({ listed: listed, found: found.map(function (one) { return one.path; }) }));
  }
};
