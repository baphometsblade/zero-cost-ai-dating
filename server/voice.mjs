/* ==========================================================================
   Zero Cost AI Dating — what a companion says without a language model

   Each companion has a file of their own lines, public/data/voices/<uid>.json,
   written for them and nobody else. This picks one: it works out what kind of
   thing was said, chooses from the list for it, never repeats a line the
   visitor can still see, and fills in what it has been told to remember.

   It is what every chat falls back on, so it has to stand on its own: when the
   free AI allowance is used up for the day, or no key is set, this is the
   companion. It is honest about being the simpler of the two, because the
   server says which one answered and the page shows it.
   ========================================================================== */

import { plain, asksIfAi } from './filter.mjs';
import { matching, mentionsDeath, mourned } from './remember.mjs';

const capital = function (s) { return s.charAt(0).toUpperCase() + s.slice(1); };

/** Four of them never use a capital letter, and are not given one here. */
const quiet = function (voice) { return voice.hello.every(function (line) { return !/^\p{Lu}/u.test(line.replace(/^\{name\}[,.!?]? */, '')); }); };

/** Put a name where a line has {name}, or close the gap if there is none. */
export function withName(line, name, lower) {
  if (name) return line.replace(/\{name\}/g, name);
  const out = line
    .replace(/^\{name\}[,.!?]? */, '')
    .replace(/([.!?] )\{name\}[,.!?]? */g, '$1')
    .replace(/, \{name\}(?=[,.!?])/g, '')
    .replace(/,? ?\{name\}/g, '');
  return lower ? out : capital(out);
}

/** Put a fact where a line has {fact}, with a capital if it opens a sentence. */
export function withFact(line, fact) {
  return line.replace(/(^|[.!?] )\{fact\}/g, function (all, before) { return before + capital(fact); })
    .replace(/\{fact\}/g, fact);
}

const INTENTS = [
  ['bye', /\b(?:good ?night|good ?bye|bye+|see (?:you|ya|u)|talk (?:later|soon|tomorrow)|ttyl|gtg|got to go|gotta go|have to go|need to go|heading (?:off|to bed)|going to (?:bed|sleep)|off to (?:bed|work|sleep)|speak (?:later|soon|tomorrow)|sleep well|later!?$)\b/],
  ['joke', /\b(?:tell|know|got|have|give|say|another|more)\b.{0,18}\bjokes?\b|\bmake me (?:laugh|smile)\b|\bcheer me up\b|\bsay something funny\b/],
  ['thanks', /\b(?:thank(?:s| you)|thx|ty|cheers|appreciate (?:it|that|you))\b/],
  ['lonely', /\b(?:lonely|loneliness|(?:all |so |feel(?:ing)? )alone|no ?one to talk to|nobody to talk to|(?:no|don'?t have any|haven'?t got any) friends|isolated|left out|homesick)\b/],
  ['stress', /\b(?:stress(?:ed|ful|ing)?|overwhelm(?:ed|ing)|anxious|panick?(?:y|ing)?|worr(?:ied|ying)|nervous|(?:my|a|an|another|work|school|tight|big) deadline|deadlines|burn(?:ed|t) out|burnout|too much (?:to do|on|going on|work)|freaking out)\b/],
  ['tired', /\b(?:tired|exhausted|knackered|sleepy|worn out|wiped(?: out)?|drained|shattered|can'?t sleep|didn'?t sleep|no sleep|insomnia|long day)\b/],
  ['bad', /\b(?:sad|unhappy|upset|awful|terrible|horrible|rubbish|crap(?:py)?|shit(?:ty)?|rough|heartbroken|broke up|breakup|break up|dumped|crying|cried|miserable|angry|furious|annoyed|frustrated|disappoint(?:ed|ing)|hurts?|worst|bad (?:day|week|night|news|mood)|not (?:good|great|okay|ok|well|so good|so great)|(?:he|she|they|it|dog|cat) died|passed away|lost my|failed|got fired|been fired|laid off)\b/],
  ['good', /\b(?:(?:i'?m|i am|feel(?:ing)?|doing|day (?:was|is)|week (?:was|is)|pretty|really) (?:so |really |very |pretty |quite )?(?:good|great|happy|amazing|excited|brilliant|fantastic|wonderful|proud|fine|well|lovely|awesome)|(?:great|good|amazing|best|exciting) (?:news|day|week)|got the job|i (?:passed|won|did it|finished|got (?:in|it|promoted|engaged))|so excited|can'?t wait)\b/],
  ['flirt', /\b(?:(?:are|r) (?:you|u) (?:single|taken|seeing (?:anyone|anybody|someone)|dating (?:anyone|anybody|someone))|(?:do you|got|have) (?:have )?a (?:boyfriend|girlfriend|partner)|flirt|kiss(?:es)?|cuddles?|hugs?|hold (?:my hand|me)|date me|go (?:out|on a date) with me|take me out|be my (?:girlfriend|boyfriend|partner|date|valentine)|marry me|i love you|love u|ily|(?:i |really |have )?miss(?:ed)? (?:you|u)|in love with you|crush on you|wink|turn(?:s|ed)? me on|do you (?:like|love|fancy|miss) me|thinking (?:about|of) you)\b|[😘😍🥰😉💋]/u],
  ['compliment', /\b(?:you'?re|you are|you look|you sound|you seem|ur|your (?:smile|eyes|hair|voice|face|photo|picture)(?: is| are)?) (?:so |really |very |such |just |pretty |quite |the |a |an |my )*(?:sweet|cute|funny|beautiful|gorgeous|lovely|pretty|hot|handsome|kind|nice|great|amazing|smart|clever|interesting|wonderful|cool|the best|best|favou?rite|adorable|awesome|good (?:listener|company|at this)|perfect|charming|stunning|attractive)\b|\bi (?:really |just )?(?:like|love|enjoy) (?:you|talking (?:to|with) you|chatting (?:to|with) you|this chat|your)\b/],
  ['howareyou', /\bhow (?:are|r|have) (?:you|u|ya)\b|\bhow'?s (?:it going|your (?:day|week|night|evening|morning)|things|life)\b|\bhow (?:was|is|did) your (?:day|week|night|weekend|shift)\b|\bwhat(?:'?s| are| r| is|'?re)? (?:you|u|ya) (?:up to|doing|been up to)\b|\bwyd\b|\bwhat did you do (?:today|yesterday|last night|this)\b|\byou (?:ok|okay|good|alright)\b/],
  ['greet', /^(?:hi+|he+y+|hello+|hiya|yo+|sup|howdy|g'?day|heya?|good (?:morning|evening|afternoon|day)|morning|evening|what'?s up|wassup|greetings|hola|hi there|hey there|i'?m back|back again|you there)\b/]
];

const ABOUT = [
  ['job', /\bwhat do (?:you|u) do\b(?! for fun)|\b(?:your|ur) (?:job|work|career)\b|\bfor a living\b/],
  ['old', /\bhow old (?:are|r) (?:you|u)\b|\bwhat(?:'?s| is) your age\b|\byour age\b/],
  ['where', /\bwhere (?:do|are|r|did) (?:you|u) (?:live|from|come from|based|grow up|at)\b|\bwhere are you\b|\bwhat city\b/],
  ['likes', /\bwhat (?:do|are) (?:you|u) (?:like|into|enjoy|love)\b|\byour (?:hobbies|interests|favou?rite things?)\b|\bwhat (?:do you do for fun|makes you happy)\b/],
  ['dislikes', /\bwhat (?:do|don'?t) (?:you|u) (?:hate|dislike|not like|like least)\b|\bpet peeves?\b/],
  ['self', /\b(?:tell me|talk) (?:something |more |a bit |a little )?(?:about (?:yourself|you|your ?self|your life|your day))\b|\bwho are you\b|\bwhat(?:'?s| is) your (?:story|deal|name)\b|\bintroduce yourself\b|\btell me something\b|\bsurprise me\b|\btell me a (?:story|secret|fact)\b/]
];

const REMEMBER = /\b(?:do|did|will|can) (?:you|u) (?:even |still |really )?remember\b|\bwhat (?:do|did) (?:you|u) (?:know|remember) about me\b|\bwhat(?:'?s| is| was| are)? my (?:name|\w+(?:'s name)?)\b.{0,30}\?*$|\bwhere do i (?:live|work)\b|\bwhat do i (?:do|like|love|hate|play|study)\b|\bhave (?:you|u) forgotten\b|\bwho(?:'?s| is) my\b|\bwho am i\b[ ?!.]*$/;

const SHORT = /^(?:ye+s+|ye+a+h*|yep|yup|ya|sure|ok(?:ay)?|k|kk|cool|nice|great|good|true|right|exactly|totally|maybe|perhaps|idk|i do ?n'?t know|dunno|not sure|no+|nah|nope|not really|same|me too|ha(?:ha)*h?|lol|lmao|hehe|hm+|mm+|oh|wow|really|why|how|what|and|so|fine|interesting|go on|tell me more|more|continue)[.!?…]*$/;

const LEARNED = [
  "That's going in my notes: {fact}.", "I'll hang on to that: {fact}.", 'Noted, and kept: {fact}.',
  "Good to know. So, {fact}. I'll remember.", "Right, {fact}. I won't need telling twice."
];
const MET = ["{name}. Good name, and I'll remember it.", "Nice to meet you properly, {name}.", "{name}, got it. That's you filed under people I like talking to."];

/** Their own lines for bringing something up all ask how it is going. A birthday
    or a sister's name is not going anywhere, so those are brought up with these. */
const SETTLED = ["I haven't forgotten that {fact}.", 'Filed and not lost: {fact}.', 'I was thinking earlier: {fact}. I like knowing that.', '{fact}. See, it stuck.'];
const still = function (m) { return /^(?:home|from|birthday|food)$|^(?:favourite|pet|kin|likes|hates|date)-/.test(m.slot); };

/** Somebody has died. The same words from all of them: this is not where a character shows off. */
const LOSS = [
  "I'm so sorry. You don't have to put it neatly. What were they like?",
  "I'm sorry. That's a hard thing to carry around in an ordinary day. Do you want to tell me about them?",
  "Oh, I'm sorry. Take your time. We can talk about them, or about something else entirely, whichever is easier.",
  "That's a real loss, and I'm sorry. Is there somebody near you who knew them too?"
];

/** What the truth sounds like. Said whenever somebody asks, by every companion. */
const HONEST = [
  "No, I'm not a person. I'm {me}, an AI character: made up, and written by software. I'll always tell you that if you ask.",
  "I'm an AI, not a human. {me} is a character on this site, so there's nobody typing behind this. It reads every word you send, but it isn't a person.",
  "Straight answer: I'm an AI character. There's no real {me} somewhere with a phone in their hand."
];

/** A small repeatable random number, so a test can know what is coming. */
export function dice(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whether a topic's word is in what was said, whole. */
function topicScore(topic, said) {
  let best = 0;
  topic.keys.forEach(function (key) {
    if (new RegExp('(?:^|[^\\p{L}\\p{N}])' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^\\p{L}\\p{N}])', 'u').test(said)) best = Math.max(best, key.length);
  });
  return best;
}

/**
 * @param {Object} given
 * @param {Object} given.voice     one voices/<uid>.json
 * @param {string} given.text      what was just said
 * @param {{who: string, body: string}[]} given.history oldest first, not including `text`
 * @param {string|null} given.name the visitor's
 * @param {{slot: string, fact: string}[]} given.memories
 * @param {{name: string|null, facts: {slot: string, fact: string}[]}} given.learned from `text`
 * @param {Function} given.random  () -> 0..1
 * @returns {{body: string, intent: string}}
 */
export function speak({ voice, text, history = [], name = null, memories = [], learned = { name: null, facts: [] }, random = Math.random }) {
  const said = plain(text);
  const lines = history.filter(function (m) { return m.who === 'them'; }).map(function (m) { return m.body; });
  const seen = lines.join('\n');
  const callThem = learned.name || name;
  const lower = quiet(voice);

  // A line counts as used if the part of it that is not a slot has been seen.
  const used = function (line) {
    const longest = line.split(/\{\w+\}/).sort(function (a, b) { return b.length - a.length; })[0].trim();
    return longest.length > 8 && seen.includes(longest);
  };
  const pick = function (list) {
    const fresh = list.filter(function (l) { return !used(l); });
    const from = fresh.length ? fresh : list;
    return from[Math.floor(random() * from.length)];
  };
  const left = function (list) { return list.filter(function (l) { return !used(l); }).length; };
  const say = function (intent, line) { return { intent, body: withName(line, callThem, lower).trim() }; };
  const asks = function () { return pick(voice.asks); };

  if (asksIfAi(text)) return say('ai', pick(HONEST).replace(/\{me\}/g, voice.name) + ' ' + asks());

  // What it knows, when asked. Being remembered is the point, so it is exact.
  if (REMEMBER.test(said)) {
    if (/\bmy name\b/.test(said) || /\bwho am i\b[ ?!.]*$/.test(said)) {
      return say('recall', callThem ? "You're {name}. I do listen. " + asks() : "You haven't told me yet. What should I call you?");
    }
    const about = matching(text, memories);
    if (about.length) return say('recall', withFact(pick(['Of course. {fact}.', '{fact}. See, I was listening.', 'I do: {fact}.']), about[0].fact) + ' ' + asks());
    if (/\babout me\b|\bremember (?:me|anything|what)\b|\bforgotten\b/.test(said) && memories.length) {
      const some = memories.slice(0, 4).map(function (m) { return m.fact; });
      const all = some.length > 1 ? some.slice(0, -1).join(', ') + ' and ' + some[some.length - 1] : some[0];
      return say('recall', 'Here is what I have: ' + all + '.' + (callThem ? ' And that you go by {name}.' : '') + ' What did I miss?');
    }
    if (!memories.length || !/\bremember\b/.test(said) || /\bmy\b/.test(said)) {
      return say('recall', "You haven't told me that yet, and I'd rather say so than guess. Tell me now and I'll keep it.");
    }
  }

  if (mentionsDeath(text)) return say('loss', pick(LOSS));

  if (learned.name && !learned.facts.length && said.split(' ').length <= 7) return say('name', pick(MET) + ' ' + asks());

  const intent = (INTENTS.find(function (i) { return i[1].test(said); }) || [])[0];
  const topic = voice.topics.map(function (t) { return { t, n: topicScore(t, said) }; }).sort(function (a, b) { return b.n - a.n; })[0];
  const words = said.split(' ').length;

  if (['bye', 'joke', 'thanks'].includes(intent) && words <= 12) return say(intent, pick(voice[intent]));
  if (['lonely', 'stress', 'tired', 'bad'].includes(intent)) return say(intent, pick(voice.moods[intent]));
  if (learned.facts.length) return say('learned', withFact(pick(LEARNED), learned.facts[0].fact) + ' ' + (topic && topic.n && left(topic.t.says) ? pick(topic.t.says) : asks()));

  const about = (ABOUT.find(function (a) { return a[1].test(said); }) || [])[0];
  if (about === 'job' && !(topic && topic.n && left(topic.t.says))) return say('about', capital(voice.job) + ', in the story of me. ' + pick(voice.facts));
  if (about === 'old') return say('about', "I'm written as " + voice.age + ', and I intend to stay there. ' + asks());
  if (about === 'where') return say('about', voice.city.replace(/, [A-Z]{2}$/, '') + ', as far as a made-up person can live anywhere. ' + pick(voice.facts));
  if (about === 'likes') return say('about', capital(shuffled(voice.likes, random).slice(0, 3).join(', ')) + '. In that order, today. What about you?');
  if (about === 'dislikes') return say('about', shuffled(voice.dislikes, random).slice(0, 2).map(capital).join('. ') + '. I could go on. What gets on your nerves?');
  if (about === 'self') return say('about', pick(voice.facts) + ' ' + asks());

  if (intent === 'flirt' || intent === 'compliment' || intent === 'good') return say(intent, pick(intent === 'good' ? voice.moods.good : voice[intent]));
  if (topic && topic.n && (left(topic.t.says) || !intent)) return say('topic', pick(topic.t.says));
  if (intent === 'howareyou') return say(intent, pick(voice.daily));
  if (intent === 'greet') return say(intent, pick(lines.length > 1 ? voice.again : voice.hello));

  // Nothing matched. Stay on the last subject if there is more of it, bring
  // back something remembered now and then, and otherwise ask or wonder.
  const last = lines[lines.length - 1] || '';
  const on = function (line) { return voice.topics.find(function (t) { return t.says.some(function (s) { return (line || '').includes(s); }); }); };
  // Two lines running on one subject is a conversation. Three is a lecture.
  const going = on(last) && on(lines[lines.length - 2]) !== on(last) && !/\?$|^(?:do|does|did|are|is|was|what|who|where|when|why|how|can|could|would|will|have)\b/.test(said) ? on(last) : null;
  if (SHORT.test(said)) {
    if (going && left(going.says)) return say('topic', pick(going.says));
    return say('asks', asks());
  }
  if (going && left(going.says) && random() < 0.35) return say('topic', pick(going.says));
  const turn = history.filter(function (m) { return m.who === 'you'; }).length;
  const kept = memories.filter(function (m) { return !seen.includes(m.fact) && !mourned(m); });
  if (kept.length && turn > 2 && turn % 4 === 3) {
    const m = kept[Math.floor(random() * kept.length)];
    return say('recall', withFact(pick(still(m) ? SETTLED : voice.recall), m.fact) + (still(m) ? ' ' + asks() : ''));
  }
  if (turn % 3 === 2) return say('asks', pick(voice.facts) + ' ' + asks());
  return say('unsure', pick(voice.unsure));
}

function shuffled(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The first thing a companion says to somebody new. */
export function opening(voice, random = Math.random) {
  return withName(voice.hello[Math.floor(random() * voice.hello.length)], null, quiet(voice));
}

/**
 * Today's message. Everybody gets the same one from a companion on a day, and
 * about one day in three it is about something they were told instead.
 * @param {number} dayNumber days since 1970
 */
export function daily(voice, dayNumber, memories = [], name = null) {
  let offset = 0;
  for (const c of voice.uid || voice.name) offset += c.charCodeAt(0);
  const n = dayNumber + offset;
  const moving = memories.filter(function (m) { return !still(m); });
  if (moving.length && n % 3 === 1) {
    return withName(withFact(voice.recall[n % voice.recall.length], moving[n % moving.length].fact), name, quiet(voice));
  }
  return withName(voice.daily[n % voice.daily.length], name, quiet(voice));
}
