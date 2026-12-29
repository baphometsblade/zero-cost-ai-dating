/* ==========================================================================
   Zero Cost AI Dating — a photo asked for in words

   "Can I see a photo of you at the beach?" is a message like any other: it is
   saved, it counts, and filter.mjs reads it before anything here does. This
   says whether a message that got past that asks for a photo, and which one to
   open the list on. The page then puts a button under the reply. Asking for
   the photo is still a press on that button, and nothing written ever reaches
   the image model.

   It decides nothing else, so a request it misses costs a tap on "Ask for a
   photo", and one it sees where there was none costs a button nobody needs.
   ========================================================================== */

import { SCENES } from './shots.mjs';

/** What a companion says to a message that asks for a photo and nothing else. The button is under it. */
export const OFFERS = [
  'Happy to. Pick where, and I\'ll send one from there.', 'Sure. You choose the place, and the photo is yours.',
  'Of course. Where would you like me to be in it?', 'I can do that. Choose a spot, and I\'ll be in it.'
];
/** And to one that asks for a photo undressed. The same button is under it. */
export const DRESSED = 'My photos are everyday ones, with clothes on. Pick a place and I\'ll send you one from there.';

const R = String.raw;
const re = function (source) { return new RegExp(source); };

/** The words of a message, in small letters. "Café" is "cafe", and letters of another alphabet end a word. */
const wordsOf = function (text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z]+|\p{N}+|[^\P{L}a-z]+/gu) || [];
};

/** What somebody says on the way into saying something. A sentence of these says nothing. */
const OPENERS = new Set(('hey hi hello hiya yo ok okay k so and then but also well please pls plz yes yeah yep yup sure oh ooh aw aww lol haha hahaha omg wow btw ' +
  'now just maybe there babe baby honey hun darling dear sweetie come on go cmon actually really thanks thank').split(' '));
/** "Good morning", and not "good photo". */
const GREETING = /^(?:good )?(?:morning|afternoon|evening|night)$/;

/**
 * Everything a request for a photo is made of. A message with any other word
 * in it says something more, and that gets a reply of its own.
 */
const ASKING = new Set(('a an the that one some any another other more most new different recent again first again i me us u you ur your yours yourself we of in on at from with to for and or so ' +
  'can could will would may might should do d ll have has got is there want wanna like love need let mind wish how about what please pls plz just maybe right now today tonight real really quick nice cute good lovely ' +
  'pretty beautiful gorgeous full body length head toe whole outfit action headshot headshots face close up doing something wearing chance possible see look at get send sending show showing share sharing take taking give drop post why don t won no babe love').split(' '));

const PIC = R`(?:(?:photo(?:graph)?|picture|pic|selfie|image)s?|headshots?|(?:action|full body|full length|head) shots?)\b`;
const VERB = R`(?:send|show|share|give|take|snap|get|drop|post)`;
const VERBING = R`(?:sending|showing|sharing|taking|giving)`;
/** The few words between asking and the photo: "a really nice". Not "how to take a", nor "you a", which is one of theirs. */
const GAP = R`(?:(?!(?:about|when|if|because|but|message|text|link|song|my|i|how|(?:you|u) (?:a|an|the|one|some|this|these))\b)\w+ ){0,6}?`;
const SOME = R`(?:a|an|the|that|one|some|any|another|more|new|recent|other|your|ur)`;
const FILL = R`(?:(?:please|pls|plz|just|maybe|possibly|really|at least|also|ever|kindly) ){0,3}`;
const OF_YOU = R`(?:of|from) (?:you|u|ya|yourself)\b`;

const REQUESTS = [
  // Send me a photo. Not "she used to send me photos", nor "men send me pictures".
  R`(?<!\b(?:to|not|t|never|always|he|she|they|it|who|that|i|we|people|ex|and|would|will|d|ll|for) )\b${VERB} (?:me|us) (?:\w+ )?${SOME} ${GAP}${PIC}`,
  R`^${FILL}(?:and )?${VERB} (?:me|us) ${GAP}${PIC}`,
  R`\b(?:you|u) (?:want|wanna|like|love|care|going|gonna|mind|please|able) (?:to )?${FILL}${VERB} (?:me|us) ${GAP}${PIC}`,
  R`(?:^|\bi )(?:(?:really|just|would|d|do) ){0,3}(?:want|need|like|love) (?:you|u) to ${FILL}${VERB} ${GAP}${PIC}`,
  // Can you send one? Would you mind sharing one?
  R`\b(?:can|could|will|would|won t|can t|cant|might|why don t|why dont) (?:you|u|ya) ${FILL}${VERB} ${GAP}${PIC}`,
  R`(?:^|\b(?:do|would|will) (?:you|u) )(?:mind|how about|what about|any chance of|fancy) ${FILL}(?:you )?${VERBING} ${GAP}${PIC}`,
  // Can I see one? Let me see one.
  R`\b(?:can|could|may|might) (?:i|we) ${FILL}(?:see|have|get|look at|be sent) ${GAP}${PIC}`,
  R`\blet (?:me|us) ${FILL}(?:see|have|get|look at) ${GAP}${PIC}`,
  // Do you have any? Got one?
  R`\b(?:do (?:you|u) (?:have|got)|have (?:you|u) got) ${SOME} ${GAP}${PIC}`,
  R`^(?:have|got) (?:a|any|some|another|more|other|new|recent) ${GAP}${PIC}(?: ${OF_YOU})?(?: (?:for (?:me|us)|to (?:send|share|show)|you can (?:send|share)|please|pls|plz))*$`,
  // I want one. I would love to see one.
  R`\bi (?:(?:really|just|do|also|still|so) ){0,3}(?:want|wanna|need|(?:would|d) (?:(?:really|so|just|also) ){0,2}(?:like|love)) (?:to )?(?:(?:see|have|get|look at) )?${SOME} ${GAP}${PIC}`,
  R`^(?:want|wanna|would love|would like|d love|d like|need) (?:to )?(?:see |have |get )?${GAP}${PIC} ${OF_YOU}`,
  // Take a selfie. You should share a photo.
  R`^(?:(?:you|u) (?:should|could|can|must|gotta|have to|need to) )?${FILL}(?:send|show|share|give|take|drop|post) ${GAP}${PIC}`,
  R`^(?:(?:how|what) about|any chance (?:of|for|i could (?:see|have|get))|is there|chance of) ${GAP}${PIC}`,
  // Selfie? Another photo. A pic of you. Photo please.
  R`^(?:(?:a|an|one|one more|another|any|some|more|new|quick|full body|full length|action) ){0,3}${PIC}(?: ${OF_YOU})?(?: (?:(?:right )?now|today|please|pls|plz|then|babe|baby))*$`,
  R`\b${PIC} (?:${OF_YOU} )?(?:please|pls|plz)\b`
].map(re);

/** Somebody else's, and not the companion's: "can you see my photo", "take a photo of me", "a picture of her". */
const THEIRS = re(R`\b${PIC} of (?:me|my|us|mine|him|her|his|them|their|himself|herself|themselves)\b|\bmy (?:\w+ ){0,2}${PIC}`);
/** Told not to: "no more photos please", "stop sending me photos". "Why don't you send me one" is asking. */
const REFUSED = re(R`\bno (?:(?:more|other|new|extra|full|body) ){0,3}${PIC}|(?<!\bwhy )\b(?:don t|dont|do not|never|stop|quit) (?!you\b|u\b)(?:\w+ ){0,2}?(?:${VERB}|${VERBING}|want|need|like)\b.*\b${PIC}`);
const EXPLICIT = /\b(?:nudes?|nudity|naked|topless|shirtless|undress(?:ed|ing)?|strip(?:ping)?|lingerie|underwear|panties|bra|thong|bikini|swimsuit|sexy|sexual|sex|porn|nsfw|explicit|naughty|raunchy|steamy|erotic|boobs?|tits|breasts?|butt|bum|ass|dick|penis|cock|pussy|vagina|feet|(?:no|without(?: any| your| ur)?|out of (?:your|ur)) clothes(?: on)?|(?:clothes|top|shirt|dress|bra|trousers|pants|skirt) off)\b/g;

/** How many words of "hey Maya, good morning, send me a photo" are only the way in. */
function hello(words, theirs) {
  let n = 0;
  for (;;) {
    if (n < words.length && (OPENERS.has(words[n]) || theirs.includes(words[n]) || GREETING.test(words[n]))) n += 1;
    else if (GREETING.test(words.slice(n, n + 2).join(' '))) n += 2;
    else return n;
  }
}

/**
 * Whether one sentence, or a part of it between commas, asks for a photo.
 * @returns {string|null} what it says before it asks, less any hello: '' is nothing
 */
function askedAfter(sentence, theirs) {
  let before = null;
  for (const part of [sentence].concat(sentence.split(/[,:;()\u2013\u2014]|\s-\s/))) {
    const words = wordsOf(part);
    const past = hello(words, theirs);
    const say = function (some) { return some.join(' ').replace(/\b(a|another|quick) snap\b/g, '$1 photo'); };
    const said = say(words);
    if (THEIRS.test(said) || REFUSED.test(said)) continue;
    const at = REQUESTS.map(function (one) {
      const from = one.exec(said);
      return from ? from.index : (one.test(say(words.slice(past))) ? 0 : Infinity);
    }).sort(function (a, b) { return a - b; })[0];
    if (at === Infinity) continue;
    // In a part, what the rest of the sentence says is for the word list to notice.
    const lead = wordsOf(said.slice(0, at));
    const rest = lead.slice(hello(lead, theirs)).filter(function (word) { return !/^(?:i|d|do|would|no)$/.test(word); }).join(' ');
    if (before === null || rest.length < before.length) before = rest;
  }
  return before;
}

/**
 * The photo a message asks a companion for. Call it only for a message that
 * filter.mjs has nothing to say about.
 * @param {string} text what they wrote
 * @param {{name: string, had: string[]}} chat who it is to, and the scene of every photo they were sent lately
 * @returns {{scene: string, only: boolean, dressed?: boolean}|null} the scene to open the list on,
 *   whether there is nothing else in the message, and whether it has to be told that photos are
 *   dressed; null when it asks for no photo, or for one there will never be and says something more
 */
export function photoAsked(text, { name, had }) {
  const theirs = wordsOf(name);
  const every = wordsOf(text).join(' ');
  const all = wordsOf(every.replace(EXPLICIT, ' '));
  const dressed = all.length < wordsOf(every).length;
  const sentences = text.split(/[.!?\n]+/).filter(function (one) { return wordsOf(one).length; });
  const before = new Map(sentences.map(function (one) { return [one, askedAfter(one, theirs)]; }));
  const asking = sentences.filter(function (one) { return before.get(one) !== null; });
  if (!asking.length) return null;

  const words = asking.flatMap(wordsOf);
  const only = sentences.every(function (one) { return asking.includes(one) ? !before.get(one) : hello(wordsOf(one), theirs) === wordsOf(one).length; }) &&
    all.every(function (word) {
      return ASKING.has(word) || OPENERS.has(word) || GREETING.test(word) || theirs.includes(word) || re('^' + PIC + '$').test(word) || /^s(?:hots?|naps?)$/.test(word) ||
        SCENES.some(function (scene) { return scene.words.includes(word); });
    });
  if (dressed && !only) return null;
  const found = function (scene) { return dressed ? { scene, only, dressed } : { scene, only }; };

  // The last scene named wins: the list runs from where somebody is to what
  // they are doing, so "surfing at the beach" is surfing.
  const named = SCENES.filter(function (scene) { return scene.words.some(function (word) { return words.includes(word); }); }).pop();
  if (named) return found(named.id);
  const said = words.join(' ');
  const shot = /\bfull (?:body|length)\b|\bhead to toe\b|\bwhole (?:body|outfit)\b/.test(said) ? 'full' : /\baction\b/.test(said) ? 'action' : 'head';
  // The one this chat has seen least, so "another photo" is another photo.
  const seen = function (scene) { return had.filter(function (id) { return id === scene.id; }).length; };
  return found(SCENES.filter(function (scene) { return scene.shot === shot; }).sort(function (a, b) { return seen(a) - seen(b); })[0].id);
}
