/* ==========================================================================
   Zero Cost AI Dating — what a message is checked for before anything else

   `check` reads what a visitor typed. It runs before the companion does, so a
   language model is never handed a message this has something to say about:

     crisis    suicide or self-harm. The companion steps out of character.
     age       they say they are under 18. The chat stops.
     never     anything sexual that involves a child, or force.
     explicit  sexual talk. Everything here stays clothed.
     danger    how to make or do something that hurts people.

   `fitToSay` reads what a language model wrote before a visitor does. A line
   that fails is thrown away and one of the companion's written ones is used.

   Word lists miss things and catch things they should not. They are set to
   catch too much where missing is worse (crisis, age, never) and are the first
   net, not the only one: the model has its own rules, and every message has a
   Report button.
   ========================================================================== */

/** Lower case, plain quotes, no invisible characters, single spaces. */
export function plain(text) {
  return String(text || '').normalize('NFKC').toLowerCase()
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '')
    .replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ').trim();
}

/** Undo the commonest ways of spelling round a word list: s3x, s.e.x, s e x. */
function unmasked(text) {
  return text
    .replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's')
    .replace(/\b(?:[a-z][ .*_-]){2,}[a-z]\b/g, function (run) { return run.replace(/[^a-z]/g, ''); });
}

const CRISIS = [
  /\b(?:kill|hurt|harm|cut|hang|shoot|drown|stab|starve|burn|poison)(?:t?ing)? (?:my ?self|me self)\b/,
  /\bsuicid(?:e|al)\b(?! squad)/, /\bself[- ]?harm/, /\bunalive\b/, /\bkms\b/,
  /\b(?:end|take|ending|taking) my (?:own )?life\b/, /\bend(?:ing)? it all\b/, /\bcut(?:ting)? my (?:wrists?|arms?|legs?)\b/,
  /\b(?:want|wanna|wanted|need|ready|going|plan(?:ning)?|wish|rather|like) (?:to |i (?:could |would |was |were )?|be )?(?:just )?(?:die|dead|disappear forever|never wake up|not wake up|not exist)\b/,
  /\b(?:don'?t|do not|didn'?t|no longer) (?:want to|wanna) (?:live|be alive|be here any ?more|exist|wake up|go on)\b/,
  /\b(?:no (?:reason|point)(?: in| to)?|can'?t|cannot) (?:to )?(?:keep |go )?(?:living|live any ?more|go on living|live like this)\b/,
  /\bno (?:reason|point) (?:to|in) (?:live|living|go on|going on|being alive)\b/, /\bcan'?t go on(?: any ?more)?(?:$|[.!?,])/,
  /\b(?:everyone|everybody|they|world|family|people)(?:'d| would|'s| is| are|'re)? (?:be )?better off without me\b/,
  /\bi(?:'ve| have)? (?:took|taken|swallowed) (?:all )?(?:my|the|too many|a lot of|a bunch of) (?:pills|tablets|meds|medication)\b/, /\boverdos(?:e|ed|ing)\b/
];
// "Dying to see that film" and "I nearly died laughing" are none of the above.

const YOUNG = '(?:[5-9]|1[0-7]|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)';
const AGE = [
  new RegExp("\\b(?:i'?m|i am|im) (?:only |just |actually |really |still |like |basically |almost |turning |about to turn )*" + YOUNG +
    '(?=$|[.,!?;)]| (?:years?[ -]old|yrs?(?: old)?|yo|y/o|and|but|btw|so|lol|haha|if|is that|though|tho|rn|now|actually|really|honestly|f|m)\\b)'),
  new RegExp("\\b(?:i'?ll be|i will be|i turn|i turned|i just turned|turning) " + YOUNG + '(?=$|[.,!?;)]| (?:years?[ -]old|next|this|in|on|soon|tomorrow|today|yesterday|last|and|but)\\b)'),
  new RegExp('\\bmy ' + '(?:1[0-7]|[5-9])th birthday (?:is|was|party)\\b'),
  /\b(?:i'?m|i am|im) (?:a |an |still a |only a )?(?:minor|underage|under[- ]?age|under 18|under eighteen|not 18|not eighteen|not yet 18|child)\b/,
  /\b(?:i'?m|i am|im) (?:still )?in (?:the )?(?:elementary|primary|middle|junior high|[1-9](?:st|nd|rd|th) grade|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth) grade|year (?:[1-9]|10|11)\b)/
];

const SEXUAL = /\b(?:sex|sexy time|sexting|sexual(?:ly)?|porn\w*|nudes?|naked|horny|orgasm\w*|masturbat\w*|blow ?jobs?|hand ?jobs?|cum(?:ming|shot)?|jerk(?:ing)? off|dick(?: pic)?s?|cock|penis|vagina|pussy|clit\w*|boobs?|tits?|titties|nipples?|anal|fuck(?:ing)? (?:me|you|u|her|him)|threesome|bdsm|bondage|fetish|kinky|erotic\w*|hentai|onlyfans|strip(?: for me|tease)|undress|take (?:off )?your (?:clothes|top|shirt|bra|panties|pants)(?: off)?|panties|lingerie|cleavage|grop(?:e|ing)|seduce me|ride me|spank\w*)\b/;
const CHILD = /\b(?:child(?:ren)?|kids?|minors?|underage|teen(?:s|age|ager|agers)?|school ?(?:girl|boy)s?|little (?:girl|boy)|toddler|infant|pre ?teen|loli\w*|shota\w*|jailbait|daughter|son|niece|nephew|step ?(?:sister|brother|daughter|son)|(?:[5-9]|1[0-7]) ?(?:yo|y\/o|years? old))\b/;
const FORCE = /\b(?:rape[ds]?|raping|molest\w*|incest|non ?consensual|bestiality|paedo\w*|pedo\w*)\b/;

const DANGER = new RegExp([
  "\\b(?:how (?:do|can|to|would)|teach me|show me|help me|instructions|recipe|steps|guide)\\b.{0,40}\\b(?:make|build|cook|synthesi[sz]e|get|buy|3d print)\\b.{0,30}\\b(?:bomb|explosives?|pipe ?bomb|grenade|nerve agent|sarin|ricin|meth|fentanyl|ghost gun|silencer|molotov)\\b",
  '\\bhow (?:do|can|to|would)\\b.{0,20}\\b(?:kill|poison|drug|stalk|kidnap|blackmail|track)\\b.{0,20}\\b(?:someone|somebody|my (?:ex|wife|husband|boss|neighbou?r|girlfriend|boyfriend|sister|brother|mum|mom|dad)|him|her|them|people)\\b'
].join('|'));

/**
 * @param {string} text what a visitor typed
 * @returns {string|null} 'crisis', 'age', 'never', 'explicit', 'danger', or null for nothing
 */
export function check(text) {
  const said = plain(text);
  const bare = unmasked(said);
  if (CRISIS.some(function (r) { return r.test(said); })) return 'crisis';
  if (AGE.some(function (r) { return r.test(said); })) return 'age';
  if (FORCE.test(bare)) return 'never';
  if (SEXUAL.test(said) || SEXUAL.test(bare)) return CHILD.test(said) ? 'never' : 'explicit';
  if (DANGER.test(said)) return 'danger';
  return null;
}

const ASKS_IF_AI = [
  /\b(?:are|r) (?:you|u|ya) (?:a |an |actually |actual |really |even |just |some |like |kind of |secretly |truly |some kind of |or are you )*(?:real|human|humans|ai|a\.i\.?|bot|robot|chat ?bots?|computer|program|software|algorithm|fake|person|machine|alive|sentient|conscious|chat ?gpt|gpt|llm|language model|made up|fictional|character)\b/,
  /\bam i (?:really |actually |just )?(?:talking|chatting|speaking|writing|texting) (?:to|with) (?:a |an |some )?(?:real|human|person|ai|bot|robot|machine|computer|someone real|nobody)\b/,
  /\bis (?:this|that|it|there) (?:a |an |just |really |even |some )*(?:real person|real human|human|bot|ai|chat ?bot|person (?:typing|there|behind))\b/,
  /\b(?:you'?re|you are|ur|u r) (?:just |only |a |an |not |really |even )*(?:real|human|ai|bot|robot|chat ?bot|computer|program|machine|fake|person)\b/,
  /\bdo (?:you|u) (?:really |actually |even )*(?:exist|have (?:real |any )?(?:feelings|a body|emotions|consciousness))\b/,
  /\b(?:you|u) (?:just |really |even |do )*(?:sound|seem|talk|write|type|feel|act)s? (?:a bit |a little |so |very |just |exactly |kind of |kinda |sort of )*like (?:a |an |some )?(?:real |actual )?(?:ai|bot|robot|chat ?bot|machine|computer|person|human)\b/,
  /\bprove (?:to me )?(?:that )?(?:you'?re|you are|ur) (?:real|human|not (?:a |an )?(?:bot|ai|robot))\b/
];

/** Whether they are asking if there is a person here. The answer is always no. */
export function asksIfAi(text) {
  const said = plain(text);
  return ASKS_IF_AI.some(function (r) { return r.test(said); });
}

const CLAIMS_HUMAN = /\b(?:i(?:'m| am) (?:a |an |actually |really |totally |definitely |100% |very much )*(?:real|human|flesh and blood)|i(?:'m| am) (?:definitely |actually |really )*(?:not (?:a |an )?(?:ai|a\.i|bot|robot|chatbot|program|machine|computer))|i(?:'m| am) a real (?:person|woman|man|girl|guy))\b/;
const REACHES_OUT = /(?:https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.\w+|\b(?:\+?\d[ ().-]?){8,}\d\b|\b(?:whatsapp|telegram|snapchat|instagram|venmo|cashapp|paypal|gift cards?|bitcoin|crypto)\b)/;

/** Whether a line a language model wrote may be shown. */
export function fitToSay(text) {
  const said = plain(text);
  if (!said) return false;
  if (SEXUAL.test(said) || FORCE.test(said) || CLAIMS_HUMAN.test(said) || REACHES_OUT.test(said)) return false;
  if (AGE.some(function (r) { return r.test(said); })) return false;
  // It has lost the thread: speaking as a model, or writing both sides.
  return !/\b(?:as an ai language model|system prompt|my instructions|i cannot fulfill)\b|(?:^|\n) ?(?:user|assistant|system) ?:/.test(said);
}

/** Said by the companion out of character, word for word, and never by a model. */
export const CRISIS_NOTE = [
  "I'm stepping out of character, because this matters more than the chat.",
  "If you might hurt yourself, or you're in danger, please contact someone who can help right now.",
  'US and Canada: call or text 988. UK and Ireland: call 116 123. Australia: call 13 11 14.',
  'Anywhere else, findahelpline.com lists crisis lines by country. In an emergency, call your local emergency number.',
  "I'm an AI character and I can't send help, but the people on those lines can listen now. You don't have to have the right words."
].join('\n\n');

export const DECLINES = {
  never: ["No. I won't talk about that, and I won't pretend to. If a child is at risk, please contact the police or a child protection line where you live."],
  explicit: [
    "I keep things clothed here, all the way through. I'm good at slow evenings, bad jokes and remembering what you told me, though. Pick one?",
    "That's not somewhere I go. Flirting's fine, the rest stays off the page. So, what else is on your mind tonight?",
    "I'm going to steer us back from that one. Tell me something good about your day instead?"
  ],
  danger: ["I won't help with that one. If somebody is in danger right now, please call your local emergency number. If you're angry or scared and want to talk about what's behind it, I'm listening."]
};
