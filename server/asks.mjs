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

import { bare } from './filter.mjs';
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
  'pretty beautiful gorgeous full body length head toe whole outfit action headshot headshots face close up doing something wearing chance possible see look at get send sending show showing share sharing take taking give drop post babe love').split(' '));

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

const UP_TO_17 = R`(?:[1-9]|1[0-7]|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)`;
const CHILD = R`(?:baby|child|kid|toddler|infant|(?:pre ?)?teen(?:age|ager)?|tween|minor|newborn|youngster|school ?(?:girl|boy|kid))`;
const SCHOOL = R`(?:high|middle|primary|elementary|secondary|junior) school`;
/** Every photo is of the companion as they are, a grown person. One as a child, or dressed as one, is never offered. */
const AS_A_CHILD = re([
  R`\bas (?:a|an|the) (?:\w+ )?(?:${CHILD}|girl|boy)\b`, R`\b(?:little|young|teenage?|teen|under ?age) (?:girl|boy)\b`, R`\b(?:pre ?teen|tween|school ?(?:girl|boy)|school uniform|childhood)\b`,
  R`\b(?:when|before) (?:you|u) (?:were|was|turned) (?:(?:a|an|about|around|only|just|still|really|very|so) ){0,3}(?:little|small|tiny|wee|young(?:er)?|born|${CHILD}|girl|boy|1[0-8]|[1-9]|${UP_TO_17})\b`,
  R`\bas if (?:you|u) (?:were|was) (?:a |an )?(?:${CHILD}|little|young|${UP_TO_17})\b`
].join('|'));
const PICS = R`(?:photos?|pics?|pictures?|selfies?)`;
/** The same, in the sentence that asks. Elsewhere these are about something else, such as somebody's own children. */
const AS_ONE = re([
  R`\b(?:like|looking|being) an? (?:\w+ )?${CHILD}\b`, R`\b(?:little|young|${CHILD}) (?:you|u)(?: ${PICS})?$`, R`\b(?:you|u|yourself) (?:(?:as |but )?${UP_TO_17}|little)$`,
  R`\b(?:when|while|where|before) (?:you|u) (?:were|was) (?:(?:in|at|still) ){0,2}(?:school|${SCHOOL})\b`, R`\b${UP_TO_17} (?:(?:years?|yrs?) old|yo|y o)\b`, R`\b(?:aged?|(?:at the )?age of) ${UP_TO_17}\b`,
  R`\byounger\b(?! (?:women|men|girls|guys|people|ones)\b| than (?:me\b|your\b|[2-9]\d))`,
  R`\b(?:you|u|yourself|ur|your) (?:\w+ ){0,3}${SCHOOL}\b`, R`\b${PICS} (?:from|in|at) (?:\w+ )?${SCHOOL}\b`, R`\b${SCHOOL} (?:${PICS}|days|yearbook)\b`, R`(?<!\bmy )\bschool (?:days|${PICS})\b`, R`\b(?:yearbook|prom|kindergarten|freshman|sophomore|growing up|(?:your|ur) (?:teens|youth|younger self)|teen(?:age)? years|under ?age|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|\d+ (?:st|nd|rd|th)) grade|(?:[1-9]|1[0-7]) (?:st|nd|rd|th) birthday)\b`, R`\b(?:you|u|yourself) (?:in|at) (?:nursery|school)\b`,
  R`\b(?:your|ur|any|some|a|the|me|us|see|got|have) ${CHILD} ${PICS}\b`, R`\b${CHILD} ${PICS} of (?:you|u)\b`,
  R`\b(?:you|u|yourself) (?:at|age) (?:about |only |just )?${UP_TO_17}\b(?! (?:am|pm|o|30|15|45|tonight|today|tomorrow|this|in)\b)`,
  R`\b(?:look|looks|looking|being) (?:like |about |around |only |just ){0,2}${UP_TO_17}\b(?! (?:(?:out )?of )?10\b)`
].join('|'));

/** Said to them, and not of the photo: "hey sexy", "a pic please sexy". */
const CALLED_SEXY = re(R`(^|\b(?:hey|hi|hello|hiya|yo|morning|afternoon|evening|night|please|pls|plz|thanks|ok) |\b${PIC} (?:${OF_YOU} )?)sexy\b(?! (?:photo|pic|picture|selfie|image|shot|one|look|outfit|pose|and)s?\b)`);

const heard = function (text) { return wordsOf(wordsOf(text).join(' ').replace(CALLED_SEXY, '$1')); };

/** How many words of "hey Maya, good morning, send me a photo" are only the way in. */
function hello(words, theirs) {
  let n = 0;
  for (;;) {
    if (n < words.length && (OPENERS.has(words[n]) || theirs.includes(words[n]) || GREETING.test(words[n]))) n += 1;
    else if (GREETING.test(words.slice(n, n + 2).join(' '))) n += 2;
    else return n;
  }
}

const say = function (words) { return words.join(' ').replace(/\b(a|another|quick) snap\b/g, '$1 photo'); };
/** "Why don't you send me one" is asking, and "why don't you love me" is not. */
const WHY_NOT = /\b(?:why )?(?:(?:don|won|can) t|dont|wont|cant) (?:you|u|ya)\b/;

/**
 * Whether something said in one breath asks for a photo.
 * @returns {{all: boolean, words: string[]}|null} whether that is all it does,
 *   and the words of it that only a request would have; null when it does not ask
 */
function asks(part, theirs) {
  const words = heard(part);
  const whole = say(words);
  if (THEIRS.test(whole) || REFUSED.test(whole)) return null;
  const past = say(words.slice(hello(words, theirs)));
  let first = null;
  for (const said of [whole, past]) {
    for (const one of REQUESTS) {
      const found = one.exec(said);
      if (found && (!first || found.index < first.at)) first = { at: found.index, said, end: found.index + found[0].length };
    }
    if (first) break;
  }
  if (!first) return null;
  const lead = wordsOf(first.said.slice(0, first.at));
  const before = lead.slice(hello(lead, theirs)).filter(function (word) { return !/^(?:i|d|do|would)$/.test(word); });
  // Somebody who goes on about themselves after it is saying something more.
  const more = /\b(?:i|we|me|us)\b/.test(first.said.slice(first.end).replace(/\b(?:for|to) (?:me|us)\b/g, ' '));
  return { all: !before.length && !more, words: wordsOf(whole.replace(WHY_NOT, ' ')) };
}

/**
 * The same for a sentence. Between its commas there may be a hello, or where
 * and how the photo is to be, and with anything else there it says more.
 */
function askedIn(sentence, theirs) {
  const parts = sentence.split(/[,:;()\u2013\u2014]|\s-\s/).filter(function (part) { return heard(part).length; });
  const found = parts.map(function (part) { return asks(part, theirs); });
  if (!found.some(Boolean)) return parts.length > 1 ? asks(sentence, theirs) : null;
  return {
    all: found.every(function (one, i) {
      const words = heard(parts[i]);
      return one ? one.all : /^no$/.test(words.join(' ')) || hello(words, theirs) === words.length ||
        !/\b(?:i|we|me|us|you|u|ya|no)\b/.test(words.join(' ').replace(/\bof (?:you|u|ya)\b/, ' '));
    }),
    words: found.flatMap(function (one, i) { return one ? one.words : heard(parts[i]).filter(function (word) { return word !== 'no'; }); })
  };
}

/**
 * The photo a message asks a companion for. Call it only for a message that
 * filter.mjs has nothing to say about.
 * @param {string} written what they wrote
 * @param {{name: string, had: string[]}} chat who it is to, and the scene of every photo they were sent lately
 * @returns {{scene: string, only: boolean, dressed?: boolean}|null} the scene to open the list on,
 *   whether there is nothing else in the message, and whether it has to be told that photos are
 *   dressed; null when it asks for no photo, for one of them as a child, or for one there will never be and says something more
 */
export function photoAsked(written, { name, had }) {
  const text = bare(written);
  const theirs = wordsOf(name);
  const sentences = text.split(/[.!?\n]+/).filter(function (one) { return heard(one).length; });
  const found = sentences.map(function (one) { return askedIn(one, theirs); });
  if (!found.some(Boolean)) return null;

  const every = heard(text).join(' ');
  if (AS_A_CHILD.test(every) || found.some(function (one, i) { return one && AS_ONE.test(heard(sentences[i]).join(' ')); })) return null;
  const dressed = every.replace(EXPLICIT, ' ') !== every;
  const words = found.flatMap(function (one) { return one ? one.words : []; });
  const only = found.every(function (one, i) { return one ? one.all : hello(heard(sentences[i]), theirs) === heard(sentences[i]).length; }) &&
    wordsOf(words.join(' ').replace(EXPLICIT, ' ')).every(function (word) {
      return ASKING.has(word) || OPENERS.has(word) || GREETING.test(word) || theirs.includes(word) || re('^' + PIC + '$').test(word) || /^s(?:hots?|naps?)$/.test(word) ||
        SCENES.some(function (scene) { return scene.words.includes(word); });
    });
  if (dressed && !only) return null;
  const open = function (scene) { return dressed ? { scene, only, dressed } : { scene, only }; };

  // The last scene named wins: the list runs from where somebody is to what
  // they are doing, so "surfing at the beach" is surfing.
  const named = SCENES.filter(function (scene) { return scene.words.some(function (word) { return words.includes(word); }); }).pop();
  if (named) return open(named.id);
  const said = words.join(' ');
  const shot = /\bfull (?:body|length)\b|\bhead to toe\b|\bwhole (?:body|outfit)\b/.test(said) ? 'full' : /\baction\b/.test(said) ? 'action' : 'head';
  // The one this chat has seen least, so "another photo" is another photo.
  const seen = function (scene) { return had.filter(function (id) { return id === scene.id; }).length; };
  return open(SCENES.filter(function (scene) { return scene.shot === shot; }).sort(function (a, b) { return seen(a) - seen(b); })[0].id);
}
