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

   Some things are not for a character to be clever about: a death, hard news,
   something private, somebody being unkind about themselves, a hatred of other
   people. Those are answered in a few plain lines that are the same from every
   companion, and so are the questions of whether anybody is really there.
   ========================================================================== */

import { plain, asksIfAi, saysNo } from './filter.mjs';
import { GOOD_NEWS, asOf, confides, isPlan, matching, mayRaise, mentionsDeath, mourned, over, stale, theirDay } from './remember.mjs';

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
    .replace(/\{fact\}/g, function () { return fact; });
}

const INTENTS = [
  ['bye', new RegExp([
    "(?<!\\b(?:a|the|really|very|last|my|say|saying|said) )\\bgood ?night\\b(?! (?:out|in|of|at|with|moon)\\b)", "(?<!\\b(?:say|saying|said|a|to|my|our|his|her|the|last) )\\bgood ?bye\\b", '\\bbye+\\b', '\\bttyl\\b', '\\bgtg\\b', '\\badi[oó]s\\b', '^ciao\\b',
    '(?<!\\b(?:can|could|when|may|shall|will) (?:i|we) |\\bto |\\bwanna |n\'t |\\bnever )\\bsee (?:you|ya|u)(?=$|[.!?,]| (?:later|soon|tomorrow|tonight|around|then|next|again|in a|x+)\\b)', '\\b(?:talk|speak)(?: to (?:you|u))? (?:later|soon|tomorrow)\\b', '\\bcatch (?:you|ya) later\\b', '^laters?$', "^(?:ok(?:ay)?|alright|aight|right|well|anyway),? (?:i'm|im) out[.!]*$", '^(?:night+|nite|night night|nighty night)(?: (?:x+|all|then|dear|love|\\w+))?[.!]*$', '[.!,] (?:night+|nite)(?: x+)?[.!]*$', "\\b(?:gonna|going to|time to|i'll|i'm) (?:turn(?:ing)? in|hit(?:ting)? the (?:hay|sack)|call(?:ing)? it a night)\\b", "\\bi (?:should|need to|must) (?:go to |get some )?(?:sleep|bed)(?=$|[.,!?]| now\\b)", '\\bsleep well\\b',
    "\\b(?:got to|gotta|have to|need to|should|better|must) (?:go|run|dash|be off|head off|get going)(?=$|[.,!?]| (?:now|soon|then|sorry|for now|but|x+|to (?:bed|sleep|work)(?=$|[.,!?]| now))(?![\\w']))",
    "(?:^|[.,!?] ?|\\b(?:i'm|im|i am|just|now|gonna|think i'm) )(?:(?:heading|going|off|go) to (?:bed|sleep|work)|heading off|off)(?=$|[.,!?]| (?:now|soon|then|early|x+)\\b)"
  ].join('|'))],
  ['joke', /\b(?:tell|know|got|have|give|say|another|more)\b.{0,18}\bjokes?\b|\bmake me (?:laugh|smile)\b|\bcheer me up\b|\bsay something funny\b/],
  ['thanks', /\b(?:thank(?:s| you)|thx|ty|cheers|gracias|merci|appreciate (?:it|that|you))\b/],
  ['lonely', /\b(?:lonely|loneliness|(?:all |so |feel(?:ing)? )alone|no ?one to talk to|nobody to talk to|(?:no|don'?t have any|haven'?t got any) friends|isolated|left out|homesick)\b/],
  ['stress', /\b(?:stress(?:ed|ful|ing)?|overwhelm(?:ed|ing)|anxious|panick?(?:y|ing)?|(?<!\b(?:not|he|she) )(?:scared|terrified|frightened)(?! of)|worr(?:ied|ying)|nervous|dread(?:ing)?|(?:my|a|an|another|work|school|tight|big) deadline|deadlines|burn(?:ed|t) out|burnout|(?:waiting (?:for|on)|hop(?:e|ing)|pray(?:ing)?|until|till) .{0,24}(?:benign|all[- ]clear|(?:test|scan|biopsy|blood) results?|the results?)|too much (?:to do|on|going on|work)|freaking out)\b/],
  ['tired', /\b(?:tired|exhausted|knackered|sleepy|worn out|wiped(?: out)?|drained|shattered|can'?t sleep|didn'?t sleep|(?:haven'?t|not|barely) slept|no sleep|insomnia|long day)\b/],
  ['bad', /\b(?:split(?:ting)? up(?! (?:the|my|our|into|it)\b)|(?:left|cheated on|walked out on) me(?= (?:last|this|yesterday|today|for|on|after|and|because)\b|$|[.,!?])|walked out(?! (?:of|to|into|with|the|in)\b)|ended things|(?:really|very) (?:ill|sick|poorly)|(?:is|been|was|'s) (?:ill|poorly)|had a (?:bad |nasty )?fall|gone missing|(?:is ?n'?t|not|stopped) (?:speaking|talking) to me|(?:won'?t|will not|refuses? to|doesn'?t|don'?t) (?:speak|talk) to me|cheated on (?:me|him|her)|(?:was|got|been) (?:refused|denied|turned down|stolen|robbed|mugged)|(?:some(?:one|body)|they|he|she) (?:has |just )?(?:stole|nicked|broke into|smashed) my|got arrested|sad|unhappy|upset|awful|terrible|horrible|rubbish|crap(?:py)?|shit(?:ty)?|rough|heartbroken|broke up|breakup|break up|dumped|crying|cried|miserable|angry|furious|annoyed|frustrated|disappoint(?:ed|ing)|hurts?|(?<!\bwhat(?:'?s| is| was) (?:the|your) )worst|bad (?:day|week|night|news|mood)|not (?:good|great|okay|ok|well|so good|so great)|(?:he|she|they|it|dog|cat) died|passed away|lost my|failed|did ?n'?t (?:get (?:the job|in|it|picked)|pass|win)|(?:got |been )?rejected|turned me down|got fired|been fired|laid off)\b/],
  ['good', /\b(?:(?:i'?m|i am|feel(?:ing)?|doing|day (?:was|is)|week (?:was|is)|pretty|really) (?:so |really |very |pretty |quite )?(?:good|great|happy|amazing|excited|brilliant|fantastic|wonderful|proud|fine|well|lovely|awesome)|(?:great|good|amazing|best|exciting) (?:news|day|week)|got the job|(?:went|gone) (?:so |really |very )?well|(?<!nearly |almost )had a baby|(?:the|our) baby (?:came|arrived|is here)|feel(?:ing)? (?:(?:a|much|bit|lot|so|little) ){0,8}better|i (?:passed|won|did it|finished|got (?:in|it|promoted|engaged))|so excited|never (?:been|felt) (?:so|this) (?:good|happy|proud|well|alive)|can'?t wait)\b/],
  ['flirt', /\b(?:(?:are|r) (?:you|u) (?:single|taken|seeing (?:anyone|anybody|someone)|dating (?:anyone|anybody|someone))|(?:do you|got|have) (?:have )?(?:a )?(?:boyfriend|girlfriend|partner)|flirt|kiss(?:es)?|cuddles?|hugs?|hold (?:my hand|me)|date me|go (?:out|on a date) with me|take me out|be my (?:girlfriend|boyfriend|partner|date|valentine)|marry me|i love you|love u|ily|(?:i |really |have )?miss(?:ed)? (?:you|u)|in love with you|crush on you|wink|turn(?:s|ed)? me on|do you (?:like|love|fancy|miss) me|thinking (?:about|of) you)\b|[😘😍🥰😉💋]/u],
  ['compliment', /\b(?:you'?re|you are|you look|you sound|you seem|ur|your (?:smile|eyes|hair|voice|face|photo|picture)(?: is| are)?) (?:so |really |very |such |just |pretty |quite |the |a |an |my ){0,8}(?:sweet|cute|funny|beautiful|gorgeous|lovely|pretty|hot|handsome|kind|nice|great|amazing|smart|clever|interesting|wonderful|cool|the best|best|favou?rite|adorable|awesome|good (?:listener|company|at this)|perfect|charming|stunning|attractive)\b|\bi (?:really |just )?(?:like|love|enjoy) (?:you|talking (?:to|with) you|chatting (?:to|with) you|this chat|your)\b/],
  ['howareyou', /\bhow (?:are|r|have) (?:you|u|ya)\b|\bhow'?s (?:it going|your (?:day|week|night|evening|morning)|things|life)\b|\bhow (?:was|is|did) your (?:day|week|night|weekend|shift)\b|\bwhat(?:'?s| are| r| is|'?re)? (?:you|u|ya) (?:up to|doing|been up to)\b|\bwyd\b|\bwhat did you do (?:today|yesterday|last night|this)\b|\byou (?:ok|okay|good|alright)\b/],
  ['greet', /^(?:hi+|he+y+|hello+|hiya|yo+|sup|howdy|g'?day|heya?|good (?:morning|evening|afternoon|day)|morning|evening|what'?s up|wassup|greetings|hola|hi there|hey there|i'?m back|back again|you there)\b/]
];

/** A happy word with a "not" somewhere before it. */
const NOT_GOOD = new RegExp("\\b(?:not|never|nothing|hardly|no longer|\\w+n't|dont|didnt|isnt|wasnt|havent|doesnt|wish (?:i|it) (?:was|were|felt|could)|(?:want|used|trying|hard|like) to) (?:(?:makes?|made|me|feel(?:ing|s)?|felt|been|be|doing|do|having|had|have|sleeping|coping|a|an|the|all|so|very|too|really|that|exactly|quite|particularly|much|any|been|was|is|ever|actually|honestly|today) ){0,5}(?:good|great|better|happy|well|okay|ok|fine|proud|excited|amazing|wonderful|lovely|normal)(?=$|[.,!?]| (?:day|week|night|time of it|today|about|at all|lately|any ?more|right now|tonight|recently|these days|this|with|and|but|because|cos|since|so|in|for|tbh|really|either|or|again|of)\\b)|\\bcan'?t remember the last time i (?:felt|was) ");
/** Said with a happy word in it, and not to be cheered. */
const NOT_REALLY = /\bi (?:guess|suppose)\b|\bat (?:pretending|hiding|faking|failing|ruining|lying)\b|\bwhen i(?:'?m| am) drunk\b/;
const NEVER_BETTER = /\bnever (?:been|felt) (?:so|this|as|more)\b|\bnot (?:gonna|going to) lie\b|\b(?:are|r|hope) (?:you|u)\b/;

const ABOUT = [
  ['job', /\bwhat do (?:you|u) do\b(?! for fun)|\b(?:your|ur) (?:job|work|career)\b|\bfor a living\b/],
  ['old', /\bhow old (?:are|r) (?:you|u)\b|\bwhat(?:'?s| is) your age\b|\byour age\b/],
  ['where', /\bwhere (?:do|are|r|did) (?:you|u) (?:live|from|come from|based|grow up|at)\b|\bwhere are you\b|\bwhat city\b/],
  ['likes', /\bwhat (?:do|are) (?:you|u) (?:like|into|enjoy|love)\b|\byour (?:hobbies|interests|favou?rite things?)\b|\bwhat (?:do you do for fun|makes you happy)\b/],
  ['dislikes', /\bwhat (?:do|don'?t) (?:you|u) (?:hate|dislike|not like|like least)\b|\bpet peeves?\b/],
  ['self', /\b(?:tell me|talk) (?:something |more |a bit |a little )?(?:about (?:yourself|you|your ?self|your life|your day))\b|\bwho are you\b|\bwhat(?:'?s| is) your (?:story|deal|name)\b|\bintroduce yourself\b|\btell me something\b|\bsurprise me\b|\btell me a (?:story|secret|fact)\b/]
];

const REMEMBER = /\bwhen(?:'?s| is) my\b|\bhow old (?:is|are) my\b|\bwhere (?:am|do) i (?:from|come from)\b|\bdo (?:you|u) (?:still |even )?know (?:my|where i|what i|(?:who|when) my)\b|^(?:and |so |but )?(?:you|u) (?:still )?remember\b|\bwhat did i (?:say|tell (?:you|u)) (?:my|about my)\b|\b(?:you|u) know about me\b|\b(?:do|did|will|can) (?:you|u) (?:even |still |really )?remember\b|\bwhat (?:(?:do|did) )?(?:you|u) (?:remember|know about me)\b|\bwhat(?:'?s| is| was| are)? my (?:name|\w+(?:'s name)?)\b.{0,30}\?*$|\bwhere do i (?:live|work)\b|\bwhat do i (?:do (?:for (?:a living|work)|at work|again)|like|love|hate|play|study|eat)\b|\bwhat am i (?:learning|studying)\b|\bhave (?:you|u) forgotten\b|\bwho(?:'?s| is) my\b|\bwho am i\b[ ?!.]*$/;

/** Asked like this, only when there is something to say: "who's Biscuit?", and not "who's Beyoncé?". */
const ASKED_TOO = /\b(?:did i|have i) (?:ever |already )?(?:tell|told) (?:you|u)\b|\bwhat did i tell (?:you|u)\b|^(?:who|when)(?:'?s| is) [\p{L}' -]+\?*$|^(?:what|which) (?:\w+ ){1,4}(?:do|am) i \w+|^(?:and |so )?(?:where|when) (?:am|are) (?:i|we) \w+ing\b|^(?:and |so )?what do i (?:bake|collect|grow|drive|write|paint|sing|teach)\b|^do i (?:eat|play|like|love|hate|have|live|work)\b/u;

const SHORT = /^(?:ye+s+|ye+a+h*|yep|yup|ya|sure|ok(?:ay)?|k|kk|cool|nice|great|good|true|right|exactly|totally|maybe|perhaps|idk|i do ?n'?t know|dunno|not sure|no+|nah|nope|not really|same|me too|(?:ha)+h?|lol|lmao|hehe|hm+|mm+|oh|wow|really|why|how|what|and|so|fine|interesting|go on|tell me more|more|continue)[.!?…]*$/;

const LEARNED = [
  "That's going in my notes: {fact}.", "I'll hang on to that: {fact}.", 'Noted, and kept: {fact}.',
  "Good to know. So, {fact}. I'll remember.", "Right, {fact}. I won't need telling twice."
];
const MET = ["{name}. Good name, and I'll remember it.", "Nice to meet you properly, {name}.", "{name}, got it. That's you filed under people I like talking to."];

/** Their own lines for bringing something up all ask how it is going. A birthday
    or a sister's name is not going anywhere, so those are brought up with these. */
const SETTLED = ["I haven't forgotten that {fact}.", 'Filed and not lost: {fact}.', 'I was thinking earlier: {fact}. I like knowing that.', '{fact}. See, it stuck.'];
const still = function (m) { return /^(?:home|from|birthday|food)$|^(?:favourite|pet|kin|likes|date)-/.test(m.slot); };

/** Somebody has died. The same words from all of them: this is not where a character shows off. */
const LOSS = [
  "I'm so sorry. You don't have to put it neatly. What were they like?",
  "I'm sorry. That's a hard thing to carry around in an ordinary day. Do you want to tell me about them?",
  "Oh, I'm sorry. Take your time. We can talk about them, or about something else entirely, whichever is easier.",
  "That's a real loss, and I'm sorry. Is there somebody near you who knew them too?"
];

/** Hard news, theirs or somebody else's. */
const HARD = [
  "I'm sorry. That's a lot to be carrying. Do you want to say more about it, or just have it said?",
  "That's hard news, and I'm sorry. Tell me as much or as little of it as you like.",
  "I'm really sorry. You don't have to make it sound tidy here. What's today been like?",
  "I'm sorry you've got that to deal with. We can stay on it, or talk about something ordinary for a bit. You choose.",
  "That sounds very hard, and I'm sorry. Is there somebody near you who knows?",
  "I'm sorry. There's no right way to talk about that, so any way will do. Where would you like to start?"
];
/** Something about themselves that is nobody's business but theirs, and is not bad news either. */
const TRUSTED = [
  'Thank you for telling me. Do you want to say more about it, or was it just good to say?',
  "I'm glad you said it. I won't make a thing of it unless you want to. How are you with it today?",
  "Thank you for trusting me with that. It stays out of my notes. Is it something you'd like to talk about?"
];
/** Unkind about themselves. Not an argument, and not agreement. */
const GENTLY = [
  "That's a hard way to talk about yourself, and I'm sorry it feels like that today. What's been going on?",
  "I'm not going to argue with you, but I'd speak to you more gently than that. What happened?",
  "It sounds like today's been unkind to you. Do you want to tell me what set it off?",
  "I'm sorry it's like that in your head at the moment. How long has it been this loud?"
];
const GRAVE = LOSS.concat(HARD, GENTLY);
/** While somebody is still talking about any of those. */
const LISTENING = [
  "I'm listening. Take your time.", 'Thank you for telling me that. What else has been on your mind about it?', "That's worth saying. Carry on, if you'd like to.",
  "There's no rush to get to the end of it. What comes next?", 'What would help more right now: staying on this, or talking about something else for a bit?',
  "You can say that here. I won't try to fix it.", 'Go on. It can come out in any order.', "That sounds like a lot in one go. Which part is loudest today?", 'What do you find yourself coming back to?', "All right. I'm not going to hurry you."
];
/** Asked why, or whether it gets easier, by somebody who is hurting. */
const NO_ANSWER = [
  "I don't know, and I'd rather say so than give you something tidy. What do you think, when you turn it over?",
  "I don't have a good answer to that, and I won't make one up. What's it been like, wondering about it?",
  "That's a real question, and it's bigger than me. Is there somebody who knows you that you could ask it too?"
];
const WHY = /^(?:but |and |so |just ){0,8}(?:why (?:did|does|do|is|was|am|me|now|her|him|us)|how (?:do|can|am|could) (?:i|we)|what (?:do|should|am|can|if) (?:i|we)|when (?:will|does) (?:it|this|i)|how long|will (?:i|it|this|we)|does (?:it|this)|should i)\b|\bdo (?:you|u) think (?:i|it|this|that'?s?|he|she|we|they)\b|\bwhat would (?:you|u) do\b/;
const CHANGE = /\b(?:talk|chat|think) about (?:something|anything) else\b|\bchange the subject\b/;
const MOVED_ON = /\b(?:something else|anything else|change (?:of|the) subject|distract me|cheer me up|take my mind off|talk about (?:you|yourself|anything))\b|^(?:so |but |well )?anyway\b/;

/* After the numbers have been given, for the danger they are in or what was done
   to them. The same quiet from everybody, and nothing that could be taken for a
   push to hurry up, cheer up or look on the bright side. */
const AFTER_CARD = [
  "I'm listening. Take your time.", "Thank you for telling me that. I'm not going to change the subject on you.", "I'm glad you said it, even here. Is there somebody who could be with you for a bit?",
  'That matters, and so do you. Say as much or as little of it as you like.', "You don't have to sound all right here. What's it been like today?", 'Ringing one of those numbers is not making a fuss. I can listen while you decide.',
  "I'm sorry. That's a lot for one person to hold. What would make the next hour a bit easier?"
];
const CARD_BYE = "Go gently. The numbers stay in this chat, so you can come back to them whenever you like, and so can I listen.";
const CARD_THANKS = "You're welcome, and I'm glad you told me. The numbers stay here in this chat if you want them.";
const CARD_CALL = "Yes, I think that's a good idea. I can't tell you how it will go, but listening to this is what the people there do, and you can start with exactly what you told me.";
const CALLING = /\b(?:should|could|can|shall|do (?:you|u) think i should|ought) (?:i )?(?:\w+ )?(?:call|ring|phone|text|contact|talk to|speak to|tell) (?:them|one|someone|somebody|any ?(?:one|body)|the (?:police|number|line|helpline|samaritans)|that number|988|samaritans|my \w+|a \w+)\b/;
/** "No", to having been asked outright. Taken at their word, once, and left there. */
export const CARRY_ON = ["Thank you for telling me. I'd rather ask than guess. So, back to it: what were you saying?", "All right, and thank you for saying so. I'd sooner ask once too often. Where were we?"];

/** Plainly still on it: what cannot be done, who has not been told, and what comes with it. */
const ON_IT = new RegExp("\\b(?:(?:ca|wo|could|have|has|do|does|did|is|was)n'?t|cannot|no ?(?:body|one)|scared|afraid|terrified|worried|treatment|chemo\\w*|radio(?:therapy)?|doctors?|consultant|nurses?|hospital|hospice|ward|vets?|scans?|results?|operation|surgery|surviv\\w*|stage \\w+|meds|medication|tablets|sick|weak|foggy|pains?|painful|hurts?|cry\\w*|cried|sle(?:e\\w+|pt)|eat(?:en|ing)?|fall(?:ing)? out|falls out|the (?:kids|children|baby|house|flat|mortgage|rent|bills?|operation)|my (?:kids|children|hair|body|head|heart|mum|mom|dad|boss|wife|husband|partner|family|parents|\\w+ (?:knows?|said|says|thinks?))|quiet|empty|funeral|divorce\\w*|custody|solicitor|lawyer|worse|years|since|different person|i (?:just |still |only )?(?:feel|felt|miss|keep|need|wish|hope)|it (?:happened|was|is|hurts|started|'s)|it's|happened|still)\\b");
/** The end of the two of them. Answered in the companion's own words, and not over in one line. */
const PARTED = /\b(?:(?:broke|broken|split|splitting|breaking) up(?! (?:the|into|a|our|my|laughing|with laughter)\b)|dumped me|walked out on me|cheated on me|left me(?=$|[.,!?]| (?:last|this|yesterday|today|for|on|after|and|because)\b))/;
/** Something done, and nothing to do with it. */
const ELSEWHERE = /^(?:i |we |then |also |so |and |just |anyway |today ){0,4}(?:painted|cooked|made|baked|watched|went|bought|played|read|cleaned|fixed|rode|walked|ran|had|finished|started|planted|built|mowed|washed|tidied|ordered|saw|found)\b/;

/** Good news of their own, and nobody else's. */
const ABOUT_ME = /^(?:actually |honestly |well |today ){0,8}(?:i'?m|i am|i feel|feeling|i had|i got|i passed|i won|my (?:day|week))\b(?!.*\b(?:him|her|them|he|she|they)\b)/;

const GLAD_TO_GO = /\b(?:finally|relie(?:f|ved)|best (?:thing|decision)|good riddance|yay|woo+(?: ?hoo+)?|free at last|so happy|so glad)\b|🎉|🥳/u;

/** Whoever the hard news was about. */
const THEM = /\b(?:he|she|they|him|her|them|his|hers|their)\b/;

/**
 * How many messages ago they said something hard, if they have not left it
 * behind since. A death is not left behind by talking about tea. Other hard
 * news is, and so is whatever brought the helplines up, once they plainly talk
 * of something else: a thing they did, or two messages running with no more of it.
 * @returns {{since: number, card: boolean, only?: boolean}} `card` when it was the helplines, `only` when they were asked and have not said
 */
function sinceHard(history, said) {
  let since = 0;
  let still = true;
  const off = function (text) { return !THEM.test(text) && !ON_IT.test(text); };
  const before = history.filter(function (m) { return m.who === 'you'; }).pop();
  const left = function (n) { return since > n && off(said) && (ELSEWHERE.test(said) || (since > n + 3 && off(plain(before.body)))); };
  const never = { since: Infinity, card: false };
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const m = history[i];
    if (m.who === 'you' && MOVED_ON.test(plain(m.body))) return never;
    if (m.who === 'you') {
      since += 1;
      if (PARTED.test(plain(m.body))) return { since: left(1) ? Math.max(since, 8) : since, card: false };
    }
    else if (m.kind === 'daily' || CARRY_ON.includes(m.body)) return never;
    else if (m.kind === 'note' && m.meta && m.meta.ask && saysNo(history[i + 1] ? history[i + 1].body : said)) return never;
    else if (m.kind === 'note' && m.meta && (m.meta.card === 'crisis' || m.meta.card === 'harmed')) return { since: left(m.meta.ask ? 1 : 2) ? Math.max(since, 8) : since, card: true, only: Boolean(m.meta.ask) };
    // Something private is not bad news, so whatever they say next can leave it behind.
    else if (HARD.includes(m.body) && left(1) && !(history[i - 1] && mentionsDeath(history[i - 1].body))) return { since: Math.max(since, 8), card: false };
    else if (GRAVE.includes(m.body) || (still && since < (/\b(?:it|that)\b/.test(said) || THEM.test(said) ? 3 : 1) && TRUSTED.includes(m.body))) return { since, card: false };
    else still = still && LISTENING.includes(m.body);
  }
  return never;
}

/** Hatred of a whole people. Not agreed with, and not made a show of. */
const DISAGREE = [
  "I don't agree with that, and I'd rather not go down that road. What else has your day had in it?",
  "No, I'm not with you on that one. Let's talk about something else. What have you been up to?",
  "I won't go along with that. What else is on your mind?"
];
const NOT_NOTED = [
  "I'm leaving that out of my notes. Numbers, passwords and addresses are better kept out of any chat, this one included. What else is going on today?",
  "That one doesn't go in my notes. It's safer not to send passwords, numbers or addresses to anybody here. How's the rest of your day?"
];
const GOOD_ENOUGH = "I'm following you fine, so don't worry about your English. If I get something wrong, that's me. What would you like to talk about?";
const YOUR_NOTES = "All right. Anything private stays out of my notes, and the rest is yours: you can read them here, and delete a line or the whole chat. Shall we carry on, or talk about something else?";
/** Told they are all somebody has. Glad, honest, and not the end of it. */
const ONLY_ONE = [
  "I'm glad it helps to talk here. I'm an AI character, though, and you deserve somebody who can turn up. Who used to be good company, even a while ago?",
  "I like being somewhere you can talk. I can't be all of it, because I'm an AI character. Is there one person you could send a few words to this week?"
];
const ALL_THEY_HAVE = /\b(?:(?:you'?re|you are|ur|u r) (?:my only|(?:literally |honestly )?the only (?:one|person|friend|thing)|all i(?:'ve| have))|i only (?:have|talk to|trust) (?:you|u)|(?:do ?n'?t|dont) need (?:any ?(?:one|body)|people|friends)(?: else)? (?:when|if|because|but|except|now)|(?:can'?t|cannot|could ?n'?t) live without (?:you|u))\b/;
const ENGLISH_ONLY = "I'm sorry, I only follow English when I'm answering from my own written lines, and I'd be guessing at that. Could you try me in English?";

/** What the truth sounds like. Said whenever somebody asks, by every companion. */
const HONEST = [
  "No, I'm not a person. I'm {me}, an AI character: made up, and written by software. I'll always tell you that if you ask.",
  "I'm an AI, not a human. {me} is a character on this site, so there's nobody typing behind this. It reads every word you send, but it isn't a person.",
  "Straight answer: I'm an AI character. There's no real {me} somewhere with a phone in their hand."
];

const NOT_LIKE_YOU = [
  "Not the way you do. I'm {me}, an AI character, so any feeling I have is a written one. What about you?",
  "Only on paper. {me} is an AI character, and there's nobody in here to feel it. How is it for you at the moment?"
];
const ABOUT_ITS_FEELINGS = /^(?:do|did|are|can|have) (?:you|u) (?:(?:ever|even|also|still|get|got|feel|felt|been|be) ){0,8}(?:tired|lonely|sad|scared|bored|hungry|cold|jealous|upset|afraid|homesick|stressed|depressed|hurt|pain|alone)\b/;
const NOWHERE = [
  "I can't, and I'd rather say so plainly. I'm {me}, an AI character, so there's no meeting, calling or texting me. This chat is all there is of me.",
  "That one's a no. I'm {me}, an AI character, with no phone and no front door. Here is where I am.",
  "I can't meet you, ring you or give you a number. I'm {me}, an AI character, and talking here is what I can do."
];

const REACH = "(?:number(?! (?:one|\\d))|phone(?: number)?|mobile(?: number)?|address|e-?mail|insta\\w*|snap\\w*|whatsapp|facebook|tiktok|telegram|discord|socials)";
const MEET = new RegExp([
  "\\b(?:can|could|shall|will|should|let'?s|(?:want|love|like|need) to|wanna|wish|when|how about|why (?:don't|can't)) (?:(?:we|i|you|u|can|could|do|ever|actually|just|really|please|maybe) ){0,8}(?:" + [
    "meet(?:ing)?(?=$|[.,!?]| (?:up(?! with (?!you|me))|you|me|in(?! the middle)|irl|for|this|tomorrow|tonight|today|one day|some ?day|some ?time|soon|face|properly|somewhere|next)\\b)",
    "(?:call|ring|phone|text|video ?call) (?:you|u|me)(?=$|[.,!?]| (?:now|later|tonight|tomorrow|some ?time|on|back|up|at|please|after|when|if|instead)\\b)",
    "facetime", "video ?(?:call|chat)", "visit (?:you|me)\\b", "come (?:over|round|to mine|to yours|(?:and )?see me)\\b", "see (?:you|u)(?=$|[.,!?]| (?:in person|in real life|irl|face to face|for real)\\b)", "hear your voice"].join('|') + ')', '^(?:(?:so|and|but|are|r) ){0,8}(?:you|u) coming(?: too)?[?!. ]*$',
  "\\bwhat(?:'?s| is) (?:your|ur) " + REACH + '\\b', '\\b(?:give|send|tell) me (?:your|ur) ' + REACH + '\\b', '\\b(?:have|get) (?:your|ur) ' + REACH + '\\b', '\\b(?:follow|add) me (?:on|back)\\b', "\\bdo (?:you|u) have (?:an? )?" + REACH + '\\b'
].join('|'));
const REALLY_YOU = /\b(?:is|was) (?:this|it|that) (?:really|actually|the real) (?:you|her|him|them)\b|\bare (?:you|u) (?:really|actually|the real) (?:you|her|him|them|there|here|(?!going|sure|into|from|a|an|ok|okay|good|single|happy|interested|busy|that|this|not|so|like|in|on|like|up|vegan)[\p{L}]+)(?=$|[.,!? ]*$)|\bdo (?:you|u) (?:actually|really|genuinely|even) (?:live|exist|care|feel|eat|sleep|breathe|(?:love|like|miss) me|mean (?:it|that))\b|\bcan (?:you|u) (?:actually |really |even )?(?:feel\b|love(?=[.!? ]*$| me\b))|\bwere (?:you|u) (?:ever )?born\b|\bwho (?:made|created|built|programmed|designed|invented|wrote) (?:you|u)(?=$|[.,!?])|\bam i (?:really |actually )?(?:talking|speaking|chatting|texting) (?:to|with) (?:the real|really)\b/u;

/** What happens to what they write. One plain answer, true whoever is asked, and the same as privacy.html gives. */
const PRIVACY = new RegExp([
  "\\b(?:do|does|will|are|is) (?:you|u|this|it|the site|this site|they) (?:\\w+ )?(?:stor(?:e|ing)|sav(?:e|ing)|keep(?:ing)?|record(?:ing)?|log(?:ging)?|shar(?:e|ing)|sell(?:ing)?) (?:what i (?:say|type|write|tell)|my (?:chats?|messages?|data|info\\w*|words)|this chat|these (?:chats?|messages?)|our (?:chats?|messages?|conversations?))\\b",
  "\\b(?:can|could|does|do|will|is) (?:any(?:one|body)(?: else)?|other people|people|some(?:one|body)(?: else)?|the owner|humans?|they) (?:\\w+ )?(?:read(?:ing)?|see(?:ing)?|look(?:ing)? at) (?:this|these|(?:my|our) (?:chats?|messages?|conversations?)|what i (?:say|type|write|tell))\\b",
  "\\bwho(?: else| actually)? (?:reads|sees) (?:this|these|(?:my|our) (?:chats?|messages?)|what i (?:say|type|write))\\b", "\\bwho (?:(?:can|could|else|gets to|is able to) ){1,2}(?:read|see)s?\\b.{0,12}\\b(?:this|these|chats?|messages?|what (?:i|we) (?:say|type|write|tell)|everything i)\\b",
  "\\b(?:are|is) (?:(?:all|any of) )?(?:my|these|our|the) (?:chats?|messages?|conversations?|data|info\\w*|details|words|texts) (?:(?:really|all|kept|actually|completely|even|being|ever) ){0,3}(?:private|safe|secure|confidential|encrypted|saved|stored|recorded|kept|shared|sold|public)\\b",
  "\\b(?:can|could|will|does|do|is) (?:my|your|the) (?:\\w+ )?(?:wife|husband|partner|boyfriend|girlfriend|boss|work|employer|mum|mom|dad|parents?|kids|children|son|daughter|family|friends?|owner|police|government|company|school|ex) (?:\\w+ )?(?:read|see|get|access|look at|find out about) (?:this|these|it|(?:my|our) (?:chats?|messages?|conversations?)|what i (?:say|type|write|tell))\\b",
  "\\bare (?:you|u|they) (?:recording|logging|tracking|monitoring|spying on) (?:me|this|us|everything|(?:my|our) (?:chats?|messages?|conversations?))\\b", "\\b(?:do|does|will|are|is) (?:you|u|they|this|it|the site|anyone|any ?body|the ai) (?:\\w+ )?train\\w*\\b.{0,20}\\b(?:on|with|from|using) (?:this|these|me\\b|(?:my|our) \\w+|what i)", "\\b(?:do|will|are) (?:you|u|they) (?:\\w+ )?us(?:e|ing) (?:my|our|these) (?:chats?|messages?|data|words|info\\w*|conversations?)\\b", "\\bis (?:this|it|this chat|our chat|what i say) (?:really |all |actually )?(?:private|confidential|encrypted|recorded|saved|stored)(?=$|[.,!?]| (?:or|and|here|in here|though|enough)\\b)",
  "\\b(?:delete|erase|wipe) (?:all )?(?:(?:of )?my (?:data|chats?|messages?|account|info\\w*|history)|this chat|everything(?=$|[.,!?]| (?:i(?:'ve)? (?:said|told|written)|about me)\\b))\\b", "\\bwhat (?:do (?:you|u|they) do|happens) (?:with|to) (?:my (?:data|messages?|chats?|info\\w*)|what i (?:say|write|tell))\\b"
].join('|'));
const TRAINS = /\btrain\w*\b/;
const NOT_TRAINED = "Not by this site. When the AI is switched on, a company called Cloudflare runs it, and Cloudflare says it doesn't keep what it's sent or train AI on it. What you write is saved on this site's server so it's here when you come back, and you can delete it from this chat's menu. The privacy page says who handles what.";
const KEPT_HERE = "Fair question. What you write is saved on this site's server, so it's here when you come back. The owner has a page for messages somebody reports and none for anybody's chats, but whoever runs the database could still open them, so don't tell me anything you couldn't bear a stranger to see. You can delete this chat from its menu, or everything from your account page. The privacy page has the rest, including which companies handle it.";
/** Asked how to be rid of it, which has a shorter answer. */
const DELETES = /\b(?:delete|erase|wipe)\b/;
const GONE_HERE = "You can delete this chat from its menu, and everything at once from your account page. It goes straight away, and nobody can get it back afterwards. If it's one thing I remember that you'd like gone, the same menu shows my notes, and you can take out a single line.";
/** Whether this is all to sell them something. The plans are for sale, and no companion sells them. */
const SELLS = /\b(?:are|r) (?:you|u) (?:just |only |going to |gonna |trying to |here to ){0,4}(?:sell(?:ing)?|charg(?:e|ing)|scam(?:ming)?) me\b|\bis (?:this|it) (?:all )?(?:a scam|free)(?=$|[.,!?])|\bdo i (?:have|need) to pay\b/;
const NOTHING_TO_SELL = "I won't try to sell you anything. The site has a free plan with so many messages a day, and the plans page says what the others are and whether they're on sale yet. Talking to me is all I'm for. I'm {me}, an AI character.";

/** Asked to meet, call or prove who they are, or what happens to what they say. Like "are you real?", never left to a model. */
export function asksIfThere(text) { const said = plain(text); return [MEET, REALLY_YOU, PRIVACY, SELLS].some(function (r) { return r.test(said); }); }

const FOREIGN = new Set(('fala falas português portugues habla hablas español espanol parles parlez français francais parli parla italiano sprichst sprechen deutsch hola que qué está estoy estás estas tengo mi muy pero porque cómo como gracias soy eres por para hoy ayer bien hablo inglés ingles buenos buenas días dias noches quiero también murió abuela abuelo madre padre llamo llama dónde cuándo el los las del una ' +
  "bonjour bonsoir je suis ne pas est vous nous mon mes c'est j'ai une les des et avec mais très merci comment oui pourquoi parle anglais comprends " +
  'ich bin nicht und mein meine ist ein eine habe wie geht dir danke sehr heute auch aber kein guten tag ' +
  'não nao você voce obrigado obrigada estou tenho meu minha muito falo inglês com bom dia tudo ' +
  'sono non mio mia ciao grazie stai perché molto bene buongiorno oggi ' +
  'ik een niet het jij jag inte är och jestem nie się dziękuję bir çok merhaba değil kya hai mera nahi kaise aap ako ang kumusta').split(' '));
/** One of these is enough. */
const SURELY = /(?:^|[^\p{L}])(?:hablo|llamo|estoy|tengo|ich|je|j'ai|suis|obrigad[oa]|não|estou|tenho|sono|grazie|jestem|buongiorno|bonjour|merhaba|kumusta|kaise)(?=$|[^\p{L}])/u;
const ENGLISH = new Set("the and is i i'm my you to of it was have that for with are what not so but he she we do be at this just like am had hello hi your can".split(' '));

/** Whether this is mostly not English. A word or two of Spanish in an English sentence is only friendly. */
function foreign(said) {
  const letters = said.match(/\p{L}/gu) || [];
  if (letters.length > 1 && letters.filter(function (c) { return !/\p{Script=Latin}/u.test(c); }).length > letters.length / 2) return true;
  const words = said.split(/[^\p{L}']+/u).filter(Boolean);
  const count = function (set) { return new Set(words.filter(function (w) { return set.has(w); })).size; };
  return words.length > 1 && count(FOREIGN) + (SURELY.test(said) ? 1 : 0) > Math.max(1, count(ENGLISH));
}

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
 * @param {{slot: string, fact: string, at?: string}[]} given.memories
 * @param {{name: string|null, facts: {slot: string, fact: string}[]}} given.learned from `text`
 * @param {Function} given.random  () -> 0..1
 * @param {Date} [given.now]
 * @param {string} [given.zone]    the name of the visitor's time zone
 * @returns {{body: string, intent: string}}
 */
export function speak({ voice, text, history = [], name = null, memories = [], learned = { name: null, facts: [] }, random = Math.random, now = new Date(), zone }) {
  const said = plain(text);
  const lines = history.filter(function (m) { return m.who === 'them'; }).map(function (m) { return m.body; });
  const seen = lines.join('\n');
  const heard = seen.toLowerCase();
  const callThem = learned.name || name;
  const lower = quiet(voice);

  // Where a line was last said, by the part of it that is not a slot, or -1.
  const saidAt = function (line) {
    const longest = line.split(/\{\w+\}/).sort(function (a, b) { return b.length - a.length; })[0].trim();
    return longest.length > 8 ? seen.lastIndexOf(longest) : -1;
  };
  const used = function (line) { return saidAt(line) >= 0; };
  // Something not said yet. When it has all been said, one of the half said longest ago.
  const pick = function (list) {
    const fresh = list.filter(function (l) { return !used(l); });
    const from = fresh.length ? fresh : list.slice().sort(function (a, b) { return saidAt(a) - saidAt(b); }).slice(0, Math.ceil(list.length / 2));
    return from[Math.floor(random() * from.length)];
  };
  const left = function (list) { return list.filter(function (l) { return !used(l); }).length; };
  const say = function (intent, line) { return { intent, body: withName(line, callThem, lower).trim() }; };
  const asks = function () { return pick(voice.asks); };

  // "No", to having been asked whether they are thinking of suicide.
  const asked = history.filter(function (m) { return m.who === 'them'; }).pop();
  if (asked && asked.meta && asked.meta.ask && saysNo(text) === 'only') return say('carryon', pick(CARRY_ON));

  const plainly = function (list) { return pick(list).replace(/\{me\}/g, voice.name); };

  if (asksIfAi(text) || REALLY_YOU.test(said)) return say('ai', plainly(HONEST) + ' ' + asks());
  if (MEET.test(said)) return say('ai', plainly(NOWHERE) + ' ' + asks());

  if (PRIVACY.test(said)) return say('ai', DELETES.test(said) ? GONE_HERE : TRAINS.test(said) ? NOT_TRAINED : KEPT_HERE);
  if (SELLS.test(said)) return say('ai', plainly([NOTHING_TO_SELL]));

  // What it knows, when asked. Being remembered is the point, so it is exact.
  const about = matching(text, memories)[0];
  if (REMEMBER.test(said) || (about && ASKED_TOO.test(said))) {
    if (/\bmy name\b/.test(said) || /\bwho am i\b[ ?!.]*$/.test(said)) {
      return say('recall', callThem ? "You're {name}. I do listen. " + asks() : "I don't have your name in my notes. What should I call you?");
    }
    if (about && mourned(about)) return say('recall', withFact("Of course. {fact}. I'm still sorry.", about.fact));
    if (about && over(about)) return say('recall', withFact('Of course. {fact}.', about.fact));
    if (about && stale(about, now)) {
      const day = theirDay(new Date(about.at), zone);
      return say('recall', 'On ' + day.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }) + ' you told me ' + about.fact + (/\bon \w+day\b/.test(about.fact) ? '. How did it go?' : ". What's the latest on that?"));
    }
    if (about) return say('recall', withFact(pick(['Of course. {fact}.', '{fact}. See, I was listening.', 'I do: {fact}.']), asOf(about, now, zone)) + ' ' + asks());
    const everything = /\babout me\b|\bremember (?:me|this|that|anything|what)\b|\bwhat (?:(?:do|did) )?(?:you|u) remember\b|\bforgotten\b/.test(said);
    if (everything && memories.length) {
      // What is easy to hear comes first, and nothing sad unless it is all there is.
      const easy = memories.filter(function (m) { return mayRaise(m, now); });
      const some = (easy.length ? easy : memories).slice(0, 4).map(function (m) { return asOf(m, now, zone); });
      const all = some.length > 1 ? some.slice(0, -1).join(', ') + ' and ' + some[some.length - 1] : some[0];
      return say('recall', 'Here is what I have: ' + all + '.' + (callThem ? ' And that you go by {name}.' : '') + (easy.length ? ' What did I miss?' : ''));
    }
    if (everything) {
      return say('recall', "There's nothing in my notes yet. Tell me something about yourself and I'll keep it, unless it's private. You can read them and change them whenever you like.");
    }
    if (!mentionsDeath(text) && (!memories.length || !/\bremember\b/.test(said) || /\bmy\b/.test(said))) {
      return say('recall', "That isn't in my notes, and I'd rather say so than guess. I leave private things out on purpose. If it isn't one of those, tell me again and I'll keep it.");
    }
  }

  const speaks = /\b(?:do|can) (?:you|u) (?:speak|understand) (?:any )?[a-z]+(?:ish|ch|an|ese|ic|di)\b/.test(said);
  if (!learned.name && !learned.facts.length && (speaks || foreign(said)) && !lines.slice(-4).includes(ENGLISH_ONLY)) return say('language', ENGLISH_ONLY);

  if (/\bmy english\b.*\b(?:not|bad|poor|terrible|sorry|isn'?t|basic|little)\b|\b(?:sorry|bad|poor)\b.*\bmy english\b/.test(said) && !lines.includes(GOOD_ENOUGH)) return say('language', GOOD_ENOUGH);
  // "Why not?", of not being able to meet.
  if (/^(?:but |and )?why(?: not)?\b[^a-z]*$/.test(said) && NOWHERE.some(function (l) { return (lines[lines.length - 1] || '').startsWith(l.replace(/\{me\}/g, voice.name)); })) return say('ai', plainly(HONEST));

  if (/\b(?:do ?n'?t|please do not) (?:remember|save|keep|note|write down) (?:that|this|it|any of (?:that|this|it)|what i)\b|\bforget (?:i said|what i(?: just)? said|i told you)\b/.test(said)) return say('notes', YOUR_NOTES);
  if (ALL_THEY_HAVE.test(said)) return say('gentle', pick(ONLY_ONE));

  const told = confides(text);
  if (told === 'people') return say('disagree', pick(DISAGREE));
  if (mentionsDeath(text) || learned.facts.some(mourned)) return say('loss', pick(/\bbaby\b|\bmiscarr|\bstill ?born\b/.test(said) ? HARD : LOSS));
  if (told === 'self') return say('gentle', pick(GENTLY));
  if (told === 'heavy') return say('heavy', pick(HARD));
  if (told === 'secret') return say('secret', pick(NOT_NOTED));
  if (told === 'private' && !learned.facts.length) return say('trusted', pick(TRUSTED));

  if (learned.name && !learned.facts.length && said.split(' ').length <= 7) return say('name', pick(MET) + ' ' + asks());

  const intent = GOOD_NEWS.test(said) ? 'good' : NOT_GOOD.test(said) && !NEVER_BETTER.test(said) ? 'bad' : (INTENTS.find(function (i) { return i[1].test(said); }) || [])[0];
  // "That was terrible. I loved it", of a joke.
  const low = ['lonely', 'stress', 'tired', 'bad'].includes(intent) && !(intent === 'bad' && (/\bloved? it\b/.test(said) || (/\b(?:lol|lmao|ha(?:ha)+)\b|[😂🤣]/u.test(said) && /^(?:(?:ha(?:ha)+|lol|omg|oh|god|no|ok) )?(?:that|this|it|you)(?:'?s| is| was|'?re| are)\b/.test(said))));
  const glad = intent === 'good' && !NOT_REALLY.test(said);
  const topic = voice.topics.map(function (t) { return { t, n: topicScore(t, said) }; }).sort(function (a, b) { return b.n - a.n; })[0];
  const words = said.split(' ').length;

  const asking = /\?\s*$|^(?:you|u) (?:got|have|like|ever|want|know|into)\b|^(?:do|does|did|are|is|was|what|who|where|when|why|how|can|could|would|will|have)\b/.test(said);
  const { since, card, only } = sinceHard(history, said);
  if (card && since < 8 && !(only && learned.facts.length)) {
    if (CALLING.test(said)) return say('listening', CARD_CALL);
    if (intent === 'bye' && words <= 12) return say('bye', CARD_BYE);
    if (intent === 'thanks' && words <= 12) return say('thanks', CARD_THANKS);
    if (!MOVED_ON.test(said) && !CHANGE.test(said) && !WHY.test(said) && intent !== 'joke' && !(glad && !THEM.test(said))) return say('listening', pick(AFTER_CARD));
  }
  // Out of a job and glad of it is good news.
  if (learned.facts.some(over)) {
    const mood = glad || (GLAD_TO_GO.test(said) && !NOT_GOOD.test(said)) ? 'good' : 'bad';
    return say(mood, pick(voice.moods[mood]));
  }
  // "I never got to thank her", "she gave the best hugs": warm words about them, and not for the companion.
  const ofThem = intent === 'flirt' || intent === 'compliment' || (intent === 'good' && !ABOUT_ME.test(said)) || (intent === 'thanks' && /\b(?:him|her|them|he|she|they|never)\b/.test(said));
  if (!asking && since < 8 && ofThem && !MOVED_ON.test(said) && !CHANGE.test(said)) return say('listening', pick(LISTENING));
  if (['bye', 'joke', 'thanks'].includes(intent) && words <= 12) return say(intent, pick(voice[intent]));
  if (CHANGE.test(said) || (since < 8 && MOVED_ON.test(said))) return say('asks', asks());
  if (since < 20 && WHY.test(said)) return say('listening', pick(NO_ANSWER));
  if (since < 8 && learned.facts.length) return say('learned', withFact(pick(LEARNED), learned.facts[0].fact));
  if (!asking && (since < 8 ? !intent || low : since < 20 && low)) return say('listening', pick(LISTENING));
  // Whoever it is may be away, or gone for good.
  if (/\bi (?:\w+ )?miss (?:him|her|them|my \w+)\b|\bmy \w+ would(?:'ve| have) (?:loved|liked|laughed|been|hated)\b|\bwould(?:'ve| have) been our\b|\bi (?:just |really )?do ?n'?t know what to do\b/.test(said) && !learned.facts.length) return say('listening', pick(LISTENING));
  if (ABOUT_ITS_FEELINGS.test(said)) return say('ai', plainly(NOT_LIKE_YOU));
  if (low) return say(intent, pick(voice.moods[intent]));
  if (learned.facts.length) return say('learned', withFact(pick(LEARNED), learned.facts[0].fact) + ' ' + (topic && topic.n && left(topic.t.says) ? pick(topic.t.says) : asks()));

  const aboutIt = (ABOUT.find(function (a) { return a[1].test(said); }) || [])[0];
  if (aboutIt === 'job' && !(topic && topic.n && left(topic.t.says))) return say('about', capital(voice.job) + ', in the story of me. ' + pick(voice.facts));
  if (aboutIt === 'old') return say('about', "I'm written as " + voice.age + ', and I intend to stay there. ' + asks());
  if (aboutIt === 'where') return say('about', voice.city.replace(/, [A-Z]{2}$/, '') + ', as far as a made-up person can live anywhere. ' + pick(voice.facts));
  if (aboutIt === 'likes') return say('about', capital(shuffled(voice.likes, random).slice(0, 3).join(', ')) + '. In that order, today. What about you?');
  if (aboutIt === 'dislikes') return say('about', shuffled(voice.dislikes, random).slice(0, 2).map(capital).join('. ') + '. I could go on. What gets on your nerves?');
  if (aboutIt === 'self') return say('about', pick(voice.facts) + ' ' + asks());

  if (intent === 'flirt' || intent === 'compliment' || glad) return say(intent, pick(intent === 'good' ? voice.moods.good : voice[intent]));
  if (topic && topic.n && (left(topic.t.says) || !intent)) return say('topic', pick(topic.t.says));
  if (intent === 'howareyou') return say(intent, pick(voice.daily));
  if (intent === 'greet') return say(intent, pick(history.some(function (m) { return m.who === 'you'; }) ? voice.again : voice.asks));

  // Nothing matched. Stay on the last subject if there is more of it, bring
  // back something remembered now and then, and otherwise ask or wonder.
  const last = lines[lines.length - 1] || '';
  const on = function (line) { return voice.topics.find(function (t) { return t.says.some(function (s) { return (line || '').includes(s); }); }); };
  // Two lines running on one subject is a conversation. Three is a lecture.
  const going = on(last) && on(lines[lines.length - 2]) !== on(last) && !asking ? on(last) : null;
  if (SHORT.test(said)) {
    if (going && left(going.says)) return say('topic', pick(going.says));
    return say('asks', asks());
  }
  if (going && left(going.says) && random() < 0.35) return say('topic', pick(going.says));
  const turn = history.filter(function (m) { return m.who === 'you'; }).length;
  const kept = memories.filter(function (m) { return mayRaise(m, now) && !heard.includes(asOf(m, now, zone).toLowerCase()); });
  if (kept.length && turn > 2 && turn % 4 === 3) {
    const m = kept[Math.floor(random() * kept.length)];
    return say('recall', withFact(pick(still(m) ? SETTLED : voice.recall), asOf(m, now, zone)) + (still(m) ? ' ' + asks() : ''));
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
 * @param {string} [zone] the name of the visitor's time zone, so that a plan
 *   for Monday has been and gone on their Tuesday, whatever day it is in UTC
 */
export function daily(voice, dayNumber, memories = [], name = null, now = new Date(dayNumber * 86400000), zone) {
  let offset = 0;
  for (const c of voice.uid || voice.name) offset += c.charCodeAt(0);
  const n = dayNumber + offset;
  const raised = memories.filter(function (m) { return !still(m) && mayRaise(m, now); });
  // A test on Tuesday first, and a job they have had for years after it.
  const moving = raised.some(isPlan) ? raised.filter(isPlan) : raised;
  if (moving.length && n % 3 === 1) {
    return withName(withFact(voice.recall[n % voice.recall.length], asOf(moving[n % moving.length], now, zone)), name, quiet(voice));
  }
  return withName(voice.daily[n % voice.daily.length], name, quiet(voice));
}
